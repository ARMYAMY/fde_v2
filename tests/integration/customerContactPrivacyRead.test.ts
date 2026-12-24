import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { createTRPCProxyClient, httpBatchLink } from "@trpc/client";
import { generateSQLiteDrizzleJson, generateSQLiteMigration } from "drizzle-kit/api";
import { eq } from "drizzle-orm";
import superjson from "superjson";
import * as schema from "@db/schema";
import { DEFAULT_CONTACT_ANONYMOUS } from "@contracts/customerContactPrivacy";
import type { VisitAnalysisCitation } from "@contracts/visitAnalysisHistory";

// Only the model boundary is a replacement. HTTP dispatch, account checks,
// customer reads, projection, SQLite and knowledge retrieval use their real code.
const llm = vi.hoisted(() => ({ chatText: vi.fn(async (_messages: Array<{ role: string; content: string }>) => "") }));
vi.mock("../../api/lib/llm", async importOriginal => ({
  ...await importOriginal<typeof import("../../api/lib/llm")>(), chatText: llm.chatText,
}));
vi.mock("../../api/queries/connection", async importOriginal => {
  const actual = await importOriginal<typeof import("../../api/queries/connection")>();
  const { default: Database } = await import("better-sqlite3");
  const { drizzle } = await import("drizzle-orm/better-sqlite3");
  const { join } = await import("node:path");
  const tables = await import("@db/schema");
  const sqlite = new Database(join(process.env.FDE_TEST_ROOT!, "customer-contact-privacy-read-409.sqlite"));
  actual.configureSqliteClient(sqlite);
  const db = drizzle(sqlite, { schema: tables });
  return { ...actual, getDb: () => db, getSqliteClient: () => sqlite };
});

import type { AppRouter } from "../../api/router";
import { createApp } from "../../api/app";
import { getDb, getSqliteClient } from "../../api/queries/connection";
import { issueAccessToken } from "../../api/services/authToken";
import { rebuildKnowledgeIndex, searchKnowledge } from "../../api/services/knowledgeIndex";
import { ensureKnowledgeSchema } from "../../db/knowledge-schema";
import { assertUnmaskedGroupWrite, projectGroupContacts } from "../../api/application/customer/contactPrivacyProjection";

const db = getDb(), sqlite = getSqliteClient(), app = createApp();
const fullName = "陈明远";
const legacySpeaker = "赵**（子宁）";
const nickname = "远哥";
const aliases = ["陈工", "明远老师"];
const quote = "复核：陈明远要求由子宁确认材料，陈工与远哥一起复核。";

beforeAll(async () => {
  const empty = await generateSQLiteDrizzleJson({});
  const current = await generateSQLiteDrizzleJson(schema);
  for (const statement of await generateSQLiteMigration(empty, current)) sqlite.exec(statement);
  sqlite.exec(readFileSync(new URL("../../db/bootstrap/access-requests.sql", import.meta.url), "utf8"));
  ensureKnowledgeSchema(sqlite);
}, 30_000);
beforeEach(() => {
  sqlite.exec("SAVEPOINT contact_privacy_read_409");
  llm.chatText.mockReset().mockResolvedValue(`${fullName}与子宁复核了材料。[S1]`);
});
afterEach(() => sqlite.exec("ROLLBACK TO contact_privacy_read_409; RELEASE contact_privacy_read_409"));
afterAll(() => sqlite.close());

function api(token?: string) {
  return createTRPCProxyClient<AppRouter>({ links: [httpBatchLink({
    url: "http://fixture.invalid/api/trpc", transformer: superjson,
    headers: token ? { Authorization: `Bearer ${token}` } : {},
    fetch: async (input, init) => app.fetch(new Request(String(input), init)),
  })] });
}

async function actor(username: string, role = "user") {
  const user = db.insert(schema.users).values({ username, role, status: "approved", passwordHash: "synthetic-unused" }).returning().get();
  const token = await issueAccessToken(user.id, user.tokenVersion);
  return { user, api: api(token) };
}

function customer(ownerId: number, name: string, slug: string) {
  const group = db.insert(schema.customerGroups).values({ name, normalizedName: name }).returning().get();
  db.insert(schema.customerMasterProfiles).values({ customerGroupId: group.id, initialFollowerUserId: ownerId }).run();
  const visit = db.insert(schema.customers).values({
    name, slug, customerGroupId: group.id, userId: ownerId, source: "upload", summary: quote,
    data: { id: `${fullName}-访谈`, stakeholders: [
      { speaker: fullName, fullName, nickname, aliases, role: `${fullName}负责复核`, concerns: [quote], evidence_quote: quote },
      { speaker: legacySpeaker, role: "材料确认人", concerns: ["子宁负责材料复核"], evidence_quote: quote },
    ] },
  }).returning().get();
  db.insert(schema.stakeholders).values([
    { customerId: visit.id, speaker: fullName, role: `${fullName}负责复核`, concerns: [quote], evidenceQuote: quote },
    { customerId: visit.id, speaker: legacySpeaker, role: "材料确认人", concerns: ["子宁负责材料复核"], evidenceQuote: quote },
  ]).run();
  db.insert(schema.painPoints).values({ customerId: visit.id,
    pain: "复核痛点：陈明远提出材料重复，子宁确认过。", impact: quote, evidenceQuote: quote }).run();
  return { group, visit };
}

async function fixture() {
  const owner = await actor("read-owner");
  const reader = await actor("read-grantee");
  const admin = await actor("read-admin", "admin");
  const outsider = await actor("read-outsider");
  const a = customer(owner.user.id, "合成甲客户", "privacy-read-alpha");
  const b = customer(owner.user.id, "合成乙客户", "privacy-read-beta");
  sqlite.prepare(`INSERT INTO access_requests(object_type,object_id,applicant_id,reason,status,processed_by,processed_at)
    VALUES ('customer',?,?, '合成联系人查看','approved',?,?)`).run(a.group.id, reader.user.id, owner.user.id, 1_800_000_000);
  return { owner, reader, admin, outsider, a, b };
}

async function setAnonymous(owner: Awaited<ReturnType<typeof actor>>, groupId: number, anonymous: boolean) {
  const current = await owner.api.customerGroup.getContactPrivacy.query({ groupId });
  return owner.api.customerGroup.setContactPrivacy.mutate({ groupId, anonymous, expectedVersion: current.version,
    expectedOwnerUserId: owner.user.id, operationId: randomUUID() });
}

function expectAnonymous(value: unknown) {
  const rendered = JSON.stringify(value);
  for (const name of [fullName, "子宁", nickname, ...aliases]) expect(rendered).not.toContain(name);
  expect(rendered).toContain("陈**");
}

const storedContacts = () => ({ visits: db.select().from(schema.customers).all(), people: db.select().from(schema.stakeholders).all() });

describe("#409 customer contact anonymity at read boundaries", () => {
  it("masks the same full names, aliases and quotes in master, visit and stakeholder reads for every viewer", async () => {
    const f = await fixture();
    await setAnonymous(f.owner, f.a.group.id, true);
    const before = storedContacts();
    const [master, byName, bySlug, visits, people] = await Promise.all([
      f.owner.api.customerGroup.getMaster.query({ groupId: f.a.group.id }),
      f.owner.api.customer.listByName.query({ name: f.a.group.name }),
      f.owner.api.customer.getBySlug.query({ slug: f.a.visit.slug }),
      f.owner.api.customer.list.query(),
      f.owner.api.stakeholder.listByCustomer.query({ customerId: f.a.visit.id }),
    ]);
    for (const result of [master, byName, bySlug, visits.filter(row => row.id === f.a.visit.id), people]) expectAnonymous(result);
    // These speaker values supply both the displayed name and the avatar initial.
    expect(master!.visits[0].data).toMatchObject({ id: "陈**-访谈", stakeholders: [
      { speaker: "陈**", fullName: "陈**", nickname: "陈**", aliases: ["陈**", "陈**"], role: "陈**负责复核" },
      { speaker: "赵**" },
    ] });
    expect(people.map(person => person.speaker)).toEqual(["陈**", "赵**"]);
    expect(bySlug).toMatchObject({ id: f.a.visit.id, slug: f.a.visit.slug });
    for (const viewer of [f.reader, f.admin]) {
      const result = await viewer.api.customerGroup.getMaster.query({ groupId: f.a.group.id });
      expectAnonymous(result);
      expect(result!.visits[0].data).toEqual(master!.visits[0].data);
    }
    expect(storedContacts()).toEqual(before);
  });

  it("keeps identical people in differently configured customers separate in shared lists and search, and rereads toggles", async () => {
    const f = await fixture();
    await setAnonymous(f.owner, f.a.group.id, true);
    await setAnonymous(f.owner, f.b.group.id, false);
    const before = storedContacts();
    const anonymousPolicy = await f.reader.api.customerGroup.getContactPrivacy.query({ groupId: f.a.group.id });
    const anonymousMaster = await f.reader.api.customerGroup.getMaster.query({ groupId: f.a.group.id });
    expect(anonymousPolicy.anonymous).toBe(true);
    expect(anonymousMaster!.contactPrivacy).toEqual({ anonymous: anonymousPolicy.anonymous, version: anonymousPolicy.version });
    expectAnonymous(anonymousMaster);
    const people = await f.admin.api.stakeholder.list.query();
    expectAnonymous(people.filter(person => person.customerId === f.a.visit.id));
    expect(people.filter(person => person.customerId === f.b.visit.id).map(person => person.speaker))
      .toEqual([fullName, legacySpeaker]);
    const search = await f.admin.api.aggregate.globalSearch.query({ query: "复核" });
    const anonymousResults = search.results.filter(result => result.customerName === f.a.group.name);
    const namedResults = search.results.filter(result => result.customerName === f.b.group.name);
    expect(anonymousResults.length).toBeGreaterThan(0);
    expect(namedResults.length).toBeGreaterThan(0);
    expectAnonymous(anonymousResults);
    expect(JSON.stringify(namedResults)).toContain(fullName);
    expect(JSON.stringify(namedResults)).toContain("子宁");
    await setAnonymous(f.owner, f.a.group.id, false);
    const disclosedPolicy = await f.reader.api.customerGroup.getContactPrivacy.query({ groupId: f.a.group.id });
    const disclosedMaster = await f.reader.api.customerGroup.getMaster.query({ groupId: f.a.group.id });
    expect(disclosedPolicy.anonymous).toBe(false);
    expect(disclosedMaster!.contactPrivacy).toEqual({ anonymous: disclosedPolicy.anonymous, version: disclosedPolicy.version });
    expect(disclosedMaster!.visits[0].data).toEqual(f.a.visit.data);
    const disclosed = await f.reader.api.customer.getBySlug.query({ slug: f.a.visit.slug });
    expect(disclosed!.data).toEqual(f.a.visit.data);
    expect(disclosed!.summary).toBe(quote);
    await setAnonymous(f.owner, f.a.group.id, true);
    expectAnonymous(await f.reader.api.customer.getBySlug.query({ slug: f.a.visit.slug }));
    expect(storedContacts()).toEqual(before);
  });

  it("retains existing master authorization when anonymity is enabled or disabled", async () => {
    const f = await fixture();
    for (const anonymous of [true, false]) {
      await setAnonymous(f.owner, f.a.group.id, anonymous);
      await expect(f.outsider.api.customerGroup.getMaster.query({ groupId: f.a.group.id }))
        .rejects.toMatchObject({ data: { code: "FORBIDDEN" } });
      await expect(f.outsider.api.customer.getBySlug.query({ slug: f.a.visit.slug }))
        .rejects.toMatchObject({ data: { code: "FORBIDDEN" } });
      expect(await f.outsider.api.customer.list.query()).toEqual([]);
    }
    sqlite.prepare("UPDATE access_requests SET status='cancelled'").run();
    await expect(f.reader.api.customerGroup.getMaster.query({ groupId: f.a.group.id }))
      .rejects.toMatchObject({ data: { code: "FORBIDDEN" } });
  });

  it("rejects projected names being saved over original data and allows explicit full-name edits after disclosure", async () => {
    const f = await fixture();
    await setAnonymous(f.owner, f.a.group.id, true);
    const before = storedContacts();
    const projected = await f.owner.api.customer.getBySlug.query({ slug: f.a.visit.slug });
    const [person] = await f.owner.api.stakeholder.listByCustomer.query({ customerId: f.a.visit.id });
    await expect(f.owner.api.customer.update.mutate({ slug: f.a.visit.slug, data: projected!.data }))
      .rejects.toMatchObject({ data: { code: "BAD_REQUEST" } });
    await expect(f.owner.api.stakeholder.update.mutate({ id: person.id, speaker: person.speaker ?? undefined,
      role: person.role, concerns: person.concerns, evidenceQuote: person.evidenceQuote ?? undefined }))
      .rejects.toMatchObject({ data: { code: "BAD_REQUEST" } });
    expect(storedContacts()).toEqual(before);

    await setAnonymous(f.owner, f.a.group.id, false);
    // These payloads were read before the switch changed, as in a second tab
    // submitting its older edit form after the owner disabled anonymity.
    await expect(f.owner.api.customer.update.mutate({ slug: f.a.visit.slug, data: projected!.data }))
      .rejects.toMatchObject({ data: { code: "BAD_REQUEST" } });
    await expect(f.owner.api.stakeholder.update.mutate({ id: person.id, speaker: person.speaker ?? undefined,
      role: person.role, concerns: person.concerns, evidenceQuote: person.evidenceQuote ?? undefined }))
      .rejects.toMatchObject({ data: { code: "BAD_REQUEST" } });
    expect(storedContacts()).toEqual(before);
    const editable = await f.owner.api.customer.getBySlug.query({ slug: f.a.visit.slug });
    expect(editable!.data).toEqual(f.a.visit.data);
    const contacts = editable!.data.stakeholders as Array<Record<string, unknown>>;
    const editedName = "陈清和";
    await f.owner.api.customer.update.mutate({ slug: f.a.visit.slug, data: {
      ...editable!.data, stakeholders: contacts.map((contact, index) => index === 0
        ? { ...contact, speaker: editedName, fullName: editedName, role: "复核负责人" } : contact),
    } });
    await f.owner.api.stakeholder.update.mutate({ id: person.id, speaker: editedName, role: "复核负责人" });
    const saved = db.select().from(schema.customers).where(eq(schema.customers.id, f.a.visit.id)).get();
    expect(saved!.data).toMatchObject({ stakeholders: [{ speaker: editedName, fullName: editedName }, { speaker: legacySpeaker }] });
    expect(db.select().from(schema.stakeholders).where(eq(schema.stakeholders.id, person.id)).get()?.speaker).toBe(editedName);
    const reopened = await f.owner.api.customer.getBySlug.query({ slug: f.a.visit.slug });
    expect(reopened!.data).toEqual(saved!.data);
  });

  it("hides opaque mixed contact text and marks changed citations without mutating their original quotes or offsets", async () => {
    const f = await fixture();
    await setAnonymous(f.owner, f.a.group.id, true);
    const before = storedContacts();
    const material = "前言\n陈明远确认复核\n保持原始编号。";
    const citation = (text: string): VisitAnalysisCitation => ({
      materialVersion: 3, quote: text, start: material.indexOf(text), end: material.indexOf(text) + text.length,
    });
    const named = citation("陈明远确认复核");
    const unchanged = citation("保持原始编号。");
    const original = {
      items: [
        { fieldKey: "contact", value: "李**；王晓明（采购）" },
        { fieldKey: "contact", value: JSON.stringify({ fullName: "周清扬", nickname: "清扬", role: "采购对接" }) },
      ],
      citations: [named, unchanged],
    };
    const raw = JSON.stringify(original);
    const displayed = projectGroupContacts(f.a.group.id, original);
    expect(displayed.items[0].value).toBe("联系人姓名已匿名");
    expect(JSON.parse(displayed.items[1].value)).toEqual({ fullName: "周**", nickname: "周**", role: "采购对接" });
    expect(JSON.stringify(displayed)).not.toContain("王晓明");
    expect(JSON.stringify(displayed)).not.toContain("周清扬");
    expect(displayed.citations[0]).toEqual({ ...named, quote: "陈**确认复核", anonymized: true });
    expect(displayed.citations[1]).toEqual(unchanged);
    expect(displayed.citations[1].anonymized).toBeUndefined();
    expect(JSON.stringify(original)).toBe(raw);
    expect(original.citations[0].anonymized).toBeUndefined();
    expect(material.slice(named.start, named.end)).toBe(named.quote);
    expect(storedContacts()).toEqual(before);
  });

  it("protects a revision-only contact using its original value and preserves genuinely masked legacy names", async () => {
    const f = await fixture();
    await setAnonymous(f.owner, f.a.group.id, true);
    const before = storedContacts();
    // This identity exists only in the cumulative value supplied by its writer,
    // rather than the legacy visit data or stakeholders table.
    const original = [{ fieldKey: "contact", itemId: "revision-only",
      value: JSON.stringify({ fullName: "周清扬", nickname: "清扬", role: "采购对接" }) }];
    const originalJson = JSON.stringify(original);
    expect(JSON.stringify(before)).not.toContain("周清扬");
    const projected = projectGroupContacts(f.a.group.id, { items: original }).items;
    expect(JSON.parse(projected[0].value)).toMatchObject({ fullName: "周**" });
    expect(() => assertUnmaskedGroupWrite(f.a.group.id, projected, original))
      .toThrow("匿名展示内容不能覆盖原始联系人资料");
    await setAnonymous(f.owner, f.a.group.id, false);
    expect(() => assertUnmaskedGroupWrite(f.a.group.id, projected, original))
      .toThrow("匿名展示内容不能覆盖原始联系人资料");

    const legacy = [{ fieldKey: "contact", itemId: "legacy-masked",
      value: JSON.stringify({ name: "李**", role: "旧角色" }) }];
    const originalLegacy = JSON.stringify(legacy);
    expect(() => assertUnmaskedGroupWrite(f.a.group.id, structuredClone(legacy), legacy)).not.toThrow();
    const roleEdit = [{ ...legacy[0], value: JSON.stringify({ name: "李**", role: "新角色" }) }];
    expect(() => assertUnmaskedGroupWrite(f.a.group.id, roleEdit, legacy)).not.toThrow();
    expect(JSON.stringify(original)).toBe(originalJson);
    expect(JSON.stringify(legacy)).toBe(originalLegacy);
    expect(storedContacts()).toEqual(before);
  });

  it("preserves a legacy visit's null group identity and applies the shared default to knowledge sources", async () => {
    const f = await fixture();
    const legacy = db.insert(schema.customers).values({ name: "未归组旧客户", slug: "legacy-no-group-409",
      customerGroupId: null, userId: f.owner.user.id, source: "upload", summary: quote, data: f.a.visit.data }).returning().get();
    db.insert(schema.painPoints).values({ customerId: legacy.id,
      pain: "旧材料复核痛点，陈明远要求子宁跟进。", impact: quote, evidenceQuote: quote }).run();
    rebuildKnowledgeIndex();
    const query = `${legacy.name}的痛点`;
    const sources = searchKnowledge(query, { customerIds: [legacy.id], sourceTypes: ["pain_point"] });
    expect(sources.length).toBeGreaterThan(0);
    expect(sources.every(source => source.customerId === legacy.id && source.customerGroupId === null)).toBe(true);
    const result = await f.admin.api.knowledgeBase.ask.mutate({ query });
    expect(result.sources.length).toBeGreaterThan(0);
    expect(result.sources.every(source => source.customerId === legacy.id && source.customerGroupId === null)).toBe(true);
    if (DEFAULT_CONTACT_ANONYMOUS) {
      expectAnonymous(sources);
      expectAnonymous(result);
      expectAnonymous(llm.chatText.mock.calls[0][0]);
    } else {
      expect(JSON.stringify(sources)).toContain(fullName);
      expect(JSON.stringify(result.sources)).toContain(fullName);
      expect(result.answer).toContain("子宁");
    }
    expect(db.select().from(schema.customers).where(eq(schema.customers.id, legacy.id)).get())
      .toMatchObject({ customerGroupId: null, data: legacy.data, summary: quote });
  });

  it("projects knowledge sources, model context and model output using the current switch without overwriting indexed facts", async () => {
    const f = await fixture();
    await setAnonymous(f.owner, f.a.group.id, true);
    rebuildKnowledgeIndex();
    const indexBefore = sqlite.prepare("SELECT source_key,content FROM knowledge_chunks ORDER BY source_key").all();
    const query = { query: `${f.a.group.name}的痛点` };
    const hidden = await f.admin.api.knowledgeBase.ask.mutate(query);
    expect(hidden.sources.length).toBeGreaterThan(0);
    expect(hidden.sources.every(source => source.customerId === f.a.visit.id)).toBe(true);
    expectAnonymous(hidden);
    expect(llm.chatText).toHaveBeenCalledTimes(1);
    expectAnonymous(llm.chatText.mock.calls[0][0]);
    await setAnonymous(f.owner, f.a.group.id, false);
    const shown = await f.admin.api.knowledgeBase.ask.mutate(query);
    expect(JSON.stringify(shown.sources)).toContain(fullName);
    expect(shown.answer).toContain("子宁");
    // The switch is changed after the model request began; the late response must
    // follow the newly enabled setting rather than its earlier full-name snapshot.
    llm.chatText.mockImplementationOnce(async () => {
      await setAnonymous(f.owner, f.a.group.id, true);
      return `${fullName}与子宁已经复核。[S1]`;
    });
    expectAnonymous(await f.admin.api.knowledgeBase.ask.mutate(query));
    expect(sqlite.prepare("SELECT source_key,content FROM knowledge_chunks ORDER BY source_key").all()).toEqual(indexBefore);
  });
});

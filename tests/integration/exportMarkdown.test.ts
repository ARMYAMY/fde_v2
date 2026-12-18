import {
  beforeAll,
  beforeEach,
  afterEach,
  afterAll,
  it,
  expect,
  vi,
} from "vitest";
import { readFileSync } from "node:fs";
import {
  generateSQLiteDrizzleJson,
  generateSQLiteMigration,
} from "drizzle-kit/api";
import { createTRPCProxyClient, httpBatchLink } from "@trpc/client";
import superjson from "superjson";
import { eq } from "drizzle-orm";
import * as schema from "@db/schema";
import * as imageSchema from "../../db/project-risk-images-schema";
import {
  exportModules,
  type ProjectExportExecution,
} from "../../contracts/projectExport";
import { seedExportHistory } from "../support/exportHistoryBatches";
import { REQUIREMENT_STAGES } from "../../contracts/requirementStage";

vi.mock("../../api/lib/env", async importOriginal => {
  const actual = await importOriginal<typeof import("../../api/lib/env")>();
  return {
    ...actual,
    env: {
      ...actual.env,
      featureProjectMemoryAi: true,
      projectMemoryAiAudience: "owners",
    },
  };
});

vi.mock("../../api/queries/connection", async importOriginal => {
  const actual =
    await importOriginal<typeof import("../../api/queries/connection")>();
  const { default: Database } = await import("better-sqlite3");
  const { drizzle } = await import("drizzle-orm/better-sqlite3");
  const { join } = await import("node:path");
  const tables = await import("@db/schema");
  const relations = await import("@db/relations");
  const sqlite = new Database(
    join(process.env.FDE_TEST_ROOT!, "export-markdown.sqlite")
  );
  actual.configureSqliteClient(sqlite);
  const db = drizzle(sqlite, { schema: { ...tables, ...relations } });
  return { ...actual, getDb: () => db, getSqliteClient: () => sqlite };
});

import { createApp } from "../../api/app";
import type { AppRouter } from "../../api/router";
import { getDb, getSqliteClient } from "../../api/queries/connection";
import { issueAccessToken } from "../../api/services/authToken";
import { requireExportInventory } from "../../api/application/project/exportInventory";
import {
  buildProjectSections,
  renderProjectMarkdown,
} from "../../api/application/project/exportMarkdown";
import * as download from "../../api/application/project/downloadMarkdown";

const db = getDb(),
  sqlite = getSqliteClient(),
  app = createApp();
beforeAll(async () => {
  if (
    sqlite.prepare("SELECT name FROM sqlite_master WHERE type='table'").all()
      .length
  )
    throw Error("Expected isolated empty SQLite file");
  const empty = await generateSQLiteDrizzleJson({});
  const current = await generateSQLiteDrizzleJson({
    ...schema,
    ...imageSchema,
  });
  for (const sql of await generateSQLiteMigration(empty, current))
    sqlite.exec(sql);
  sqlite.exec(readFileSync("db/bootstrap/library-repositories.sql", "utf8"));
}, 30_000);
beforeEach(() => {
  sqlite.exec("SAVEPOINT md_export");
});
afterEach(() => {
  vi.restoreAllMocks();
  sqlite.exec("ROLLBACK TO md_export; RELEASE md_export");
});
afterAll(() => sqlite.close());

async function fixture() {
  const [owner, member, outsider] = ["负责人甲", "成员乙", "项目外丙"].map(
    username =>
      db
        .insert(schema.users)
        .values({
          username,
          passwordHash: "synthetic-unused",
          role: "user",
          status: "approved",
        })
        .returning()
        .get()
  );
  const customer = db
    .insert(schema.customerGroups)
    .values({ name: "合成客户", normalizedName: "合成客户" })
    .returning()
    .get();
  const stage = db
    .insert(schema.stages)
    .values({ name: "需求分析", stageType: "project" })
    .returning()
    .get();
  const base = {
    accessLevel: "restricted",
    customerGroupId: customer.id,
    ownerUserId: owner.id,
  };
  const project = db
    .insert(schema.projects)
    .values({
      ...base,
      code: "MD-304",
      name: "中文/样例",
      stageId: stage.id,
      background: "项目背景正文",
      objective: "目标正文",
      scope: "范围正文",
      acceptance: "完成标准正文",
    })
    .returning()
    .get();
  const projectId = project.id;
  for (const user of [owner, member])
    db.insert(schema.projectMembers)
      .values({
        projectId,
        userId: user.id,
        role: user === owner ? "owner" : "developer",
        createdBy: owner.id,
      })
      .run();
  const other = db
    .insert(schema.projects)
    .values({ ...base, code: "OTHER", name: "其他项目" })
    .returning()
    .get();
  db.insert(schema.projectRisks)
    .values({
      projectId: other.id,
      code: "R",
      description: "外部风险",
      createdBy: owner.id,
    })
    .run();
  const tokens = await Promise.all(
    [owner, member, outsider].map(user => issueAccessToken(user.id, 0))
  );
  const auth = (index: number) => ({
    Authorization: "Bearer " + tokens[index],
  });
  const execution = async (
    index = 0,
    history = false
  ): Promise<ProjectExportExecution> => {
    const api = createTRPCProxyClient<AppRouter>({
      links: [
        httpBatchLink({
          url: "http://fixture.invalid/api/trpc",
          transformer: superjson,
          headers: auth(index),
          fetch: async (url, init) => app.fetch(new Request(String(url), init)),
        }),
      ],
    });
    const { snapshot } = await api.projectExport.inventory.query({
      projectId,
      history,
    });
    return {
      projectId,
      snapshot,
      format: "md",
      selected: exportModules.map(([key]) => key).reverse(),
      history,
      images: false,
    };
  };
  const send = (input: ProjectExportExecution, index = 0) =>
    app.request("/api/project-export/markdown", {
      method: "POST",
      headers: { ...auth(index), "Content-Type": "application/json" },
      body: JSON.stringify(input),
    });
  return { owner, member, projectId, other, execution, send };
}

function records(projectId: number, createdBy: number, userId: number) {
  const shared = { projectId, createdBy };
  const req = db
    .insert(schema.requirements)
    .values({ ...shared, code: "REQ-1", title: "接口说明", stage: "程序开发" })
    .returning()
    .get();
  const task = db
    .insert(schema.projectPlanItems)
    .values({
      ...shared,
      code: "T1",
      itemType: "task",
      title: "生成报告",
      ownerUserId: createdBy,
      status: "blocked",
      blockerNote: "等待验收",
      notes: "第一行\r\n## 注入 <script> ![x](url)",
      plannedStartDate: "2026-01-02",
      plannedEndDate: "2026-01-04",
    })
    .returning()
    .get();
  db.insert(schema.projectTaskRequirementLinks)
    .values({ ...shared, taskId: task.id, requirementId: req.id })
    .run();
  db.insert(schema.projectTaskCollaborators)
    .values({ ...shared, taskId: task.id, userId })
    .run();
  db.insert(schema.projectPlanItems)
    .values({ ...shared, itemType: "task", code: "T2", title: "独立任务" })
    .run();
  const risk = db
    .insert(schema.projectRisks)
    .values({
      ...shared,
      code: "R1",
      description: "响应延迟",
      likelihood: "high",
      ownerUserId: createdBy,
      mitigation: "增加缓存",
    })
    .returning()
    .get();
  db.insert(schema.projectRiskCollaborators)
    .values({ ...shared, riskId: risk.id, userId })
    .run();
  db.insert(imageSchema.projectRiskImages)
    .values({
      projectId,
      riskId: risk.id,
      key: "pic",
      name: "风险说明.png",
      uploadedBy: createdBy,
      mimeType: "image/png",
      size: 12,
      sha256: "0".repeat(64),
      storageKey: "内部图片路径",
      state: "active",
      leaseUntil: 0,
      createdAt: 1,
    })
    .run();
  db.insert(schema.projectArchitectureCollections)
    .values({ projectId, version: 1 })
    .run();
  db.insert(schema.projectArchitectureRevisions)
    .values({
      ...shared,
      version: 1,
      operationId: "synthetic",
      requestHash: "hash",
      snapshot: { system: ["sys"], business: ["flow"] },
      createdAt: new Date(),
    })
    .run();
  for (const [key, name] of [
    ["sys", "架构示例.png"],
    ["flow", "流程示例.png"],
  ]) {
    db.insert(schema.projectArchitectureFiles)
      .values({
        projectId,
        key,
        name,
        draftId: "design",
        mimeType: "image/png",
        size: 42,
        sha256: "0".repeat(64),
        uploadedBy: createdBy,
        state: "published",
        storageKey: "内部图片路径/" + key,
        createdAt: new Date(),
        expiresAt: new Date(),
      })
      .run();
  }
  db.insert(schema.projectKeyItems)
    .values({
      ...shared,
      updatedBy: createdBy,
      key: "key1",
      lastOperation: "create",
      text: "关键事项正文",
      initialText: "初始",
    })
    .run();
  db.insert(schema.projectTechStacks)
    .values({
      projectId,
      version: 1,
      rowsJson: JSON.stringify([
        {
          id: "1",
          item: "数据",
          selection: "SQLite",
          version: "3.46",
          purpose: "测试",
        },
      ]),
    })
    .run();
  const source = db
    .insert(schema.sourceDocuments)
    .values({
      ...shared,
      customerGroupId: 1,
      sourceType: "upload",
      occurredAt: new Date(),
      title: "资料甲",
      originalFileName: "old.txt",
      materialStage: "需求分析",
      contentText: "不导出解析正文",
      fileSize: 42,
      storageKey: "内部文件路径",
    })
    .returning()
    .get();
  sqlite
    .prepare(
      "INSERT INTO library_repositories VALUES (?, ?, NULL, ?, ?, ?, ?, ?, ?, ?, ?, ?, 1)"
    )
    .run(
      "link:md",
      projectId,
      "仓库名称",
      "https://example.invalid/repo",
      "main",
      "仓库说明",
      userId,
      createdBy,
      createdBy,
      "t",
      "t"
    );
  return { req, task, risk, source };
}

it("downloads six ordered UTF-8 sections for both editors with the same text as ZIP", async () => {
  const { projectId, owner, member, execution, send } = await fixture();
  records(projectId, owner.id, member.id);
  const input = await execution();
  const response = await send(input);
  expect(response.status).toBe(200);
  expect(response.headers.get("content-type")).toContain("text/markdown");
  expect(
    decodeURIComponent(response.headers.get("content-disposition")!)
  ).toContain("MD-304-中文_样例-项目资料.md");
  expect(response.headers.get("cache-control")).toContain("no-store");
  const body = await response.text();
  expect(body.match(/^## .+$/gm)).toEqual([
    "## 项目基本信息",
    ...exportModules.map(([, title]) => "## " + title),
  ]);
  for (const value of [
    "合成客户",
    "当前阶段：需求分析",
    "项目负责人：负责人甲",
    "项目背景正文",
    "目标正文",
    "范围正文",
    "完成标准正文",
    "关键事项正文",
    "架构示例.png",
    "流程示例.png",
    "数据 · SQLite · 3.46 · 测试",
    ...REQUIREMENT_STAGES,
    "REQ-1 接口说明",
    "生成报告 · 受阻",
    "主负责人：负责人甲 · 协作人员：成员乙",
    "等待验收",
    "2026-01-02 至 2026-01-04",
    "第一行<br>\\#\\# 注入 &lt;script&gt;",
    "未关联需求的任务",
    "独立任务",
    "响应延迟",
    "高风险",
    "增加缓存",
    "风险说明.png",
    "资料甲.txt · 需求分析",
    "上传人：负责人甲",
    "大小：42 B",
    "仓库名称 · https://example.invalid/repo",
    "分支：main",
    "维护人：成员乙",
    "仓库说明",
  ])
    expect(body).toContain(value);
  expect(body).not.toMatch(
    /内部图片路径|内部文件路径|外部风险|不导出解析正文|<script>|!\[x\]/
  );
  expect(await (await send(await execution(1), 1)).text()).toBe(body);
  const data = requireExportInventory(owner, input);
  expect(
    renderProjectMarkdown(
      buildProjectSections(data, { ...input, format: "zip" })
    )
  ).toEqual(body);
  const images = new Map([
    ["risk:" + data.risks[0].id + ":pic", "风险图片/图.png"],
  ]);
  expect(
    renderProjectMarkdown(
      buildProjectSections(
        data,
        { ...input, images: true, format: "zip" },
        { imagePaths: images }
      )
    )
  ).toContain("![风险说明.png](<风险图片/图.png>)");
});

it("selects only requested modules, preserves long content and rejects stale previews", async () => {
  const { projectId, execution, send } = await fixture();
  const first = await execution();
  const partial = await (
    await send({ ...first, selected: ["risks", "overview"] })
  ).text();
  expect(partial.match(/^## .+$/gm)).toEqual([
    "## 项目基本信息",
    "## 项目概览",
    "## 项目风险",
  ]);
  expect(partial).toContain("## 项目风险\n\n暂无记录");
  const background = "中文🧭".repeat(10000);
  db.update(schema.projects)
    .set({ background, version: 1 })
    .where(eq(schema.projects.id, projectId))
    .run();
  const stale = await send(first);
  expect(stale.status).toBe(409);
  expect(stale.headers.has("content-disposition")).toBe(false);
  expect(await (await send(await execution())).text()).toContain(background);
});

it("excludes deleted tasks, requirements, risks, images and recycled files and repositories after updates", async () => {
  const { projectId, owner, member, execution, send } = await fixture();
  const { req, task, risk, source } = records(projectId, owner.id, member.id);
  const first = await execution();
  db.update(schema.projectPlanItems)
    .set({ status: "done", notes: "新备注", blockerNote: null })
    .where(eq(schema.projectPlanItems.id, task.id))
    .run();
  db.update(schema.requirements)
    .set({ title: "新需求" })
    .where(eq(schema.requirements.id, req.id))
    .run();
  db.update(schema.projectRisks)
    .set({ description: "新风险" })
    .where(eq(schema.projectRisks.id, risk.id))
    .run();
  expect((await send(first)).status).toBe(409);
  const fresh = await (await send(await execution())).text();
  for (const value of ["新备注", "新需求", "新风险", "程序开发 · 100%"])
    expect(fresh).toContain(value);
  const deletedAt = new Date();
  db.update(schema.projectPlanItems)
    .set({ deletedAt })
    .where(eq(schema.projectPlanItems.id, task.id))
    .run();
  db.update(schema.requirements)
    .set({ deletedAt })
    .where(eq(schema.requirements.id, req.id))
    .run();
  db.update(schema.projectRisks)
    .set({ deletedAt })
    .where(eq(schema.projectRisks.id, risk.id))
    .run();
  db.update(schema.sourceDocuments)
    .set({ archivedAt: deletedAt })
    .where(eq(schema.sourceDocuments.id, source.id))
    .run();
  db.insert(schema.projectEvents)
    .values({
      projectId,
      title: "回收",
      eventType: "library",
      actionType: "library.recycled",
      batchKey: "library-recycle:repository:link:md",
      occurredAt: deletedAt,
      uniqueKey: "md-test",
    })
    .run();
  const body = await (await send(await execution())).text();
  expect(body).toContain("独立任务");
  expect(body).not.toMatch(
    /生成报告|新需求|新风险|风险说明.png|资料甲|仓库名称/
  );
});

it("denies foreign projects and malformed requests and rechecks membership after rendering", async () => {
  const { other, member, execution, send } = await fixture();
  const input = await execution(1);
  for (const response of [
    await send(input, 2),
    await send({ ...input, projectId: other.id }, 1),
    await send({ ...input, selected: [] }, 1),
    await send({ ...input, format: "zip" }, 1),
  ]) {
    expect([400, 403, 404]).toContain(response.status);
    expect(response.headers.has("content-disposition")).toBe(false);
  }
  const prepare = download.prepareMarkdown;
  vi.spyOn(download, "prepareMarkdown").mockImplementationOnce(
    (actor, selection) => {
      const result = prepare(actor, selection);
      db.update(schema.projectMembers)
        .set({ leftAt: new Date() })
        .where(eq(schema.projectMembers.userId, member.id))
        .run();
      return result;
    }
  );
  const denied = await send(input, 1);
  expect([403, 404]).toContain(denied.status);
  expect(denied.headers.has("content-disposition")).toBe(false);
});

it("exports the same two reviewed batches alone or with overview for each member, and omits them when deselected", async () => {
  const { owner, member, projectId, execution, send } = await fixture();
  const { recent, earlier, accepted, rejected } = seedExportHistory(
    db,
    projectId,
    owner.id,
    member.id
  );
  const forAccount = async (index: number) => {
    const withHistory = await execution(index, true);
    const withoutHistory = await execution(index, false);
    const read = async (input: ProjectExportExecution) => {
      const response = await send(input, index);
      expect(response.status).toBe(200);
      expect(response.headers.get("content-type")).toContain("text/markdown");
      return response.text();
    };
    const only = await read({ ...withHistory, selected: [] });
    const joint = await read({ ...withHistory, selected: ["overview"] });
    const off = await read({ ...withoutHistory, selected: ["overview"] });
    expect(only.match(/^## .+$/gm)).toEqual([
      "## 项目基本信息",
      "## AI整理历史",
    ]);
    expect(only).not.toContain("项目背景正文");
    expect(only.match(/^### 整理批次 #\d+$/gm)).toEqual([
      "### 整理批次 #" + recent.id,
      "### 整理批次 #" + earlier.id,
    ]);
    expect(
      [...only.matchAll(/^#### 建议 #(\d+)/gm)].map(m => Number(m[1]))
    ).toEqual([accepted, rejected]);
    const [, latest, previous] = only.split("### 整理批次");
    expect(latest).toContain("交付确认新版");
    expect(latest).toContain("确认状态：已采用");
    expect(previous).toContain("保留旧版建议");
    expect(previous).toContain("确认状态：未采用");
    expect(previous).toContain("前期会议（来源已归档）");
    expect(only).toContain("整理发起人：成员乙");
    expect(only).toContain("确认人员：负责人甲");
    expect(only).not.toMatch(
      /内部引文|仅供夹具核对的来源原文|待审核不可导出|fixture-no-model/
    );
    expect(off).toContain("项目背景正文");
    expect(off).not.toMatch(
      /AI整理历史|整理批次|交付确认新版|保留旧版建议|前期会议|本期会议/
    );
    const history = only.slice(only.indexOf("## AI整理历史"));
    expect(joint).toBe(off + "\n" + history);
    return { only, joint, off };
  };
  expect(await forAccount(1)).toEqual(await forAccount(0));
});

it("invalidates a selected history snapshot on a later review without changing an overview-only download", async () => {
  const { owner, member, projectId, other, execution, send } = await fixture();
  const { accepted } = seedExportHistory(db, projectId, owner.id, member.id);
  const previous = await execution(1, true);
  const plain = await execution(1, false);
  const input = { ...previous, selected: [] };
  const initial = await send(input, 1);
  expect(initial.status).toBe(200);
  const body = await initial.text();
  // Another project's review cannot invalidate the preview or add even one chapter.
  seedExportHistory(db, other.id, owner.id, member.id);
  expect(await (await send(input, 1)).text()).toBe(body);
  const swapped = await send(input, 0);
  expect(swapped.status).toBe(409);
  expect(swapped.headers.has("content-disposition")).toBe(false);
  db.update(schema.projectAiCandidates)
    .set({ reviewReason: "补充确认说明", version: 1 })
    .where(eq(schema.projectAiCandidates.id, accepted))
    .run();
  const stale = await send(input, 1);
  expect(stale.status).toBe(409);
  expect(stale.headers.has("content-disposition")).toBe(false);
  const updated = await send(
    { ...(await execution(1, true)), selected: [] },
    1
  );
  expect(updated.status).toBe(200);
  expect(await updated.text()).toContain("补充确认说明");
  const unchanged = await send({ ...plain, selected: ["overview"] }, 1);
  expect(unchanged.status).toBe(200);
  expect(await unchanged.text()).not.toMatch(/补充确认说明|整理批次/);
});

it("runs the #306 reader only for selected history and rejects a missing chapter", async () => {
  const { owner, execution, send } = await fixture();
  const input = { ...(await execution(0, true)), selected: [] };
  const response = await send(input);
  expect(response.status).toBe(200);
  const text = await response.text();
  expect(text.match(/^## .+$/gm)).toEqual(["## 项目基本信息", "## AI整理历史"]);
  expect(text).toContain("## AI整理历史\n\n暂无记录");
  expect(() =>
    buildProjectSections(requireExportInventory(owner, input), input)
  ).toThrow("未能读取整理历史");
  sqlite.exec(
    "ALTER TABLE project_ai_candidates RENAME TO unavailable_candidates"
  );
  expect((await send(input)).status).toBe(500);
  expect((await send(await execution())).status).toBe(200);
});

it("propagates database read errors without partial attachments or SQL details", async () => {
  const { execution, send } = await fixture();
  const input = await execution();
  sqlite.exec("ALTER TABLE project_risks RENAME TO unavailable_risks");
  const failed = await send(input);
  expect(failed.status).toBe(500);
  expect(failed.headers.has("content-disposition")).toBe(false);
  expect(await failed.text()).not.toMatch(/SELECT|project_risks|背景正文/);
});

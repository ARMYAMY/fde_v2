import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import Database from "better-sqlite3";
import { eq } from "drizzle-orm";
import { drizzle } from "drizzle-orm/better-sqlite3";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import * as relations from "@db/relations";
import * as schema from "@db/schema";
import {
  bindProjectSourceIn, consumeProjectReservationIn, hasProjectSourceIn, reserveProjectId,
} from "@db/repositories/knowledge-pack/projectMaterials";
import type { AppDatabase, AppTransaction } from "../../api/queries/connection";

const key = {
  actorId: 1, reviewId: "review-382-A", requestId: "request-382-A", requestHash: "a".repeat(64),
};
const second = {
  ...key, reviewId: "review-382-B", requestId: "request-382-B", requestHash: "b".repeat(64),
};
const digest = "d".repeat(64);
const allow = () => true;
const deny = () => false;
const clients: Database.Database[] = [];
let db: AppDatabase, peer: AppDatabase, sqlite: Database.Database;

function connect(filename: string) {
  const client = new Database(filename);
  clients.push(client);
  client.pragma("foreign_keys = ON");
  client.pragma("journal_mode = WAL");
  client.pragma("busy_timeout = 25");
  return drizzle(client, { schema: { ...schema, ...relations } });
}

beforeEach(() => {
  const filename = join(process.env.FDE_TEST_ROOT!, randomUUID() + ".sqlite");
  db = connect(filename);
  sqlite = clients[0];
  for (const file of ["baseline.sql", "library-upload-stage.sql", "knowledge-project-attachments.sql"])
    sqlite.exec(readFileSync(join("db/bootstrap", file), "utf8"));
  sqlite.exec(`
    INSERT INTO users(id,username,password_hash,status,role) VALUES
      (1,'owner','synthetic','approved','user'),(2,'other','synthetic','approved','user'),
      (3,'admin','synthetic','approved','admin');
    INSERT INTO customer_groups(id,name,normalized_name) VALUES (1,'A','a'),(2,'B','b');
  `);
  peer = connect(filename);
});

afterEach(() => {
  for (const client of clients.splice(0)) client.close();
});

function project(tx: AppTransaction, id?: number, ownerUserId = 1, customerGroupId = 1, accessLevel = "restricted") {
  return tx.insert(schema.projects).values({
    id, code: randomUUID(), name: "合成项目", ownerUserId, customerGroupId, accessLevel,
  }).returning({ id: schema.projects.id }).get().id;
}

function consume(tx: AppTransaction, projectId: number, request = key) {
  return consumeProjectReservationIn(tx, request, { projectId, customerGroupId: 1 }, id => project(tx, id));
}

function original(tx: AppTransaction, projectId: number, fileSha256 = digest) {
  return tx.insert(schema.sourceDocuments).values({
    projectId, customerGroupId: 1, title: "合成原件", sourceType: "file", occurredAt: new Date(),
    createdBy: 1, fileSha256, fileSize: 10, storageKey: projectId + "/" + randomUUID() + ".pdf",
  }).returning({ id: schema.sourceDocuments.id }).get().id;
}

function source(projectId: number, sourceDocumentId: number) {
  return { projectId, sourceId: "source-382", version: 1, digest, sourceDocumentId, actorId: 1 };
}

it("reserves on an empty DB, lets ordinary inserts skip reserved IDs and consumes in reverse order", () => {
  const a = reserveProjectId(db, key, allow);
  expect(reserveProjectId(peer, key, allow)).toBe(a);
  const b = reserveProjectId(peer, second, allow);
  expect(a).not.toBe(b);
  expect(db.select().from(schema.projects).all()).toHaveLength(0);
  expect(db.transaction(tx => project(tx))).toBeGreaterThan(Math.max(a, b));
  expect(peer.transaction(tx => consume(tx, b, second))).toBe(b);
  expect(db.transaction(tx => consume(tx, a))).toBe(a);
  expect(() => reserveProjectId(peer, key, allow)).toThrow();
  expect(() => peer.transaction(tx => consume(tx, a))).toThrow();
  expect(db.select().from(schema.projects).all()).toHaveLength(3);
});

it("serializes allocation against a competing writer and preserves the high-water mark", () => {
  db.transaction(tx => {
    project(tx, 87);
    expect(() => reserveProjectId(peer, key, allow)).toThrow();
  }, { behavior: "immediate" });
  sqlite.prepare("DELETE FROM projects WHERE id = ?").run(87);
  const id = reserveProjectId(peer, key, allow);
  expect(id).toBeGreaterThan(87);
  expect(db.transaction(tx => project(tx))).toBeGreaterThan(id);
  expect(() => db.transaction(() => reserveProjectId(db, second, allow))).toThrow();
});

it("refuses inconsistent sequence state instead of guessing a project ID", () => {
  db.transaction(tx => project(tx, 9));
  const id = reserveProjectId(peer, key, allow);
  // SQLite's internal sequence column has no affinity. Bind the numeric cases as integers.
  const set = sqlite.prepare("UPDATE sqlite_sequence SET seq=CAST(? AS INTEGER) WHERE name='projects'");
  for (const seq of [8, 9, Number.MAX_SAFE_INTEGER]) {
    set.run(seq);
    expect(() => reserveProjectId(db, second, allow)).toThrow();
  }
  sqlite.exec("UPDATE sqlite_sequence SET seq='bad' WHERE name='projects'");
  expect(() => reserveProjectId(db, second, allow)).toThrow();
  expect(sqlite.prepare("SELECT project_id FROM knowledge_project_reservations").all()).toEqual([{ project_id: id }]);
  set.run(id);
  sqlite.exec("INSERT INTO sqlite_sequence(name,seq) SELECT name,seq FROM sqlite_sequence WHERE name='projects'");
  expect(() => reserveProjectId(peer, second, allow)).toThrow();
  sqlite.exec("DELETE FROM sqlite_sequence WHERE rowid=(SELECT MAX(rowid) FROM sqlite_sequence WHERE name='projects')");
  expect(reserveProjectId(db, second, allow)).toBeGreaterThan(id);
});

it.each([
  ["rewound", "UPDATE sqlite_sequence SET seq=9 WHERE name='projects'"],
  ["missing", "DELETE FROM sqlite_sequence WHERE name='projects'"],
  ["duplicate", "INSERT INTO sqlite_sequence(name,seq) VALUES ('projects',10)"],
  ["numeric text", "UPDATE sqlite_sequence SET seq='10' WHERE name='projects'"],
  ["real", "UPDATE sqlite_sequence SET seq=10.0 WHERE name='projects'"],
  ["null", "UPDATE sqlite_sequence SET seq=NULL WHERE name='projects'"],
  ["unsafe", "UPDATE sqlite_sequence SET seq=9007199254740992 WHERE name='projects'"],
])("blocks reuse and consumption with a %s sequence until restored", (_, damage) => {
  db.transaction(tx => project(tx, 9));
  const id = reserveProjectId(db, key, allow);
  expect(id).toBe(10);
  const sequence = sqlite.prepare("SELECT seq, typeof(seq) AS kind FROM sqlite_sequence WHERE name='projects'");
  sqlite.exec(damage);
  const before = sequence.all();
  const insert = vi.fn((value: number) => value);
  const conflict = expect.objectContaining({ code: "CONFLICT" });
  expect(() => reserveProjectId(peer, key, allow)).toThrow(conflict);
  expect(() => peer.transaction(tx => consumeProjectReservationIn(
    tx, key, { projectId: id, customerGroupId: 1 }, insert
  ))).toThrow(conflict);
  expect(insert).not.toHaveBeenCalled();
  expect(sequence.all()).toEqual(before);

  sqlite.exec("DELETE FROM sqlite_sequence WHERE name='projects'; INSERT INTO sqlite_sequence(name,seq) VALUES ('projects',10)");
  expect(reserveProjectId(peer, key, allow)).toBe(id);
  expect(sequence.all()).toEqual([{ seq: id, kind: "integer" }]);
  expect(sqlite.prepare("SELECT project_id,consumed_at FROM knowledge_project_reservations").all())
    .toEqual([{ project_id: id, consumed_at: null }]);
  expect(db.transaction(tx => project(tx))).toBe(id + 1);
  expect(peer.transaction(tx => consume(tx, id))).toBe(id);
});

it("checks all reserved IDs, but needs no spare ID to resume at the safe integer limit", () => {
  const first = reserveProjectId(db, key, allow);
  sqlite.exec("UPDATE sqlite_sequence SET seq=9007199254740990 WHERE name='projects'");
  const last = reserveProjectId(db, second, allow);
  expect(last).toBe(Number.MAX_SAFE_INTEGER);
  sqlite.exec("UPDATE sqlite_sequence SET seq=1 WHERE name='projects'");
  expect(() => reserveProjectId(peer, key, allow)).toThrow(expect.objectContaining({ code: "CONFLICT" }));
  sqlite.exec("UPDATE sqlite_sequence SET seq=9007199254740991 WHERE name='projects'");
  expect(reserveProjectId(peer, key, allow)).toBe(first);
  expect(reserveProjectId(peer, second, allow)).toBe(last);
  expect(peer.transaction(tx => consume(tx, last, second))).toBe(last);
});

it("checks request identity and current access before returning or consuming a reservation", () => {
  expect(() => reserveProjectId(db, key, deny)).toThrow();
  expect(sqlite.prepare("SELECT 1 FROM knowledge_project_reservations").get()).toBeUndefined();
  const id = reserveProjectId(db, key, allow);
  expect(() => reserveProjectId(peer, { ...key, requestHash: second.requestHash }, allow)).toThrow();
  expect(() => reserveProjectId(peer, { ...key, reviewId: second.reviewId }, allow)).toThrow();
  expect(() => reserveProjectId(peer, key, deny)).toThrow();
  const insert = vi.fn((value: number) => value);
  const target = { projectId: id, customerGroupId: 1 };
  for (const changed of [{ actorId: 2 }, { reviewId: second.reviewId }, { requestHash: second.requestHash }])
    expect(() => db.transaction(tx => consumeProjectReservationIn(tx, { ...key, ...changed }, target, insert))).toThrow();
  sqlite.exec("UPDATE users SET must_change_password=1 WHERE id=1");
  expect(() => reserveProjectId(peer, key, allow)).toThrow();
  expect(() => db.transaction(tx => consumeProjectReservationIn(tx, key, target, insert))).toThrow();
  expect(insert).not.toHaveBeenCalled();
});

it("refuses an insert returning the wrong ID, customer, owner or access level", () => {
  const id = reserveProjectId(db, key, allow);
  for (const insert of [
    (tx: AppTransaction) => project(tx, id) + 1,
    (tx: AppTransaction) => project(tx, id, 1, 2),
    (tx: AppTransaction) => project(tx, id, 2),
    (tx: AppTransaction) => project(tx, id, 1, 1, "internal"),
  ]) {
    expect(() => db.transaction(tx => consumeProjectReservationIn(
      tx, key, { projectId: id, customerGroupId: 1 }, () => insert(tx)
    ))).toThrow();
    expect(peer.select().from(schema.projects).all()).toHaveLength(0);
  }
  expect(db.transaction(tx => consume(tx, id))).toBe(id);
});

it("rolls back all writes after a late failure and creates just one project per review", () => {
  const id = reserveProjectId(db, key, allow);
  const alternate = { ...second, reviewId: key.reviewId };
  const otherId = reserveProjectId(peer, alternate, allow);
  const failure = new Error("synthetic receipt failure");
  expect(() => db.transaction(tx => {
    consume(tx, id);
    const docId = original(tx, id);
    expect(bindProjectSourceIn(tx, source(id, docId), allow)).toBe(docId);
    throw failure;
  })).toThrow(failure);
  expect(peer.select().from(schema.projects).all()).toHaveLength(0);
  expect(peer.select().from(schema.sourceDocuments).all()).toHaveLength(0);
  expect(sqlite.prepare("SELECT 1 FROM knowledge_project_sources").get()).toBeUndefined();
  expect(reserveProjectId(peer, key, allow)).toBe(id);
  expect(peer.transaction(tx => consume(tx, id))).toBe(id);
  expect(() => reserveProjectId(db, alternate, allow)).toThrow();
  expect(() => db.transaction(tx => consume(tx, otherId, alternate))).toThrow();
  expect(db.select().from(schema.projects).all()).toHaveLength(1);
});

it("keeps distinct sources for one file but prevents unauthorized replay, rebinding or deletion", () => {
  const id = db.transaction(tx => project(tx));
  const doc = db.transaction(tx => original(tx, id));
  const input = source(id, doc);
  expect(peer.transaction(tx => hasProjectSourceIn(tx, doc))).toBe(false);
  expect(db.transaction(tx => bindProjectSourceIn(tx, input, allow))).toBe(doc);
  expect(peer.transaction(tx => bindProjectSourceIn(tx, input, allow))).toBe(doc);
  expect(() => peer.transaction(tx => bindProjectSourceIn(tx, input, deny))).toThrow();
  const next = { ...input, sourceId: "source-other", actorId: 3 };
  expect(peer.transaction(tx => bindProjectSourceIn(tx, next, allow))).toBe(doc);
  expect(peer.transaction(tx => hasProjectSourceIn(tx, doc))).toBe(true);
  const other = db.transaction(tx => original(tx, id, second.requestHash));
  expect(() => db.transaction(tx => bindProjectSourceIn(tx, {
    ...input, sourceDocumentId: other, digest: second.requestHash,
  }, allow))).toThrow();
  expect(sqlite.prepare("SELECT 1 FROM knowledge_project_sources").all()).toHaveLength(2);
  expect(() => sqlite.prepare("DELETE FROM source_documents WHERE id=?").run(doc)).toThrow();
  expect(sqlite.pragma("foreign_key_check")).toEqual([]);
});

it("rejects cross-project, unauthorized, mismatched or unavailable originals", () => {
  const id = db.transaction(tx => project(tx));
  const other = db.transaction(tx => project(tx));
  const doc = db.transaction(tx => original(tx, id));
  const input = source(id, doc);
  const attach = (patch: Partial<typeof input> = {}) =>
    db.transaction(tx => bindProjectSourceIn(tx, { ...input, ...patch }, allow));
  for (const patch of [{ projectId: other }, { actorId: 2 }, { digest: second.requestHash }])
    expect(() => attach(patch)).toThrow();
  for (const invalid of [
    { customerGroupId: 2 }, { archivedAt: new Date() }, { fileSize: 0 }, { storageKey: null },
    { sourceType: "note" }, { storageKey: other + "/" + randomUUID() + ".pdf" },
  ]) {
    expect(() => db.transaction(tx => {
      tx.update(schema.sourceDocuments).set(invalid).where(eq(schema.sourceDocuments.id, doc)).run();
      bindProjectSourceIn(tx, input, allow);
    })).toThrow(expect.objectContaining({ code: "CONFLICT" }));
  }
  expect(db.transaction(tx => hasProjectSourceIn(tx, doc))).toBe(false);
  expect(attach()).toBe(doc);
});

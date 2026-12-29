import { readFileSync } from "node:fs";
import Database from "better-sqlite3";
import { afterEach, beforeEach, expect, it } from "vitest";

const first = {
  customer_group_id: 1, field_key: "overview", item_id: "main", revision: 1,
  operation: "create", value: "First fact" as string | null,
  sources: JSON.stringify([{ visitId: 51, batchId: 71, version: 2 }]),
  actor_id: 3, confirmed_at: 1_800_000_000_000, review_id: "review-1", candidate_key: "first",
};
const item = "c45366cf-f0b1-4275-91a4-c0eeb6920125";
let db: Database.Database;
beforeEach(() => {
  db = new Database(":memory:");
  db.pragma("foreign_keys = ON");
  db.exec(readFileSync("db/bootstrap/baseline.sql", "utf8"));
  db.exec(readFileSync("db/bootstrap/customer-knowledge-revisions.sql", "utf8"));
  db.exec(`
    INSERT INTO customer_groups(id,name,normalized_name) VALUES (1,'One','one'),(2,'Two','two');
    INSERT INTO users(id,username,password_hash) VALUES (3,'reviewer','synthetic');
  `);
});
afterEach(() => { db.close(); });

function append(change: Partial<typeof first> = {}) {
  db.prepare(`INSERT INTO customer_knowledge_revisions
    (customer_group_id, field_key, item_id, revision, operation, value, sources, actor_id, confirmed_at, review_id, candidate_key)
    VALUES (@customer_group_id, @field_key, @item_id, @revision, @operation, @value, @sources, @actor_id, @confirmed_at, @review_id, @candidate_key)`)
    .run({ ...first, ...change });
}

it("binds customers and actors, and enforces both the fact revision and the global review candidate identity", () => {
  expect(() => append({ customer_group_id: 99 })).toThrow("FOREIGN KEY constraint failed");
  expect(() => append({ actor_id: 99 })).toThrow("FOREIGN KEY constraint failed");
  append();
  expect(() => append({ candidate_key: "another" })).toThrow("UNIQUE constraint failed: customer_knowledge_revisions.customer_group_id");
  expect(() => append({ customer_group_id: 2 })).toThrow("UNIQUE constraint failed: customer_knowledge_revisions.review_id");
  append({ customer_group_id: 2, review_id: "review-2" });
  append({ field_key: "profile", candidate_key: "profile" });
  append({ field_key: "need", item_id: item, candidate_key: "need" });
  append({ field_key: "need", item_id: "9358e6f0-6bab-4717-a03f-06940bc31605", candidate_key: "another-need" });
});

it("shares the project review ID limit without truncating longer candidate keys", () => {
  const review_id = "r".repeat(128), candidate_key = "c".repeat(160);
  expect(() => append({ review_id: review_id + "x" })).toThrow("CHECK constraint failed");
  expect(() => append({ candidate_key: candidate_key + "x" })).toThrow("CHECK constraint failed");
  append({ review_id, candidate_key });
  expect(db.prepare("SELECT review_id,candidate_key FROM customer_knowledge_revisions").get())
    .toEqual({ review_id, candidate_key });
});

it.each(["overview", "profile"])("retains the removed %s revision when a later visit supplies a replacement", field_key => {
  const sources = JSON.stringify([{ visitId: 52, batchId: 72, version: 1 }]);
  append({ field_key });
  append({ field_key, revision: 2, operation: "remove", value: null, review_id: "review-2" });
  append({ field_key, revision: 3, operation: "update", value: "Later fact", sources, review_id: "review-3" });
  expect(db.prepare("SELECT revision,value,sources FROM customer_knowledge_revisions ORDER BY revision").all())
    .toEqual([
      { revision: 1, value: first.value, sources: first.sources },
      { revision: 2, value: null, sources: first.sources },
      { revision: 3, value: "Later fact", sources },
    ]);
});

it("rejects invalid revisions, operations, values, item identities and source containers", () => {
  const invalid: Partial<typeof first>[] = [
    { revision: 0, operation: "update" }, { revision: 1.5, operation: "update" },
    { confirmed_at: 0 }, { confirmed_at: 1.5 }, { operation: "update" }, { revision: 2 },
    { revision: 2, operation: "replace" }, { revision: 2, operation: "remove" },
    { operation: "remove", value: null }, { revision: 2, operation: "addEvidence", value: null },
    { review_id: " " }, { candidate_key: " " },
    { value: null }, { value: " \n\t " }, { value: "x".repeat(5001) },
    { field_key: "unrecognized", item_id: item }, { item_id: item }, { field_key: "profile", item_id: item },
    { field_key: "need" }, { field_key: "contact", item_id: " " },
    { sources: "bad json" }, { sources: "{}" }, { sources: "[]" }, { sources: "null" },
  ];
  for (const change of invalid) expect(() => append(change), JSON.stringify(change)).toThrow("CHECK constraint failed");
});

it("preserves prior values and rolls back the whole batch if the next candidate is a duplicate", () => {
  append();
  append({ revision: 2, operation: "update", value: "Updated", candidate_key: "edit" });
  const evidence = { revision: 3, operation: "addEvidence", value: "Updated", candidate_key: "evidence",
    sources: JSON.stringify([{ visitId: 51, batchId: 71, version: 2 }, { visitId: 51, batchId: 71, version: 3 }]) };
  const remove = { revision: 4, operation: "remove", value: null, candidate_key: "remove", sources: evidence.sources };
  const batch = db.transaction(() => {
    append(evidence);
    append({ ...remove, candidate_key: first.candidate_key });
  });
  expect(() => batch()).toThrow("UNIQUE constraint failed: customer_knowledge_revisions.review_id");
  expect(db.prepare("SELECT revision FROM customer_knowledge_revisions ORDER BY revision").pluck().all()).toEqual([1, 2]);
  append(evidence);
  append(remove);
  expect(db.prepare("SELECT revision,operation,value,sources FROM customer_knowledge_revisions ORDER BY revision").all()).toEqual([
    { revision: 1, operation: "create", value: first.value, sources: first.sources },
    { revision: 2, operation: "update", value: "Updated", sources: first.sources },
    { revision: 3, operation: "addEvidence", value: "Updated", sources: evidence.sources },
    { revision: 4, operation: "remove", value: null, sources: evidence.sources },
  ]);
});

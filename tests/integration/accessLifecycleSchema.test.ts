import { readFileSync } from "node:fs";
import Database from "better-sqlite3";
import { expect, it } from "vitest";
import { accessRequestSchema } from "../../db/access-request-schema";
import { accessLifecycleSchema } from "../../db/access-lifecycle-schema";

it("adds lifecycle history without rewriting an existing decision and rolls back failed DDL", () => {
  expect(readFileSync(new URL("../../db/bootstrap/access-lifecycle.sql", import.meta.url), "utf8")).toBe(accessLifecycleSchema);
  const db = new Database(":memory:");
  try {
    db.pragma("foreign_keys=ON");
    db.exec("CREATE TABLE users(id INTEGER PRIMARY KEY); CREATE TABLE project_members(id INTEGER PRIMARY KEY); INSERT INTO users VALUES (1),(2)");
    db.exec(accessRequestSchema);
    db.exec(`INSERT INTO access_requests(object_type,object_id,applicant_id,reason,status,processed_by,processed_at)
      VALUES ('customer',1,1,'申请','approved',2,1)`);
    const snapshot = () => db.prepare("SELECT * FROM access_requests").all();
    const before = snapshot();
    expect(() => db.transaction(() => db.exec(accessLifecycleSchema + "SELECT * FROM missing_table"))()).toThrow();
    db.transaction(() => db.exec(accessLifecycleSchema))();
    expect(() => db.transaction(() => db.exec(accessLifecycleSchema))()).toThrow();
    db.exec("INSERT INTO access_grant_events(request_id,action,actor_id) VALUES (1,'revoked',2)");
    expect(() => db.exec("INSERT INTO access_grant_events(request_id,action,actor_id) VALUES (2,'revoked',2)")).toThrow();
    expect(() => db.exec("INSERT INTO access_object_events(object_type,object_id,action,actor_id) VALUES ('customer',1,'reopened',2)")).toThrow();
    expect(snapshot()).toEqual(before);
    expect(db.pragma("foreign_key_check")).toEqual([]);
  } finally {
    db.close();
  }
});

import { sql, type SQL } from "drizzle-orm";
import type { SQLiteColumn } from "drizzle-orm/sqlite-core";
import { getDb, type AppDatabase } from "../../../api/queries/connection";

// Older unupgraded databases have no new grants. Never create tables on a read path.
function hasRequests(db: Pick<AppDatabase, "get"> = getDb()) {
  return !!db.get(sql`SELECT 1 FROM sqlite_master WHERE type='table' AND name='access_requests'`);
}

function lifecycleInstalled(db: Pick<AppDatabase, "get"> = getDb()) {
  return !!db.get(sql`SELECT 1 FROM sqlite_master WHERE type='table' AND name='access_object_events'`);
}

export function availableObject(kind: "customer" | "project", id: SQL | SQLiteColumn, db: Pick<AppDatabase, "get"> = getDb()) {
  if (!lifecycleInstalled(db)) return undefined;
  return sql`coalesce((SELECT ao.action FROM access_object_events ao
    WHERE ao.object_type=${kind} AND ao.object_id=${id} ORDER BY ao.id DESC LIMIT 1),'active') <> 'deleted'`;
}

export function deletedCustomers() {
  if (!lifecycleInstalled()) return new Set<number>();
  const rows = getDb().all<{ id: number }>(sql`SELECT object_id AS id FROM access_object_events
    WHERE object_type='customer' AND id IN (SELECT max(id) FROM access_object_events
      WHERE object_type='customer' GROUP BY object_id) AND action='deleted'`);
  return new Set(rows.map(row => row.id));
}

// The original approval stays intact. A later suspension or revocation takes precedence.
function grant(userId: number, kind: "customer" | "project", db: Pick<AppDatabase, "get"> = getDb()) {
  const active = lifecycleInstalled(db) ? sql`coalesce((SELECT ge.action FROM access_grant_events ge
    WHERE ge.request_id=ar.id ORDER BY ge.id DESC LIMIT 1),'reinstated')='reinstated'` : sql`1`;
  return sql`${active} AND ar.applicant_id=${userId} AND ar.object_type=${kind}
    AND ar.status='approved' AND ar.processed_by IS NOT NULL AND ar.processed_at IS NOT NULL
    AND EXISTS (SELECT 1 FROM users grant_user WHERE grant_user.id=ar.applicant_id
      AND grant_user.status='approved')`;
}

export function approvedCustomers(
  userId: number, groupId?: number, db: Pick<AppDatabase, "get" | "all"> = getDb(),
): Set<number> {
  if (!hasRequests(db)) return new Set();
  const match = groupId == null ? sql`1=1` : sql`ar.object_id=${groupId}`;
  const rows = db.all<{ id: number }>(sql`SELECT ar.object_id AS id FROM access_requests ar
    WHERE ${match} AND ${grant(userId, "customer", db)}`);
  return new Set(rows.map(row => row.id));
}

export function approvedProjectScope(userId: number, projectId: SQL | SQLiteColumn) {
  if (!hasRequests()) return sql`0`;
  return sql`EXISTS (SELECT 1 FROM access_requests ar
    JOIN projects grant_project ON grant_project.id=ar.object_id
    WHERE ar.object_id=${projectId} AND ${grant(userId, "project")}
      AND grant_project.access_level='restricted'
      AND grant_project.status IN ('active','on_hold','completed'))`;
}

export function hasProjectGrant(userId: number, projectId: number) {
  return !!getDb().get(sql`SELECT 1 WHERE ${approvedProjectScope(userId, sql`${projectId}`)}`);
}

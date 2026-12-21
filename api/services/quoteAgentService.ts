import { createHash, randomBytes } from "node:crypto";
import { TRPCError } from "@trpc/server";
import type { SessionUser } from "../context";
import { getSqliteClient } from "../queries/connection";
import { migrateQuoteAgent } from "@db/quote-agent-schema";
import type { IssuableScope } from "@contracts/agentScopes";
import { agentTokenTag, tokenScopes } from "../../domain/identity/agentScopes";

type TokenRow = {
  scopes: IssuableScope[];
  id: number;
  name: string;
  prefix: string;
  createdAt: number;
  lastUsedAt: number | null;
  revokedAt: number | null;
};

let schemaReady = false;
function ensureSchema() {
  if (schemaReady) return;
  migrateQuoteAgent(getSqliteClient());
  schemaReady = true;
}

const hashToken = (token: string) => createHash("sha256").update(token).digest("hex");
export type IssuedAgentToken = TokenRow & { token: string };

export class AgentRateLimitError extends Error {
  readonly retryAfterSeconds: number;
  constructor(retryAfterSeconds: number) {
    super(`毛利试算过于频繁，请在 ${retryAfterSeconds} 秒后重试`);
    this.retryAfterSeconds = retryAfterSeconds;
  }
}

/** One durable budget per user, shared by every PAT, REST and JSON-RPC, and server process. */
export function consumeAgentSimulationBudget(userId: number, now = Date.now()) {
  ensureSchema();
  const db = getSqliteClient();
  db.transaction(() => {
    const previous = db.prepare("SELECT minute_start AS minuteStart, minute_count AS minuteCount, hour_start AS hourStart, hour_count AS hourCount FROM quote_agent_simulation_limits WHERE user_id = ?")
      .get(userId) as { minuteStart: number; minuteCount: number; hourStart: number; hourCount: number } | undefined;
    const minuteStart = previous && now - previous.minuteStart < 60_000 ? previous.minuteStart : now;
    const minuteCount = previous && minuteStart === previous.minuteStart ? previous.minuteCount : 0;
    const hourStart = previous && now - previous.hourStart < 3_600_000 ? previous.hourStart : now;
    const hourCount = previous && hourStart === previous.hourStart ? previous.hourCount : 0;
    const retryMs = Math.max(minuteCount >= 6 ? minuteStart + 60_000 - now : 0, hourCount >= 30 ? hourStart + 3_600_000 - now : 0);
    if (retryMs > 0) throw new AgentRateLimitError(Math.max(1, Math.ceil(retryMs / 1000)));
    db.prepare(`INSERT INTO quote_agent_simulation_limits (user_id, minute_start, minute_count, hour_start, hour_count) VALUES (?, ?, ?, ?, ?)
      ON CONFLICT(user_id) DO UPDATE SET minute_start = excluded.minute_start, minute_count = excluded.minute_count, hour_start = excluded.hour_start, hour_count = excluded.hour_count`)
      .run(userId, minuteStart, minuteCount + 1, hourStart, hourCount + 1);
  }).immediate();
}

/** A PAT is bound to the account credential version at issuance; plaintext is returned once. */
export function issueAgentToken(userId: number, inputName: string, scopes: IssuableScope[] = ["quote"]): IssuedAgentToken {
  ensureSchema();
  const tag = agentTokenTag(scopes);
  if (!tag) throw new TRPCError({ code: "BAD_REQUEST", message: "请选择有效且不重复的授权范围" });
  const name = inputName.trim();
  if (!name || name.length > 60) throw new TRPCError({ code: "BAD_REQUEST", message: "令牌用途需为 1–60 个字符" });
  const db = getSqliteClient();
  return db.transaction(() => {
    const user = db.prepare("SELECT status, must_change_password AS mustChangePassword, token_version AS tokenVersion FROM users WHERE id = ?")
      .get(userId) as { status: string; mustChangePassword: number; tokenVersion: number } | undefined;
    if (!user || user.status !== "approved") throw new TRPCError({ code: "UNAUTHORIZED", message: "账号不可用，请重新登录" });
    if (user.mustChangePassword) throw new TRPCError({ code: "FORBIDDEN", message: "请先修改初始或临时密码" });
    const token = tag + randomBytes(32).toString("base64url");
    const prefix = `${token.slice(0, tag.length + 8)}…`;
    const row = db.prepare(
      "INSERT INTO quote_agent_tokens (user_id, name, token_hash, prefix, token_version) VALUES (?, ?, ?, ?, ?) RETURNING id, created_at * 1000 AS createdAt"
    ).get(userId, name, hashToken(token), prefix, user.tokenVersion) as { id: number; createdAt: number };
    db.prepare("INSERT INTO audit_logs (actor_user_id, entity_type, entity_id, action, after_json, source, created_at) VALUES (?, 'quote_agent_token', ?, 'quote_agent_token.created', ?, 'human', unixepoch())")
      .run(userId, row.id, JSON.stringify({ scopes, tokenVersion: user.tokenVersion }));
    return { id: row.id, name, prefix, scopes, createdAt: row.createdAt, lastUsedAt: null, revokedAt: null, token };
  }).immediate();
}

export function listAgentTokens(userId: number): TokenRow[] {
  ensureSchema();
  const db = getSqliteClient();
  // Present invalidated credentials as revoked too, rather than advertising unusable PATs as active.
  db.prepare(`UPDATE quote_agent_tokens SET revoked_at = unixepoch()
    WHERE user_id = ? AND revoked_at IS NULL
      AND (token_version IS NULL OR token_version <> (SELECT token_version FROM users WHERE id = ?))`)
    .run(userId, userId);
  const rows = db.prepare(
    "SELECT id, name, prefix, created_at * 1000 AS createdAt, last_used_at * 1000 AS lastUsedAt, revoked_at * 1000 AS revokedAt FROM quote_agent_tokens WHERE user_id = ? ORDER BY id DESC"
  ).all(userId) as Omit<TokenRow, "scopes">[];
  // Display metadata never authorizes a call.
  return rows.map(row => ({ ...row, scopes: tokenScopes(row.prefix, true) }));
}

/** Only a token's owner can explicitly revoke it. Audit and revocation commit together. */
export function revokeAgentToken(userId: number, id: number): boolean {
  ensureSchema();
  const db = getSqliteClient();
  return db.transaction(() => {
    const result = db.prepare("UPDATE quote_agent_tokens SET revoked_at = unixepoch() WHERE id = ? AND user_id = ? AND revoked_at IS NULL").run(id, userId);
    if (!result.changes) return false;
    db.prepare("INSERT INTO audit_logs (actor_user_id, entity_type, entity_id, action, source, created_at) VALUES (?, 'quote_agent_token', ?, 'quote_agent_token.revoked', 'human', unixepoch())")
      .run(userId, id);
    return true;
  })();
}

/** 清空已撤销的历史令牌：只删 revoked_at 非空的记录，绝不触碰生效中的令牌。 */
export function clearRevokedAgentTokens(userId: number): number {
  ensureSchema();
  const db = getSqliteClient();
  return db.transaction(() => {
    // 只删 revoked_at 非空的记录；生效中（revoked_at IS NULL）的令牌永远不会被这条语句命中。
    const removed = db.prepare("DELETE FROM quote_agent_tokens WHERE user_id = ? AND revoked_at IS NOT NULL RETURNING id")
      .all(userId) as { id: number }[];
    if (removed.length === 0) return 0;
    const audit = db.prepare("INSERT INTO audit_logs (actor_user_id, entity_type, entity_id, action, after_json, source, created_at) VALUES (?, 'quote_agent_token', ?, 'quote_agent_token.revoked_cleared', ?, 'human', unixepoch())");
    for (const row of removed) audit.run(userId, row.id, JSON.stringify({ deleted: true }));
    return removed.length;
  }).immediate();
}

/** Password resets/changes, disable-enable and role changes all advance users.token_version. */
export type AgentPrincipal = { user: SessionUser; tokenId: number; scopes: IssuableScope[] };

export function resolveAgentToken(token: string): AgentPrincipal | null {
  const scopes = tokenScopes(token);
  if (!scopes.length) return null;
  ensureSchema();
  const db = getSqliteClient();
  const row = db.prepare(
    `SELECT t.id AS tokenId, u.id, u.username, u.display_name AS displayName, u.role
     FROM quote_agent_tokens t JOIN users u ON u.id = t.user_id
     WHERE t.token_hash = ? AND t.revoked_at IS NULL AND t.token_version = u.token_version
       AND u.status = 'approved' AND u.must_change_password = 0`
  ).get(hashToken(token)) as { tokenId: number; id: number; username: string; displayName: string | null; role: string } | undefined;
  if (!row) return null;
  db.prepare("UPDATE quote_agent_tokens SET last_used_at = unixepoch() WHERE id = ? AND (last_used_at IS NULL OR last_used_at < unixepoch() - 60)").run(row.tokenId);
  return {
    user: { id: row.id, username: row.username, displayName: row.displayName, role: row.role },
    tokenId: row.tokenId,
    scopes,
  };
}

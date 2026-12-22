import type Database from "better-sqlite3";

export function recordAgentOperation(db: Database.Database, userId: number, tokenId: number,
  transport: "rpc" | "rest", tool: string, outcome: "started" | "success" | "denied" | "error",
  operationId?: number) {
  const receipt = db.prepare(`INSERT INTO audit_logs (actor_user_id, entity_type, entity_id, action, after_json, source, created_at)
    VALUES (?, 'quote_agent_token', ?, 'mcp.operation', ?, 'agent', unixepoch())`)
    .run(userId, tokenId, JSON.stringify({ transport, tool, outcome, operationId }));
  return Number(receipt.lastInsertRowid);
}

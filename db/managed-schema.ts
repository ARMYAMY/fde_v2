import type Database from "better-sqlite3";

export const QUOTE_CONTRACT_STEP = "20261209-quote-contract-runtime-v1";
export const RUNTIME_AUXILIARY_STEP = "20261211-runtime-auxiliary-v1";
export const runtimeAuditMigrations = [
  "20261117_openjiuwen_calls_v1", "20261118_openjiuwen_calls_v2", "20261118_openjiuwen_calls_v3",
  "20261120_openjiuwen_calls_source_idx_v4", "20261118_openjiuwen_audit_metadata_v1",
];
export const runtimeAuxiliaryObjects = [
  "openjiuwen_agent_calls", "oj_calls_created_idx", "oj_calls_status_idx", "oj_calls_channel_idx", "oj_calls_source_id_idx",
  "quote_agent_tokens", "idx_quote_agent_tokens_user", "quote_agent_simulation_limits",
];

/** Unmarked legacy databases retain their existing migration path. A managed
 * request cannot repair missing auxiliary schema or migration receipts. */
export function managedRuntimeSchemaReady(db: Database.Database): boolean {
  if (!db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='fde_bootstrap_state'").get()) return false;
  const objects = db.prepare("SELECT name FROM sqlite_master WHERE sql IS NOT NULL").pluck().all() as string[];
  if (!objects.includes("fde_bootstrap_steps") || !objects.includes("schema_migrations") ||
      !db.prepare("SELECT 1 FROM fde_bootstrap_steps WHERE id=?").get(RUNTIME_AUXILIARY_STEP) ||
      runtimeAuxiliaryObjects.some(name => !objects.includes(name)) ||
      runtimeAuditMigrations.some(id => !db.prepare("SELECT 1 FROM schema_migrations WHERE id=?").get(id)))
    throw Error("BOOTSTRAP_UPGRADE_REQUIRED");
  return true;
}
export const quoteContractMigrations: Record<string, string[]> = {
  "20261115_quote_write_safety_v1": ["quote_approval_policy", "quote_approval_assignments", "idx_quote_approval_assignee",
    "quote_write_requests", "quote_revision_approvals", "idx_quotes_amount_page", "idx_quotes_updated_page"],
  "20261116_quote_contract_v1": ["quote_contracts", "idx_quote_contracts_quote", "idx_quote_contracts_status"],
  "20261117_contract_signed_snapshot_v1": ["quote_contract_signed_snapshots"],
  "20261118_contract_finalized_snapshot_v1": ["quote_contract_finalized_snapshots"],
  "20261120_quote_contract_ai_reviews_v1": ["quote_contract_ai_reviews", "uq_quote_contract_ai_reviews_contract_user", "idx_quote_contract_ai_reviews_contract"],
};

/** Legacy unmarked databases keep their existing migration path. Managed business
 * requests never repair schema: operators must run the explicit offline upgrade. */
export function managedQuoteSchemaReady(db: Database.Database): boolean {
  if (!db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='fde_bootstrap_state'").get()) return false;
  const objects = db.prepare("SELECT name FROM sqlite_master WHERE sql IS NOT NULL").pluck().all() as string[];
  if (!objects.includes("fde_bootstrap_steps") ||
      !db.prepare("SELECT 1 FROM fde_bootstrap_steps WHERE id=?").get(QUOTE_CONTRACT_STEP) ||
      !objects.includes("schema_migrations")) throw Error("BOOTSTRAP_UPGRADE_REQUIRED");
  for (const [id, names] of Object.entries(quoteContractMigrations)) {
    if (!db.prepare("SELECT 1 FROM schema_migrations WHERE id=?").get(id) || names.some(name => !objects.includes(name)))
      throw Error("BOOTSTRAP_UPGRADE_REQUIRED");
  }
  return true;
}

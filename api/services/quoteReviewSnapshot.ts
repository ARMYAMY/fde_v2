import { getSqliteClient } from "../queries/connection";
import type { reviewQuoteRules } from "./openjiuwenKbActions";
import type { getQuoteDetail } from "./quoteService";

type ReviewSnapshot = Parameters<typeof reviewQuoteRules>[0];

function latestContract(quoteId: number): ReviewSnapshot["contract"] {
  const sqlite = getSqliteClient();
  if (!sqlite.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'quote_contracts'").get()) {
    return null;
  }
  const row = sqlite.prepare(
    "SELECT status, content_json AS contentJson FROM quote_contracts WHERE quote_id = ? ORDER BY id DESC LIMIT 1",
  ).get(quoteId) as { status: string; contentJson: string } | undefined;
  if (!row) return null;
  try {
    const content = JSON.parse(row.contentJson) as { template?: Record<string, string> } | null;
    return { status: row.status, clauses: content?.template ?? {} };
  } catch {
    return { status: row.status, clauses: {} };
  }
}

export function buildQuoteReviewSnapshot(detail: Awaited<ReturnType<typeof getQuoteDetail>>): ReviewSnapshot {
  const { quote, currentRevision } = detail;
  return {
    quote,
    breakdown: currentRevision?.breakdownJson ?? null,
    approvalGate: currentRevision?.approvalGate ?? {
      requiresApproval: false, costUnknown: true, belowMarginFloor: false,
      reasons: ["cost_unknown"], approved: false, canExport: false,
    },
    contract: latestContract(quote.id),
  };
}

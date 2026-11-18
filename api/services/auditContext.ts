/** 审计上下文辅助：把 quoteId 换成 quoteNo，避免审计行只剩裸数字 id。 */
import { getSqliteClient } from "../queries/connection";

export function quoteReference(quoteId?: number | null): { quoteId: number | null; quoteNo: string | null } {
  if (!quoteId) return { quoteId: null, quoteNo: null };
  try {
    const row = getSqliteClient().prepare("SELECT quote_no AS quoteNo FROM quotes WHERE id = ?").get(quoteId) as { quoteNo: string } | undefined;
    return { quoteId, quoteNo: row?.quoteNo ?? null };
  } catch {
    return { quoteId, quoteNo: null };
  }
}

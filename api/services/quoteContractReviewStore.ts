/**
 * 合同 AI 审查共享结果：按 (合同, 用户) 保存最新一份整份审查结果，
 * 读取时把所有用户的结果合并成合同页批注 feed。
 */
import {
  CONTRACT_CLAUSE_META,
  ContractAiReviewFeedSchema,
  ContractAiReviewResultSchema,
  ContractReviewSourceSchema,
  annotationAuthorColor,
  contractReviewAuthor,
  mergeReviewAnnotations,
  sortReviewAnnotations,
  withReviewAuthor,
  type ContractAiReviewFeed,
  type ContractAiReviewResult,
  type ContractReviewAnnotation,
  type ContractReviewAuthor,
  type ContractReviewFocus,
} from "@contracts/quoteContractReview";
import { getSqliteClient } from "../queries/connection";
import type { ContractActor } from "./quoteContractService";
import { getQuoteContract } from "./quoteContractService";
import { migrateQuoteContractAiReviews } from "./quoteContractReviewSchema";

type ReviewRow = {
  id: number;
  contract_id: number;
  user_id: number;
  author_name: string;
  revision_no: number;
  edit_token: string;
  source: string;
  result_json: string;
  created_at: number;
  updated_at: number;
};

type ParsedReview = {
  row: ReviewRow;
  result: ContractAiReviewResult;
  author: ContractReviewAuthor;
  stale: boolean;
  annotations: ContractReviewAnnotation[];
};

function ensureSchema() {
  migrateQuoteContractAiReviews(getSqliteClient());
}

function nowMillis() {
  return Date.now();
}

function isoTime(value: number) {
  return new Date(value > 1e12 ? value : value * 1000).toISOString();
}

function rowAuthor(row: ReviewRow): ContractReviewAuthor {
  const name = row.author_name.trim() || `用户${row.user_id}`;
  return { userId: row.user_id, name: name.slice(0, 80), colorKey: annotationAuthorColor(row.user_id) };
}

function rowSource(row: ReviewRow) {
  const parsed = ContractReviewSourceSchema.safeParse(row.source);
  return parsed.success ? parsed.data : "rule" as const;
}

function parseReview(row: ReviewRow, docEditToken: string, docRevisionNo: number): ParsedReview | null {
  let result: ContractAiReviewResult;
  try {
    result = ContractAiReviewResultSchema.parse(JSON.parse(row.result_json));
  } catch {
    console.warn("contract_ai_review_unreadable", row.id);
    return null;
  }
  const author = rowAuthor(row);
  const stale = row.edit_token !== docEditToken || row.revision_no !== docRevisionNo;
  const annotations = result.sections.annotations.map(annotation => ({
    ...annotation,
    authors: annotation.authors.some(item => item.userId === author.userId) ? annotation.authors : [...annotation.authors, author].slice(0, 8),
    stale,
  }));
  return { row, result, author, stale, annotations };
}

function summaryEntry(annotation: ContractReviewAnnotation) {
  return `${CONTRACT_CLAUSE_META[annotation.clauseKey].label}：${annotation.advice}`.slice(0, 300);
}

export function saveContractAiReview(input: {
  contractId: number;
  actor: ContractActor;
  revisionNo: number;
  editToken: string;
  result: ContractAiReviewResult;
}) {
  ensureSchema();
  const author = contractReviewAuthor(input.actor);
  const result = withReviewAuthor(ContractAiReviewResultSchema.parse(input.result), author);
  const now = nowMillis();
  const db = getSqliteClient();
  db.prepare(`
    INSERT INTO quote_contract_ai_reviews
      (contract_id, user_id, author_name, revision_no, edit_token, source, result_json, created_at, updated_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
    ON CONFLICT(contract_id, user_id) DO UPDATE SET
      author_name = excluded.author_name,
      revision_no = excluded.revision_no,
      edit_token = excluded.edit_token,
      source = excluded.source,
      result_json = excluded.result_json,
      updated_at = excluded.updated_at
    WHERE excluded.updated_at >= quote_contract_ai_reviews.updated_at
  `).run(
    input.contractId,
    author.userId,
    author.name,
    input.revisionNo,
    input.editToken,
    result.source,
    JSON.stringify(result),
    now,
    now,
  );
}

/** 单条批注重新生成后，把建议写回当前用户自己那份审查结果。 */
export function updateContractAiReviewSuggestion(input: {
  contractId: number;
  userId: number;
  focus: ContractReviewFocus;
  suggestion: string;
}): boolean {
  ensureSchema();
  const suggestion = input.suggestion.trim().slice(0, 800);
  if (!suggestion) return false;
  const row = getSqliteClient().prepare(
    "SELECT * FROM quote_contract_ai_reviews WHERE contract_id = ? AND user_id = ?"
  ).get(input.contractId, input.userId) as ReviewRow | undefined;
  if (!row) return false;
  let result: ContractAiReviewResult;
  try {
    result = ContractAiReviewResultSchema.parse(JSON.parse(row.result_json));
  } catch {
    return false;
  }
  const target = result.sections.annotations.find(annotation => annotation.id === input.focus.annotationId)
    ?? result.sections.annotations.find(annotation => annotation.clauseKey === input.focus.clauseKey
      && annotation.quote === input.focus.quote
      && annotation.occurrence === input.focus.occurrence
      && annotation.advice === input.focus.advice);
  if (!target) return false;
  const annotations = result.sections.annotations.map(annotation => annotation.id === target.id
    ? { ...annotation, suggestion }
    : annotation);
  const updated = { ...result, sections: { ...result.sections, annotations } };
  getSqliteClient().prepare(
    "UPDATE quote_contract_ai_reviews SET result_json = ?, updated_at = ? WHERE id = ?"
  ).run(JSON.stringify(updated), Math.max(nowMillis(), row.updated_at + 1), row.id);
  return true;
}

/** 读取某份合同的共享批注 feed；先用合同读权限做门禁。 */
export async function loadContractAiReviewFeed(actor: ContractActor, contractId: number): Promise<ContractAiReviewFeed> {
  ensureSchema();
  const doc = await getQuoteContract(actor, contractId);
  const rows = getSqliteClient().prepare(
    "SELECT * FROM quote_contract_ai_reviews WHERE contract_id = ? ORDER BY updated_at DESC, id DESC"
  ).all(contractId) as ReviewRow[];
  const parsed = rows.flatMap(row => {
    const review = parseReview(row, doc.editToken, doc.revisionNo);
    return review ? [review] : [];
  });
  const annotations = sortReviewAnnotations(mergeReviewAnnotations(parsed.flatMap(review => review.annotations))).slice(0, 120);

  const primaryReview = parsed.find(review => review.row.user_id === actor.id && !review.stale)
    ?? parsed.find(review => !review.stale)
    ?? parsed.find(review => review.row.user_id === actor.id)
    ?? parsed[0];
  const primary = primaryReview ? {
    author: primaryReview.author,
    source: rowSource(primaryReview.row),
    stale: primaryReview.stale,
    conclusion: primaryReview.result.sections.conclusion,
    mustFix: annotations.filter(annotation => annotation.severity === "must-fix").map(summaryEntry).slice(0, 10),
    missing: annotations.filter(annotation => annotation.severity === "suggest").map(summaryEntry).slice(0, 10),
    nextSteps: primaryReview.result.sections.nextSteps.slice(0, 6),
    updatedAt: isoTime(primaryReview.row.updated_at),
  } : null;

  const reviewers = parsed.slice(0, 20).map(review => ({
    userId: review.author.userId,
    name: review.author.name,
    colorKey: review.author.colorKey,
    source: rowSource(review.row),
    revisionNo: review.row.revision_no,
    stale: review.stale,
    updatedAt: isoTime(review.row.updated_at),
    annotationCount: review.result.sections.annotations.length,
  }));

  return ContractAiReviewFeedSchema.parse({ primary, annotations, reviewers });
}

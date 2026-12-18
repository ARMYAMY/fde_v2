// @vitest-environment happy-dom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { CustomerCommitmentRecord, CustomerCommitmentSnapshot } from "../contracts/customerConfirmedCommitments";
import type { VisitMaterialResultReference } from "../contracts/visitMaterialOrganization";
import type { CandidateReviewRow } from "../src/features/knowledge-pack/candidateRows";

const api = vi.hoisted(() => ({ useQuery: vi.fn(), refetch: vi.fn() }));
vi.mock("../src/providers/trpc", () => ({ trpc: { visitAnalysis: {
  confirmedCommitments: { useQuery: api.useQuery },
} } }));

import { CustomerCommitmentReview } from "../src/features/knowledge-pack/CustomerCommitmentReview";

const refValue: VisitMaterialResultReference = {
  customerGroupId: 4, visitId: 9, batchId: 6, version: 2, taskId: 21, summaryId: 35,
};
const analysisVersion = 3;
const editedContent = "当前人工编辑后的验收清单承诺";
const readSource = vi.fn(async (version: number) => ({ version, fileName: null, content: "合成材料原文" }));

function row(index = 0, content = editedContent): CandidateReviewRow {
  const candidate = {
    id: `commitment:customer:${index}`, category: "commitment" as const,
    content: `原生成承诺${index}`, owner: "customer" as const, dueDate: null, evidence: null,
  };
  return {
    summaryId: refValue.summaryId, analysisVersion, candidate,
    originPath: ["commitments", "byCustomer", index], existingItemId: null,
    generatedValue: { category: "commitment", content: candidate.content, owner: "customer", dueDate: null },
    current: {
      status: "available", path: ["commitments", "byCustomer", index],
      value: { category: "commitment", content, owner: "customer", dueDate: "2027-01-20" },
    },
  };
}

function record(id: number, confirmation: CustomerCommitmentRecord["confirmation"], content: string, owner = "customer"): CustomerCommitmentRecord {
  const sourceTypes = { accepted: "accepted_ai_candidate", unverified: "visit_commitment", system: "milestone" };
  return {
    id, version: 2, customerGroupId: refValue.customerGroupId, sourceVisitId: 7, sourceSummaryId: 18,
    sourceType: sourceTypes[confirmation], confirmation,
    value: { category: "commitment", content, owner, dueDate: "2027-01-20" },
    canUpdate: true, originCandidateId: confirmation === "accepted" ? 40 + id : null,
    latestEvidenceCandidateId: null, evidenceSource: null,
  };
}

function snapshot(items: CustomerCommitmentRecord[] = []): CustomerCommitmentSnapshot {
  return {
    ...refValue, analysisVersion, archiveSnapshotVersion: "a".repeat(64),
    canReview: true, canWrite: true, items, relatedHistory: [],
  };
}

function query(data: CustomerCommitmentSnapshot | undefined = snapshot()) {
  return { data, error: null as Error | null, isFetching: false, refetch: api.refetch };
}

let host: HTMLDivElement;
let root: Root;
async function render(rows: CandidateReviewRow[] = [row()]) {
  await act(async () => root.render(<CustomerCommitmentReview refValue={refValue} rows={rows} readSource={readSource} />));
}
function candidate(index = 0) {
  return host.querySelector(`[data-candidate-id="commitment:customer:${index}"]`)!;
}

beforeEach(() => {
  vi.clearAllMocks();
  api.useQuery.mockReturnValue(query());
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
});
afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
});

describe("CustomerCommitmentReview", () => {
  it("compares current edited values and sends their stable identities with the complete fixed material reference", async () => {
    const rows = [row()];
    const saved = snapshot([record(8, "accepted", editedContent)]);
    const before = structuredClone({ rows, saved });
    api.useQuery.mockReturnValue(query(saved));
    await render(rows);

    expect(api.useQuery).toHaveBeenLastCalledWith({
      ...refValue,
      currentCandidates: [{
        candidateId: "commitment:customer:0", candidateVersion: analysisVersion,
        value: { category: "commitment", content: editedContent, owner: "customer", dueDate: "2027-01-20" },
      }],
    }, expect.objectContaining({ retry: false, staleTime: 0, gcTime: 0 }));
    expect(candidate().textContent).toContain("重复");
    expect(candidate().textContent).toContain("原生成承诺0");
    expect(candidate().querySelector("dd")?.textContent).toContain(editedContent);
    expect(candidate().querySelector("dd")?.textContent).not.toContain("原生成承诺0");
    expect(host.querySelector('[aria-label="固定分析候选"]')).not.toBeNull();
    expect(readSource).not.toHaveBeenCalled();
    expect({ rows, saved }).toEqual(before);
  });

  it.each(["missing", "ambiguous", "untracked_edit"] as const)("keeps %s associations out of comparison and request projections", async reason => {
    const unavailable = { ...row(), current: { status: "unavailable" as const, reason } };
    await render([unavailable]);

    expect(api.useQuery).toHaveBeenLastCalledWith({ ...refValue, currentCandidates: [] }, expect.any(Object));
    expect(candidate().textContent).toContain("原生成承诺0");
    expect(candidate().querySelector("dl")).toBeNull();
    expect(candidate().textContent).not.toContain("AI 候选");
    expect(candidate().textContent).not.toContain("无旧值");
  });

  it("shows an archive read error and retry while hiding cached old values", async () => {
    api.useQuery.mockReturnValue({ ...query(snapshot([record(8, "accepted", "旧账号曾读取的正式承诺")])), error: Error("无权查看该客户承诺档案") });
    await render();

    expect(host.querySelector('[role="alert"]')?.textContent).toContain("无权查看该客户承诺档案");
    expect(host.textContent).not.toContain("旧账号曾读取的正式承诺");
    expect(candidate().textContent).toContain("无法取得已确认档案");
    expect(candidate().textContent).not.toContain("无旧值");
    const retry = Array.from(host.querySelectorAll("button")).find(button => button.textContent === "重新读取档案")!;
    await act(async () => retry.click());
    expect(api.refetch).toHaveBeenCalledOnce();
  });

  it("treats an in-progress refresh as unavailable until the authorized snapshot returns", async () => {
    api.useQuery.mockReturnValue({ ...query(snapshot([record(8, "accepted", "刷新前的正式承诺")])), isFetching: true });
    await render();

    expect(host.querySelector('[role="status"]')?.textContent).toContain("正在读取授权承诺档案");
    expect(host.textContent).not.toContain("刷新前的正式承诺");
    expect(candidate().textContent).toContain("无法取得已确认档案");
    expect(candidate().textContent).not.toContain("无旧值");
  });

  it("limits unverified history to the related candidate and still compares an independent new commitment", async () => {
    const linked = row(0, "措辞经过编辑的关联承诺");
    const independent = row(1, "独立新增的设备交付承诺");
    const saved = snapshot([
      record(8, "unverified", "旧版待核实承诺"),
      record(9, "system", "里程碑系统行动项"),
    ]);
    saved.relatedHistory = [
      { candidateId: linked.candidate.id, itemIds: [8], fingerprintCollisionIds: [] },
      { candidateId: independent.candidate.id, itemIds: [], fingerprintCollisionIds: [] },
    ];
    api.useQuery.mockReturnValue(query(saved));
    await render([linked, independent]);

    expect(candidate(0).textContent).toContain("待核对");
    expect(candidate(0).textContent).toContain("相关历史承诺的内容采纳来源尚未核实");
    expect(candidate(0).textContent).not.toContain("无旧值");
    expect(candidate(1).textContent).toContain("补充");
    expect(candidate(1).textContent).toContain("无旧值");
    expect(candidate(1).textContent).not.toContain("待核对");
    expect(host.querySelector("details")?.textContent).toContain("历史承诺采纳来源待核实");
    expect(host.querySelector("details")?.textContent).toContain("系统行动项");
  });

  it("retains an unknown historical owner for manual review without treating the record as a confirmed value", async () => {
    const saved = snapshot([record(8, "unverified", "来源待核实的历史承诺", "legacy-team")]);
    saved.relatedHistory = [{ candidateId: row().candidate.id, itemIds: [8], fingerprintCollisionIds: [] }];
    api.useQuery.mockReturnValue(query(saved));
    await render();

    expect(host.querySelector("details")?.textContent).toContain("来源待核实的历史承诺");
    expect(host.querySelector("details")?.textContent).toContain("原承诺方 legacy-team 需要人工核对。");
    expect(candidate().textContent).toContain("待核对");
    expect(candidate().querySelectorAll("dd")).toHaveLength(2);
    expect(candidate().querySelectorAll("dd")[1].textContent).toContain("暂无已核实的旧值");
  });
});

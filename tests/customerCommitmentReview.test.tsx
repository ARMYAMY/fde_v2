// @vitest-environment happy-dom
import { act, type ComponentProps } from "react";
import { createRoot, type Root } from "react-dom/client";
import { QueryClient, QueryClientProvider, useQuery } from "@tanstack/react-query";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { CommitmentReviewDraft, ConfirmedCommitmentsInput, CustomerCommitmentRecord, CustomerCommitmentSnapshot } from "../contracts/customerConfirmedCommitments";
import type { VisitMaterialResultReference } from "../contracts/visitMaterialOrganization";
import type { ArchiveDecision } from "../domain/customer/archivePreview";
import type { CandidateReviewRow } from "../src/features/knowledge-pack/candidateRows";

const api = vi.hoisted(() => ({ useQuery: vi.fn(), refetch: vi.fn() }));
vi.mock("../src/providers/trpc", () => ({ trpc: { visitAnalysis: {
  confirmedCommitments: { useQuery: api.useQuery },
} } }));

import { CustomerCommitmentReview, type CommitmentReviewContext } from "../src/features/knowledge-pack/CustomerCommitmentReview";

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
let client: QueryClient | undefined;
async function render(rows: CandidateReviewRow[] = [row()], onReviewChange?: ComponentProps<typeof CustomerCommitmentReview>["onReviewChange"],
  options: Partial<Pick<ComponentProps<typeof CustomerCommitmentReview>, "candidateBindings" | "disabled" | "refValue" | "unavailableCandidateIds">> = {}) {
  await act(async () => root.render(<CustomerCommitmentReview refValue={refValue} rows={rows} readSource={readSource} onReviewChange={onReviewChange} {...options} />));
}
function candidate(index = 0) {
  return host.querySelector(`[data-candidate-id="commitment:customer:${index}"]`)!;
}
async function click(text: string) {
  const button = Array.from(host.querySelectorAll("button")).find(element => element.textContent?.trim() === text);
  expect(button).toBeDefined();
  await act(async () => button!.click());
}
function decisionControl(label: string) {
  const select = Array.from(host.querySelectorAll("select")).find(control =>
    control.getAttribute("aria-labelledby")?.split(/\s+/).some(id => document.getElementById(id)?.textContent === label));
  expect(select).toBeDefined();
  return select!;
}
async function choose(label: string, decision: ArchiveDecision | "") {
  const select = decisionControl(label);
  await act(async () => {
    select.value = decision;
    select.dispatchEvent(new Event("change", { bubbles: true }));
  });
}
async function flushQueries() {
  await act(async () => { await new Promise(resolve => setTimeout(resolve, 0)); });
}

beforeEach(() => {
  vi.clearAllMocks();
  client = undefined;
  api.useQuery.mockReturnValue(query());
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
});
afterEach(async () => {
  await act(async () => root.unmount());
  client?.clear();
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

  it("keeps a delayed prior projection out of the current edited candidate through real TanStack query keys", async () => {
    let resolveOld!: (value: CustomerCommitmentSnapshot) => void;
    const delayed = new Promise<CustomerCommitmentSnapshot>(resolve => { resolveOld = resolve; });
    const nextContent = "编辑后改为提供新的部署安排";
    const next = row(0, nextContent);
    if (next.current.status === "available" && next.current.value.category === "commitment") next.current.value.dueDate = "2027-02-10";
    const newestRecord = record(8, "accepted", nextContent);
    newestRecord.value = { ...newestRecord.value, dueDate: "2027-02-10" };
    const newest = snapshot([newestRecord]);
    const load = vi.fn((input: ConfirmedCommitmentsInput) =>
      input.currentCandidates?.[0]?.value.content === editedContent ? delayed : Promise.resolve(newest));
    api.useQuery.mockImplementation((input: ConfirmedCommitmentsInput, options: object) =>
      useQuery({ queryKey: ["confirmed-commitments", input], queryFn: () => load(input), ...options }));
    client = new QueryClient({ defaultOptions: { queries: { retry: false, refetchOnWindowFocus: false } } });
    const renderQuery = async (rows: CandidateReviewRow[]) => {
      await act(async () => root.render(<QueryClientProvider client={client!}>
        <CustomerCommitmentReview refValue={refValue} rows={rows} readSource={readSource} />
      </QueryClientProvider>));
      await flushQueries();
    };
    await renderQuery([row()]);
    expect(load).toHaveBeenCalledOnce();
    const previousInput = { ...refValue, currentCandidates: [{
      candidateId: "commitment:customer:0", candidateVersion: analysisVersion,
      value: { category: "commitment", content: editedContent, owner: "customer", dueDate: "2027-01-20" },
    }] };
    expect(load).toHaveBeenLastCalledWith(previousInput);
    expect(client.getQueryCache().find({ queryKey: ["confirmed-commitments", previousInput], exact: true })?.queryKey)
      .toEqual(["confirmed-commitments", previousInput]);
    expect(host.textContent).toContain("正在读取授权承诺档案");
    await renderQuery([next]);
    expect(load).toHaveBeenCalledTimes(2);
    const expectedInput = {
      ...refValue, currentCandidates: [{ candidateId: next.candidate.id, candidateVersion: analysisVersion,
        value: { category: "commitment", content: nextContent, owner: "customer", dueDate: "2027-02-10" } }],
    };
    expect(load).toHaveBeenLastCalledWith(expectedInput);
    expect(client.getQueryCache().find({ queryKey: ["confirmed-commitments", expectedInput], exact: true })?.queryKey)
      .toEqual(["confirmed-commitments", expectedInput]);
    expect(candidate().textContent).toContain("重复");
    expect(candidate().querySelector("dd")?.textContent).toContain(nextContent);
    expect(candidate().querySelector("dd")?.textContent).toContain("2027-02-10");

    await act(async () => resolveOld(snapshot([record(8, "accepted", "旧请求返回的客户正式承诺")])));
    await flushQueries();
    expect(host.textContent).not.toContain("旧请求返回的客户正式承诺");
    expect(candidate().querySelector("dd")?.textContent).toContain(nextContent);
    expect(candidate().querySelector("dd")?.textContent).toContain("2027-02-10");
    expect(candidate().textContent).toContain("重复");
    expect(load).toHaveBeenCalledTimes(2);
    expect(client.getQueryData(["confirmed-commitments", expectedInput])).toEqual(newest);
  });

  it("clears all selections and the open preview when the authorized archive snapshot changes", async () => {
    const official = record(8, "accepted", editedContent);
    official.value = { ...official.value, dueDate: "2027-01-10" };
    const saved = snapshot([official]);
    api.useQuery.mockReturnValue(query(saved));
    const notifications: (readonly CommitmentReviewDraft[])[] = [];
    const onChange = (drafts: readonly CommitmentReviewDraft[]) => { notifications.push(drafts); };
    await render([row()], onChange);
    await choose(`${editedContent} · 到期日`, "replace");
    await click("预览档案变更");
    expect(host.querySelector('[aria-label="累计档案预览"]:not([hidden])')?.textContent).toContain("2027-01-20");
    expect(notifications.at(-1)).toEqual([{
      candidateId: row().candidate.id, candidateVersion: analysisVersion,
      operation: "update", targetId: 8, targetVersion: 2, fields: { dueDate: "2027-01-20" },
    }]);

    const updated = { ...saved, archiveSnapshotVersion: "b".repeat(64), items: [{ ...official, version: 3 }] };
    api.useQuery.mockReturnValue(query(updated));
    await render([row()], onChange);
    expect(decisionControl(`${editedContent} · 到期日`).value).toBe("");
    expect(notifications.at(-1)).toEqual([]);
    expect(host.querySelector('[aria-label="累计档案预览"]:not([hidden])')).toBeNull();
    expect(official.value.dueDate).toBe("2027-01-10");
    expect(official.version).toBe(2);
  });

  it.each([
    { canReview: true, canWrite: false }, { canReview: false, canWrite: true },
  ])("disables archive actions for review/write authorization %j", async permissions => {
    api.useQuery.mockReturnValue(query({ ...snapshot(), ...permissions }));
    await render();
    expect(host.querySelector<HTMLFieldSetElement>('fieldset[aria-label="承诺候选处置"]')?.disabled).toBe(true);
    expect(candidate().textContent).toContain("补充");
    expect(host.querySelector('[aria-label="累计档案预览"]:not([hidden])')).toBeNull();
  });

  it("clears an existing preview and its drafts when write authorization is withdrawn on the same archive snapshot", async () => {
    const official = record(8, "accepted", editedContent);
    official.value = { ...official.value, dueDate: "2027-01-10" };
    const saved = snapshot([official]);
    const notifications: (readonly CommitmentReviewDraft[])[] = [];
    const onChange = (drafts: readonly CommitmentReviewDraft[]) => { notifications.push(drafts); };
    api.useQuery.mockReturnValue(query(saved));
    await render([row()], onChange);
    await choose(`${editedContent} · 到期日`, "replace");
    await click("预览档案变更");
    expect(notifications.at(-1)?.[0]?.operation).toBe("update");

    api.useQuery.mockReturnValue(query({ ...saved, canWrite: false }));
    await render([row()], onChange);
    expect(host.querySelector<HTMLFieldSetElement>('fieldset[aria-label="承诺候选处置"]')?.disabled).toBe(true);
    expect(notifications.at(-1)).toEqual([]);
    expect(host.querySelector('[aria-label="累计档案预览"]:not([hidden])')).toBeNull();
    api.useQuery.mockReturnValue(query(saved));
    await render([row()], onChange);
    expect(decisionControl(`${editedContent} · 到期日`).value).toBe("");
    expect(notifications.at(-1)).toEqual([]);
  });

  it("offers evidence addition for a duplicate while withholding date replacement without the target update permission", async () => {
    const duplicate = row();
    duplicate.candidate = { ...duplicate.candidate, evidence: { materialVersion: refValue.version, quote: "新材料再次确认验收清单", start: 0, end: 12 } };
    const date = row(1, "安排验收会议");
    const original = record(8, "accepted", editedContent);
    original.canUpdate = false;
    original.evidenceSource = { candidateId: 48, sourceVisitId: 7, sourceSummaryId: 18 };
    const lockedDate = record(9, "accepted", "安排验收会议");
    lockedDate.canUpdate = false;
    lockedDate.value = { ...lockedDate.value, dueDate: "2027-01-10" };
    api.useQuery.mockReturnValue(query(snapshot([original, lockedDate])));
    const notifications: (readonly CommitmentReviewDraft[])[] = [];
    await render([duplicate, date], drafts => { notifications.push(drafts); }, {
      candidateBindings: [{ candidateId: duplicate.candidate.id, operation: "attach_evidence", targetEntityId: original.id }],
    });

    expect(Array.from(decisionControl(`${editedContent} · 补充证据`).options).map(option => option.value)).toEqual(["", "attach_evidence", "defer"]);
    expect(Array.from(decisionControl("安排验收会议 · 到期日").options).map(option => option.value)).toEqual(["", "defer"]);
    expect(host.textContent).toContain("覆盖操作需要对应修改权限");
    await choose(`${editedContent} · 补充证据`, "attach_evidence");
    expect(notifications.at(-1)).toEqual([{
      candidateId: duplicate.candidate.id, candidateVersion: analysisVersion,
      operation: "attach_evidence", targetId: 8, targetVersion: 2,
    }]);
    await click("预览档案变更");
    const preview = host.querySelector('[aria-label="累计档案预览"]:not([hidden])');
    expect(preview?.textContent).toContain("新增来源");
    expect(preview?.textContent).toContain("新材料再次确认验收清单");
    expect(preview?.textContent?.match(/2027-01-20/g)).toHaveLength(2);
    expect(original.value.dueDate).toBe("2027-01-20");
  });

  it.each([
    { name: "create operation", binding: { operation: "create", targetEntityId: null } },
    { name: "another target", binding: { operation: "attach_evidence", targetEntityId: 9 } },
    { name: "missing metadata", binding: null },
  ])("withholds evidence adoption for $name even when the edited value matches a confirmed commitment", async ({ binding }) => {
    const edited = row();
    const quote = "原候选的独立依据";
    edited.candidate = { ...edited.candidate, evidence: {
      materialVersion: refValue.version, quote, start: 0, end: quote.length,
    } };
    const original = record(8, "accepted", editedContent);
    original.evidenceSource = { candidateId: 48, sourceVisitId: 7, sourceSummaryId: 18 };
    api.useQuery.mockReturnValue(query(snapshot([original])));
    const notifications: (readonly CommitmentReviewDraft[])[] = [];
    await render([edited], drafts => { notifications.push(drafts); }, {
      candidateBindings: binding ? [{ ...binding, candidateId: edited.candidate.id }] : undefined,
    });

    expect(candidate().textContent).toContain("重复");
    expect(candidate().textContent).toContain("原生成承诺0");
    expect(host.querySelector('option[value="attach_evidence"]')).toBeNull();
    expect(Array.from(decisionControl("待核对候选").options).map(option => option.value)).toEqual(["", "defer"]);
    await choose("待核对候选", "defer");
    expect(notifications.at(-1)).toEqual([{
      candidateId: edited.candidate.id, candidateVersion: analysisVersion, operation: "defer",
    }]);
    await click("预览档案变更");
    const preview = host.querySelector('[aria-label="累计档案预览"]:not([hidden])');
    expect(preview?.textContent).toContain("暂无拟变更");
    expect(preview?.textContent).toContain(editedContent);
    expect(preview?.textContent).not.toContain("新增来源");
  });

  it("keeps an unmapped commitment visible and offers only deferral with its fixed identity", async () => {
    const current = row();
    const notifications: (readonly CommitmentReviewDraft[])[] = [];
    await act(async () => root.render(<CustomerCommitmentReview refValue={refValue} rows={[current]}
      readSource={readSource} unavailableCandidateIds={[current.candidate.id]}
      onReviewChange={drafts => { notifications.push(drafts); }} />));

    expect(host.textContent).toContain("此候选缺少唯一存储映射，本轮可暂缓核实。");
    expect(Array.from(decisionControl("新增承诺").options).map(option => option.value)).toEqual(["", "defer"]);
    await choose("新增承诺", "defer");
    expect(notifications.at(-1)).toEqual([{
      candidateId: current.candidate.id, candidateVersion: analysisVersion, operation: "defer",
    }]);
    await click("预览档案变更");
    const preview = host.querySelector('[aria-label="累计档案预览"]:not([hidden])');
    expect(preview?.textContent).toContain("暂无拟变更");
    expect(preview?.textContent).toContain("暂缓项");
    expect(preview?.textContent).toContain(editedContent);
    expect(preview?.textContent).toContain("2027-01-20");
  });

  it("offers independent creation only for an explicitly bound create candidate", async () => {
    const current = row();
    const quote = "原候选的独立新增依据";
    current.candidate = { ...current.candidate, evidence: {
      materialVersion: refValue.version, quote, start: 0, end: quote.length,
    } };
    const notifications: (readonly CommitmentReviewDraft[])[] = [];
    await render([current], drafts => { notifications.push(drafts); }, {
      candidateBindings: [{ candidateId: current.candidate.id, operation: "create", targetEntityId: null }],
    });
    expect(Array.from(decisionControl("新增承诺").options).map(option => option.value)).toEqual(["", "append", "defer"]);
    await choose("新增承诺", "append");
    expect(notifications.at(-1)).toEqual([{
      candidateId: current.candidate.id, candidateVersion: analysisVersion, operation: "create",
    }]);
    await click("预览档案变更");
    expect(host.querySelector('[aria-label="累计档案预览"]:not([hidden])')?.textContent).toContain(editedContent);
  });

  it.each([
    { name: "attach operation", binding: { operation: "attach_evidence", targetEntityId: 8 } },
    { name: "bound create target", binding: { operation: "create", targetEntityId: 8 } },
    { name: "missing metadata", binding: null },
  ])("keeps a no-old-value comparison with $name from becoming an independent creation", async ({ binding }) => {
    const edited = row(0, "最终编辑成一条与已有值完全不同的承诺");
    const original = record(8, "accepted", "原有正式承诺");
    original.evidenceSource = { candidateId: 48, sourceVisitId: 7, sourceSummaryId: 18 };
    api.useQuery.mockReturnValue(query(snapshot([original])));
    const notifications: (readonly CommitmentReviewDraft[])[] = [];
    await render([edited], drafts => { notifications.push(drafts); }, {
      candidateBindings: binding ? [{ ...binding, candidateId: edited.candidate.id }] : undefined,
    });
    expect(candidate().textContent).toContain("无旧值");
    expect(host.textContent).toContain("尚未核实独立新增资格");
    expect(Array.from(decisionControl("新增承诺").options).map(option => option.value)).toEqual(["", "defer"]);
    await choose("新增承诺", "defer");
    expect(notifications.at(-1)).toEqual([{
      candidateId: edited.candidate.id, candidateVersion: analysisVersion, operation: "defer",
    }]);
    await click("预览档案变更");
    const preview = host.querySelector('[aria-label="累计档案预览"]:not([hidden])');
    expect(preview?.textContent).toContain("暂无拟变更");
    expect(preview?.textContent).not.toContain("拟更新为");
  });

  it("retains a read-only NFC comparison but withholds a date update without the server's target association", async () => {
    const edited = row(0, "Cafe\u0301");
    const original = record(8, "accepted", "Café");
    original.value = { ...original.value, dueDate: "2027-01-10" };
    api.useQuery.mockReturnValue(query(snapshot([original])));
    const notifications: (readonly CommitmentReviewDraft[])[] = [];
    await render([edited], drafts => { notifications.push(drafts); }, {
      candidateBindings: [{ candidateId: edited.candidate.id, operation: "create", targetEntityId: null }],
    });
    expect(candidate().textContent).toContain("冲突");
    expect(host.textContent).toContain("更新目标的关联尚待核实");
    expect(Array.from(decisionControl("Café · 到期日").options).map(option => option.value)).toEqual(["", "defer"]);
    await choose("Café · 到期日", "defer");
    expect(notifications.at(-1)).toEqual([{
      candidateId: edited.candidate.id, candidateVersion: analysisVersion, operation: "defer",
    }]);
  });

  it("preserves a date update for differently normalized content when the stored candidate binds the target", async () => {
    const edited = row(0, "Cafe\u0301");
    const original = record(8, "accepted", "Café");
    original.value = { ...original.value, dueDate: "2027-01-10" };
    api.useQuery.mockReturnValue(query(snapshot([original])));
    const notifications: (readonly CommitmentReviewDraft[])[] = [];
    await render([edited], drafts => { notifications.push(drafts); }, {
      candidateBindings: [{ candidateId: edited.candidate.id, operation: "attach_evidence", targetEntityId: original.id }],
    });
    expect(Array.from(decisionControl("Café · 到期日").options).map(option => option.value)).toEqual(["", "replace", "defer"]);
    await choose("Café · 到期日", "replace");
    expect(notifications.at(-1)).toEqual([{
      candidateId: edited.candidate.id, candidateVersion: analysisVersion, operation: "update",
      targetId: original.id, targetVersion: original.version, fields: { dueDate: "2027-01-20" },
    }]);
  });

  it.each([" 2027-01-20", "2027-01-20 "])("keeps the raw date %j for review in both comparison and adoption", async dueDate => {
    const edited = row();
    if (edited.current.status === "available" && edited.current.value.category === "commitment") edited.current.value.dueDate = dueDate;
    const original = record(8, "accepted", editedContent);
    original.value = { ...original.value, dueDate: "2027-01-10" };
    api.useQuery.mockReturnValue(query(snapshot([original])));
    const notifications: (readonly CommitmentReviewDraft[])[] = [];
    await render([edited], drafts => { notifications.push(drafts); }, {
      candidateBindings: [{ candidateId: edited.candidate.id, operation: "create", targetEntityId: null }],
    });
    expect(candidate().textContent).toContain("待核对");
    expect(host.textContent).toContain("最终承诺日期尚待核实");
    expect(Array.from(decisionControl("待核对候选").options).map(option => option.value)).toEqual(["", "defer"]);
    await choose("待核对候选", "defer");
    expect(notifications.at(-1)).toEqual([{
      candidateId: edited.candidate.id, candidateVersion: analysisVersion, operation: "defer",
    }]);
    expect(edited.current).toMatchObject({ value: { dueDate } });
  });

  it("keeps an explicit confirmed target comparison but defers date updates linked to unverified history", async () => {
    const current = row();
    current.existingItemId = 8;
    const quote = "本次固定材料再次确认承诺";
    current.candidate = { ...current.candidate, evidence: {
      materialVersion: refValue.version, quote, start: 0, end: quote.length,
    } };
    const confirmed = record(8, "accepted", editedContent);
    confirmed.value = { ...confirmed.value, dueDate: "2027-01-10" };
    confirmed.evidenceSource = { candidateId: 48, sourceVisitId: 7, sourceSummaryId: 18 };
    const history = record(9, "unverified", editedContent);
    const saved = snapshot([confirmed, history]);
    saved.relatedHistory = [{ candidateId: current.candidate.id, itemIds: [history.id], fingerprintCollisionIds: [] }];
    api.useQuery.mockReturnValue(query(saved));
    const notifications: (readonly CommitmentReviewDraft[])[] = [];
    await render([current], drafts => { notifications.push(drafts); }, {
      candidateBindings: [{ candidateId: current.candidate.id, operation: "attach_evidence", targetEntityId: confirmed.id }],
    });
    expect(candidate().textContent).toContain("冲突");
    expect(candidate().textContent).toContain("2027-01-10");
    expect(host.textContent).toContain("该候选关联的历史承诺尚待核实");
    expect(Array.from(decisionControl(`${editedContent} · 到期日`).options).map(option => option.value)).toEqual(["", "defer"]);
    await choose(`${editedContent} · 到期日`, "defer");
    expect(notifications.at(-1)).toEqual([{
      candidateId: current.candidate.id, candidateVersion: analysisVersion, operation: "defer",
    }]);
  });

  it("still attaches evidence to an explicit confirmed duplicate beside unverified history", async () => {
    const current = row();
    current.existingItemId = 8;
    const quote = "本次固定材料再次确认承诺";
    current.candidate = { ...current.candidate, evidence: {
      materialVersion: refValue.version, quote, start: 0, end: quote.length,
    } };
    const confirmed = record(8, "accepted", editedContent);
    confirmed.evidenceSource = { candidateId: 48, sourceVisitId: 7, sourceSummaryId: 18 };
    const history = record(9, "unverified", editedContent);
    const saved = snapshot([confirmed, history]);
    saved.relatedHistory = [{ candidateId: current.candidate.id, itemIds: [history.id], fingerprintCollisionIds: [] }];
    api.useQuery.mockReturnValue(query(saved));
    const notifications: (readonly CommitmentReviewDraft[])[] = [];
    await render([current], drafts => { notifications.push(drafts); }, {
      candidateBindings: [{ candidateId: current.candidate.id, operation: "attach_evidence", targetEntityId: confirmed.id }],
    });
    expect(candidate().textContent).toContain("重复");
    expect(Array.from(decisionControl(`${editedContent} · 补充证据`).options).map(option => option.value)).toEqual(["", "attach_evidence", "defer"]);
    await choose(`${editedContent} · 补充证据`, "attach_evidence");
    expect(notifications.at(-1)).toEqual([{
      candidateId: current.candidate.id, candidateVersion: analysisVersion, operation: "attach_evidence",
      targetId: confirmed.id, targetVersion: confirmed.version,
    }]);
    await click("预览档案变更");
    expect(host.querySelector('[aria-label="累计档案预览"]:not([hidden])')?.textContent).toContain("新增来源");
  });

  it.each([null, 8])("shows the original unknown owner beside the candidate for hint %s and only allows deferral", async existingItemId => {
    const current = row();
    current.existingItemId = existingItemId;
    const saved = snapshot([record(8, "accepted", editedContent, "legacy-team")]);
    const before = structuredClone(saved);
    api.useQuery.mockReturnValue(query(saved));
    const notifications: (readonly CommitmentReviewDraft[])[] = [];
    await render([current], drafts => { notifications.push(drafts); }, {
      candidateBindings: [{ candidateId: current.candidate.id, operation: "create", targetEntityId: null }],
    });
    expect(candidate().textContent).toContain("待核对");
    expect(candidate().textContent).not.toContain("无旧值");
    const oldValue = candidate().querySelectorAll("dd")[1];
    expect(oldValue.textContent).toContain(editedContent);
    expect(oldValue.textContent).toContain("承诺方待核实（legacy-team）");
    expect(oldValue.textContent).not.toContain("我方");
    expect(Array.from(decisionControl("待核对候选").options).map(option => option.value)).toEqual(["", "defer"]);
    await choose("待核对候选", "defer");
    expect(notifications.at(-1)).toEqual([{
      candidateId: current.candidate.id, candidateVersion: analysisVersion, operation: "defer",
    }]);
    await click("刷新承诺档案并重新比对");
    expect(saved).toEqual(before);
    expect(readSource).not.toHaveBeenCalled();
  });

  it.each(["2026-02-30", "", " "])("shows the raw invalid new date %j for review instead of no-old-value supplementation", async dueDate => {
    const current = row();
    if (current.current.status === "available" && current.current.value.category === "commitment") current.current.value.dueDate = dueDate;
    await render([current]);
    expect(candidate().textContent).toContain("待核对");
    expect(candidate().textContent).toContain("到期日需要人工核对");
    expect(candidate().textContent).not.toContain("无旧值");
    expect(api.useQuery.mock.lastCall?.[0].currentCandidates[0].value.dueDate).toBe(dueDate);
  });

  it("previews owner and date independently while blocking the entire adoption output until every preview-only change is deferred or cancelled", async () => {
    const current = row();
    current.existingItemId = 8;
    const independent = row(1, "独立追加的部署材料承诺");
    const official = record(8, "accepted", editedContent, "us");
    official.value = { ...official.value, dueDate: "2027-01-10" };
    const saved = snapshot([official]);
    const rows = [current, independent];
    const before = structuredClone({ rows, saved });
    const notifications: { drafts: readonly CommitmentReviewDraft[]; context: CommitmentReviewContext | null }[] = [];
    api.useQuery.mockReturnValue(query(saved));
    await render(rows, (drafts, context) => { notifications.push({ drafts, context }); }, {
      candidateBindings: [
        { candidateId: current.candidate.id, operation: "attach_evidence", targetEntityId: official.id },
        { candidateId: independent.candidate.id, operation: "create", targetEntityId: null },
      ],
    });
    const ownerLabel = `${editedContent} · 承诺方`;
    const dateLabel = `${editedContent} · 到期日`;
    const createDraft = { candidateId: independent.candidate.id, candidateVersion: analysisVersion, operation: "create" };
    const deferredDraft = { candidateId: current.candidate.id, candidateVersion: analysisVersion, operation: "defer" };
    const preview = () => host.querySelector('[aria-label="累计档案预览"]:not([hidden])');
    const change = (label: string) => Array.from(preview()?.querySelectorAll("h5") ?? [])
      .find(heading => heading.textContent === label)?.closest("li");
    const hasPreviewWarning = () => Array.from(host.querySelectorAll('[role="status"]'))
      .some(status => status.textContent?.includes("当前选择包含仅供预览"));

    expect(Array.from(decisionControl(ownerLabel).options).map(option => option.value)).toEqual(["", "replace", "defer"]);
    expect(Array.from(decisionControl(dateLabel).options).map(option => option.value)).toEqual(["", "replace", "defer"]);
    await choose("新增承诺", "append");
    expect(notifications.at(-1)?.drafts).toEqual([createDraft]);
    expect(notifications.at(-1)?.context?.archiveSnapshotVersion).toBe(saved.archiveSnapshotVersion);
    await click("覆盖（2 项）");
    expect(decisionControl(ownerLabel).value).toBe("replace");
    expect(decisionControl(dateLabel).value).toBe("replace");
    expect(decisionControl("新增承诺").value).toBe("append");
    expect(notifications.at(-1)).toEqual({ drafts: [], context: null });
    expect(hasPreviewWarning()).toBe(true);
    await click("预览档案变更");
    expect(change(ownerLabel)?.querySelectorAll("dd")[0].textContent).toBe("我方");
    expect(change(ownerLabel)?.querySelectorAll("dd")[1].textContent).toBe("客户方");
    expect(change(dateLabel)?.querySelectorAll("dd")[0].textContent).toBe("2027-01-10");
    expect(change(dateLabel)?.querySelectorAll("dd")[1].textContent).toBe("2027-01-20");
    expect(change(ownerLabel)?.textContent).toContain("仅供预览，当前不支持保存此变更。");
    expect(change(dateLabel)?.textContent).toContain("仅供预览，当前不支持保存此变更。");

    await choose(ownerLabel, "defer");
    expect(decisionControl(dateLabel).value).toBe("replace");
    expect(change(ownerLabel)).toBeUndefined();
    expect(change(dateLabel)).toBeDefined();
    expect(notifications.at(-1)).toEqual({ drafts: [], context: null });
    await choose(dateLabel, "");
    expect(notifications.at(-1)?.drafts).toEqual([deferredDraft, createDraft]);
    expect(notifications.at(-1)?.context).not.toBeNull();
    expect(hasPreviewWarning()).toBe(false);
    await choose(ownerLabel, "");
    expect(notifications.at(-1)?.drafts).toEqual([createDraft]);
    await choose(dateLabel, "replace");
    expect(decisionControl(ownerLabel).value).toBe("");
    expect(notifications.at(-1)).toEqual({ drafts: [], context: null });
    expect(hasPreviewWarning()).toBe(true);
    await choose(dateLabel, "defer");
    await choose(ownerLabel, "defer");
    expect(notifications.at(-1)?.drafts).toEqual([deferredDraft, createDraft]);
    expect(notifications.at(-1)?.context?.archiveSnapshotVersion).toBe(saved.archiveSnapshotVersion);
    expect(hasPreviewWarning()).toBe(false);
    await click("退出预览");
    expect(preview()).toBeNull();
    expect(decisionControl(ownerLabel).value).toBe("defer");
    expect(decisionControl(dateLabel).value).toBe("defer");
    expect({ rows, saved }).toEqual(before);
    expect(readSource).not.toHaveBeenCalled();
  });

  it.each(["unlinked", "unknown_owner", "missing_mapping", "locked_target", "related_history", "invalid_version", "invalid_date"] as const)(
    "keeps owner-field replacement unavailable for %s instead of relaxing existing guards", async scenario => {
      const current = row();
      current.existingItemId = scenario === "unlinked" ? null : 8;
      const official = record(8, "accepted", editedContent, scenario === "unknown_owner" ? "legacy-team" : "us");
      official.value = { ...official.value, dueDate: "2027-01-10" };
      if (scenario === "locked_target") official.canUpdate = false;
      if (scenario === "invalid_version") official.version = -1;
      if (scenario === "invalid_date" && current.current.status === "available" && current.current.value.category === "commitment") {
        current.current.value.dueDate = "2027-02-30";
      }
      const saved = snapshot([official]);
      if (scenario === "related_history") {
        saved.relatedHistory = [{ candidateId: current.candidate.id, itemIds: [9], fingerprintCollisionIds: [] }];
      }
      const before = structuredClone({ current, saved });
      const notifications: { drafts: readonly CommitmentReviewDraft[]; context: CommitmentReviewContext | null }[] = [];
      api.useQuery.mockReturnValue(query(saved));
      await render([current], (drafts, context) => { notifications.push({ drafts, context }); }, {
        candidateBindings: [{ candidateId: current.candidate.id, operation: "attach_evidence", targetEntityId: official.id }],
        unavailableCandidateIds: scenario === "missing_mapping" ? [current.candidate.id] : [],
      });
      expect(host.querySelector('option[value="replace"]')).toBeNull();
      const controls = Array.from(host.querySelectorAll("select"));
      expect(controls.length).toBeGreaterThan(0);
      for (const control of controls) {
        expect(Array.from(control.options).map(option => option.value)).toEqual(["", "defer"]);
        await act(async () => {
          control.value = "defer";
          control.dispatchEvent(new Event("change", { bubbles: true }));
        });
      }
      expect(notifications.at(-1)?.drafts).toEqual([{
        candidateId: current.candidate.id, candidateVersion: analysisVersion, operation: "defer",
      }]);
      await click("预览档案变更");
      const preview = host.querySelector('[aria-label="累计档案预览"]:not([hidden])');
      expect(preview?.textContent).toContain("暂无拟变更");
      expect(preview?.textContent).not.toContain("仅供预览，当前不支持保存此变更。");
      expect({ current, saved }).toEqual(before);
      expect(readSource).not.toHaveBeenCalled();
    },
  );

  it.each(["refresh", "snapshot", "material", "analysis", "permissions"] as const)(
    "clears owner/date preview selections and blocked output after %s changes", async scenario => {
      const current = row();
      current.existingItemId = 8;
      const official = record(8, "accepted", editedContent, "us");
      official.value = { ...official.value, dueDate: "2027-01-10" };
      const saved = snapshot([official]);
      const before = structuredClone({ current, saved });
      const notifications: { drafts: readonly CommitmentReviewDraft[]; context: CommitmentReviewContext | null }[] = [];
      const onChange = (drafts: readonly CommitmentReviewDraft[], context: CommitmentReviewContext | null) => { notifications.push({ drafts, context }); };
      const bindings = [{ candidateId: current.candidate.id, operation: "attach_evidence", targetEntityId: official.id }];
      api.useQuery.mockReturnValue(query(saved));
      await render([current], onChange, { candidateBindings: bindings });
      await click("全部覆盖");
      await click("预览档案变更");
      expect(notifications.at(-1)).toEqual({ drafts: [], context: null });
      expect(host.querySelector('[aria-label="累计档案预览"]:not([hidden])')).not.toBeNull();
      let nextRef = refValue;
      let nextRow = current;
      if (scenario === "refresh") {
        await click("刷新承诺档案并重新比对");
        expect(api.refetch).toHaveBeenCalledOnce();
      } else {
        const next = structuredClone(saved);
        if (scenario === "snapshot") next.archiveSnapshotVersion = "b".repeat(64);
        if (scenario === "material") {
          nextRef = { ...refValue, version: 3, summaryId: 36 };
          Object.assign(next, nextRef);
          nextRow = { ...current, summaryId: nextRef.summaryId };
        }
        if (scenario === "analysis") {
          next.analysisVersion = analysisVersion + 1;
          nextRow = { ...current, analysisVersion: next.analysisVersion };
        }
        if (scenario === "permissions") next.canWrite = false;
        api.useQuery.mockReturnValue(query(next));
        await render([nextRow], onChange, { candidateBindings: bindings, refValue: nextRef });
      }
      expect(host.querySelector('[aria-label="累计档案预览"]:not([hidden])')).toBeNull();
      expect(Array.from(host.querySelectorAll("select")).every(control => control.value === "")).toBe(true);
      expect(notifications.at(-1)?.drafts).toEqual([]);
      expect(Array.from(host.querySelectorAll('[role="status"]')).some(status => status.textContent?.includes("当前选择包含仅供预览"))).toBe(false);
      if (scenario === "permissions") {
        expect(host.querySelector<HTMLFieldSetElement>('fieldset[aria-label="承诺候选处置"]')?.disabled).toBe(true);
        expect(notifications.at(-1)?.context).toBeNull();
        api.useQuery.mockReturnValue(query(saved));
        await render([current], onChange, { candidateBindings: bindings });
        expect(decisionControl(`${editedContent} · 承诺方`).value).toBe("");
        expect(decisionControl(`${editedContent} · 到期日`).value).toBe("");
        expect(notifications.at(-1)?.drafts).toEqual([]);
      }
      expect({ current, saved }).toEqual(before);
      expect(readSource).not.toHaveBeenCalled();
    },
  );
});

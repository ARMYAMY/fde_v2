import { useCallback, useEffect, useRef, useState } from "react";
import { Link, useLocation, useNavigate } from "react-router";
import mammoth from "mammoth";
import { trpc, type RouterOutputs } from "@/providers/trpc";
import { useAuth } from "@/hooks/useAuth";
import { createBusinessId } from "@/lib/businessId";
import { MAX_VISIT_MATERIAL_LENGTH } from "@contracts/visitMaterials";
import { VisitSummarySchema } from "@contracts/visitAnalysis";
import { commitmentReviewInput } from "@contracts/customerConfirmedCommitments";
import type { CommitmentReviewDecision, CommitmentReviewInput } from "@contracts/customerConfirmedCommitments";
import type { VisitMaterialResultReference } from "@contracts/visitMaterialOrganization";
import { KnowledgePackReview } from "./KnowledgePackReview";
import { invalidReviewNumbers } from "./reviewFields";
import { materialReturnPath, materialReviewPath, type MaterialContext } from "./materialContext";
import { CustomerCommitmentReview } from "@/features/knowledge-pack/CustomerCommitmentReview";
import { buildCandidateReviewRows, type CandidateReviewRow } from "@/features/knowledge-pack/candidateRows";
import type { ReviewPath } from "./reviewFields";

const buttonClass = "rounded-lg bg-[#ed1c24] px-4 py-2 text-sm text-white disabled:opacity-50";
const inputClass = "w-full min-w-0 rounded-lg border border-zinc-200 p-3 text-sm disabled:bg-zinc-50";
function readDraft(key: string): Record<string, unknown> | null {
  try { const value = JSON.parse(localStorage.getItem(key) || "null"); return value && typeof value === "object" ? value : null; }
  catch { return null; }
}
function storeDraft(key: string, value: object) {
  try { localStorage.setItem(key, JSON.stringify(value)); return true; } catch { return false; }
}
function removeDraft(key: string) { try { localStorage.removeItem(key); } catch { /* Keep server result authoritative. */ } }
function requestId(key: string) {
  const prior = readDraft(key)?.requestId;
  const id = typeof prior === "string" && /^[a-f\d-]{36}$/i.test(prior) ? prior : createBusinessId();
  storeDraft(key, { requestId: id });
  return id;
}
function Failure({ message, retry }: { message: string; retry?: () => void }) {
  return <div role="alert" className="rounded-lg border border-red-200 bg-red-50 p-4 text-sm text-red-700">
    {message}{retry && <button type="button" className="ml-3 underline" onClick={retry}>重新读取</button>}
  </div>;
}

export function ExistingVisitRecording({ context }: { context: MaterialContext }) {
  const { user } = useAuth();
  const key = `${user?.id}:${context.kind}:${JSON.stringify(context.ref)}`;
  return <main className="mx-auto w-full max-w-6xl space-y-5 p-4 sm:p-6">
    <header><h1 className="text-2xl font-bold">知识包生成</h1><p className="mt-2 text-sm text-zinc-500">继续处理原拜访，客户和材料版本保持固定；打开页面不会调用 AI。</p></header>
    {context.kind === "append" ? <AppendMaterials key={key} context={context} userId={user?.id ?? 0} />
      : <RegisteredMaterial key={key} context={context} userId={user?.id ?? 0} />}
  </main>;
}

function RegisteredMaterial({ context, userId }: { context: Extract<MaterialContext, { kind: "review" }>; userId: number }) {
  const query = trpc.visitAnalysis.getMaterialBatch.useQuery(context.ref, {
    retry: false, staleTime: 0, gcTime: 0,
    refetchInterval: value => value.state.data?.status === "organizing" ? 1500 : false,
  });
  const organize = trpc.visitAnalysis.organizeMaterialBatch.useMutation();
  const lock = useRef(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [id] = useState(() => requestId(`fde-material-request:${userId}:${JSON.stringify(context.ref)}`));
  const navigate = useNavigate();
  const location = useLocation();
  const material = query.data;
  useEffect(() => {
    if (!material || (context.taskId && context.taskId !== material.taskId) || (context.resultId && context.resultId !== material.resultId)) return;
    const params = new URLSearchParams(location.search);
    let changed = false;
    if (!context.taskId && material.taskId != null) { params.set("taskId", String(material.taskId)); changed = true; }
    if (!context.resultId && material.resultId != null) { params.set("resultId", String(material.resultId)); changed = true; }
    if (changed) navigate({ pathname: location.pathname, search: `?${params}` }, { replace: true });
  }, [material, context.taskId, context.resultId, location.search, location.pathname, navigate]);
  async function start() {
    if (lock.current || !material) return;
    lock.current = true; setBusy(true); setError("");
    try {
      const task = await organize.mutateAsync({ ...context.ref, requestId: id,
        ...(material.status === "failed" && material.taskVersion != null ? { expectedTaskVersion: material.taskVersion } : {}) });
      const params = new URLSearchParams(location.search);
      params.set("taskId", String(task.taskId));
      navigate({ pathname: location.pathname, search: `?${params}` }, { replace: true });
      await query.refetch();
    } catch (failure) { setError(failure instanceof Error ? failure.message : "整理失败，请从原记录重试。"); }
    finally { lock.current = false; setBusy(false); }
  }
  if (query.isLoading) return <p role="status">正在恢复原拜访材料…</p>;
  if (query.error) return <Failure message={query.error.message} retry={() => void query.refetch()} />;
  if (!material) return <Failure message="未找到指定材料，不会改为新建拜访。" />;
  if ((context.taskId && context.taskId !== material.taskId) || (context.resultId && context.resultId !== material.resultId))
    return <Failure message="链接中的任务或结果与本批材料不一致，请从原拜访重新进入。" />;
  const back = materialReturnPath(context, material.visit);
  return <>
    <Link to={back} className="text-sm text-zinc-600 underline">返回原客户拜访</Link>
    <section className="space-y-3 rounded-xl border border-zinc-200 bg-white p-4 sm:p-5">
      <h2 className="font-semibold">{material.visit.name} · 原拜访资料</h2>
      <p className="text-sm text-zinc-500">拜访 {context.ref.visitId} · 批次 {context.ref.batchId} · 登记版本 {context.ref.version}</p>
      <p className="text-sm">参与人：{material.participants || "未记录"}</p>
      <div role="region" aria-label={`登记版本 ${context.ref.version} 原文`} tabIndex={0} className="max-h-80 overflow-auto whitespace-pre-wrap break-words rounded-lg bg-zinc-50 p-4 text-sm">{material.content}</div>
      {error && <Failure message={error} />}
      {material.status === "organizing" && <p role="status">正在整理… {material.progress}%</p>}
      {material.status === "failed" && <p role="alert">整理失败，可以从原任务重试，不会新增拜访。</p>}
      {!material.canOrganize && <p className="text-sm text-zinc-500">当前账号可以查看原文，无权发起整理。</p>}
      {material.canOrganize && (material.status === "pending" || material.status === "failed") && <button type="button" className={buttonClass}
        disabled={busy || !material.content.trim()} onClick={() => void start()}>{busy ? "正在提交…" : material.status === "failed" ? "重试整理这版资料" : "整理并预览"}</button>}
      {material.canOrganize && <Link className="ml-4 text-sm underline" to={`/process-recording?${new URLSearchParams({
        customerGroupId: String(context.ref.customerGroupId), visitId: String(context.ref.visitId), action: "append", returnTo: back,
      })}`}>为本次拜访补录资料</Link>}
    </section>
    {material.status === "done" && material.taskId != null && material.resultId != null && <ResultReview
      key={`${userId}:${material.taskId}:${material.resultId}`} userId={userId} back={back}
      refValue={{ ...context.ref, taskId: material.taskId, summaryId: material.resultId }} />}
    {material.status === "done" && (material.taskId == null || material.resultId == null) && <Failure message="这版材料已整理，但结果引用不完整，请联系管理员。" />}
  </>;
}

function ResultReview({ refValue, userId, back }: { refValue: VisitMaterialResultReference; userId: number; back: string }) {
  const query = trpc.visitAnalysis.materialResult.useQuery(refValue, { retry: false, staleTime: 0, gcTime: 0 });
  if (query.isLoading) return <p role="status">正在读取本次整理结果…</p>;
  if (query.error && !query.data) return <Failure message={query.error.message} retry={() => void query.refetch()} />;
  return query.data ? <ResultEditor value={query.data} refValue={refValue} userId={userId} back={back}
    readLatest={async () => {
      const result = await query.refetch();
      if (result.error) throw result.error;
      if (!result.data) throw Error("未能读取最新核对结果，当前草稿仍保留。");
      return result.data;
    }} /> : null;
}

type MaterialResult = RouterOutputs["visitAnalysis"]["materialResult"];
function candidatePaths(rows: readonly CandidateReviewRow[]) {
  const paths = new Map<string, ReviewPath>();
  for (const row of rows) {
    if (row.current.status === "available") paths.set(row.candidate.id, row.current.path);
  }
  return paths;
}

function ResultEditor({ value, refValue, userId, back, readLatest }: {
  value: RouterOutputs["visitAnalysis"]["materialResult"]; refValue: VisitMaterialResultReference; userId: number; back: string;
  readLatest: () => Promise<MaterialResult>;
}) {
  const key = `fde-material-review:${userId}:${JSON.stringify(refValue)}`;
  const pendingKey = `fde-material-acceptance:${userId}:${JSON.stringify(refValue)}`;
  const [pending, setPending] = useState<CommitmentReviewInput | null>(() => {
    const parsed = commitmentReviewInput.safeParse(readDraft(pendingKey)?.request);
    if (!parsed.success || !Object.entries(refValue).every(([name, id]) => parsed.data[name as keyof VisitMaterialResultReference] === id)) return null;
    return parsed.data;
  });
  const [initial] = useState(() => {
    const draft = readDraft(key), parsed = VisitSummarySchema.safeParse(draft?.summary);
    return parsed.success && typeof draft?.token === "string" ? { summary: parsed.data, token: draft.token } : { summary: value.summary, token: value.reviewToken };
  });
  const [summary, setSummary] = useState<object>(initial.summary);
  const [knownOriginPaths, setKnownOriginPaths] = useState(() => candidatePaths(buildCandidateReviewRows(value, initial.summary)));
  const [token, setToken] = useState(initial.token);
  const [taskVersion, setTaskVersion] = useState(value.taskVersion);
  const [latest, setLatest] = useState<MaterialResult | null>(null);
  const [numbers, setNumbers] = useState<Record<string, string>>({});
  const [draftSaved, setDraftSaved] = useState(true);
  const [error, setError] = useState("");
  const [saved, setSaved] = useState(false);
  const [busy, setBusy] = useState(false);
  const [prepared, setPrepared] = useState<{ identity: string; request: CommitmentReviewInput } | null>(null);
  const [adopted, setAdopted] = useState<{ accepted: number; deferred: number } | null>(null);
  const [selectionEpoch, setSelectionEpoch] = useState(0);
  const lock = useRef(false);
  const save = trpc.visitAnalysis.reviewMaterialResult.useMutation();
  const accept = trpc.candidate.reviewCommitments.useMutation();
  const projectionQuery = trpc.candidate.materialCandidates.useQuery(refValue, { retry: false, staleTime: 0, gcTime: 0 });
  const utils = trpc.useUtils();
  const parsedSummary = VisitSummarySchema.safeParse(summary);
  const candidateRows = buildCandidateReviewRows(value, parsedSummary.success ? parsedSummary.data : null, knownOriginPaths);
  const projection = projectionQuery.error || projectionQuery.isFetching ? null : projectionQuery.data;
  const selectionIdentity = JSON.stringify([userId, refValue, value.analysisVersion, value.candidates,
    token, value.reviewToken, taskVersion, value.taskVersion, value.canReview, summary, numbers, projection, busy, !!pending, selectionEpoch]);
  const ready = prepared?.identity === selectionIdentity && !invalidReviewNumbers(numbers) ? prepared.request : null;
  const readSource = useCallback(() => utils.client.visitAnalysis.getMaterialBatch.query({
    customerGroupId: refValue.customerGroupId, visitId: refValue.visitId, batchId: refValue.batchId, version: refValue.version,
  }), [utils.client, userId, refValue.customerGroupId, refValue.visitId, refValue.batchId, refValue.version]);
  async function compareLatest() {
    if (lock.current) return;
    lock.current = true; setBusy(true); setError("");
    try { setLatest(await readLatest()); }
    catch (failure) { setError(failure instanceof Error ? failure.message : "读取失败，当前草稿仍保留。"); }
    finally { lock.current = false; setBusy(false); }
  }
  function acceptLatest(useServerSummary: boolean) {
    if (lock.current || pending || !latest?.canReview) return;
    const next = useServerSummary ? latest.summary : summary;
    setSummary(next); setToken(latest.reviewToken); setTaskVersion(latest.taskVersion);
    if (useServerSummary) {
      setNumbers({});
      setKnownOriginPaths(candidatePaths(buildCandidateReviewRows(latest, latest.summary)));
    }
    setSaved(false); setAdopted(null); setError("");
    setDraftSaved(storeDraft(key, { summary: next, token: latest.reviewToken }));
    setLatest(null);
  }
  async function submit() {
    const parsed = VisitSummarySchema.safeParse(summary);
    if (lock.current || pending || !value.canReview || !parsed.success || invalidReviewNumbers(numbers)) return;
    lock.current = true; setBusy(true); setError("");
    try {
      const result = await save.mutateAsync({ ...refValue, expectedTaskVersion: taskVersion, expectedReviewToken: token, summary: parsed.data });
      setToken(result.reviewToken); setSaved(true); removeDraft(key);
      await Promise.all([utils.visitAnalysis.materialResult.invalidate(refValue),
        utils.visitAnalysis.listMaterialBatches.invalidate({ customerGroupId: refValue.customerGroupId, visitId: refValue.visitId })])
        .catch(() => setError("结果已保存，列表刷新未完成；返回原拜访后可重新读取。"));
    } catch (failure) { setError(failure instanceof Error ? failure.message : "保存失败，当前修改已保留。"); }
    finally { lock.current = false; setBusy(false); }
  }
  async function submitAcceptance(request: CommitmentReviewInput) {
    if (lock.current || !value.canReview) return;
    const requestStored = storeDraft(pendingKey, { request });
    lock.current = true; setBusy(true); setError(""); setPending(request);
    try {
      const receipt = await accept.mutateAsync(request);
      setSummary(request.summary); setToken(receipt.reviewToken); setSaved(true);
      setNumbers({}); setLatest(null); setDraftSaved(true);
      setAdopted({ accepted: receipt.decisions.filter(decision => decision.operation !== "defer").length,
        deferred: receipt.decisions.filter(decision => decision.operation === "defer").length });
      setPending(null); setPrepared(null); setSelectionEpoch(previous => previous + 1);
      removeDraft(pendingKey); removeDraft(key);
      await Promise.all([
        utils.visitAnalysis.materialResult.invalidate(refValue), utils.candidate.materialCandidates.invalidate(refValue),
        utils.visitAnalysis.confirmedCommitments.invalidate(),
        utils.actionItem.confirmedArchive.invalidate({ groupId: refValue.customerGroupId }),
        utils.actionItem.commitmentSource.invalidate(), utils.actionItem.list.invalidate({ customerGroupId: refValue.customerGroupId }),
        utils.actionItem.listByVisit.invalidate({ visitId: refValue.visitId }), utils.candidate.inbox.invalidate(),
        utils.actionItem.myStats.invalidate(), utils.actionItem.listMyTasks.invalidate(),
        utils.visitAnalysis.listMaterialBatches.invalidate({ customerGroupId: refValue.customerGroupId, visitId: refValue.visitId }),
      ]).catch(() => setError("采用结果已保存，部分列表刷新未完成，请重新读取原记录。"));
    } catch (failure) {
      setError(`${failure instanceof Error ? failure.message : "采用结果尚未确认。"} ${requestStored
        ? "原采用请求和核对草稿已保留，可核对原采用请求。"
        : "原采用请求已保留在当前页面，浏览器存储不可用，可在本页核对原采用请求。"}`);
    } finally { lock.current = false; setBusy(false); }
  }
  async function restartAcceptanceReview() {
    if (lock.current) return;
    lock.current = true; setBusy(true); setError("");
    try {
      const [result, candidates] = await Promise.all([readLatest(), projectionQuery.refetch()]);
      if (candidates.error) throw candidates.error;
      setLatest(result); setPending(null); setPrepared(null); setSelectionEpoch(previous => previous + 1);
      removeDraft(pendingKey);
    } catch (failure) { setError(failure instanceof Error ? failure.message : "重新读取失败，原请求及草稿仍保留。"); }
    finally { lock.current = false; setBusy(false); }
  }
  return <section aria-label="原拜访核对结果" className="space-y-4">
    <h2 className="text-lg font-semibold">本次整理结果核对</h2>
    <p className="text-sm text-zinc-500">核对草稿可保存到原拜访。选择承诺处置后，可确认采用并更新累计档案。</p>
    {token !== value.reviewToken && !saved && <p role="alert">服务端结果已有变化，旧草稿仍保留；请读取最新结果，核对后再保存。</p>}
    {!value.canReview && <p className="text-sm text-zinc-500">当前账号仅可查看，无权保存核对结果。</p>}
    <div role="region" aria-label="本地核对草稿"><KnowledgePackReview value={summary} disabled={busy || !!pending || !value.canReview} numberDrafts={numbers} draftSaved={draftSaved}
      onChange={(next, drafts) => { setSummary(next); setNumbers(drafts); setSaved(false); setAdopted(null); setPrepared(null); setDraftSaved(storeDraft(key, { summary: next, token })); }} /></div>
    {value.canReview && <button type="button" className="text-sm underline disabled:opacity-50" disabled={busy} onClick={() => void compareLatest()}>读取最新结果进行核对</button>}
    {latest && <section aria-label="最新服务端核对结果" className="space-y-3 rounded-lg border border-amber-200 bg-amber-50 p-4">
      <h3 className="font-semibold">最新服务端结果（只读）</h3>
      <p className="text-sm">上方草稿仍保留。请先将需要保留的他人修改合入上方草稿；选择继续使用草稿后，将提交上方完整内容。</p>
      <KnowledgePackReview value={latest.summary} disabled numberDrafts={{}} draftSaved onChange={() => {}} />
      {!latest.canReview && <p role="alert">当前已无核对权限，草稿保留，但不能继续保存。</p>}
      <div className="flex flex-wrap gap-3">
        <button type="button" className="text-sm underline disabled:opacity-50" disabled={busy || !!pending || !latest.canReview} onClick={() => acceptLatest(true)}>采用最新结果，替换本地草稿</button>
        <button type="button" className="text-sm underline disabled:opacity-50" disabled={busy || !!pending || !latest.canReview || invalidReviewNumbers(numbers)} onClick={() => acceptLatest(false)}>已核对并合并，使用当前草稿</button>
      </div>
    </section>}
    {projectionQuery.error && <Failure message={projectionQuery.error.message} retry={() => void projectionQuery.refetch()} />}
    <CustomerCommitmentReview key={selectionIdentity} refValue={refValue} rows={candidateRows} readSource={readSource}
      summary={parsedSummary.success ? parsedSummary.data : null} disabled={busy || !!pending || !projection || !value.canReview || token !== value.reviewToken}
      candidateBindings={projection?.items}
      processedCandidateIds={projection?.items.filter(item => item.status === "accepted" || item.status === "rejected").map(item => item.candidateId)}
      unavailableCandidateIds={projection?.items.filter(item => item.version == null || !item.hasFixedBinding).map(item => item.candidateId)}
      onReviewChange={(drafts, context) => {
        if (!context || !projection || !parsedSummary.success || drafts.length === 0) { setPrepared(null); return; }
        const decisions: CommitmentReviewDecision[] = [];
        for (const draft of drafts) {
          const candidate = projection.items.find(item => item.candidateId === draft.candidateId);
          if (candidate?.status === "pending" && candidate.version != null
            && (draft.operation === "defer" || candidate.hasFixedBinding === true)) {
            if ((draft.operation === "create" && (candidate.operation !== "create" || candidate.targetEntityId !== null))
              || (draft.operation === "attach_evidence"
                && (candidate.operation !== "attach_evidence" || candidate.targetEntityId !== draft.targetId))) {
              setPrepared(null); return;
            }
            decisions.push({ ...draft, expectedCandidateVersion: candidate.version });
          } else if (draft.operation === "defer" && candidate?.status === "unmapped") {
            decisions.push(draft);
          } else { setPrepared(null); return; }
        }
        const parsed = commitmentReviewInput.safeParse({ ...refValue, analysisVersion: value.analysisVersion,
          expectedTaskVersion: taskVersion, expectedReviewToken: token, summary: parsedSummary.data,
          archiveSnapshotVersion: context.archiveSnapshotVersion, decisions });
        setPrepared(parsed.success ? { identity: selectionIdentity, request: parsed.data } : null);
      }} />
    <details className="rounded-lg border border-zinc-200 bg-white p-4"><summary className="text-sm">查看原始生成结果与候选来源（只读）</summary>
      <pre className="mt-3 max-h-80 overflow-auto whitespace-pre-wrap break-words text-xs">{JSON.stringify({ summary: value.generatedSummary, candidates: value.candidates, delta: value.delta }, null, 2)}</pre>
    </details>
    {error && <Failure message={error} />}
    {saved && <p role="status" className="text-sm text-green-700">已保存到原拜访，拜访记录数量不变。</p>}
    {adopted && <p role="status" className="text-sm text-green-700">已采用 {adopted.accepted} 项，暂缓 {adopted.deferred} 项，已保存到原拜访。</p>}
    {pending && <div className="space-y-2 rounded-lg border border-amber-200 bg-amber-50 p-3 text-sm">
      <p role="status">有一笔采用请求待核对，原请求与核对草稿已保留。</p>
      <div className="flex flex-wrap gap-4">
        <button type="button" className={buttonClass} disabled={busy || !value.canReview} onClick={() => void submitAcceptance(pending)}>核对原采用请求</button>
        <button type="button" className="underline disabled:opacity-50" disabled={busy} onClick={() => void restartAcceptanceReview()}>保留草稿并重新核对</button>
      </div>
    </div>}
    <div className="flex flex-wrap gap-4">
      {value.canReview && <button type="button" className={buttonClass} disabled={busy || !!pending || !ready} onClick={() => { if (ready) void submitAcceptance(ready); }}>确认采用并保存</button>}
      {value.canReview && <button type="button" className={buttonClass} disabled={busy || !!pending || invalidReviewNumbers(numbers)} onClick={() => void submit()}>{busy ? "保存中…" : "确认并保存到原拜访"}</button>}
      <Link className="text-sm underline" to={back}>返回原客户拜访</Link></div>
  </section>;
}

function AppendMaterials({ context, userId }: { context: Extract<MaterialContext, { kind: "append" }>; userId: number }) {
  const query = trpc.visitAnalysis.listMaterialBatches.useQuery(context.ref, { retry: false, staleTime: 0 });
  const save = trpc.visitAnalysis.appendVisitMaterials.useMutation();
  const key = `fde-material-append:${userId}:${context.ref.customerGroupId}:${context.ref.visitId}`;
  const [initial] = useState(() => readDraft(key));
  const [id] = useState(() => typeof initial?.submissionId === "string" ? initial.submissionId : createBusinessId());
  const [form, setForm] = useState(() => ({
    content: typeof initial?.content === "string" ? initial.content : "",
    participants: typeof initial?.participants === "string" ? initial.participants : "",
    fileName: typeof initial?.fileName === "string" ? initial.fileName : "",
  }));
  const formRef = useRef(form);
  const { content, participants, fileName } = form;
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const [reading, setReading] = useState(false);
  const [draftSaved, setDraftSaved] = useState(true);
  const lock = useRef(false);
  const fileRead = useRef(0);
  useEffect(() => () => { fileRead.current++; }, []);
  const navigate = useNavigate();
  function update(next: { content?: string; participants?: string; fileName?: string }) {
    const complete = { ...formRef.current, ...next };
    formRef.current = complete;
    setForm(complete);
    setDraftSaved(storeDraft(key, { submissionId: id, ...complete }));
  }
  async function readFile(file: File) {
    const current = ++fileRead.current; setError(""); setReading(true);
    try {
      if (!/\.(txt|md|docx)$/i.test(file.name) || file.size > 10 * 1024 * 1024) throw Error("请上传10MB以内的txt、md或docx文字资料；录音需先完成转写。");
      const text = /\.docx$/i.test(file.name) ? (await mammoth.extractRawText({ arrayBuffer: await file.arrayBuffer() })).value : await file.text();
      if (!text.trim() || text.length > MAX_VISIT_MATERIAL_LENGTH) throw Error("资料为空或正文超过允许长度。");
      if (current === fileRead.current) update({ content: text, fileName: file.name });
    } catch (failure) { if (current === fileRead.current) setError(failure instanceof Error ? failure.message : "读取文件失败"); }
    finally { if (current === fileRead.current) setReading(false); }
  }
  async function submit() {
    if (lock.current || reading || !content.trim() || !query.data?.canOrganize) return;
    lock.current = true; setBusy(true); setError("");
    try {
      const result = await save.mutateAsync({ ...context.ref, submissionId: id, content, ...(fileName ? { fileName } : {}), ...(participants ? { participants } : {}) });
      removeDraft(key);
      navigate(materialReviewPath(result, materialReturnPath(context, query.data.visit)), { replace: true });
    } catch (failure) { setError(failure instanceof Error ? failure.message : "保存失败，资料仍保留，可重试原提交。"); }
    finally { lock.current = false; setBusy(false); }
  }
  if (query.isLoading) return <p role="status">正在读取原拜访…</p>;
  if (query.error) return <Failure message={query.error.message} retry={() => void query.refetch()} />;
  if (!query.data) return <Failure message="未找到原拜访，不能保存补录资料。" />;
  return <>
    <Link to={materialReturnPath(context, query.data.visit)} className="text-sm underline">返回原客户拜访</Link>
    <section className="space-y-4 rounded-xl border border-zinc-200 bg-white p-4 sm:p-5">
      <h2 className="font-semibold">{query.data.visit.name} · 补录本次拜访资料</h2>
      <p className="text-sm text-zinc-500">保存为新的材料批次，保留旧版，不创建新拜访、不调用模型。录音请先完成转写再补录。</p>
      {!query.data.canOrganize && <p role="alert">当前账号无权补录资料。</p>}
      <label className="block text-sm">文字资料文件<input aria-label="补录文字资料文件" type="file" accept=".txt,.md,.docx" disabled={busy || !query.data.canOrganize}
        onChange={event => { const file = event.currentTarget.files?.[0]; if (file) void readFile(file); }} /></label>
      <label className="block space-y-2 text-sm">参与人<input className={inputClass} value={participants} maxLength={500} disabled={busy || !query.data.canOrganize} onChange={event => update({ participants: event.target.value })} /></label>
      <label className="block space-y-2 text-sm">补录资料正文<textarea className={inputClass} rows={12} maxLength={MAX_VISIT_MATERIAL_LENGTH} value={content} disabled={busy || reading || !query.data.canOrganize} onChange={event => update({ content: event.target.value })} /></label>
      {fileName && <p className="text-xs text-zinc-500">来源文件：{fileName}（仅保存提取正文及文件名）</p>}
      {reading && <p role="status">正在读取文字资料…</p>}
      {!draftSaved && <p role="alert">浏览器草稿未能保存，请保留原资料后再离开。</p>}
      {error && <Failure message={error} />}
      <button type="button" className={buttonClass} disabled={busy || reading || !content.trim() || !query.data.canOrganize} onClick={() => void submit()}>{busy ? "保存中…" : "保存为新批次"}</button>
    </section>
  </>;
}

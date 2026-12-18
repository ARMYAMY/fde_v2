// Customer entry adapted from Leoooolily's #209 asset fa08230e.
import { useState } from 'react';
import { Link, useLocation, useSearchParams } from 'react-router';
import { trpc } from '@/providers/trpc';
import SectionCard from '@/components/common/SectionCard';
import { createBusinessId } from '@/lib/businessId';
import type { VisitMaterialReference, VisitMaterialVisit } from '@contracts/visitMaterialOrganization';
import { VisitAnalysisHistory } from '@/features/knowledge-pack/VisitAnalysisHistory';

const labels = { pending: '已保存，待整理', organizing: '整理中', failed: '整理失败', done: '已整理' };

function processRecordingLink(ref: VisitMaterialVisit, returnTo: string, extra: Record<string, string>) {
  const params = new URLSearchParams({ customerGroupId: String(ref.customerGroupId), visitId: String(ref.visitId), ...extra, returnTo });
  return `/process-recording?${params}`;
}

export default function VisitMaterialBatches({ customerGroupId, visitId, isRegisteredVisit }: VisitMaterialVisit & { isRegisteredVisit: boolean }) {
  const ref = { customerGroupId, visitId };
  const available = trpc.visitAnalysis.materialOrganizationAvailability.useQuery(ref, { retry: false });
  if (available.error) return <p role="alert" className="text-sm text-red-700">{available.error.message}</p>;
  if (!available.data?.available) {
    return isRegisteredVisit && available.isSuccess ? <p className="text-sm text-zinc-500">当前暂不能继续整理，请联系管理员。已保存的原文仍可查看。</p> : null;
  }
  return <RegisteredMaterialBatches {...ref} />;
}

function RegisteredMaterialBatches(ref: VisitMaterialVisit) {
  const location = useLocation();
  const [params, setParams] = useSearchParams();
  const query = trpc.visitAnalysis.listMaterialBatches.useQuery(ref, {
    retry: false,
    refetchInterval: q => q.state.data?.batches.some(batch => batch.versions.some(v => v.status === 'organizing')) ? 3000 : false,
  });
  const batchId = Number(params.get('materialBatch'));
  const version = Number(params.get('materialVersion'));
  const selected = query.data?.batches.flatMap(batch => batch.versions).find(row => row.batchId === batchId && row.version === version);
  function select(nextBatch: number, nextVersion: number) {
    const next = new URLSearchParams(params);
    if (nextBatch === batchId && nextVersion === version) {
      next.delete('materialBatch'); next.delete('materialVersion');
    } else {
      next.set('materialBatch', String(nextBatch)); next.set('materialVersion', String(nextVersion));
    }
    setParams(next);
  }
  if (query.isLoading) return <p role="status" className="text-sm text-zinc-500">正在读取材料批次…</p>;
  if (query.error) return <p role="alert" className="text-sm text-red-700">{query.error.message}</p>;
  if (!query.data) return null;
  return <SectionCard title="材料批次">
    <p className="text-sm text-zinc-500">打开资料不会启动 AI。选定原文版本后，再手动开始整理。</p>
    {query.data.canOrganize && <Link to={processRecordingLink(ref, location.pathname + location.search, { action: 'append' })}
      className="mt-3 inline-block rounded-lg border border-zinc-200 px-3 py-1.5 text-sm focus-visible:ring-2 focus-visible:ring-red-600">补录这次拜访的资料</Link>}
    {!query.data.batches.length && <p className="mt-2 text-sm text-zinc-500">这次拜访尚无可整理的登记材料。</p>}
    {!query.data.canOrganize && <p className="mt-2 text-sm text-zinc-500">当前账号可以查看原文，无权发起整理。</p>}
    <div className="mt-3 space-y-3">
      {query.data.batches.map((batch, index) => <div key={batch.batchId} className="rounded-lg border border-zinc-200 p-3">
        <h4 className="text-sm font-medium">第 {index + 1} 批资料</h4>
        <ul className="mt-2 divide-y divide-zinc-100">
          {batch.versions.map(row => <li key={row.version} className="flex flex-wrap items-center justify-between gap-2 py-2">
            <div className="min-w-0 text-sm"><p className="break-words">登记版本 {row.version}{row.fileName ? ` · ${row.fileName}` : ''}</p><p className="text-xs text-zinc-500">{labels[row.status]}</p></div>
            <button type="button" aria-expanded={batchId === row.batchId && version === row.version}
              onClick={() => select(row.batchId, row.version)} className="rounded-lg border border-zinc-200 px-3 py-1.5 text-xs hover:bg-zinc-50 focus-visible:ring-2 focus-visible:ring-red-600">
              {batchId === row.batchId && version === row.version ? '收起材料' : '查看材料与整理'}（版本 {row.version}）
            </button>
          </li>)}
        </ul>
      </div>)}
    </div>
    {selected && <MaterialVersion key={`${selected.batchId}:${selected.version}`} {...ref} batchId={selected.batchId} version={selected.version} />}
    {!selected && (params.has('materialBatch') || params.has('materialVersion')) && <p role="alert" className="mt-3 text-sm text-zinc-600">当前拜访下未找到这个材料版本，请重新选择。</p>}
    <VisitAnalysisHistory visitId={ref.visitId} />
  </SectionCard>;
}

function MaterialVersion(ref: VisitMaterialReference) {
  const location = useLocation();
  const [requestId] = useState(createBusinessId);
  const utils = trpc.useUtils();
  const query = trpc.visitAnalysis.getMaterialBatch.useQuery(ref, {
    retry: false, staleTime: 0, gcTime: 0,
    refetchInterval: q => q.state.data?.status === 'organizing' ? 3000 : false,
  });
  const organize = trpc.visitAnalysis.organizeMaterialBatch.useMutation({
    onSettled: () => Promise.all([
      utils.visitAnalysis.getMaterialBatch.invalidate(ref),
      utils.visitAnalysis.listMaterialBatches.invalidate({ customerGroupId: ref.customerGroupId, visitId: ref.visitId }),
    ]),
  });
  if (query.isLoading) return <p role="status" className="mt-3 text-sm text-zinc-500">正在读取登记原文…</p>;
  if (query.error) return <p role="alert" className="mt-3 text-sm text-red-700">{query.error.message}</p>;
  const material = query.data;
  if (!material) return null;
  return <div className="mt-4 space-y-3 border-t border-zinc-100 pt-4">
    <h4 className="text-sm font-medium">登记版本 {material.version} 的原文</h4>
    <p className="text-sm text-zinc-500">参与人：{material.participants || '未记录'}</p>
    <div role="region" aria-label={`登记版本 ${material.version} 原文`} tabIndex={0} className="max-h-80 overflow-y-auto whitespace-pre-wrap break-words rounded-lg bg-zinc-50 p-4 text-sm focus-visible:ring-2 focus-visible:ring-red-600">{material.content}</div>
    {!material.content.trim() && <p className="text-sm text-zinc-600">这批资料缺少原文，无法整理。</p>}
    {organize.error && <p role="alert" className="text-sm text-red-700">{organize.error.message}</p>}
    {(organize.isPending || material.status === 'organizing') && <p role="status" className="text-sm text-zinc-600">正在整理… {material.progress}%</p>}
    {material.status === 'failed' && <p role="alert" className="text-sm text-red-700">整理失败。可以使用同一份原文重试，拜访记录不会重复创建。</p>}
    {material.canOrganize && material.content.trim() && (material.status === 'pending' || material.status === 'failed') && <button type="button" disabled={organize.isPending}
      onClick={() => organize.mutate({ ...ref, requestId, ...(material.status === 'failed' && material.taskVersion != null ? { expectedTaskVersion: material.taskVersion } : {}) })}
      className="rounded-lg bg-[#ed1c24] px-3 py-1.5 text-sm font-medium text-white hover:bg-red-700 disabled:opacity-50 focus-visible:ring-2 focus-visible:ring-red-600">
      {material.status === 'failed' ? '重新整理这版原文' : '开始整理这版原文'}
    </button>}
    {material.status === 'done' && material.taskId != null && material.resultId != null && <Link
      to={processRecordingLink(ref, location.pathname + location.search, { batchId: String(ref.batchId), materialVersion: String(ref.version), taskId: String(material.taskId), resultId: String(material.resultId) })}
      className="inline-block rounded-lg bg-[#ed1c24] px-3 py-1.5 text-sm font-medium text-white hover:bg-red-700 focus-visible:ring-2 focus-visible:ring-red-600">打开核对页</Link>}
    {material.status === 'done' && (material.taskId == null || material.resultId == null) && <p className="text-sm text-zinc-600">这版资料已整理，暂未找到对应结果，请联系管理员。</p>}
  </div>;
}

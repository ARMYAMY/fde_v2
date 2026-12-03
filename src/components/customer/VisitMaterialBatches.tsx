import { useId, useState } from 'react';
import { trpc } from '@/providers/trpc';
import SectionCard from '@/components/common/SectionCard';
import VisitAiSummaryCard from '@/components/VisitAiSummaryCard';

type VisitKey = { customerGroupId: number; visitId: number };

const statusLabels = {
  pending: '已保存，待整理',
  organizing: '整理中',
  failed: '整理失败',
  done: '已整理',
};

export default function VisitMaterialBatches({
  customerGroupId, visitId, purpose, visitAt, isRegisteredVisit,
}: VisitKey & { purpose: string | null; visitAt: Date | null; isRegisteredVisit: boolean }) {
  const [selectedVersion, setSelectedVersion] = useState<number>();
  const visit = { customerGroupId, visitId };
  const materials = trpc.visitAnalysis.listMaterialBatches.useQuery(visit, {
    retry: false,
    refetchInterval: query => query.state.data?.batches.some(batch => batch.status === 'organizing') ? 3000 : false,
  });
  const data = materials.isSuccess ? materials.data : undefined;
  if (!isRegisteredVisit && !data) return null;
  if (!isRegisteredVisit && data?.batches.length === 0) {
    return <p className="text-sm text-zinc-500">未找到本次拜访登记的原文。</p>;
  }

  return (
    <SectionCard title="拜访资料">
      <dl className="grid gap-3 text-sm sm:grid-cols-2">
        <div><dt className="text-zinc-500">拜访时间</dt><dd>{visitAt ? new Date(visitAt).toLocaleString('zh-CN') : '—'}</dd></div>
        <div><dt className="text-zinc-500">拜访目的</dt><dd>{purpose || '—'}</dd></div>
      </dl>
      {materials.isLoading && <p role="status" className="mt-4 text-sm text-zinc-500">正在读取材料批次…</p>}
      {materials.error && <p role="alert" className="mt-4 text-sm text-red-700">{materials.error.message}</p>}
      {data && data.batches.length === 0 && (
        <p className="mt-4 text-sm text-zinc-500">未找到本次拜访登记的原文。</p>
      )}
      {data && data.batches.length > 0 && (
        <>
          {!data.canOrganize && <p className="mt-4 text-sm text-zinc-500">当前账号无权发起整理。</p>}
          <ul className="mt-4 divide-y divide-zinc-100">
            {data.batches.map(batch => {
              const isOpen = selectedVersion === batch.version;
              const canStart = data.canOrganize && (batch.status === 'pending' || batch.status === 'failed');
              const label = isOpen ? '收起材料' : canStart ? '继续整理' : batch.status === 'done' ? '查看核对结果' : '查看材料';
              return (
                <li key={batch.version} className="py-3">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div className="min-w-0 text-sm">
                      <p className="break-words font-medium text-zinc-800">
                        第 {batch.version} 版{batch.fileName && ` · ${batch.fileName}`}
                      </p>
                      <p className="text-xs text-zinc-500">{statusLabels[batch.status]}</p>
                    </div>
                    <button
                      type="button"
                      aria-expanded={isOpen}
                      aria-label={`${label}（第 ${batch.version} 版）`}
                      onClick={() => setSelectedVersion(isOpen ? undefined : batch.version)}
                      className="rounded-lg border border-zinc-200 px-3 py-1.5 text-xs font-medium text-zinc-700 hover:bg-zinc-50 focus-visible:ring-2 focus-visible:ring-[#ed1c24]"
                    >
                      {label}
                    </button>
                  </div>
                  {isOpen && <VisitMaterialBatch key={batch.version} {...visit} version={batch.version} />}
                </li>
              );
            })}
          </ul>
        </>
      )}
    </SectionCard>
  );
}

function VisitMaterialBatch({ customerGroupId, visitId, version }: VisitKey & { version: number }) {
  const originalHeading = useId();
  const utils = trpc.useUtils();
  const batch = { customerGroupId, visitId, version };
  const materialQuery = trpc.visitAnalysis.getMaterialBatch.useQuery(batch, {
    retry: false,
    staleTime: 0,
    gcTime: 0,
    refetchInterval: query => query.state.data?.status === 'organizing' ? 3000 : false,
  });
  const organize = trpc.visitAnalysis.organizeMaterialBatch.useMutation({
    onSettled: () => Promise.all([
      utils.visitAnalysis.getMaterialBatch.invalidate(batch),
      utils.visitAnalysis.listMaterialBatches.invalidate({ customerGroupId, visitId }),
    ]),
  });

  if (materialQuery.isLoading) return <p role="status" className="mt-3 text-sm text-zinc-500">正在读取登记原文…</p>;
  if (materialQuery.error) return <p role="alert" className="mt-3 text-sm text-red-700">{materialQuery.error.message}</p>;
  const material = materialQuery.data;
  if (!material?.content?.trim()) return <p className="mt-3 text-sm text-zinc-500">这批资料缺少原文，无法整理。</p>;

  return (
    <div className="mt-3 space-y-3 border-t border-zinc-100 pt-3">
      <dl className="grid gap-3 text-sm sm:grid-cols-2">
        <div><dt className="text-zinc-500">材料版本</dt><dd>第 {material.version} 版</dd></div>
        <div><dt className="text-zinc-500">参与人</dt><dd>{material.participants || '—'}</dd></div>
      </dl>
      <h4 id={originalHeading} className="text-sm font-medium text-zinc-800">登记原文</h4>
      <div
        role="region"
        aria-labelledby={originalHeading}
        tabIndex={0}
        className="max-h-80 overflow-y-auto whitespace-pre-wrap break-words rounded-lg bg-zinc-50 p-4 text-sm focus-visible:ring-2 focus-visible:ring-[#ed1c24]"
      >
        {material.content}
      </div>
      {material.status === 'failed' && <p role="alert" className="text-sm text-red-700">整理失败。可以使用这批原文重新整理。</p>}
      {organize.error && material.status !== 'done' && material.status !== 'organizing' && (
        <p role="alert" className="text-sm text-red-700">{organize.error.message}</p>
      )}
      {(organize.isPending || material.status === 'organizing') && (
        <p role="status" className="text-sm text-zinc-600">正在整理…{material.status === 'organizing' ? ` ${material.progress}%` : ''}</p>
      )}
      {material.canOrganize && (material.status === 'pending' || material.status === 'failed') && (
        <button
          type="button"
          disabled={organize.isPending}
          onClick={() => organize.mutate(batch)}
          className="rounded-lg bg-[#ed1c24] px-3 py-1.5 text-sm font-medium text-white hover:bg-[#d00018] focus-visible:ring-2 focus-visible:ring-[#ed1c24] disabled:opacity-50"
        >
          {material.status === 'failed' ? '重新整理' : '开始整理'}
        </button>
      )}
      {material.status === 'done' && (
        material.resultId != null
          ? <VisitAiSummaryCard visitId={visitId} customerGroupId={customerGroupId} summaryId={material.resultId} canConfirm={material.canReview} />
          : <p className="text-sm text-zinc-600">这批资料已整理，暂未找到核对结果。</p>
      )}
    </div>
  );
}

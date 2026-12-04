import { useMemo, useState } from 'react';
import {
  ArrowRight,
  Bot,
  Check,
  CheckCircle2,
  ChevronDown,
  CircleDot,
  FileSpreadsheet,
  FileText,
  FolderKanban,
  LoaderCircle,
  Pencil,
  Plus,
  ShieldCheck,
  Sparkles,
  Upload,
  Users,
  X,
} from 'lucide-react';
import type {
  AiAnalysisStage,
  AiSuggestion,
  AiSuggestionAction,
  AiSuggestionCategory,
  AiWriteResult,
  DemoRole,
  PrototypePage,
} from './types';

// This mock dataset is exported so the prototype reset action can restore the same scenario.
// eslint-disable-next-line react-refresh/only-export-components
export const initialAiSuggestions: AiSuggestion[] = [
  {
    id: 'ai-profile-1', kind: 'project_profile', category: 'project_profile', action: 'update',
    payload: { background: '国际物流邮件附件格式复杂，人工复制效率低且容易出错。', objective: '提升邮件附件字段提取的准确性和处理时效。', scope: '第一阶段聚焦多格式附件解析、字段抽取和JSON结构化输出；邮件自动回写进入下一阶段。', currentSummary: '第一阶段能力已完成交付，准备进入邮件回写增强。' },
    destination: '项目概览', sourceName: 'demo-project邮件处理智能体阶段性交付说明.docx',
    evidence: '第一阶段完成附件解析、约定字段提取与结构化输出，邮件回写作为后续增强方向。', locator: '第3页 · 项目范围',
    currentValue: '支持国际物流邮件及附件信息提取。', suggestedValue: '明确第一阶段交付边界，并把邮件自动回写列为下一阶段范围。', selected: true, status: 'pending',
  },
  {
    id: 'ai-req-1', kind: 'requirement', category: 'requirement', action: 'create',
    payload: { title: '人工确认后回写业务邮件', customerStatement: '系统完成字段抽取后，业务人员可编辑并确认结果，再回写到对应业务邮件。', businessValue: '减少重复复制并降低错误发送风险。', priority: 'medium', suggestedOwner: '待分配' },
    destination: '需求 · 新建草稿', sourceName: 'demo-project邮件处理智能体阶段性交付说明.docx',
    evidence: '建议下一阶段增加人工确认后的邮件自动回写能力，并保留处理记录。', locator: '第6页 · 下一阶段建议', selected: true, status: 'pending',
  },
  {
    id: 'ai-decision-1', kind: 'decision', category: 'decision', action: 'create',
    payload: { title: '缺失字段保持为空', problem: '附件没有出现的信息应该如何输出？', background: '物流字段错误可能造成高额罚款或清关问题。', finalChoice: '原始附件未出现的字段不得推测或补写，统一返回空值。', rationale: '保证输出可追溯，避免模型编造业务事实。', options: [{ title: '缺失字段保持为空', pros: '结果可信、便于核对', cons: '需要业务人员后续补充', cost: '低', risk: '低', rejectionReason: '' }, { title: '根据上下文推测', pros: '字段完整率较高', cons: '可能产生错误业务数据', cost: '中', risk: '高', rejectionReason: '不满足不猜测、不编造原则' }] },
    destination: '决策 · 新建草稿', sourceName: '国际物流邮件智能分析系统PRD.docx',
    evidence: '邮件中未出现的字段留空，不填、不猜测、不编造。', locator: '第4页 · 输出原则', selected: true, status: 'pending',
  },
  {
    id: 'ai-plan-1', kind: 'plan_phase', category: 'plan', action: 'create',
    payload: { title: '邮件回写增强', objective: '完成邮件回写流程设计、开发与验证。', plannedStart: '2026-10-20', plannedEnd: '2026-11-15', expectedOutcome: '形成可人工确认并留痕的邮件回写能力。' },
    destination: '项目计划 · 新建阶段', sourceName: 'demo-project邮件处理智能体阶段性交付说明.docx',
    evidence: '下一阶段可增加邮件回写，并在正式发送前提供人工确认。', locator: '第6页 · 下一阶段建议', selected: true, status: 'pending',
  },
  {
    id: 'ai-task-1', kind: 'plan_task', category: 'plan', action: 'create',
    payload: { title: '设计邮件回写确认流程', description: '输出确认页面原型，明确可编辑字段、发送确认和审计留痕。', phase: '邮件回写增强', suggestedOwner: '待分配', priority: 'medium', plannedStart: '2026-10-20', plannedEnd: '2026-10-27', dependency: '第一阶段字段抽取能力稳定', requirement: '人工确认后回写业务邮件', expectedOutcome: '可评审的交互原型和字段说明。' },
    destination: '项目计划 · 新建任务', sourceName: 'demo-project邮件处理智能体阶段性交付说明.docx',
    evidence: '回写前需要人工确认，并保留处理记录。', locator: '第6页 · 下一阶段建议', selected: true, status: 'pending',
  },
  {
    id: 'ai-progress-1', kind: 'progress_update', category: 'progress', action: 'complete',
    payload: { title: '第一阶段交付已完成', completed: '多格式附件解析、字段抽取和JSON输出已完成阶段性交付。', inProgress: '整理邮件回写增强需求。', blockers: '客户邮箱权限和发信白名单尚未确认。', nextStep: '确认邮件回写范围并分配设计任务。', occurredAt: '2026-10-12' },
    destination: '项目进展 · 新增进展', sourceName: 'demo-project邮件处理智能体阶段性交付说明.docx',
    evidence: '当前版本已覆盖附件解析、字段抽取及结构化输出，并完成阶段性交付。', locator: '第2页 · 交付概述', selected: true, status: 'pending',
  },
  {
    id: 'ai-risk-1', kind: 'risk', category: 'risk', action: 'create',
    payload: { description: '私有化部署资源成本上升', impact: '可能提高硬件成本并影响可选模型能力。', likelihood: 'medium', mitigation: '在部署方案确定前完成资源评估和模型能力测试。', suggestedOwner: '待分配', statusSuggestion: '待评估' },
    destination: '项目概览 · 风险清单', sourceName: 'demo-project邮件处理智能体阶段性交付说明.docx',
    evidence: '私有化部署会增加硬件成本，并可能造成模型能力下降。', locator: '第5页 · 风险与限制', selected: true, status: 'pending',
  },
  {
    id: 'ai-stakeholder-1', kind: 'stakeholder', category: 'stakeholder', action: 'duplicate',
    payload: { name: '演示客户业务负责人', title: '业务负责人', projectRole: '需求确认与验收', concerns: '字段准确率和处理时效', influence: 'high', attitude: '支持', lastInteractionAt: '2026-10-12' },
    destination: '成员与关键人 · 待关联', sourceName: '国际物流邮件智能分析系统PRD.docx',
    evidence: '由演示客户业务负责人确认字段清单和验收样例。', locator: '第7页 · 项目角色', selected: false, status: 'pending',
  },
  {
    id: 'ai-delivery-1', kind: 'delivery_draft', category: 'delivery', action: 'create',
    payload: { versionNo: 'V1.1', name: '邮件回写增强版', scope: '增加人工确认后的邮件回写流程，并保留回写记录。', requirements: '人工确认后回写业务邮件', artifacts: '邮件回写交互说明（待补充）', testSuggestion: '待补充：没有明确测试报告', environment: '待补充：资料未提供部署地址', knownIssues: '客户邮箱权限和发信白名单待确认', feedback: '待补充', acceptanceSuggestion: '待补充：不能由AI认定客户已验收' },
    destination: '交付 · V1.1草稿', sourceName: 'demo-project邮件处理智能体阶段性交付说明.docx',
    evidence: '下一阶段增加人工确认后的邮件回写流程，并保留回写记录。', locator: '第6页 · 下一阶段建议', selected: true, status: 'pending',
  },
  {
    id: 'ai-conflict-1', kind: 'progress_update', category: 'progress', action: 'conflict',
    payload: { title: '阶段状态存在冲突', completed: '交付说明称第一阶段已完成。', inProgress: 'PRD仍将项目标记为POC验证。', blockers: '两份资料状态不一致。', nextStep: '由负责人选择当前正式状态。', occurredAt: '2026-10-12' },
    destination: '项目进展 · 冲突处理', sourceName: '两份资料对比',
    evidence: 'PRD：当前处于POC验证；交付说明：已完成第一阶段交付。', locator: 'PRD第2页 / 交付说明第2页',
    currentValue: '需求确认', suggestedValue: '第一阶段交付完成', selected: false, status: 'pending',
  },
];

const categoryMeta: Record<AiSuggestionCategory, { label: string; short: string; tone: string }> = {
  project_profile: { label: '项目概览', short: '概览', tone: 'bg-slate-100 text-slate-700' },
  requirement: { label: '需求', short: '需求', tone: 'bg-violet-100 text-violet-700' },
  decision: { label: '决策', short: '决策', tone: 'bg-orange-100 text-orange-700' },
  plan: { label: '项目计划与任务', short: '计划', tone: 'bg-blue-100 text-blue-700' },
  progress: { label: '项目进展', short: '进展', tone: 'bg-cyan-100 text-cyan-700' },
  risk: { label: '风险', short: '风险', tone: 'bg-red-100 text-red-700' },
  stakeholder: { label: '关键人', short: '关键人', tone: 'bg-pink-100 text-pink-700' },
  delivery: { label: '交付', short: '交付', tone: 'bg-emerald-100 text-emerald-700' },
};

const actionMeta: Record<AiSuggestionAction, { label: string; tone: string }> = {
  create: { label: '新增', tone: 'bg-blue-50 text-blue-700' },
  update: { label: '更新', tone: 'bg-amber-50 text-amber-700' },
  complete: { label: '完成', tone: 'bg-emerald-50 text-emerald-700' },
  conflict: { label: '冲突', tone: 'bg-red-50 text-red-700' },
  duplicate: { label: '可能重复', tone: 'bg-fuchsia-50 text-fuchsia-700' },
};

export function AiUploadModal({ onClose, onStart }: { onClose: () => void; onStart: (files: string[]) => void }) {
  const [files, setFiles] = useState([
    '国际物流邮件智能分析系统PRD.docx',
    'demo-project邮件处理智能体阶段性交付说明.docx',
  ]);
  const addFiles = (list: FileList | null) => {
    if (!list) return;
    setFiles(current => [...new Set([...current, ...Array.from(list).map(file => file.name)])]);
  };
  return <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/45 p-4 backdrop-blur-sm" onMouseDown={event => event.target === event.currentTarget && onClose()}>
    <div className="prototype-enter relative max-h-[92vh] w-full max-w-3xl overflow-y-auto rounded-2xl bg-white shadow-2xl">
      <button onClick={onClose} className="absolute right-4 top-4 rounded-lg bg-slate-100 p-2 text-slate-500"><X className="h-4 w-4" /></button>
      <div className="border-b border-slate-100 px-6 py-5"><p className="text-xs font-bold text-violet-600">AI项目助理</p><h2 className="mt-1 text-xl font-bold">上传资料并让AI整理项目</h2><p className="mt-2 text-sm text-slate-500">当前项目：DemoWorkspace演示客户邮件处理智能体系统。上传后会自动解析并形成一批待审核建议。</p></div>
      <div className="space-y-5 p-6">
        <label className="flex cursor-pointer flex-col items-center rounded-2xl border-2 border-dashed border-violet-200 bg-violet-50/50 p-7 text-center hover:bg-violet-50">
          <Upload className="h-8 w-8 text-violet-500" /><span className="mt-3 text-sm font-semibold">选择会议纪要、PRD、方案或交付资料</span><span className="mt-1 text-xs text-slate-500">支持Word、PDF、Excel、图片和文本；本原型不会真正上传文件</span>
          <input multiple type="file" className="hidden" onChange={event => addFiles(event.target.files)} />
        </label>
        <div><div className="mb-2 flex items-center justify-between"><p className="text-sm font-semibold">本次分析资料</p><span className="text-xs text-slate-400">{files.length}份</span></div><div className="space-y-2">{files.map((file, index) => <div key={file} className="flex items-center gap-3 rounded-xl border border-slate-100 p-3"><div className="flex h-9 w-9 items-center justify-center rounded-lg bg-blue-50 text-blue-600">{file.endsWith('.xlsx') ? <FileSpreadsheet className="h-4 w-4" /> : <FileText className="h-4 w-4" />}</div><div className="min-w-0 flex-1"><p className="truncate text-sm font-medium">{file}</p><p className="mt-0.5 text-xs text-slate-400">将自动解析 · 仅用于本地模拟</p></div><button onClick={() => setFiles(current => current.filter((_, i) => i !== index))} className="p-1 text-slate-400 hover:text-red-500"><X className="h-4 w-4" /></button></div>)}</div></div>
        <div className="rounded-xl bg-blue-50 p-4 text-xs leading-5 text-blue-800"><strong>AI不会直接改项目。</strong>解析结果会先进入统一审核工作台，由负责人选择、修改并确认后，才模拟写入正式板块。</div>
      </div>
      <div className="flex justify-end gap-2 border-t border-slate-100 px-6 py-4"><button onClick={onClose} className="rounded-xl border border-slate-200 px-4 py-2 text-sm">取消</button><button disabled={files.length === 0} onClick={() => onStart(files)} className="flex items-center gap-2 rounded-xl bg-violet-600 px-4 py-2 text-sm font-semibold text-white disabled:bg-slate-300"><Sparkles className="h-4 w-4" />开始自动整理</button></div>
    </div>
  </div>;
}

type OrganizerProps = {
  role: DemoRole;
  stage: AiAnalysisStage;
  sources: string[];
  suggestions: AiSuggestion[];
  writeResult: AiWriteResult | null;
  onUpload: () => void;
  onChange: (suggestions: AiSuggestion[]) => void;
  onApply: () => void;
  onNavigate: (page: PrototypePage) => void;
  onReviewRemaining: () => void;
};

export function ProjectAiOrganizer({ role, stage, sources, suggestions, writeResult, onUpload, onChange, onApply, onNavigate, onReviewRemaining }: OrganizerProps) {
  const [category, setCategory] = useState<'all' | AiSuggestionCategory>('all');
  const [editingId, setEditingId] = useState<string | null>(null);
  const [coverageOpen, setCoverageOpen] = useState(false);
  const pending = suggestions.filter(item => item.status === 'pending');
  const shown = category === 'all' ? pending : pending.filter(item => item.category === category);
  const selectable = pending.filter(item => item.action !== 'conflict' && item.action !== 'duplicate');
  const selectedCount = selectable.filter(item => item.selected).length;
  const canApply = role === 'admin' || role === 'owner';
  const canEdit = role !== 'viewer';
  const categories = useMemo(() => (Object.keys(categoryMeta) as AiSuggestionCategory[]).filter(key => pending.some(item => item.category === key)), [pending]);
  const replace = (next: AiSuggestion) => onChange(suggestions.map(item => item.id === next.id ? next : item));

  if (stage === 'idle') return <EmptyOrganizer onUpload={onUpload} canUpload={canEdit} />;
  if (stage === 'parsing' || stage === 'analyzing') return <AnalysisProgress stage={stage} sources={sources} />;
  if (stage === 'applied' && writeResult) return <WriteResultView result={writeResult} remaining={pending.length} onNavigate={onNavigate} onUpload={onUpload} onReviewRemaining={onReviewRemaining} />;

  return <div className="space-y-5">
    <section className="overflow-hidden rounded-2xl border border-violet-200 bg-white shadow-sm">
      <div className="bg-gradient-to-r from-violet-700 to-indigo-600 px-5 py-5 text-white"><div className="flex flex-wrap items-start justify-between gap-4"><div><div className="flex items-center gap-2"><Bot className="h-5 w-5" /><p className="text-xs font-bold text-violet-100">本次AI整理已完成</p></div><h2 className="mt-2 text-xl font-black">请审核后再写入项目</h2><p className="mt-2 text-sm text-violet-100">分析{sources.length}份资料，形成{pending.length}条建议。冲突和可能重复内容默认不勾选。</p></div><button onClick={onUpload} className="rounded-xl bg-white/15 px-4 py-2 text-sm font-semibold backdrop-blur hover:bg-white/25"><Plus className="mr-1 inline h-4 w-4" />继续上传资料</button></div></div>
      <div className="grid grid-cols-2 divide-x divide-y divide-slate-100 sm:grid-cols-4 sm:divide-y-0">{[
        ['待审核', pending.length], ['已选择', selectedCount], ['冲突', pending.filter(item => item.action === 'conflict').length], ['来源资料', sources.length],
      ].map(([label, value]) => <div key={label} className="p-4"><p className="text-xs text-slate-400">{label}</p><p className="mt-1 text-xl font-black">{value}</p></div>)}</div>
    </section>

    <section className="rounded-2xl border border-slate-200 bg-white p-4 shadow-sm"><div className="flex flex-wrap items-center justify-between gap-3"><div className="flex flex-wrap items-center gap-2"><FilterChip active={category === 'all'} onClick={() => setCategory('all')}>全部 {pending.length}</FilterChip>{categories.map(key => <FilterChip key={key} active={category === key} onClick={() => setCategory(key)}>{categoryMeta[key].label} {pending.filter(item => item.category === key).length}</FilterChip>)}</div><button onClick={() => setCoverageOpen(value => !value)} className="rounded-xl border border-violet-200 px-3 py-2 text-sm font-semibold text-violet-700">AI能整理什么</button></div>{coverageOpen && <CoverageGuide />}</section>

    <div className="grid gap-5 xl:grid-cols-[220px_1fr]">
      <aside className="hidden self-start rounded-2xl border border-slate-200 bg-white p-3 shadow-sm xl:block"><p className="px-3 py-2 text-xs font-semibold text-slate-400">建议写入位置</p>{categories.map(key => <button key={key} onClick={() => setCategory(key)} className={`flex w-full items-center justify-between rounded-xl px-3 py-2.5 text-left text-sm ${category === key ? 'bg-violet-50 font-semibold text-violet-700' : 'text-slate-600 hover:bg-slate-50'}`}><span>{categoryMeta[key].label}</span><span className="text-xs">{pending.filter(item => item.category === key).length}</span></button>)}</aside>
      <div className="space-y-3">{shown.map(item => <article key={item.id} className={`rounded-2xl border bg-white p-5 shadow-sm ${item.action === 'conflict' ? 'border-red-200' : item.selected ? 'border-violet-200' : 'border-slate-200'}`}>
        <div className="flex items-start gap-3"><input aria-label={`选择${suggestionTitle(item)}`} type="checkbox" checked={item.selected} disabled={!canEdit || item.action === 'conflict' || item.action === 'duplicate' || item.status !== 'pending'} onChange={event => replace({ ...item, selected: event.target.checked })} className="mt-1 h-4 w-4 accent-violet-600" /><div className="min-w-0 flex-1"><div className="flex flex-wrap items-center gap-2"><span className={`rounded-full px-2 py-1 text-[11px] font-semibold ${categoryMeta[item.category].tone}`}>{categoryMeta[item.category].short}</span><span className={`rounded-full px-2 py-1 text-[11px] font-semibold ${actionMeta[item.action].tone}`}>{actionMeta[item.action].label}</span><span className="text-xs text-slate-400">确认后写入：{item.destination}</span>{['project_profile', 'plan_phase', 'progress_update', 'delivery_draft'].includes(item.kind) && <span className="rounded-full bg-red-50 px-2 py-1 text-[10px] font-semibold text-red-600">规划功能</span>}</div><h3 className="mt-2 font-bold text-slate-900">{suggestionTitle(item)}</h3><p className="mt-2 text-sm leading-6 text-slate-600">{suggestionSummary(item)}</p>
          {editingId === item.id && <SuggestionEditor item={item} onChange={replace} />}
          <WritePreview item={item} />
          {(item.currentValue || item.suggestedValue) && <div className="mt-3 grid gap-2 md:grid-cols-2"><DiffBox label="当前正式内容" value={item.currentValue ?? '暂无'} /><DiffBox label="AI建议" value={item.suggestedValue ?? suggestionSummary(item)} proposed /></div>}
          <details className="mt-3 rounded-xl bg-slate-50 p-3"><summary className="cursor-pointer list-none text-xs font-semibold text-slate-600"><span className="flex items-center justify-between">查看证据与来源 <ChevronDown className="h-4 w-4" /></span></summary><div className="mt-3 border-t border-slate-200 pt-3"><p className="text-xs leading-5 text-slate-600">“{item.evidence}”</p><p className="mt-2 text-[11px] text-slate-400">{item.sourceName} · {item.locator}</p></div></details>
          {canEdit && <div className="mt-4 flex flex-wrap items-center gap-2"><button onClick={() => setEditingId(current => current === item.id ? null : item.id)} className="flex items-center gap-1 rounded-lg border border-slate-200 px-3 py-1.5 text-xs font-medium"><Pencil className="h-3.5 w-3.5" />{editingId === item.id ? '完成修改' : '修改全部字段'}</button>{item.action === 'duplicate' && <><button onClick={() => replace({ ...item, action: 'update', selected: true })} className="rounded-lg border border-fuchsia-200 px-3 py-1.5 text-xs font-medium text-fuchsia-700">关联到已有内容</button><button onClick={() => replace({ ...item, action: 'create', selected: true })} className="rounded-lg border border-slate-200 px-3 py-1.5 text-xs font-medium">仍然新建</button></>}{item.action === 'conflict' && <button onClick={() => replace({ ...item, action: 'update', selected: true })} className="rounded-lg border border-red-200 px-3 py-1.5 text-xs font-medium text-red-700">采用AI建议</button>}<button onClick={() => replace({ ...item, selected: false, status: 'rejected' })} className="px-3 py-1.5 text-xs font-medium text-red-600">{item.action === 'conflict' ? '保留当前内容' : '拒绝'}</button></div>}
        </div></div>
      </article>)}{shown.length === 0 && <div className="rounded-2xl border border-dashed border-slate-200 bg-white p-10 text-center text-sm text-slate-400">这个板块没有待审核建议</div>}</div>
    </div>

    <div className="sticky bottom-3 z-20 flex flex-wrap items-center justify-between gap-3 rounded-2xl border border-slate-200 bg-white/95 p-4 shadow-xl backdrop-blur"><div><p className="text-sm font-semibold">已选择 {selectedCount} 条可写入建议</p><p className="mt-1 text-xs text-slate-400">未勾选、冲突和证据不足的内容不会写入</p></div><div className="flex items-center gap-2"><button disabled={!canEdit} onClick={() => onChange(suggestions.map(item => item.status === 'pending' && item.action !== 'conflict' && item.action !== 'duplicate' ? { ...item, selected: true } : item))} className="rounded-xl border border-slate-200 px-4 py-2 text-sm disabled:cursor-not-allowed disabled:text-slate-300">选择全部安全项</button><button disabled={!canApply || selectedCount === 0} onClick={onApply} title={canApply ? '' : '只有项目负责人或管理员可以正式写入'} className="flex items-center gap-2 rounded-xl bg-violet-600 px-5 py-2.5 text-sm font-semibold text-white disabled:cursor-not-allowed disabled:bg-slate-300"><Check className="h-4 w-4" />确认并写入项目</button></div></div>
    {!canApply && <p className="rounded-xl bg-amber-50 p-3 text-sm text-amber-800">当前角色可以上传和整理建议，但最终写入需要项目负责人或管理员确认。</p>}
  </div>;
}

function suggestionTitle(item: AiSuggestion) {
  if (item.kind === 'project_profile') return '补充项目概览';
  if (item.kind === 'requirement' || item.kind === 'decision' || item.kind === 'plan_phase' || item.kind === 'plan_task' || item.kind === 'progress_update') return item.payload.title;
  if (item.kind === 'risk') return item.payload.description;
  if (item.kind === 'stakeholder') return item.payload.name;
  return `${item.payload.versionNo} · ${item.payload.name}`;
}

function suggestionSummary(item: AiSuggestion) {
  if (item.kind === 'project_profile') return item.payload.scope;
  if (item.kind === 'requirement') return item.payload.customerStatement;
  if (item.kind === 'decision') return item.payload.finalChoice;
  if (item.kind === 'plan_phase') return item.payload.objective;
  if (item.kind === 'plan_task') return item.payload.description;
  if (item.kind === 'progress_update') return item.payload.completed;
  if (item.kind === 'risk') return item.payload.impact;
  if (item.kind === 'stakeholder') return `${item.payload.title} · ${item.payload.projectRole} · 关注：${item.payload.concerns}`;
  return item.payload.scope;
}

function WritePreview({ item }: { item: AiSuggestion }) {
  const labels: Record<AiSuggestion['kind'], string> = {
    project_profile: '项目背景、目标、范围、当前情况',
    requirement: '需求名称、客户原始诉求、业务价值、优先级、负责人建议',
    decision: '决策名称、问题、背景、最终方案、依据、候选方案',
    plan_phase: '阶段名称、目标、计划时间、预期成果',
    plan_task: '任务名称、说明、阶段、负责人建议、优先级、时间、依赖、需求、预期成果',
    progress_update: '进展标题、已完成、进行中、阻塞、下一步、发生时间',
    risk: '风险描述、影响、可能性、应对方式、负责人建议、状态建议',
    stakeholder: '姓名、职位、项目角色、关注点、影响力、态度、最近互动',
    delivery_draft: '版本号、名称、范围、需求、交付物、测试、部署、问题、反馈、验收建议',
  };
  return <div className="mt-3 rounded-xl border border-emerald-100 bg-emerald-50/70 p-3"><p className="text-[11px] font-semibold text-emerald-700">确认后写入这些字段</p><p className="mt-1 text-xs leading-5 text-emerald-900">{labels[item.kind]}</p></div>;
}

function SuggestionEditor({ item, onChange }: { item: AiSuggestion; onChange: (item: AiSuggestion) => void }) {
  const field = (label: string, value: string, change: (value: string) => void, multiline = false, hint?: string) => <label className="block"><span className="mb-1.5 flex items-center gap-2 text-xs font-medium text-slate-600">{label}{hint && <FieldTag>{hint}</FieldTag>}</span>{multiline ? <textarea value={value} onChange={event => change(event.target.value)} className="min-h-20 w-full rounded-xl border border-violet-200 p-3 text-sm outline-none focus:ring-2 focus:ring-violet-100" /> : <input value={value} onChange={event => change(event.target.value)} className="h-10 w-full rounded-xl border border-violet-200 px-3 text-sm outline-none focus:ring-2 focus:ring-violet-100" />}</label>;
  const select = (label: string, value: string, change: (value: string) => void, options: Array<[string, string]>) => <label className="block"><span className="mb-1.5 block text-xs font-medium text-slate-600">{label}</span><select value={value} onChange={event => change(event.target.value)} className="h-10 w-full rounded-xl border border-violet-200 bg-white px-3 text-sm">{options.map(([option, text]) => <option key={option} value={option}>{text}</option>)}</select></label>;

  if (item.kind === 'project_profile') {
    const update = (patch: Partial<typeof item.payload>) => onChange({ ...item, payload: { ...item.payload, ...patch } });
    return <EditorFrame>{field('项目背景', item.payload.background, value => update({ background: value }), true, 'AI建议')}{field('项目目标', item.payload.objective, value => update({ objective: value }), true, 'AI建议')}{field('本阶段范围', item.payload.scope, value => update({ scope: value }), true, '人工确认')}{field('当前情况', item.payload.currentSummary, value => update({ currentSummary: value }), true, '人工确认')}<LockedNotice text="项目名称、客户、编号、负责人、权限和正式状态不会由AI修改。" /></EditorFrame>;
  }
  if (item.kind === 'requirement') {
    const update = (patch: Partial<typeof item.payload>) => onChange({ ...item, payload: { ...item.payload, ...patch } });
    return <EditorFrame>{field('需求名称', item.payload.title, value => update({ title: value }), false, 'AI建议')}{field('客户原始诉求', item.payload.customerStatement, value => update({ customerStatement: value }), true, 'AI建议')}{field('业务价值', item.payload.businessValue, value => update({ businessValue: value }), true, 'AI建议')}{select('优先级', item.payload.priority, value => update({ priority: value as typeof item.payload.priority }), [['high', '高'], ['medium', '中'], ['low', '低']])}{field('负责人建议', item.payload.suggestedOwner, value => update({ suggestedOwner: value }), false, '人工确认')}</EditorFrame>;
  }
  if (item.kind === 'decision') {
    const update = (patch: Partial<typeof item.payload>) => onChange({ ...item, payload: { ...item.payload, ...patch } });
    const updateOption = (index: number, key: keyof typeof item.payload.options[number], value: string) => update({ options: item.payload.options.map((option, optionIndex) => optionIndex === index ? { ...option, [key]: value } : option) });
    return <EditorFrame>{field('决策名称', item.payload.title, value => update({ title: value }))}{field('要解决的问题', item.payload.problem, value => update({ problem: value }), true)}{field('背景', item.payload.background, value => update({ background: value }), true)}{field('最终方案', item.payload.finalChoice, value => update({ finalChoice: value }), true, '人工确认')}{field('判断依据', item.payload.rationale, value => update({ rationale: value }), true)}<div className="space-y-3 md:col-span-2"><div className="flex items-center justify-between"><p className="text-xs font-semibold text-slate-600">候选方案</p><button onClick={() => update({ options: [...item.payload.options, { title: '新增候选方案', pros: '', cons: '', cost: '', risk: '', rejectionReason: '' }] })} className="text-xs font-semibold text-violet-700">＋增加方案</button></div>{item.payload.options.map((option, index) => <div key={`${option.title}-${index}`} className="rounded-xl border border-slate-200 bg-white p-3"><div className="flex items-start gap-2"><div className="grid flex-1 gap-3 md:grid-cols-2">{field('方案名称', option.title, value => updateOption(index, 'title', value))}{field('成本', option.cost, value => updateOption(index, 'cost', value))}{field('优点', option.pros, value => updateOption(index, 'pros', value), true)}{field('缺点', option.cons, value => updateOption(index, 'cons', value), true)}{field('风险', option.risk, value => updateOption(index, 'risk', value), true)}{field('未采用原因', option.rejectionReason, value => updateOption(index, 'rejectionReason', value), true)}</div><button aria-label="删除候选方案" onClick={() => update({ options: item.payload.options.filter((_, optionIndex) => optionIndex !== index) })} className="rounded-lg p-2 text-slate-400 hover:bg-red-50 hover:text-red-600"><X className="h-4 w-4" /></button></div></div>)}</div></EditorFrame>;
  }
  if (item.kind === 'plan_phase') {
    const update = (patch: Partial<typeof item.payload>) => onChange({ ...item, payload: { ...item.payload, ...patch } });
    return <EditorFrame>{field('阶段名称', item.payload.title, value => update({ title: value }))}{field('阶段目标', item.payload.objective, value => update({ objective: value }), true)}{field('计划开始', item.payload.plannedStart, value => update({ plannedStart: value }), false, '人工确认')}{field('计划结束', item.payload.plannedEnd, value => update({ plannedEnd: value }), false, '人工确认')}{field('预期成果', item.payload.expectedOutcome, value => update({ expectedOutcome: value }), true)}</EditorFrame>;
  }
  if (item.kind === 'plan_task') {
    const update = (patch: Partial<typeof item.payload>) => onChange({ ...item, payload: { ...item.payload, ...patch } });
    return <EditorFrame>{field('任务名称', item.payload.title, value => update({ title: value }))}{field('所属阶段', item.payload.phase, value => update({ phase: value }))}{field('任务说明', item.payload.description, value => update({ description: value }), true)}{field('负责人建议', item.payload.suggestedOwner, value => update({ suggestedOwner: value }), false, '人工确认')}{select('优先级', item.payload.priority, value => update({ priority: value as typeof item.payload.priority }), [['high', '高'], ['medium', '中'], ['low', '低']])}{field('关联需求', item.payload.requirement, value => update({ requirement: value }))}{field('计划开始', item.payload.plannedStart, value => update({ plannedStart: value }), false, '人工确认')}{field('计划结束', item.payload.plannedEnd, value => update({ plannedEnd: value }), false, '人工确认')}{field('前置依赖', item.payload.dependency, value => update({ dependency: value }), true)}{field('预期成果', item.payload.expectedOutcome, value => update({ expectedOutcome: value }), true)}</EditorFrame>;
  }
  if (item.kind === 'progress_update') {
    const update = (patch: Partial<typeof item.payload>) => onChange({ ...item, payload: { ...item.payload, ...patch } });
    return <EditorFrame>{field('进展标题', item.payload.title, value => update({ title: value }))}{field('发生时间', item.payload.occurredAt, value => update({ occurredAt: value }), false, '人工确认')}{field('已完成', item.payload.completed, value => update({ completed: value }), true)}{field('进行中', item.payload.inProgress, value => update({ inProgress: value }), true)}{field('阻塞', item.payload.blockers, value => update({ blockers: value }), true)}{field('下一步', item.payload.nextStep, value => update({ nextStep: value }), true)}</EditorFrame>;
  }
  if (item.kind === 'risk') {
    const update = (patch: Partial<typeof item.payload>) => onChange({ ...item, payload: { ...item.payload, ...patch } });
    return <EditorFrame>{field('风险描述', item.payload.description, value => update({ description: value }), true)}{field('可能影响', item.payload.impact, value => update({ impact: value }), true)}{select('发生可能性', item.payload.likelihood, value => update({ likelihood: value as typeof item.payload.likelihood }), [['high', '高'], ['medium', '中'], ['low', '低']])}{field('应对方式', item.payload.mitigation, value => update({ mitigation: value }), true)}{field('负责人建议', item.payload.suggestedOwner, value => update({ suggestedOwner: value }), false, '人工确认')}{field('状态建议', item.payload.statusSuggestion, value => update({ statusSuggestion: value }), false, '人工确认')}</EditorFrame>;
  }
  if (item.kind === 'stakeholder') {
    const update = (patch: Partial<typeof item.payload>) => onChange({ ...item, payload: { ...item.payload, ...patch } });
    return <EditorFrame>{field('姓名', item.payload.name, value => update({ name: value }))}{field('职位', item.payload.title, value => update({ title: value }))}{field('项目角色', item.payload.projectRole, value => update({ projectRole: value }))}{field('关注点', item.payload.concerns, value => update({ concerns: value }), true)}{select('影响力', item.payload.influence, value => update({ influence: value as typeof item.payload.influence }), [['high', '高'], ['medium', '中'], ['low', '低']])}{field('态度', item.payload.attitude, value => update({ attitude: value }))}{field('最近互动', item.payload.lastInteractionAt, value => update({ lastInteractionAt: value }), false, '人工确认')}</EditorFrame>;
  }
  const update = (patch: Partial<typeof item.payload>) => onChange({ ...item, payload: { ...item.payload, ...patch } });
  return <EditorFrame>{field('版本号', item.payload.versionNo, value => update({ versionNo: value }), false, '系统建议')}{field('版本名称', item.payload.name, value => update({ name: value }))}{field('交付范围', item.payload.scope, value => update({ scope: value }), true)}{field('关联需求', item.payload.requirements, value => update({ requirements: value }), true)}{field('交付物', item.payload.artifacts, value => update({ artifacts: value }), true, '必须补充')}{field('测试建议', item.payload.testSuggestion, value => update({ testSuggestion: value }), true, '必须补充')}{field('部署信息', item.payload.environment, value => update({ environment: value }), true, '必须补充')}{field('已知问题', item.payload.knownIssues, value => update({ knownIssues: value }), true)}{field('客户反馈', item.payload.feedback, value => update({ feedback: value }), true, '必须补充')}{field('验收建议', item.payload.acceptanceSuggestion, value => update({ acceptanceSuggestion: value }), true, '必须补充')}<LockedNotice text="AI不能把测试、部署或客户验收直接认定为正式事实。没有明确证据时必须保持待补充。" /></EditorFrame>;
}

function EditorFrame({ children }: { children: React.ReactNode }) { return <div className="mt-4 grid gap-3 rounded-2xl border border-violet-100 bg-violet-50/40 p-4 md:grid-cols-2">{children}</div>; }
function FieldTag({ children }: { children: string }) { return <span className="rounded bg-white px-1.5 py-0.5 text-[10px] text-violet-600">{children}</span>; }
function LockedNotice({ text }: { text: string }) { return <p className="rounded-xl bg-amber-50 p-3 text-xs leading-5 text-amber-800 md:col-span-2">{text}</p>; }

function CoverageGuide() {
  const items = [
    ['AI建议', '背景、需求、决策、计划、进展、风险、关键人与交付草稿'],
    ['人工确认', '正式负责人、日期、状态变化、完成结论与对象关联'],
    ['系统生成', '项目和业务编号、审计记录、版本、操作时间'],
    ['必须补充', '没有证据的测试结果、部署地址、客户反馈与验收结论'],
  ];
  return <div className="mt-4 grid gap-3 border-t border-slate-100 pt-4 md:grid-cols-2 xl:grid-cols-4">{items.map(([label, text]) => <div key={label} className="rounded-xl bg-slate-50 p-3"><p className="text-xs font-bold text-slate-700">{label}</p><p className="mt-1 text-xs leading-5 text-slate-500">{text}</p></div>)}</div>;
}

function EmptyOrganizer({ onUpload, canUpload }: { onUpload: () => void; canUpload: boolean }) {
  return <div className="space-y-5"><section className="rounded-2xl border border-violet-200 bg-gradient-to-br from-violet-50 via-white to-blue-50 p-8 text-center shadow-sm"><div className="mx-auto flex h-14 w-14 items-center justify-center rounded-2xl bg-violet-600 text-white shadow-lg"><Sparkles className="h-7 w-7" /></div><h2 className="mt-5 text-2xl font-black">把项目资料交给AI先整理</h2><p className="mx-auto mt-3 max-w-2xl text-sm leading-6 text-slate-600">上传会议纪要、PRD、方案或交付说明，AI会一次性整理项目概览、需求、决策、计划、任务、进展、风险、关键人和交付草稿，再由负责人统一审核。</p>{canUpload ? <button onClick={onUpload} className="mt-6 inline-flex items-center gap-2 rounded-xl bg-violet-600 px-5 py-3 text-sm font-semibold text-white shadow-sm hover:bg-violet-700"><Upload className="h-4 w-4" />上传资料并让AI整理项目</button> : <p className="mx-auto mt-6 max-w-lg rounded-xl bg-amber-50 p-3 text-sm text-amber-800">普通团队成员只能查看项目结果，上传和整理资料需要项目成员权限。</p>}</section><div className="grid gap-3 md:grid-cols-3"><Benefit icon={FolderKanban} title="一次形成完整项目结构" text="不用分别进入多个页面重复录入。" /><Benefit icon={ShieldCheck} title="先审核，再写入" text="AI建议不会直接成为正式事实。" /><Benefit icon={Users} title="增量更新不覆盖历史" text="新增、更新和冲突会分开标识。" /></div></div>;
}

function AnalysisProgress({ stage, sources }: { stage: 'parsing' | 'analyzing'; sources: string[] }) {
  const steps = [{ label: '资料上传完成', done: true }, { label: '解析正文与定位证据', done: stage === 'analyzing' }, { label: '对照项目现状生成建议', done: false }, { label: '等待负责人审核', done: false }];
  return <section className="rounded-2xl border border-violet-200 bg-white p-6 shadow-sm"><div className="flex items-start gap-4"><div className="flex h-12 w-12 items-center justify-center rounded-xl bg-violet-100 text-violet-600"><LoaderCircle className="h-6 w-6 animate-spin" /></div><div className="flex-1"><p className="text-xs font-bold text-violet-600">AI项目助理正在工作</p><h2 className="mt-1 text-xl font-bold">{stage === 'parsing' ? '正在解析项目资料' : '正在对照项目现状生成建议'}</h2><p className="mt-2 text-sm text-slate-500">本次处理{sources.length}份资料。你可以离开页面，正式功能会在后台继续运行。</p></div></div><div className="mt-6 grid gap-3 sm:grid-cols-4">{steps.map((step, index) => <div key={step.label} className={`rounded-xl border p-4 ${step.done ? 'border-emerald-200 bg-emerald-50' : index === (stage === 'parsing' ? 1 : 2) ? 'border-violet-200 bg-violet-50' : 'border-slate-100 bg-slate-50'}`}><div className="flex items-center gap-2">{step.done ? <CheckCircle2 className="h-4 w-4 text-emerald-600" /> : <CircleDot className={`h-4 w-4 ${index === (stage === 'parsing' ? 1 : 2) ? 'text-violet-600' : 'text-slate-300'}`} />}<span className="text-xs font-semibold">{index + 1}</span></div><p className="mt-3 text-sm font-medium">{step.label}</p></div>)}</div></section>;
}

function WriteResultView({ result, remaining, onNavigate, onUpload, onReviewRemaining }: { result: AiWriteResult; remaining: number; onNavigate: (page: PrototypePage) => void; onUpload: () => void; onReviewRemaining: () => void }) {
  const destinations: Array<{ label: string; count: string; page: PrototypePage }> = [
    { label: '项目概览', count: `${result.profiles}项`, page: 'overview' },
    { label: '需求', count: `${result.requirements}条`, page: 'requirements' },
    { label: '决策', count: `${result.decisions}项`, page: 'decisions' },
    { label: '项目计划', count: `${result.phases}个阶段、${result.tasks}项任务`, page: 'plan' },
    { label: '项目进展', count: `${result.progress}条`, page: 'timeline' },
    { label: '风险与关键人', count: `${result.risks + result.stakeholders}项`, page: 'overview' },
    { label: '交付', count: `${result.deliveries}个草稿`, page: 'delivery' },
  ];
  return <div className="space-y-5"><section className="rounded-2xl border border-emerald-200 bg-emerald-50 p-7 text-center"><div className="mx-auto flex h-14 w-14 items-center justify-center rounded-full bg-emerald-600 text-white"><Check className="h-7 w-7" /></div><h2 className="mt-4 text-2xl font-black text-emerald-950">已写入本次确认的项目内容</h2><p className="mt-2 text-sm text-emerald-800">所有操作均为本地模拟。点击下面的板块可以检查内容去了哪里。</p>{remaining > 0 && <button onClick={onReviewRemaining} className="mt-4 rounded-xl border border-amber-200 bg-white px-4 py-2 text-sm font-semibold text-amber-700">继续处理{remaining}条冲突或待关联建议</button>}</section><div className="grid gap-3 md:grid-cols-2">{destinations.filter(item => !item.count.startsWith('0')).map(item => <button key={item.label} onClick={() => onNavigate(item.page)} className="flex items-center justify-between rounded-2xl border border-slate-200 bg-white p-5 text-left shadow-sm hover:border-emerald-300"><div><p className="text-xs text-slate-400">已写入</p><p className="mt-1 font-bold">{item.count} → “{item.label}”</p></div><ArrowRight className="h-5 w-5 text-emerald-600" /></button>)}</div><div className="flex justify-center"><button onClick={onUpload} className="flex items-center gap-2 rounded-xl border border-violet-200 bg-white px-4 py-2.5 text-sm font-semibold text-violet-700"><Plus className="h-4 w-4" />继续上传新资料，体验增量分析</button></div></div>;
}

function FilterChip({ active, onClick, children }: { active: boolean; onClick: () => void; children: React.ReactNode }) { return <button onClick={onClick} className={`rounded-xl px-3 py-2 text-sm font-medium ${active ? 'bg-violet-600 text-white' : 'border border-slate-200 bg-white text-slate-600'}`}>{children}</button>; }
function DiffBox({ label, value, proposed = false }: { label: string; value: string; proposed?: boolean }) { return <div className={`rounded-xl p-3 ${proposed ? 'bg-violet-50' : 'bg-slate-50'}`}><p className={`text-[11px] ${proposed ? 'text-violet-600' : 'text-slate-400'}`}>{label}</p><p className="mt-1 text-xs leading-5 text-slate-700">{value}</p></div>; }
function Benefit({ icon: Icon, title, text }: { icon: typeof Bot; title: string; text: string }) { return <div className="rounded-2xl border border-slate-200 bg-white p-5 shadow-sm"><div className="flex h-10 w-10 items-center justify-center rounded-xl bg-violet-50 text-violet-600"><Icon className="h-5 w-5" /></div><h3 className="mt-4 font-bold">{title}</h3><p className="mt-2 text-sm leading-6 text-slate-500">{text}</p></div>; }

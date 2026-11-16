import { useState, type Dispatch, type ReactNode, type SetStateAction } from 'react';
import {
  AlertTriangle,
  Archive,
  Bot,
  ChevronDown,
  ChevronRight,
  ChevronUp,
  ClipboardList,
  Clock3,
  FileText,
  Gavel,
  ListChecks,
  PackageCheck,
  Pencil,
  Plus,
  Settings2,
  Upload,
  Users,
  X,
} from 'lucide-react';
import { prototypeMembers } from './mockData';
import type {
  DeliveryVersion,
  DemoRole,
  PrototypePage,
  PrototypeDecision,
  PrototypePlanPhase,
  PrototypePlanTask,
  PrototypeProgress,
  PrototypeProjectEvent,
  PrototypeProjectEventCategory,
  PrototypeRequirement,
  PrototypeRisk,
  PrototypeSourceDocument,
  PrototypeStakeholder,
  PrototypeWorkspaceState,
} from './types';

type WorkspaceSetter = Dispatch<SetStateAction<PrototypeWorkspaceState>>;
type CommonProps = {
  role: DemoRole;
  workspace: PrototypeWorkspaceState;
  setWorkspace: WorkspaceSetter;
  notify: (message: string) => void;
};

const canEdit = (role: DemoRole) => role === 'admin' || role === 'owner' || role === 'member';
const canManage = (role: DemoRole) => role === 'admin' || role === 'owner';
const inputClass = 'h-10 w-full rounded-xl border border-slate-200 bg-white px-3 text-sm outline-none focus:border-red-300 focus:ring-2 focus:ring-red-50 disabled:bg-slate-50 disabled:text-slate-400';
const textareaClass = 'min-h-24 w-full rounded-xl border border-slate-200 bg-white p-3 text-sm outline-none focus:border-red-300 focus:ring-2 focus:ring-red-50';

const statusText: Record<string, string> = {
  proposed: '待确认', confirmed: '已确认', in_progress: '进行中', delivered: '已交付', rejected: '已拒绝',
  todo: '待开始', blocked: '阻塞', done: '已完成', not_started: '未开始', completed: '已完成',
  superseded: '已替代', cancelled: '已取消', active: '进行中', on_hold: '已暂停', open: '待处理', mitigating: '应对中', closed: '已关闭', archived: '已归档',
};
const priorityText = { high: '高', medium: '中', low: '低' };

export function ProjectDataPanel(props: CommonProps & { kind: 'plan' | 'timeline' | 'requirements' | 'decisions' | 'sources'; onAiUpload?: () => void; versions?: DeliveryVersion[]; onNavigate?: (page: PrototypePage) => void; onOpenVersion?: (id: string) => void }) {
  if (props.kind === 'plan') return <PlanPanel {...props} />;
  if (props.kind === 'timeline') return <ProgressPanel {...props} />;
  if (props.kind === 'requirements') return <RequirementsPanel {...props} />;
  if (props.kind === 'decisions') return <DecisionsPanel {...props} />;
  return <SourcesPanel {...props} />;
}

export function ProjectIdentityDrawer({ open, role, workspace, setWorkspace, onClose, notify }: CommonProps & { open: boolean; onClose: () => void }) {
  const [draft, setDraft] = useState(workspace.project);
  if (!open) return null;
  const save = () => {
    setWorkspace(current => appendProjectEvent({ ...current, project: draft }, { category: 'project_state', actionType: 'project_updated', importance: current.project.status !== draft.status ? 'key' : 'normal', title: current.project.status !== draft.status ? `项目状态调整为${statusText[draft.status]}` : '更新项目基础信息', summary: `负责人：${draft.owner}，风险等级：${priorityText[draft.riskLevel]}，可见范围：${draft.visibility === 'internal' ? '团队内部可见' : '仅项目成员可见'}。`, occurredAt: nowStamp(), actor: current.project.owner, origin: 'manual', targetType: 'project', targetId: draft.code }));
    onClose();
    notify('项目基础信息已更新，仅保存在本次演示中');
  };
  return <RightDrawer title="编辑项目" description="项目名称、负责人、风险和可见范围只能由授权人员人工维护。" onClose={onClose}>
    <div className="space-y-4">
      <Field label="项目名称"><input disabled={!canManage(role)} className={inputClass} value={draft.name} onChange={event => setDraft({ ...draft, name: event.target.value })} /></Field>
      <div className="grid grid-cols-2 gap-3"><Field label="项目编号"><input disabled className={inputClass} value={draft.code} /></Field><Field label="所属客户"><input disabled className={inputClass} value={draft.customer} /></Field></div>
      <Field label="负责人"><select disabled={!canManage(role)} className={inputClass} value={draft.owner} onChange={event => setDraft({ ...draft, owner: event.target.value })}>{prototypeMembers.map(member => <option key={member}>{member}</option>)}</select></Field>
      <div className="grid grid-cols-2 gap-3"><Field label="项目状态"><select disabled={!canManage(role)} className={inputClass} value={draft.status} onChange={event => setDraft({ ...draft, status: event.target.value as typeof draft.status })}><option value="active">进行中</option><option value="on_hold">已暂停</option><option value="completed">已完成</option></select></Field><Field label="风险等级"><select disabled={!canManage(role)} className={inputClass} value={draft.riskLevel} onChange={event => setDraft({ ...draft, riskLevel: event.target.value as typeof draft.riskLevel })}><option value="low">低</option><option value="medium">中</option><option value="high">高</option></select></Field></div>
      <Field label="可见范围"><select disabled={!canManage(role)} className={inputClass} value={draft.visibility} onChange={event => setDraft({ ...draft, visibility: event.target.value as typeof draft.visibility })}><option value="internal">团队内部可见</option><option value="members">仅项目成员可见</option></select></Field>
    </div>
    <DrawerActions onClose={onClose} onSave={save} disabled={!canManage(role)} />
  </RightDrawer>;
}

export function OverviewManualSections(props: CommonProps) {
  const [profileOpen, setProfileOpen] = useState(false);
  const [riskDraft, setRiskDraft] = useState<PrototypeRisk | null>(null);
  const [stakeholderDraft, setStakeholderDraft] = useState<PrototypeStakeholder | null>(null);
  const saveProfile = (profile: PrototypeWorkspaceState['profile']) => {
    props.setWorkspace(current => appendProjectEvent({ ...current, profile: { ...profile, origin: 'manual' } }, { category: 'project_state', actionType: 'profile_updated', importance: 'normal', title: '更新项目概览', summary: profile.currentSummary, occurredAt: nowStamp(), actor: current.project.owner, origin: 'manual', targetType: 'project', targetId: current.project.code }));
    setProfileOpen(false);
    props.notify('项目概览已更新');
  };
  return <div className="space-y-4">
    <Panel title="项目背景、目标与范围" icon={<ClipboardList className="h-5 w-5" />} action={canEdit(props.role) && <ActionButton onClick={() => setProfileOpen(true)}><Pencil className="h-3.5 w-3.5" />编辑概览</ActionButton>}>
      <div className="grid gap-3 md:grid-cols-2"><Info label="项目背景" value={props.workspace.profile.background} /><Info label="项目目标" value={props.workspace.profile.objective} /><Info label="本阶段范围" value={props.workspace.profile.scope} /><Info label="当前情况" value={props.workspace.profile.currentSummary} /></div>
      <div className="mt-3"><OriginBadge origin={props.workspace.profile.origin} /></div>
    </Panel>
    <div className="grid gap-4 lg:grid-cols-2">
      <Panel title="项目风险" icon={<AlertTriangle className="h-5 w-5" />} action={canEdit(props.role) && <ActionButton onClick={() => setRiskDraft(emptyRisk())}><Plus className="h-3.5 w-3.5" />新增风险</ActionButton>}>
        <div className="space-y-2">{props.workspace.risks.map(risk => <button key={risk.id} onClick={() => canEdit(props.role) && setRiskDraft(risk)} className="w-full rounded-xl border border-slate-100 p-3 text-left hover:bg-slate-50"><div className="flex items-center justify-between gap-2"><p className="text-sm font-semibold">{risk.description}</p><StatusTag value={risk.status} /></div><p className="mt-1 text-xs text-slate-500">{risk.impact}</p><div className="mt-2 flex gap-2"><OriginBadge origin={risk.origin} /><span className="text-[11px] text-slate-400">负责人：{risk.owner || '待分配'}</span></div></button>)}</div>
      </Panel>
      <Panel title="客户关键人" icon={<Users className="h-5 w-5" />} action={canEdit(props.role) && <ActionButton onClick={() => setStakeholderDraft(emptyStakeholder())}><Plus className="h-3.5 w-3.5" />新增关键人</ActionButton>}>
        <div className="space-y-2">{props.workspace.stakeholders.map(item => <button key={item.id} onClick={() => canEdit(props.role) && setStakeholderDraft(item)} className="w-full rounded-xl border border-slate-100 p-3 text-left hover:bg-slate-50"><div className="flex items-center justify-between"><p className="text-sm font-semibold">{item.name} · {item.title}</p><span className="text-xs text-slate-400">影响力{priorityText[item.influence]}</span></div><p className="mt-1 text-xs text-slate-500">{item.projectRole} · 关注：{item.concerns}</p><div className="mt-2"><OriginBadge origin={item.origin} /></div></button>)}</div>
      </Panel>
    </div>
    {profileOpen && <ProfileDrawer profile={props.workspace.profile} onClose={() => setProfileOpen(false)} onSave={saveProfile} />}
    {riskDraft && <RiskDrawer draft={riskDraft} canAssign={canManage(props.role)} onClose={() => setRiskDraft(null)} onSave={risk => { props.setWorkspace(current => { const saved = { ...risk, id: risk.id || nextCode('RISK', current.risks), origin: 'manual' as const }; return appendProjectEvent({ ...current, risks: upsert(current.risks, saved) }, { category: 'project_state', actionType: risk.id ? 'risk_updated' : 'risk_created', importance: saved.status === 'closed' ? 'key' : 'normal', title: `${risk.id ? '更新' : '新增'}项目风险：${saved.description}`, summary: `${saved.impact} · 负责人：${saved.owner || '待分配'}`, occurredAt: nowStamp(), actor: current.project.owner, origin: 'manual', targetType: 'project', targetId: current.project.code }); }); setRiskDraft(null); props.notify('风险已保存，项目进展已同步'); }} />}
    {stakeholderDraft && <StakeholderDrawer draft={stakeholderDraft} onClose={() => setStakeholderDraft(null)} onSave={stakeholder => { props.setWorkspace(current => { const saved = { ...stakeholder, id: stakeholder.id || nextCode('STAKE', current.stakeholders), origin: 'manual' as const }; return appendProjectEvent({ ...current, stakeholders: upsert(current.stakeholders, saved) }, { category: 'project_state', actionType: stakeholder.id ? 'stakeholder_updated' : 'stakeholder_created', importance: 'normal', title: `${stakeholder.id ? '更新' : '新增'}项目关键人：${saved.name}`, summary: `${saved.title} · ${saved.projectRole} · 关注：${saved.concerns}`, occurredAt: nowStamp(), actor: current.project.owner, origin: 'manual', targetType: 'project', targetId: current.project.code }); }); setStakeholderDraft(null); props.notify('关键人已保存，项目进展已同步'); }} />}
  </div>;
}

function PlanPanel(props: CommonProps) {
  const [phaseDraft, setPhaseDraft] = useState<PrototypePlanPhase | null>(null);
  const [taskDraft, setTaskDraft] = useState<PrototypePlanTask | null>(null);
  const phases = props.workspace.phases;
  const tasks = props.workspace.tasks;
  const complete = tasks.filter(task => task.status === 'done').length;
  const blocked = tasks.filter(task => task.status === 'blocked').length;
  const unassigned = tasks.filter(task => !task.owner).length;
  return <div className="space-y-4">
    <div className="flex flex-wrap items-end justify-between gap-3"><div><div className="flex items-center gap-2"><ExistingBadge /><h2 className="text-xl font-bold">项目计划</h2></div><p className="mt-1 text-sm text-slate-500">阶段和任务始终可以人工维护；AI确认的内容会进入同一张表。</p></div>{canEdit(props.role) && <div className="flex gap-2"><ActionButton onClick={() => setPhaseDraft(emptyPhase())}><Plus className="h-3.5 w-3.5" />新增阶段</ActionButton><PrimaryAction onClick={() => setTaskDraft(emptyTask(phases[0]?.id ?? ''))}><Plus className="h-4 w-4" />新增任务</PrimaryAction></div>}</div>
    <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-5"><MiniMetric label="阶段" value={`${phases.length}个`} /><MiniMetric label="任务" value={`${tasks.length}项`} /><MiniMetric label="已完成" value={`${complete}项`} /><MiniMetric label="阻塞" value={blocked ? `${blocked}项` : '暂无'} warn={blocked > 0} /><MiniMetric label="待分配" value={unassigned ? `${unassigned}项` : '暂无'} warn={unassigned > 0} /></div>
    <div className="space-y-4">{phases.map(phase => <section key={phase.id} className="overflow-hidden rounded-2xl border border-slate-200 bg-white shadow-sm"><div className="flex flex-wrap items-center justify-between gap-3 border-b bg-slate-50 px-4 py-3"><div><div className="flex items-center gap-2"><span className="font-mono text-xs text-slate-400">{phase.id}</span><h3 className="font-bold">{phase.title}</h3><StatusTag value={phase.status} /><OriginBadge origin={phase.origin} /></div><p className="mt-1 text-xs text-slate-500">{phase.objective} · {phase.plannedStart} 至 {phase.plannedEnd}</p></div>{canEdit(props.role) && <ActionButton onClick={() => setPhaseDraft(phase)}><Pencil className="h-3.5 w-3.5" />编辑阶段</ActionButton>}</div><TaskTable tasks={tasks.filter(task => task.phaseId === phase.id)} requirements={props.workspace.requirements} canEdit={canEdit(props.role)} onEdit={setTaskDraft} /></section>)}</div>
    {phaseDraft && <PhaseDrawer draft={phaseDraft} onClose={() => setPhaseDraft(null)} onSave={phase => { props.setWorkspace(current => { const saved = { ...phase, id: phase.id || nextCode('PHASE', current.phases), origin: 'manual' as const }; return appendProjectEvent({ ...current, phases: upsert(current.phases, saved) }, { category: 'project_state', actionType: phase.id ? 'phase_updated' : 'phase_created', importance: saved.status === 'completed' ? 'key' : 'normal', title: `${phase.id ? '更新' : '新增'}项目阶段：${saved.title}`, summary: `${saved.objective} · ${saved.plannedStart}至${saved.plannedEnd}`, occurredAt: nowStamp(), actor: current.project.owner, origin: 'manual', targetType: 'project', targetId: current.project.code }); }); setPhaseDraft(null); props.notify('项目阶段已保存'); }} />}
    {taskDraft && <TaskDrawer draft={taskDraft} workspace={props.workspace} canAssign={canManage(props.role)} onClose={() => setTaskDraft(null)} onSave={task => { props.setWorkspace(current => { const previous = current.tasks.find(item => item.id === task.id); const saved = { ...task, id: task.id || nextCode('TASK', current.tasks), origin: task.origin === 'ai_confirmed' ? 'ai_confirmed' as const : 'manual' as const }; const statusChanged = previous && previous.status !== saved.status; return appendProjectEvent({ ...current, tasks: upsert(current.tasks, saved) }, { category: 'task', actionType: task.id ? 'task_updated' : 'task_created', importance: statusChanged || saved.status === 'done' || saved.status === 'blocked' ? 'key' : 'normal', title: statusChanged ? `${saved.id}状态变为${statusText[saved.status]}` : `${task.id ? '更新' : '新增'}任务：${saved.title}`, summary: `负责人：${saved.owner || '待分配'}，进度：${saved.progress}%${saved.actualOutcome ? `，成果：${saved.actualOutcome}` : ''}`, occurredAt: nowStamp(), actor: current.project.owner, origin: saved.origin, targetType: 'task', targetId: saved.id }); }); setTaskDraft(null); props.notify('项目任务已保存，项目进展已同步'); }} />}
  </div>;
}

function TaskTable({ tasks, requirements, canEdit: editable, onEdit }: { tasks: PrototypePlanTask[]; requirements: PrototypeRequirement[]; canEdit: boolean; onEdit: (task: PrototypePlanTask) => void }) {
  if (!tasks.length) return <div className="p-6 text-center text-sm text-slate-400">这个阶段还没有任务</div>;
  return <div className="overflow-x-auto"><table className="min-w-[1050px] w-full text-left text-sm"><thead className="border-b bg-white text-xs text-slate-400"><tr>{['任务编号','任务名称','负责人','状态','优先级','进度','计划时间','关联需求','操作'].map(item => <th key={item} className="px-4 py-3 font-medium">{item}</th>)}</tr></thead><tbody>{tasks.map(task => <tr key={task.id} className="border-b last:border-0 hover:bg-slate-50"><td className="px-4 py-3 font-mono text-xs text-slate-400">{task.id}</td><td className="px-4 py-3"><p className="font-semibold">{task.title}</p><div className="mt-1"><OriginBadge origin={task.origin} /></div></td><td className="px-4 py-3">{task.owner || <span className="font-semibold text-amber-600">待分配</span>}</td><td className="px-4 py-3"><StatusTag value={task.status} /></td><td className="px-4 py-3">{priorityText[task.priority]}</td><td className="px-4 py-3"><div className="w-20"><div className="h-1.5 rounded bg-slate-100"><div className="h-full rounded bg-blue-500" style={{ width: `${task.progress}%` }} /></div><p className="mt-1 text-[10px] text-slate-400">{task.progress}%</p></div></td><td className="px-4 py-3 text-xs text-slate-500">{task.plannedStart}<br />至 {task.plannedEnd}</td><td className="px-4 py-3 text-xs">{task.requirementIds.map(id => requirements.find(item => item.id === id)?.id ?? id).join('、') || '—'}</td><td className="px-4 py-3">{editable && <button onClick={() => onEdit(task)} className="font-semibold text-red-600">编辑</button>}</td></tr>)}</tbody></table></div>;
}

function RequirementsPanel(props: CommonProps) {
  const [draft, setDraft] = useState<PrototypeRequirement | null>(null);
  const [arranging, setArranging] = useState<PrototypeRequirement | null>(null);
  const requirements = props.workspace.requirements;
  return <div className="space-y-4">
    <div className="flex flex-wrap items-end justify-between gap-3"><div><div className="flex items-center gap-2"><ExistingBadge /><h2 className="text-xl font-bold">需求台账</h2></div><p className="mt-1 text-sm text-slate-500">需求负责人管理业务责任，执行任务可以再分配给不同项目成员。</p></div>{canEdit(props.role) && <PrimaryAction onClick={() => setDraft(emptyRequirement())}><Plus className="h-4 w-4" />新增需求</PrimaryAction>}</div>
    <section className="overflow-hidden rounded-2xl border border-slate-200 bg-white shadow-sm"><div className="overflow-x-auto"><table className="min-w-[1100px] w-full text-left text-sm"><thead className="border-b bg-slate-50 text-xs text-slate-500"><tr>{['需求编号','需求名称','状态','优先级','需求负责人','执行任务','来源','更新时间','操作'].map(item => <th key={item} className="px-4 py-3 font-medium">{item}</th>)}</tr></thead><tbody>{requirements.map(item => <tr key={item.id} className="border-b last:border-0 hover:bg-slate-50"><td className="px-4 py-4 font-mono text-xs text-slate-400">{item.id}</td><td className="px-4 py-4"><p className="font-semibold">{item.title}</p><div className="mt-1"><OriginBadge origin={item.origin} /></div></td><td className="px-4 py-4"><StatusTag value={item.status} /></td><td className="px-4 py-4">{priorityText[item.priority]}</td><td className="px-4 py-4">{item.owner || <span className="rounded-full bg-amber-50 px-2 py-1 text-xs font-semibold text-amber-700">待分配</span>}</td><td className="px-4 py-4">{item.taskIds.length ? item.taskIds.join('、') : <span className="text-slate-400">尚未安排</span>}</td><td className="max-w-44 truncate px-4 py-4 text-xs text-slate-500">{item.sourceName || '人工录入'}</td><td className="px-4 py-4 text-xs text-slate-400">{item.updatedAt}</td><td className="px-4 py-4"><div className="flex flex-col items-start gap-1.5">{canEdit(props.role) && <button onClick={() => setDraft(item)} className="font-semibold text-slate-700">编辑需求</button>}{canManage(props.role) && !item.owner && <button onClick={() => setDraft(item)} className="font-semibold text-amber-700">分配负责人</button>}{canManage(props.role) && (item.status === 'proposed' || !item.taskIds.length) && <button onClick={() => setArranging(item)} className="font-semibold text-red-600">确认并安排任务</button>}</div></td></tr>)}</tbody></table></div></section>
    {draft && <RequirementDrawer draft={draft} canAssign={canManage(props.role)} onClose={() => setDraft(null)} onSave={requirement => { props.setWorkspace(current => { const previous = current.requirements.find(item => item.id === requirement.id); const saved = { ...requirement, id: requirement.id || nextCode('REQ', current.requirements), updatedAt: '刚刚', origin: requirement.origin === 'ai_confirmed' ? 'ai_confirmed' as const : 'manual' as const }; const statusChanged = previous && previous.status !== saved.status; return appendProjectEvent({ ...current, requirements: upsert(current.requirements, saved) }, { category: 'requirement', actionType: requirement.id ? 'requirement_updated' : 'requirement_created', importance: statusChanged ? 'key' : 'normal', title: statusChanged ? `${saved.id}状态变为${statusText[saved.status]}` : `${requirement.id ? '更新' : '新增'}需求：${saved.title}`, summary: `${saved.businessValue} · 负责人：${saved.owner || '待分配'}`, occurredAt: nowStamp(), actor: current.project.owner, origin: saved.origin, targetType: 'requirement', targetId: saved.id }); }); setDraft(null); props.notify('需求已保存，项目进展已同步'); }} />}
    {arranging && <ArrangeRequirementDrawer requirement={arranging} workspace={props.workspace} onClose={() => setArranging(null)} onSave={(requirementOwner, task) => {
      props.setWorkspace(current => {
        const taskId = nextCode('TASK', current.tasks);
        const nextTask = { ...task, id: taskId, requirementIds: [arranging.id], origin: 'manual' as const };
        const nextRequirements = current.requirements.map(item => item.id === arranging.id ? { ...item, owner: requirementOwner, status: 'confirmed' as const, taskIds: [...item.taskIds, taskId], updatedAt: '刚刚' } : item);
        const nextProgress: PrototypeProgress = { id: nextCode('PROG', current.progress), title: `确认需求并安排任务：${arranging.title}`, completed: `需求${arranging.id}已确认，已创建执行任务${taskId}。`, inProgress: task.owner ? `由${task.owner}负责执行。` : '任务仍待分配执行人。', blockers: '', nextStep: '在项目计划中跟踪任务进度。', occurredAt: nowStamp(), origin: 'system' };
        const batchKey = `arrange-${arranging.id}-${Date.now()}`;
        const events: PrototypeProjectEvent[] = [
          { id: nextCode('EVT', current.events), category: 'progress', actionType: 'requirement_arranged', importance: 'key', title: nextProgress.title, summary: progressSummary(nextProgress), occurredAt: nextProgress.occurredAt, actor: current.project.owner, origin: 'system', batchKey, targetType: 'progress', targetId: nextProgress.id },
          { id: `EVT-ARRANGE-${Date.now()}-REQ`, category: 'requirement', actionType: 'requirement_confirmed', importance: 'detail', title: `确认需求${arranging.id}`, summary: `需求负责人：${requirementOwner || '待分配'}`, occurredAt: nextProgress.occurredAt, actor: current.project.owner, origin: 'system', batchKey, targetType: 'requirement', targetId: arranging.id },
          { id: `EVT-ARRANGE-${Date.now()}-TASK`, category: 'task', actionType: 'task_created', importance: 'detail', title: `创建执行任务${taskId}`, summary: `执行人：${task.owner || '待分配'}，所属阶段：${task.phaseId}`, occurredAt: nextProgress.occurredAt, actor: current.project.owner, origin: 'system', batchKey, targetType: 'task', targetId: taskId },
        ];
        return { ...current, requirements: nextRequirements, tasks: [...current.tasks, nextTask], progress: [nextProgress, ...current.progress], events: [...events, ...current.events] };
      });
      setArranging(null);
      props.notify('需求已确认，执行任务已进入项目计划');
    }} />}
  </div>;
}

function DecisionsPanel(props: CommonProps) {
  const [draft, setDraft] = useState<PrototypeDecision | null>(null);
  const save = (decision: PrototypeDecision) => {
    props.setWorkspace(current => { const saved = { ...decision, id: decision.id || nextCode('DEC', current.decisions), origin: decision.origin === 'ai_confirmed' ? 'ai_confirmed' as const : 'manual' as const }; return appendProjectEvent({ ...current, decisions: upsert(current.decisions, saved) }, { category: 'decision', actionType: decision.id ? 'decision_updated' : 'decision_created', importance: 'normal', title: `${decision.id ? '更新' : '新增'}决策草稿：${saved.title}`, summary: saved.finalChoice || saved.problem, occurredAt: nowStamp(), actor: current.project.owner, origin: saved.origin, targetType: 'decision', targetId: saved.id }); });
    setDraft(null);
    props.notify('决策草稿已保存');
  };
  return <div className="space-y-4"><div className="flex flex-wrap items-end justify-between gap-3"><div><div className="flex items-center gap-2"><ExistingBadge /><h2 className="text-xl font-bold">决策</h2></div><p className="mt-1 text-sm text-slate-500">已确认决策不直接覆盖；需要变化时创建修订或替代决策。</p></div>{canEdit(props.role) && <PrimaryAction onClick={() => setDraft(emptyDecision())}><Plus className="h-4 w-4" />新增决策</PrimaryAction>}</div>
    <div className="grid gap-4 lg:grid-cols-2">{props.workspace.decisions.map(decision => <section key={decision.id} className="rounded-2xl border border-slate-200 bg-white p-5 shadow-sm"><div className="flex items-start justify-between gap-3"><div><div className="flex items-center gap-2"><span className="font-mono text-xs text-slate-400">{decision.id}</span><StatusTag value={decision.status} /></div><h3 className="mt-2 font-bold">{decision.title}</h3></div><OriginBadge origin={decision.origin} /></div><p className="mt-3 text-sm leading-6 text-slate-600">{decision.finalChoice}</p><div className="mt-3 rounded-xl bg-slate-50 p-3 text-xs leading-5 text-slate-500"><strong>依据：</strong>{decision.rationale}</div><p className="mt-3 text-xs text-slate-400">{decision.options.length}个候选方案 · 来源：{decision.sourceName || '人工录入'}</p>{canEdit(props.role) && <div className="mt-4 flex flex-wrap gap-2">{decision.status === 'proposed' ? <ActionButton onClick={() => setDraft(decision)}><Pencil className="h-3.5 w-3.5" />编辑草稿</ActionButton> : <ActionButton onClick={() => setDraft({ ...decision, id: '', title: `${decision.title}（修订）`, status: 'proposed', origin: 'manual' })}>创建修订</ActionButton>}{canManage(props.role) && decision.status === 'proposed' && <button onClick={() => { props.setWorkspace(current => appendProjectEvent({ ...current, decisions: current.decisions.map(item => item.id === decision.id ? { ...item, status: 'confirmed' } : item) }, { category: 'decision', actionType: 'decision_confirmed', importance: 'key', title: `确认决策${decision.id}：${decision.title}`, summary: decision.finalChoice, occurredAt: nowStamp(), actor: current.project.owner, origin: 'manual', targetType: 'decision', targetId: decision.id })); props.notify('决策已确认，项目进展已同步'); }} className="rounded-lg bg-emerald-600 px-3 py-2 text-xs font-semibold text-white">确认决策</button>}</div>}</section>)}</div>
    {draft && <DecisionDrawer draft={draft} onClose={() => setDraft(null)} onSave={save} />}
  </div>;
}

function ProgressPanel(props: CommonProps & { versions?: DeliveryVersion[]; onNavigate?: (page: PrototypePage) => void; onOpenVersion?: (id: string) => void }) {
  const [view, setView] = useState<'progress' | 'audit'>('progress');
  const [filter, setFilter] = useState<'key' | 'all' | PrototypeProjectEventCategory>('key');
  const [expanded, setExpanded] = useState<Set<string>>(new Set());
  const [draft, setDraft] = useState<PrototypeProgress | null>(null);
  const events = withSyntheticEvents(props.workspace, props.versions);
  const groups = groupProjectEvents(events, props.workspace.progress).filter(group => filter === 'key' ? !group.detailOnly : filter === 'all' ? true : group.categories.includes(filter));
  const auditEvents = filter === 'key' || filter === 'all' ? events : events.filter(event => event.category === filter);
  const latest = events[0]?.occurredAt;
  const jumpTo = (event: PrototypeProjectEvent) => {
    if (event.targetType === 'delivery' && event.targetId && props.onOpenVersion) return props.onOpenVersion(event.targetId);
    const page: PrototypePage = event.targetType === 'source' ? 'sources'
      : event.targetType === 'requirement' ? 'requirements'
        : event.targetType === 'decision' ? 'decisions'
          : event.targetType === 'task' ? 'plan'
            : event.targetType === 'project' ? 'overview'
              : event.category === 'delivery' ? 'delivery'
                : 'timeline';
    props.onNavigate?.(page);
  };
  const saveProgress = (progress: PrototypeProgress) => {
    props.setWorkspace(current => {
      const id = progress.id || nextCode('PROG', current.progress);
      const saved = { ...progress, id, origin: progress.id && progress.origin === 'ai_confirmed' ? 'ai_confirmed' as const : 'manual' as const };
      const alreadyRecorded = current.events.some(event => event.targetType === 'progress' && event.targetId === id);
      const base = { ...current, progress: upsert(current.progress, saved) };
      if (alreadyRecorded) return { ...base, events: current.events.map(event => event.targetType === 'progress' && event.targetId === id ? { ...event, title: saved.title, summary: progressSummary(saved), occurredAt: saved.occurredAt, origin: saved.origin } : event) };
      return appendProjectEvent(base, {
        category: 'progress', actionType: 'progress_recorded', importance: 'key', title: saved.title,
        summary: progressSummary(saved), occurredAt: saved.occurredAt, actor: current.project.owner,
        origin: saved.origin, targetType: 'progress', targetId: id,
      });
    });
    setDraft(null);
    props.notify('项目进展已保存，并进入项目进展记录');
  };
  const filterOptions: Array<[typeof filter, string]> = [['key','关键进展'],['all','全部动态'],['source','会议资料'],['requirement','需求'],['decision','决策'],['task','任务'],['delivery','交付'],['project_state','项目变化']];
  return <div className="space-y-4">
    <div className="flex flex-wrap items-end justify-between gap-3"><div><div className="flex items-center gap-2"><ExistingBadge /><h2 className="text-xl font-bold">项目进展</h2></div><p className="mt-1 text-sm text-slate-500">把系统变化、AI确认简报和人工记录整理成可读进展；完整操作仍保留用于追溯。</p></div>{canEdit(props.role) && <PrimaryAction onClick={() => setDraft(emptyProgress())}><Plus className="h-4 w-4" />记录进展</PrimaryAction>}</div>
    <div className="inline-flex rounded-xl bg-slate-100 p-1"><button onClick={() => setView('progress')} className={`rounded-lg px-4 py-2 text-sm font-semibold ${view === 'progress' ? 'bg-white text-slate-900 shadow-sm' : 'text-slate-500'}`}>项目进展</button><button onClick={() => setView('audit')} className={`rounded-lg px-4 py-2 text-sm font-semibold ${view === 'audit' ? 'bg-white text-slate-900 shadow-sm' : 'text-slate-500'}`}>完整记录</button></div>
    {view === 'progress' ? <>
      <div className="grid grid-cols-2 gap-3 lg:grid-cols-4"><MiniMetric label="最近更新" value={latest ? displayDate(latest) : '暂无'} /><MiniMetric label="待确认需求" value={metricValue(props.workspace.requirements.filter(item => item.status === 'proposed').length, '项')} warn={props.workspace.requirements.some(item => item.status === 'proposed')} /><MiniMetric label="待确认决策" value={metricValue(props.workspace.decisions.filter(item => item.status === 'proposed').length, '项')} warn={props.workspace.decisions.some(item => item.status === 'proposed')} /><MiniMetric label="项目资料" value={metricValue(props.workspace.sources.filter(item => item.status === 'active').length, '份')} /></div>
      <section className="rounded-2xl border border-slate-200 bg-white p-5 shadow-sm"><div className="flex flex-wrap gap-2">{filterOptions.map(([value,label]) => <button key={value} onClick={() => setFilter(value)} className={`rounded-lg px-3 py-2 text-xs font-semibold ${filter === value ? 'bg-slate-900 text-white' : 'bg-slate-50 text-slate-600 hover:bg-slate-100'}`}>{label}</button>)}</div>
        <div className="mt-6 space-y-8">{dateGroups(groups).map(dateGroup => <section key={dateGroup.date} className="space-y-3"><h3 className="text-sm font-semibold text-slate-500">{dateGroup.date}</h3>{dateGroup.items.map(group => {
          const open = expanded.has(group.id);
          const progress = group.progress;
          const target = group.events.find(event => event.targetType && event.targetType !== 'progress') ?? group.primary;
          return <article key={group.id} className={`rounded-2xl border-l-4 bg-white p-5 shadow-sm ${eventTone(group.primary.category, group.importance)}`}><div className="flex flex-wrap items-start justify-between gap-3"><div className="min-w-0"><div className="flex flex-wrap items-center gap-2">{eventIcon(group.primary.category)}<h4 className="font-bold text-slate-900">{group.primary.title}</h4><span className="rounded-full bg-slate-100 px-2 py-1 text-[10px] font-semibold text-slate-600">{groupLabel(group)}</span><OriginBadge origin={group.primary.origin} /></div>{group.primary.summary && <p className="mt-2 text-sm leading-6 text-slate-600">{group.primary.summary}</p>}</div><time className="shrink-0 text-xs text-slate-400">{displayTime(group.occurredAt)}</time></div>
            {progress && <div className="mt-4 grid gap-3 md:grid-cols-2 xl:grid-cols-4"><Info label="已完成" value={progress.completed || '暂无'} /><Info label="进行中" value={progress.inProgress || '暂无'} /><Info label="阻塞" value={progress.blockers || '暂无'} warn={Boolean(progress.blockers)} /><Info label="下一步" value={progress.nextStep || '暂无'} /></div>}
            <div className="mt-3 flex flex-wrap gap-2">{group.counts.source > 0 && <CountBadge tone="blue">{group.counts.source}份资料</CountBadge>}{group.counts.requirement > 0 && <CountBadge tone="violet">{group.counts.requirement}项需求</CountBadge>}{group.counts.decision > 0 && <CountBadge tone="amber">{group.counts.decision}项决策</CountBadge>}{group.counts.task > 0 && <CountBadge tone="green">{group.counts.task}项任务</CountBadge>}{group.counts.delivery > 0 && <CountBadge tone="red">{group.counts.delivery}个交付版本</CountBadge>}</div>
            <div className="mt-4 flex flex-col gap-3 border-t pt-3 sm:flex-row sm:items-center sm:justify-between"><p className="text-xs text-slate-500">操作人：{group.primary.actor}</p><div className="flex flex-wrap gap-2">{progress?.sourceName && <ActionButton onClick={() => props.onNavigate?.('sources')}><FileText className="h-3.5 w-3.5" />查看来源资料</ActionButton>}{progress && progress.origin !== 'system' && canEdit(props.role) && <ActionButton onClick={() => setDraft(progress)}><Pencil className="h-3.5 w-3.5" />编辑进展</ActionButton>}{target.targetType && target.targetType !== 'progress' && <ActionButton onClick={() => jumpTo(target)}>查看相关内容<ChevronRight className="h-3.5 w-3.5" /></ActionButton>}<ActionButton onClick={() => setExpanded(current => { const next = new Set(current); if (next.has(group.id)) next.delete(group.id); else next.add(group.id); return next; })}>{open ? <ChevronUp className="h-3.5 w-3.5" /> : <ChevronDown className="h-3.5 w-3.5" />}{open ? '收起操作记录' : `展开${group.events.length}条操作记录`}</ActionButton></div></div>
            {open && <div className="mt-3 space-y-2 rounded-xl bg-slate-50 p-3">{group.events.map(event => <div key={event.id} className="flex gap-3 text-sm"><span className="shrink-0 text-xs text-slate-400">{displayTime(event.occurredAt)}</span><div><p className="text-slate-700">{event.title}</p>{event.summary && <p className="mt-0.5 text-xs text-slate-500">{event.summary}</p>}</div></div>)}</div>}
          </article>;
        })}</section>)}{!groups.length && <p className="rounded-xl bg-slate-50 p-8 text-center text-sm text-slate-400">当前筛选下还没有项目进展</p>}</div>
      </section>
    </> : <section className="rounded-2xl border border-slate-200 bg-white p-5 shadow-sm"><div className="flex flex-wrap items-center justify-between gap-3"><div><h3 className="font-bold">完整记录</h3><p className="mt-1 text-xs text-slate-500">用于审计和追溯，保留每一条人工、AI确认和系统操作。</p></div><select value={filter} onChange={event => setFilter(event.target.value as typeof filter)} className={inputClass + ' max-w-40'}>{filterOptions.filter(([value]) => value !== 'key').map(([value,label]) => <option key={value} value={value}>{label}</option>)}</select></div><div className="mt-5 space-y-6">{dateGroups(auditEvents).map(dateGroup => <section key={dateGroup.date}><h3 className="mb-2 text-sm font-semibold text-slate-500">{dateGroup.date}</h3><div className="space-y-1">{dateGroup.items.map(event => <div key={event.id} className="relative border-l-2 border-slate-200 py-3 pl-5"><span className="absolute -left-[5px] top-5 h-2 w-2 rounded-full bg-slate-400" /><div className="flex flex-wrap items-center gap-2"><p className="font-medium text-slate-900">{event.title}</p><span className="rounded-full bg-slate-100 px-2 py-0.5 text-[10px] text-slate-600">{categoryText[event.category]}</span><OriginBadge origin={event.origin} /></div>{event.summary && <p className="mt-1 text-sm text-slate-600">{event.summary}</p>}<div className="mt-1 flex items-center gap-3 text-xs text-slate-400"><span>{displayTime(event.occurredAt)}</span><span>{event.actor}</span>{event.targetType && event.targetType !== 'progress' && <button onClick={() => jumpTo(event)} className="font-semibold text-red-600">查看来源对象</button>}</div></div>)}</div></section>)}</div></section>}
    {draft && <ProgressDrawer draft={draft} onClose={() => setDraft(null)} onSave={saveProgress} />}
  </div>;
}

function SourcesPanel(props: CommonProps & { onAiUpload?: () => void }) {
  const [draft, setDraft] = useState<PrototypeSourceDocument | null>(null);
  const save = (source: PrototypeSourceDocument) => {
    props.setWorkspace(current => { const saved = { ...source, id: source.id || nextCode('SRC', current.sources), origin: 'manual' as const }; return appendProjectEvent({ ...current, sources: upsert(current.sources, saved) }, { category: 'source', actionType: source.id ? 'source_updated' : 'source_added', importance: 'normal', title: `${source.id ? '更新' : '新增'}项目资料：${saved.title}`, summary: saved.summary, occurredAt: nowStamp(), actor: current.project.owner, origin: 'manual', targetType: 'source', targetId: saved.id }); });
    setDraft(null);
    props.notify('项目资料已保存');
  };
  return <div className="space-y-4">{props.onAiUpload && <section className="rounded-2xl border border-violet-200 bg-gradient-to-r from-violet-50 to-blue-50 p-5"><div className="flex flex-wrap items-center justify-between gap-4"><div><div className="flex items-center gap-2"><PlannedBadge /><h2 className="font-bold">让AI一次整理整个项目</h2></div><p className="mt-2 text-sm text-slate-600">AI是辅助入口；会议与资料仍可由项目成员手工新增、编辑和归档。</p></div><PrimaryAction onClick={props.onAiUpload}><Upload className="h-4 w-4" />上传资料并让AI整理</PrimaryAction></div></section>}
    <div className="flex flex-wrap items-end justify-between gap-3"><div><div className="flex items-center gap-2"><ExistingBadge /><h2 className="text-xl font-bold">会议与资料</h2></div><p className="mt-1 text-sm text-slate-500">原文件不可覆盖；替换时创建新资料版本。</p></div>{canEdit(props.role) && <div className="flex flex-wrap gap-2"><label className="cursor-pointer"><input type="file" className="hidden" onChange={event => { const file = event.target.files?.[0]; if (!file) return; save({ ...emptySource(), title: file.name, summary: '新上传文件，等待补充摘要。', type: 'document' }); event.target.value = ''; }} /><ActionButton asSpan><Upload className="h-3.5 w-3.5" />上传文件</ActionButton></label><ActionButton onClick={() => setDraft(emptySource())}><Plus className="h-3.5 w-3.5" />添加文本或链接</ActionButton></div>}</div>
    <div className="grid gap-3 md:grid-cols-2">{props.workspace.sources.map(source => <section key={source.id} className={`rounded-2xl border bg-white p-4 shadow-sm ${source.status === 'archived' ? 'border-slate-100 opacity-60' : 'border-slate-200'}`}><div className="flex items-start gap-3"><div className="flex h-10 w-10 items-center justify-center rounded-xl bg-blue-50 text-blue-600"><FileText className="h-5 w-5" /></div><div className="min-w-0 flex-1"><div className="flex items-center gap-2"><h3 className="truncate font-semibold">{source.title}</h3><span className="text-[10px] text-slate-400">V{source.version}</span></div><p className="mt-1 text-xs leading-5 text-slate-500">{source.summary}</p><div className="mt-3 flex items-center gap-2"><OriginBadge origin={source.origin} /><span className="text-[11px] text-slate-400">{source.occurredAt}</span></div></div></div>{canEdit(props.role) && <div className="mt-3 flex gap-2 border-t pt-3"><button onClick={() => setDraft(source)} className="text-xs font-semibold text-slate-600">编辑资料信息</button>{source.status === 'active' && <button onClick={() => { props.setWorkspace(current => appendProjectEvent({ ...current, sources: current.sources.map(item => item.id === source.id ? { ...item, status: 'archived' } : item) }, { category: 'source', actionType: 'source_archived', importance: 'normal', title: `归档项目资料：${source.title}`, summary: '原文件仍保留，可在完整记录中追溯。', occurredAt: nowStamp(), actor: current.project.owner, origin: 'manual', targetType: 'source', targetId: source.id })); props.notify('资料已归档，原文件仍保留'); }} className="flex items-center gap-1 text-xs text-slate-400"><Archive className="h-3 w-3" />归档</button>}</div>}</section>)}</div>
    {draft && <SourceDrawer draft={draft} onClose={() => setDraft(null)} onSave={save} />}
  </div>;
}

export function PrototypeMyTasks({ role, workspace, setWorkspace, notify }: CommonProps) {
  const [taskDraft, setTaskDraft] = useState<PrototypePlanTask | null>(null);
  const mine = workspace.tasks.filter(task => task.owner === workspace.project.owner);
  return <div className="space-y-5"><div><div className="flex items-center gap-2"><ExistingBadge /><h1 className="text-2xl font-bold">我的任务</h1></div><p className="mt-1 text-sm text-slate-500">需求安排任务后，执行负责人会在这里看到自己的工作。</p></div><div className="grid gap-3 sm:grid-cols-3"><MiniMetric label="我的任务" value={`${mine.length}项`} /><MiniMetric label="进行中" value={`${mine.filter(item => item.status === 'in_progress').length}项`} /><MiniMetric label="待开始" value={`${mine.filter(item => item.status === 'todo').length}项`} /></div><Panel title={`${workspace.project.owner}的任务`} icon={<ListChecks className="h-5 w-5" />}><div className="space-y-2">{mine.map(task => <button key={task.id} onClick={() => canEdit(role) && setTaskDraft(task)} className="flex w-full items-center justify-between gap-3 rounded-xl border border-slate-100 p-4 text-left hover:bg-slate-50"><div><div className="flex items-center gap-2"><span className="font-mono text-xs text-slate-400">{task.id}</span><p className="font-semibold">{task.title}</p></div><p className="mt-1 text-xs text-slate-500">关联需求：{task.requirementIds.join('、') || '暂无'} · {task.plannedEnd || '未设置截止时间'}</p></div><div className="flex items-center gap-2"><StatusTag value={task.status} /><ChevronRight className="h-4 w-4 text-slate-300" /></div></button>)}</div></Panel>{taskDraft && <TaskDrawer draft={taskDraft} workspace={workspace} canAssign={canManage(role)} onClose={() => setTaskDraft(null)} onSave={task => { setWorkspace(current => { const previous = current.tasks.find(item => item.id === task.id); return appendProjectEvent({ ...current, tasks: upsert(current.tasks, { ...task, origin: task.origin }) }, { category: 'task', actionType: 'task_updated', importance: previous?.status !== task.status ? 'key' : 'normal', title: previous?.status !== task.status ? `${task.id}状态变为${statusText[task.status]}` : `更新任务：${task.title}`, summary: `执行人：${task.owner || '待分配'}，进度：${task.progress}%`, occurredAt: nowStamp(), actor: current.project.owner, origin: task.origin, targetType: 'task', targetId: task.id }); }); setTaskDraft(null); notify('任务已更新，项目计划和项目进展同步变化'); }} />}</div>;
}

function ProfileDrawer({ profile, onClose, onSave }: { profile: PrototypeWorkspaceState['profile']; onClose: () => void; onSave: (profile: PrototypeWorkspaceState['profile']) => void }) {
  const [draft, setDraft] = useState(profile);
  return <RightDrawer title="编辑项目概览" description="这些字段可以手工维护，也可以由AI根据资料预填后再确认。" onClose={onClose}><div className="space-y-4"><TextArea label="项目背景" value={draft.background} onChange={background => setDraft({ ...draft, background })} /><TextArea label="项目目标" value={draft.objective} onChange={objective => setDraft({ ...draft, objective })} /><TextArea label="本阶段范围" value={draft.scope} onChange={scope => setDraft({ ...draft, scope })} /><TextArea label="当前情况" value={draft.currentSummary} onChange={currentSummary => setDraft({ ...draft, currentSummary })} /></div><DrawerActions onClose={onClose} onSave={() => onSave(draft)} /></RightDrawer>;
}

function PhaseDrawer({ draft: source, onClose, onSave }: { draft: PrototypePlanPhase; onClose: () => void; onSave: (phase: PrototypePlanPhase) => void }) {
  const [draft, setDraft] = useState(source);
  return <RightDrawer title={draft.id ? '编辑项目阶段' : '新增项目阶段'} description="阶段用于组织任务和预期成果。" onClose={onClose}><div className="space-y-4"><Input label="阶段名称" value={draft.title} onChange={title => setDraft({ ...draft, title })} /><TextArea label="阶段目标" value={draft.objective} onChange={objective => setDraft({ ...draft, objective })} /><div className="grid grid-cols-2 gap-3"><Input label="计划开始" type="date" value={draft.plannedStart} onChange={plannedStart => setDraft({ ...draft, plannedStart })} /><Input label="计划结束" type="date" value={draft.plannedEnd} onChange={plannedEnd => setDraft({ ...draft, plannedEnd })} /></div><TextArea label="预期成果" value={draft.expectedOutcome} onChange={expectedOutcome => setDraft({ ...draft, expectedOutcome })} /><Select label="阶段状态" value={draft.status} onChange={status => setDraft({ ...draft, status: status as PrototypePlanPhase['status'] })} options={[['not_started','未开始'],['in_progress','进行中'],['completed','已完成']]} /></div><DrawerActions onClose={onClose} onSave={() => onSave(draft)} disabled={!draft.title.trim()} /></RightDrawer>;
}

function TaskDrawer({ draft: source, workspace, canAssign, onClose, onSave }: { draft: PrototypePlanTask; workspace: PrototypeWorkspaceState; canAssign: boolean; onClose: () => void; onSave: (task: PrototypePlanTask) => void }) {
  const [draft, setDraft] = useState(source);
  return <RightDrawer title={draft.id ? '编辑项目任务' : '新增项目任务'} description="任务负责人是实际执行人，可以与需求负责人不同。" onClose={onClose}><div className="space-y-4"><Input label="任务名称" value={draft.title} onChange={title => setDraft({ ...draft, title })} /><TextArea label="任务说明" value={draft.description} onChange={description => setDraft({ ...draft, description })} /><Select label="所属阶段" value={draft.phaseId} onChange={phaseId => setDraft({ ...draft, phaseId })} options={workspace.phases.map(phase => [phase.id, phase.title])} /><Field label="任务执行人"><select disabled={!canAssign} className={inputClass} value={draft.owner || ''} onChange={event => setDraft({ ...draft, owner: event.target.value || undefined })}><option value="">待分配</option>{prototypeMembers.map(member => <option key={member}>{member}</option>)}</select>{!canAssign && <p className="mt-1 text-[11px] text-slate-400">只有项目负责人或管理员可以分配执行人</p>}</Field><div className="grid grid-cols-2 gap-3"><Select label="优先级" value={draft.priority} onChange={priority => setDraft({ ...draft, priority: priority as PrototypePlanTask['priority'] })} options={[['high','高'],['medium','中'],['low','低']]} /><Select label="状态" value={draft.status} onChange={status => setDraft({ ...draft, status: status as PrototypePlanTask['status'] })} options={[['todo','待开始'],['in_progress','进行中'],['blocked','阻塞'],['done','已完成']]} /></div><Field label={`完成进度 ${draft.progress}%`}><input type="range" min="0" max="100" step="10" value={draft.progress} onChange={event => setDraft({ ...draft, progress: Number(event.target.value) })} className="w-full accent-red-500" /></Field><div className="grid grid-cols-2 gap-3"><Input label="计划开始" type="date" value={draft.plannedStart} onChange={plannedStart => setDraft({ ...draft, plannedStart })} /><Input label="计划结束" type="date" value={draft.plannedEnd} onChange={plannedEnd => setDraft({ ...draft, plannedEnd })} /></div><Field label="关联需求"><div className="space-y-2 rounded-xl border border-slate-200 p-3">{workspace.requirements.filter(item => item.status !== 'rejected').map(requirement => <label key={requirement.id} className="flex items-center gap-2 text-sm"><input type="checkbox" checked={draft.requirementIds.includes(requirement.id)} onChange={event => setDraft({ ...draft, requirementIds: event.target.checked ? [...draft.requirementIds, requirement.id] : draft.requirementIds.filter(id => id !== requirement.id) })} className="accent-red-500" />{requirement.id} {requirement.title}</label>)}</div></Field><Input label="前置依赖" value={draft.dependency} onChange={dependency => setDraft({ ...draft, dependency })} placeholder="例如 TASK-003" /><TextArea label="预期成果" value={draft.expectedOutcome} onChange={expectedOutcome => setDraft({ ...draft, expectedOutcome })} /><TextArea label="实际成果" value={draft.actualOutcome} onChange={actualOutcome => setDraft({ ...draft, actualOutcome })} /></div><DrawerActions onClose={onClose} onSave={() => onSave(draft)} disabled={!draft.title.trim() || !draft.phaseId} /></RightDrawer>;
}

function RequirementDrawer({ draft: source, canAssign, onClose, onSave }: { draft: PrototypeRequirement; canAssign: boolean; onClose: () => void; onSave: (requirement: PrototypeRequirement) => void }) {
  const [draft, setDraft] = useState(source);
  return <RightDrawer title={draft.id ? '编辑需求' : '新增需求'} description="需求负责人承担业务责任；具体实施通过项目任务分配。" onClose={onClose}><div className="space-y-4"><Input label="需求名称" value={draft.title} onChange={title => setDraft({ ...draft, title })} /><TextArea label="客户原始诉求" value={draft.customerStatement} onChange={customerStatement => setDraft({ ...draft, customerStatement })} /><TextArea label="业务价值" value={draft.businessValue} onChange={businessValue => setDraft({ ...draft, businessValue })} /><div className="grid grid-cols-2 gap-3"><Select label="优先级" value={draft.priority} onChange={priority => setDraft({ ...draft, priority: priority as PrototypeRequirement['priority'] })} options={[['high','高'],['medium','中'],['low','低']]} /><Field label="需求状态"><select disabled={!canAssign} className={inputClass} value={draft.status} onChange={event => setDraft({ ...draft, status: event.target.value as PrototypeRequirement['status'] })}><option value="proposed">待确认</option><option value="confirmed">已确认</option><option value="in_progress">进行中</option><option value="delivered">已交付</option><option value="rejected">已拒绝</option></select></Field></div><Field label="需求负责人"><select disabled={!canAssign} className={inputClass} value={draft.owner || ''} onChange={event => setDraft({ ...draft, owner: event.target.value || undefined })}><option value="">待分配</option>{prototypeMembers.map(member => <option key={member}>{member}</option>)}</select>{!canAssign && <p className="mt-1 text-[11px] text-slate-400">只有项目负责人或管理员可以正式分配</p>}</Field><Input label="来源资料" value={draft.sourceName || ''} onChange={sourceName => setDraft({ ...draft, sourceName })} /></div><DrawerActions onClose={onClose} onSave={() => onSave(draft)} disabled={!draft.title.trim()} /></RightDrawer>;
}

function ArrangeRequirementDrawer({ requirement, workspace, onClose, onSave }: { requirement: PrototypeRequirement; workspace: PrototypeWorkspaceState; onClose: () => void; onSave: (owner: string | undefined, task: PrototypePlanTask) => void }) {
  const [owner, setOwner] = useState(requirement.owner || '');
  const [task, setTask] = useState<PrototypePlanTask>({ ...emptyTask(workspace.phases.find(phase => phase.status === 'in_progress')?.id ?? workspace.phases[0]?.id ?? ''), title: `实现：${requirement.title}`, description: requirement.customerStatement, priority: requirement.priority, requirementIds: [requirement.id], expectedOutcome: requirement.businessValue });
  return <RightDrawer title="确认需求并安排任务" description="先确认需求责任，再创建实际执行任务；两位负责人可以不同。" onClose={onClose}><div className="space-y-5"><div className="rounded-xl bg-blue-50 p-4"><p className="text-xs font-semibold text-blue-700">{requirement.id}</p><p className="mt-1 font-bold text-blue-950">{requirement.title}</p></div><Field label="需求负责人"><select className={inputClass} value={owner} onChange={event => setOwner(event.target.value)}><option value="">待分配</option>{prototypeMembers.map(member => <option key={member}>{member}</option>)}</select></Field><div className="border-t pt-5"><h3 className="font-bold">创建执行任务</h3><p className="mt-1 text-xs text-slate-500">任务将自动关联这条需求并进入项目计划。</p></div><Input label="任务名称" value={task.title} onChange={title => setTask({ ...task, title })} /><Select label="所属阶段" value={task.phaseId} onChange={phaseId => setTask({ ...task, phaseId })} options={workspace.phases.map(phase => [phase.id, phase.title])} /><Field label="任务执行人"><select className={inputClass} value={task.owner || ''} onChange={event => setTask({ ...task, owner: event.target.value || undefined })}><option value="">暂不分配</option>{prototypeMembers.map(member => <option key={member}>{member}</option>)}</select></Field><div className="grid grid-cols-2 gap-3"><Input label="计划开始" type="date" value={task.plannedStart} onChange={plannedStart => setTask({ ...task, plannedStart })} /><Input label="计划结束" type="date" value={task.plannedEnd} onChange={plannedEnd => setTask({ ...task, plannedEnd })} /></div><TextArea label="预期成果" value={task.expectedOutcome} onChange={expectedOutcome => setTask({ ...task, expectedOutcome })} /></div><DrawerActions onClose={onClose} onSave={() => onSave(owner || undefined, task)} disabled={!task.title.trim() || !task.phaseId} saveLabel="确认需求并创建任务" /></RightDrawer>;
}

function DecisionDrawer({ draft: source, onClose, onSave }: { draft: PrototypeDecision; onClose: () => void; onSave: (decision: PrototypeDecision) => void }) {
  const [draft, setDraft] = useState(source);
  const updateOption = (index: number, patch: Partial<PrototypeDecision['options'][number]>) => setDraft({ ...draft, options: draft.options.map((option, optionIndex) => optionIndex === index ? { ...option, ...patch } : option) });
  return <RightDrawer title={draft.id ? '编辑决策草稿' : '新增决策'} description="候选方案和未采用原因会一起保留。" onClose={onClose}><div className="space-y-4"><Input label="决策名称" value={draft.title} onChange={title => setDraft({ ...draft, title })} /><TextArea label="要解决的问题" value={draft.problem} onChange={problem => setDraft({ ...draft, problem })} /><TextArea label="背景" value={draft.background} onChange={background => setDraft({ ...draft, background })} /><TextArea label="最终方案" value={draft.finalChoice} onChange={finalChoice => setDraft({ ...draft, finalChoice })} /><TextArea label="决策依据" value={draft.rationale} onChange={rationale => setDraft({ ...draft, rationale })} /><div className="flex items-center justify-between border-t pt-4"><h3 className="font-bold">候选方案</h3><ActionButton onClick={() => setDraft({ ...draft, options: [...draft.options, { title: '新方案', pros: '', cons: '', cost: '', risk: '', rejectionReason: '' }] })}><Plus className="h-3.5 w-3.5" />增加方案</ActionButton></div>{draft.options.map((option, index) => <div key={index} className="space-y-3 rounded-xl border border-slate-200 p-3"><div className="flex items-center justify-between"><p className="text-xs font-semibold text-slate-500">方案{index + 1}</p><button onClick={() => setDraft({ ...draft, options: draft.options.filter((_, optionIndex) => index !== optionIndex) })} className="text-slate-400"><X className="h-4 w-4" /></button></div><Input label="方案名称" value={option.title} onChange={title => updateOption(index, { title })} /><div className="grid grid-cols-2 gap-3"><TextArea label="优点" value={option.pros} onChange={pros => updateOption(index, { pros })} /><TextArea label="缺点" value={option.cons} onChange={cons => updateOption(index, { cons })} /></div><Input label="成本" value={option.cost} onChange={cost => updateOption(index, { cost })} /><TextArea label="风险" value={option.risk} onChange={risk => updateOption(index, { risk })} /><TextArea label="未采用原因" value={option.rejectionReason} onChange={rejectionReason => updateOption(index, { rejectionReason })} /></div>)}</div><DrawerActions onClose={onClose} onSave={() => onSave(draft)} disabled={!draft.title.trim()} /></RightDrawer>;
}

function ProgressDrawer({ draft: source, onClose, onSave }: { draft: PrototypeProgress; onClose: () => void; onSave: (progress: PrototypeProgress) => void }) {
  const [draft, setDraft] = useState(source);
  return <RightDrawer title={draft.id ? '编辑项目进展' : '记录项目进展'} description="这是人工确认后的阶段性说明，不替代任务和需求状态。" onClose={onClose}><div className="space-y-4"><Input label="进展标题" value={draft.title} onChange={title => setDraft({ ...draft, title })} /><Input label="发生时间" type="datetime-local" value={draft.occurredAt.replace(' ', 'T')} onChange={occurredAt => setDraft({ ...draft, occurredAt: occurredAt.replace('T', ' ') })} /><TextArea label="已完成事项" value={draft.completed} onChange={completed => setDraft({ ...draft, completed })} /><TextArea label="进行中事项" value={draft.inProgress} onChange={inProgress => setDraft({ ...draft, inProgress })} /><TextArea label="阻塞" value={draft.blockers} onChange={blockers => setDraft({ ...draft, blockers })} /><TextArea label="下一步" value={draft.nextStep} onChange={nextStep => setDraft({ ...draft, nextStep })} /><Input label="来源资料（可选）" value={draft.sourceName || ''} onChange={sourceName => setDraft({ ...draft, sourceName })} placeholder="例如：客户周会纪要" /></div><DrawerActions onClose={onClose} onSave={() => onSave(draft)} disabled={!draft.title.trim()} /></RightDrawer>;
}

function RiskDrawer({ draft: source, canAssign, onClose, onSave }: { draft: PrototypeRisk; canAssign: boolean; onClose: () => void; onSave: (risk: PrototypeRisk) => void }) { const [draft, setDraft] = useState(source); return <RightDrawer title={draft.id ? '编辑风险' : '新增风险'} description="风险可以来自人工判断或经确认的AI建议。" onClose={onClose}><div className="space-y-4"><TextArea label="风险描述" value={draft.description} onChange={description => setDraft({ ...draft, description })} /><TextArea label="可能影响" value={draft.impact} onChange={impact => setDraft({ ...draft, impact })} /><Select label="发生可能性" value={draft.likelihood} onChange={likelihood => setDraft({ ...draft, likelihood: likelihood as PrototypeRisk['likelihood'] })} options={[['high','高'],['medium','中'],['low','低']]} /><TextArea label="应对方式" value={draft.mitigation} onChange={mitigation => setDraft({ ...draft, mitigation })} /><Field label="负责人"><select disabled={!canAssign} className={inputClass} value={draft.owner || ''} onChange={event => setDraft({ ...draft, owner: event.target.value || undefined })}><option value="">待分配</option>{prototypeMembers.map(member => <option key={member}>{member}</option>)}</select></Field><Select label="状态" value={draft.status} onChange={status => setDraft({ ...draft, status: status as PrototypeRisk['status'] })} options={[['open','待处理'],['mitigating','应对中'],['closed','已关闭']]} /></div><DrawerActions onClose={onClose} onSave={() => onSave(draft)} disabled={!draft.description.trim()} /></RightDrawer>; }

function StakeholderDrawer({ draft: source, onClose, onSave }: { draft: PrototypeStakeholder; onClose: () => void; onSave: (stakeholder: PrototypeStakeholder) => void }) { const [draft, setDraft] = useState(source); return <RightDrawer title={draft.id ? '编辑关键人' : '新增关键人'} description="保留客户角色、关注点和最近互动。" onClose={onClose}><div className="space-y-4"><Input label="姓名" value={draft.name} onChange={name => setDraft({ ...draft, name })} /><Input label="职位" value={draft.title} onChange={title => setDraft({ ...draft, title })} /><Input label="项目角色" value={draft.projectRole} onChange={projectRole => setDraft({ ...draft, projectRole })} /><TextArea label="关注点" value={draft.concerns} onChange={concerns => setDraft({ ...draft, concerns })} /><Select label="影响力" value={draft.influence} onChange={influence => setDraft({ ...draft, influence: influence as PrototypeStakeholder['influence'] })} options={[['high','高'],['medium','中'],['low','低']]} /><Input label="态度" value={draft.attitude} onChange={attitude => setDraft({ ...draft, attitude })} /><Input label="最近互动" type="date" value={draft.lastInteractionAt} onChange={lastInteractionAt => setDraft({ ...draft, lastInteractionAt })} /></div><DrawerActions onClose={onClose} onSave={() => onSave(draft)} disabled={!draft.name.trim()} /></RightDrawer>; }

function SourceDrawer({ draft: source, onClose, onSave }: { draft: PrototypeSourceDocument; onClose: () => void; onSave: (source: PrototypeSourceDocument) => void }) { const [draft, setDraft] = useState(source); return <RightDrawer title={draft.id ? '编辑资料信息' : '添加项目资料'} description="可以添加会议文本、手工笔记或外部链接；原文件不会被覆盖。" onClose={onClose}><div className="space-y-4"><Input label="资料标题" value={draft.title} onChange={title => setDraft({ ...draft, title })} /><Select label="资料类型" value={draft.type} onChange={type => setDraft({ ...draft, type: type as PrototypeSourceDocument['type'] })} options={[['document','项目文档'],['meeting','会议纪要'],['note','手工笔记'],['link','外部链接']]} /><TextArea label="人工摘要" value={draft.summary} onChange={summary => setDraft({ ...draft, summary })} /><Input label="发生时间" type="date" value={draft.occurredAt} onChange={occurredAt => setDraft({ ...draft, occurredAt })} /></div><DrawerActions onClose={onClose} onSave={() => onSave(draft)} disabled={!draft.title.trim()} /></RightDrawer>; }

function RightDrawer({ title, description, onClose, children }: { title: string; description: string; onClose: () => void; children: ReactNode }) { return <div className="fixed inset-0 z-[60] flex justify-end bg-slate-950/30" onMouseDown={event => event.target === event.currentTarget && onClose()}><aside className="prototype-enter prototype-scrollbar flex h-full w-full max-w-xl flex-col overflow-y-auto bg-white shadow-2xl"><div className="sticky top-0 z-10 border-b bg-white px-6 py-5"><button onClick={onClose} className="absolute right-5 top-5 rounded-lg bg-slate-100 p-2 text-slate-500"><X className="h-4 w-4" /></button><h2 className="pr-12 text-xl font-bold">{title}</h2><p className="mt-2 pr-12 text-sm leading-6 text-slate-500">{description}</p></div><div className="flex-1 p-6">{children}</div></aside></div>; }
function DrawerActions({ onClose, onSave, disabled = false, saveLabel = '保存' }: { onClose: () => void; onSave: () => void; disabled?: boolean; saveLabel?: string }) { return <div className="mt-7 flex justify-end gap-2 border-t pt-5"><button onClick={onClose} className="rounded-xl border border-slate-200 px-4 py-2 text-sm">取消</button><button disabled={disabled} onClick={onSave} className="rounded-xl bg-slate-900 px-4 py-2 text-sm font-semibold text-white disabled:cursor-not-allowed disabled:opacity-40">{saveLabel}</button></div>; }
function Field({ label, children }: { label: string; children: ReactNode }) { return <label className="block"><span className="mb-1.5 block text-xs font-semibold text-slate-600">{label}</span>{children}</label>; }
function Input({ label, value, onChange, type = 'text', placeholder }: { label: string; value: string; onChange: (value: string) => void; type?: string; placeholder?: string }) { return <Field label={label}><input type={type} value={value} placeholder={placeholder} onChange={event => onChange(event.target.value)} className={inputClass} /></Field>; }
function TextArea({ label, value, onChange }: { label: string; value: string; onChange: (value: string) => void }) { return <Field label={label}><textarea value={value} onChange={event => onChange(event.target.value)} className={textareaClass} /></Field>; }
function Select({ label, value, onChange, options }: { label: string; value: string; onChange: (value: string) => void; options: string[][] }) { return <Field label={label}><select className={inputClass} value={value} onChange={event => onChange(event.target.value)}>{options.map(([key, text]) => <option key={key} value={key}>{text}</option>)}</select></Field>; }
function Panel({ title, icon, action, children }: { title: string; icon: ReactNode; action?: ReactNode; children: ReactNode }) { return <section className="rounded-2xl border border-slate-200 bg-white p-5 shadow-sm"><div className="mb-4 flex items-center justify-between gap-3"><div className="flex items-center gap-2 text-slate-600">{icon}<h2 className="font-bold text-slate-900">{title}</h2></div>{action}</div>{children}</section>; }
function Info({ label, value, warn = false }: { label: string; value: string; warn?: boolean }) { return <div className={`rounded-xl p-3 ${warn ? 'bg-amber-50' : 'bg-slate-50'}`}><p className={`text-[11px] ${warn ? 'text-amber-600' : 'text-slate-400'}`}>{label}</p><p className="mt-1 text-sm leading-6 text-slate-700">{value}</p></div>; }
function ActionButton({ onClick, children, asSpan = false }: { onClick?: () => void; children: ReactNode; asSpan?: boolean }) { const className = 'inline-flex items-center gap-1.5 rounded-lg border border-slate-200 bg-white px-3 py-2 text-xs font-semibold text-slate-600 hover:border-red-200 hover:text-red-600'; return asSpan ? <span className={className}>{children}</span> : <button onClick={onClick} className={className}>{children}</button>; }
function PrimaryAction({ onClick, children }: { onClick?: () => void; children: ReactNode }) { return <button onClick={onClick} className="inline-flex items-center gap-2 rounded-xl bg-[#ed1c24] px-4 py-2.5 text-sm font-semibold text-white shadow-sm hover:bg-[#d9151d]">{children}</button>; }
function MiniMetric({ label, value, warn = false }: { label: string; value: string; warn?: boolean }) { return <div className="rounded-2xl border border-slate-200 bg-white p-4 shadow-sm"><p className="text-xs text-slate-400">{label}</p><p className={`mt-1 text-xl font-black ${warn ? 'text-amber-600' : 'text-slate-900'}`}>{value}</p></div>; }
function StatusTag({ value }: { value: string }) { const warn = ['proposed','blocked','open','not_started','todo'].includes(value); const good = ['confirmed','completed','done','delivered','closed'].includes(value); return <span className={`rounded-full px-2 py-1 text-[10px] font-semibold ${good ? 'bg-emerald-50 text-emerald-700' : warn ? 'bg-amber-50 text-amber-700' : 'bg-blue-50 text-blue-700'}`}>{statusText[value] || value}</span>; }
export function OriginBadge({ origin }: { origin: string }) { const values: Record<string, [string,string]> = { manual: ['人工创建','bg-slate-100 text-slate-600'], ai_confirmed: ['AI建议·人工确认','bg-violet-100 text-violet-700'], system: ['系统生成','bg-blue-100 text-blue-700'], github_sync: ['GitHub同步','bg-slate-900 text-white'] }; const item = values[origin] || values.manual; return <span className={`rounded-full px-2 py-0.5 text-[10px] font-semibold ${item[1]}`}>{item[0]}</span>; }
function ExistingBadge() { return <span className="rounded-full bg-slate-100 px-2 py-1 text-[10px] font-semibold text-slate-500">已有功能</span>; }
function PlannedBadge() { return <span className="rounded-full bg-red-100 px-2 py-1 text-[10px] font-semibold text-red-600">新增规划</span>; }

const categoryText: Record<PrototypeProjectEventCategory, string> = {
  source: '会议资料', requirement: '需求', decision: '决策', task: '任务', delivery: '交付', project_state: '项目变化', progress: '阶段进展',
};

type ProgressGroup = {
  id: string;
  primary: PrototypeProjectEvent;
  events: PrototypeProjectEvent[];
  categories: PrototypeProjectEventCategory[];
  importance: 'key' | 'normal';
  detailOnly: boolean;
  occurredAt: string;
  progress?: PrototypeProgress;
  counts: Record<PrototypeProjectEventCategory, number>;
};

function withSyntheticEvents(workspace: PrototypeWorkspaceState, versions: DeliveryVersion[] = []) {
  const events = [...workspace.events];
  for (const progress of workspace.progress) {
    if (!events.some(event => event.targetType === 'progress' && event.targetId === progress.id)) {
      events.push({ id: `synthetic-${progress.id}`, category: 'progress', actionType: 'progress_recorded', importance: 'key', title: progress.title, summary: progressSummary(progress), occurredAt: progress.occurredAt, actor: workspace.project.owner, origin: progress.origin, targetType: 'progress', targetId: progress.id });
    }
  }
  for (const version of versions) {
    if (!events.some(event => event.targetType === 'delivery' && event.targetId === version.id)) {
      events.push({ id: `synthetic-delivery-${version.id}`, category: 'delivery', actionType: 'delivery_created', importance: version.status === 'accepted' || version.status === 'released' ? 'key' : 'normal', title: `${version.versionNo} ${version.name}`, summary: version.status === 'accepted' ? '交付版本已完成客户验收。' : version.status === 'released' ? '交付版本已发布。' : '交付版本草稿已建立，等待补充和检查。', occurredAt: version.releaseDate ? `${version.releaseDate} 12:00` : '2026-10-13 10:00', actor: version.owner, origin: version.origin || 'manual', targetType: 'delivery', targetId: version.id });
    }
  }
  return events.sort((a, b) => b.occurredAt.localeCompare(a.occurredAt));
}

function groupProjectEvents(events: PrototypeProjectEvent[], progressItems: PrototypeProgress[]): ProgressGroup[] {
  const buckets = new Map<string, PrototypeProjectEvent[]>();
  for (const event of events) {
    const key = event.batchKey || event.id;
    buckets.set(key, [...(buckets.get(key) || []), event]);
  }
  return [...buckets.entries()].map(([id, bucket]): ProgressGroup => {
    const sorted = [...bucket].sort((a, b) => b.occurredAt.localeCompare(a.occurredAt));
    const primary = (sorted.find(event => event.importance !== 'detail') || sorted[0])!;
    const categories = [...new Set(sorted.map(event => event.category))];
    const counts: Record<PrototypeProjectEventCategory, number> = { source: 0, requirement: 0, decision: 0, task: 0, delivery: 0, project_state: 0, progress: 0 };
    for (const event of sorted) counts[event.category] += 1;
    const progressEvent = sorted.find(event => event.targetType === 'progress');
    return {
      id, primary, events: sorted, categories,
      importance: sorted.some(event => event.importance === 'key') ? 'key' : 'normal',
      detailOnly: sorted.every(event => event.importance === 'detail'),
      occurredAt: sorted[0].occurredAt,
      progress: progressItems.find(item => item.id === progressEvent?.targetId),
      counts,
    };
  }).sort((a, b) => b.occurredAt.localeCompare(a.occurredAt));
}

function appendProjectEvent(workspace: PrototypeWorkspaceState, event: Omit<PrototypeProjectEvent, 'id'>): PrototypeWorkspaceState {
  const id = nextCode('EVT', workspace.events);
  return { ...workspace, events: [{ ...event, id }, ...workspace.events] };
}

function progressSummary(progress: PrototypeProgress) {
  return [progress.completed && `已完成：${progress.completed}`, progress.inProgress && `进行中：${progress.inProgress}`, progress.blockers && `阻塞：${progress.blockers}`, progress.nextStep && `下一步：${progress.nextStep}`].filter(Boolean).join(' ');
}

function dateGroups<T extends { occurredAt: string }>(items: T[]) {
  const groups = new Map<string, T[]>();
  for (const item of items) {
    const date = new Date(item.occurredAt.replace(' ', 'T')).toLocaleDateString('zh-CN', { year: 'numeric', month: 'long', day: 'numeric' });
    groups.set(date, [...(groups.get(date) || []), item]);
  }
  return [...groups.entries()].map(([date, values]) => ({ date, items: values }));
}

function displayDate(value: string) { return new Date(value.replace(' ', 'T')).toLocaleDateString('zh-CN', { month: 'numeric', day: 'numeric' }); }
function displayTime(value: string) { return new Date(value.replace(' ', 'T')).toLocaleTimeString('zh-CN', { hour: '2-digit', minute: '2-digit', hour12: false }); }
function nowStamp() { const date = new Date(); const pad = (value: number) => String(value).padStart(2, '0'); return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())} ${pad(date.getHours())}:${pad(date.getMinutes())}`; }
function metricValue(value: number, unit: string) { return value ? `${value}${unit}` : '暂无'; }
function groupLabel(group: ProgressGroup) { return group.categories.length > 1 ? '综合进展' : categoryText[group.primary.category]; }
function eventTone(category: PrototypeProjectEventCategory, importance: 'key' | 'normal') {
  if (importance === 'key') return 'border-l-emerald-500 border-y-slate-200 border-r-slate-200';
  return category === 'source' ? 'border-l-blue-500 border-y-slate-200 border-r-slate-200'
    : category === 'requirement' ? 'border-l-violet-500 border-y-slate-200 border-r-slate-200'
      : category === 'decision' ? 'border-l-amber-500 border-y-slate-200 border-r-slate-200'
        : category === 'delivery' ? 'border-l-red-500 border-y-slate-200 border-r-slate-200'
          : 'border-l-slate-400 border-y-slate-200 border-r-slate-200';
}
function eventIcon(category: PrototypeProjectEventCategory) {
  const Icon = category === 'source' ? FileText : category === 'requirement' ? ClipboardList : category === 'decision' ? Gavel : category === 'task' ? ListChecks : category === 'delivery' ? PackageCheck : category === 'project_state' ? Settings2 : category === 'progress' ? Clock3 : Bot;
  return <span className="flex h-8 w-8 items-center justify-center rounded-lg bg-slate-100 text-slate-600"><Icon className="h-4 w-4" /></span>;
}
function CountBadge({ tone, children }: { tone: 'blue' | 'violet' | 'amber' | 'green' | 'red'; children: ReactNode }) {
  const styles = { blue: 'bg-blue-50 text-blue-700', violet: 'bg-violet-50 text-violet-700', amber: 'bg-amber-50 text-amber-700', green: 'bg-emerald-50 text-emerald-700', red: 'bg-red-50 text-red-700' };
  return <span className={`rounded-full px-2.5 py-1 text-xs ${styles[tone]}`}>{children}</span>;
}

function upsert<T extends { id: string }>(items: T[], item: T) { const exists = items.some(value => value.id === item.id); return exists ? items.map(value => value.id === item.id ? item : value) : [item, ...items]; }
function nextCode<T extends { id: string }>(prefix: string, items: T[]) { const max = items.reduce((value, item) => Math.max(value, Number(item.id.match(/(\d+)$/)?.[1] || 0)), 0); return `${prefix}-${String(max + 1).padStart(3, '0')}`; }
function emptyPhase(): PrototypePlanPhase { return { id: '', title: '', objective: '', plannedStart: '2026-10-14', plannedEnd: '2026-11-15', expectedOutcome: '', status: 'not_started', origin: 'manual' }; }
function emptyTask(phaseId: string): PrototypePlanTask { return { id: '', phaseId, title: '', description: '', priority: 'medium', status: 'todo', progress: 0, plannedStart: '2026-10-14', plannedEnd: '2026-10-31', dependency: '', requirementIds: [], expectedOutcome: '', actualOutcome: '', origin: 'manual' }; }
function emptyRequirement(): PrototypeRequirement { return { id: '', title: '', customerStatement: '', businessValue: '', priority: 'medium', status: 'proposed', updatedAt: '刚刚', taskIds: [], origin: 'manual' }; }
function emptyDecision(): PrototypeDecision { return { id: '', title: '', problem: '', background: '', finalChoice: '', rationale: '', status: 'proposed', options: [], origin: 'manual' }; }
function emptyProgress(): PrototypeProgress { return { id: '', title: '', completed: '', inProgress: '', blockers: '', nextStep: '', occurredAt: nowStamp(), origin: 'manual' }; }
function emptyRisk(): PrototypeRisk { return { id: '', description: '', impact: '', likelihood: 'medium', mitigation: '', status: 'open', origin: 'manual' }; }
function emptyStakeholder(): PrototypeStakeholder { return { id: '', name: '', title: '', projectRole: '', concerns: '', influence: 'medium', attitude: '', lastInteractionAt: '2026-10-13', origin: 'manual' }; }
function emptySource(): PrototypeSourceDocument { return { id: '', title: '', type: 'note', summary: '', occurredAt: '2026-10-13', status: 'active', version: 1, origin: 'manual' }; }

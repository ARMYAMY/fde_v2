import { useState, type Dispatch, type SetStateAction } from 'react';
import {
  AlertTriangle,
  ArrowLeft,
  BadgeCheck,
  BarChart3,
  Bot,
  Boxes,
  Briefcase,
  FileArchive,
  FolderKanban,
  Check,
  CheckCircle2,
  ChevronDown,
  ChevronRight,
  CircleDot,
  ClipboardList,
  Clock3,
  Code2,
  ExternalLink,
  FileText,
  GitCommitHorizontal,
  GitBranch,
  GitMerge,
  Gavel,
  HelpCircle,
  LayoutDashboard,
  Lightbulb,
  ListChecks,
  MessageSquareQuote,
  Mic,
  PackageCheck,
  Pencil,
  PlayCircle,
  Plus,
  RefreshCcw,
  Rocket,
  Search,
  Settings,
  Settings2,
  ShieldCheck,
  TestTube2,
  UserRoundCheck,
  UserCircle,
  Users,
  X,
} from 'lucide-react';
import { WorkspaceFrame, type WorkspaceFrameNavItem } from '@/components/layout/WorkspaceFrame';
import { ProjectTabsBar, type ProjectTabItem } from '@/components/project/ProjectTabsBar';
import { Tabs, TabsContent } from '@/components/ui/tabs';
import { MOSAIC_ASSET_CENTER_URL } from '@/config/externalApps';
import { initialRepositoryEvents, initialVersions, initialWorkspaceState } from './mockData';
import { AiUploadModal, initialAiSuggestions, ProjectAiOrganizer } from './ProjectAiOrganizer';
import { OriginBadge, OverviewManualSections, ProjectDataPanel, ProjectIdentityDrawer, PrototypeMyTasks } from './ProjectDataPanels';
import type {
  AiAnalysisStage,
  AiSuggestion,
  AiWriteResult,
  DeliveryEditSection,
  DeliveryStatus,
  DeliveryVersion,
  DemoRole,
  PrototypePage,
  PrototypeProjectEvent,
  PrototypeWorkspaceState,
  RepositoryEvent,
} from './types';

const roleLabels: Record<DemoRole, string> = {
  admin: '管理员',
  owner: '项目负责人',
  member: '项目成员',
  viewer: '普通团队成员',
};

const deliveryStatus: Record<DeliveryStatus, { label: string; tone: string }> = {
  draft: { label: '草稿', tone: 'bg-slate-100 text-slate-700' },
  testing: { label: '测试中', tone: 'bg-amber-100 text-amber-800' },
  released: { label: '已发布', tone: 'bg-blue-100 text-blue-800' },
  accepted: { label: '客户已验收', tone: 'bg-emerald-100 text-emerald-800' },
  deprecated: { label: '已废弃', tone: 'bg-slate-100 text-slate-500' },
};

const roleCanEdit = (role: DemoRole) => role === 'admin' || role === 'owner' || role === 'member';
const roleCanManage = (role: DemoRole) => role === 'admin' || role === 'owner';
const nextPrototypeCode = <T extends { id: string }>(prefix: string, items: T[]) => {
  const max = items.reduce((value, item) => Math.max(value, Number(item.id.match(/(\d+)$/)?.[1] || 0)), 0);
  return `${prefix}-${String(max + 1).padStart(3, '0')}`;
};
const prototypeNow = () => localDateTime(new Date());
const localDateTime = (date: Date) => {
  const pad = (value: number) => String(value).padStart(2, '0');
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())} ${pad(date.getHours())}:${pad(date.getMinutes())}`;
};
const aiSuggestionEventCategory = (kind: AiSuggestion['kind']): PrototypeProjectEvent['category'] => kind === 'requirement' ? 'requirement'
  : kind === 'decision' ? 'decision'
    : kind === 'plan_task' ? 'task'
      : kind === 'delivery_draft' ? 'delivery'
        : kind === 'progress_update' ? 'progress'
          : 'project_state';
const aiSuggestionEventTitle = (item: AiSuggestion) => item.kind === 'project_profile' ? '更新项目概览'
  : item.kind === 'requirement' ? item.payload.title
    : item.kind === 'decision' ? item.payload.title
      : item.kind === 'plan_phase' ? item.payload.title
        : item.kind === 'plan_task' ? item.payload.title
          : item.kind === 'progress_update' ? item.payload.title
            : item.kind === 'risk' ? item.payload.description
              : item.kind === 'stakeholder' ? `${item.payload.name} · ${item.payload.projectRole}`
                : `${item.payload.versionNo} ${item.payload.name}`;
const aiSuggestionEventTarget = (item: AiSuggestion, workspace: PrototypeWorkspaceState, deliveryId: string): Pick<PrototypeProjectEvent, 'targetType' | 'targetId'> => {
  if (item.kind === 'requirement') return { targetType: 'requirement', targetId: workspace.requirements.find(value => value.title === item.payload.title || value.id === 'REQ-005')?.id };
  if (item.kind === 'decision') return { targetType: 'decision', targetId: workspace.decisions.find(value => value.title === item.payload.title)?.id };
  if (item.kind === 'plan_task') return { targetType: 'task', targetId: workspace.tasks.find(value => value.title === item.payload.title)?.id };
  if (item.kind === 'progress_update') return { targetType: 'progress', targetId: workspace.progress.find(value => value.title === item.payload.title)?.id };
  if (item.kind === 'delivery_draft') return { targetType: 'delivery', targetId: deliveryId };
  return { targetType: 'project', targetId: workspace.project.code };
};
const appendWorkspaceEvent = (workspace: PrototypeWorkspaceState, event: Omit<PrototypeProjectEvent, 'id'>): PrototypeWorkspaceState => ({
  ...workspace,
  events: [{ ...event, id: `EVT-${Date.now()}-${workspace.events.length + 1}` }, ...workspace.events],
});

type Modal = 'create-version' | 'link-event' | 'accept-version' | 'ai-upload' | null;

const prototypeNavItems: WorkspaceFrameNavItem[] = [
  { path: '/dashboard', label: '工作台', icon: LayoutDashboard },
  { path: '/projects', label: '项目', icon: FolderKanban },
  { path: '/my-tasks', label: '我的任务', icon: ListChecks, badge: 4 },
  { path: '/assets', label: '资产中心', icon: Boxes, externalUrl: MOSAIC_ASSET_CENTER_URL, externalLabel: '外部应用' },
  { path: '/weekly-report', label: '周报', icon: BarChart3 },
  { path: '/customers', label: '客户总览', icon: Users },
  { path: '/staff', label: '人员资源库', icon: UserCircle },
  { path: '/scenarios', label: '场景机会库', icon: Lightbulb },
  { path: '/talk-tracks', label: '话术库', icon: MessageSquareQuote },
  { path: '/faq', label: 'FAQ中心', icon: HelpCircle },
  { path: '/search', label: '全局搜索', icon: Search },
  { path: '/process-recording', label: '知识包生成', icon: Mic },
  { path: '/settings', label: 'API设置', icon: Settings },
];

export function WorkspaceFuturePrototype() {
  const [page, setPage] = useState<PrototypePage>('projects');
  const [role, setRole] = useState<DemoRole>('owner');
  const [versions, setVersions] = useState(initialVersions);
  const [selectedVersionId, setSelectedVersionId] = useState('v10');
  const [events, setEvents] = useState(initialRepositoryEvents);
  const [modal, setModal] = useState<Modal>(null);
  const [linkingEventId, setLinkingEventId] = useState<string | null>(null);
  const [toast, setToast] = useState('');
  const [guideOpen, setGuideOpen] = useState(false);
  const [guideDone, setGuideDone] = useState<number[]>([]);
  const [analysisStage, setAnalysisStage] = useState<AiAnalysisStage>('idle');
  const [analysisSources, setAnalysisSources] = useState<string[]>([]);
  const [aiSuggestions, setAiSuggestions] = useState<AiSuggestion[]>(initialAiSuggestions);
  const [writeResult, setWriteResult] = useState<AiWriteResult | null>(null);
  const [editingSection, setEditingSection] = useState<DeliveryEditSection | null>(null);
  const [workspace, setWorkspace] = useState<PrototypeWorkspaceState>(initialWorkspaceState);

  const selectedVersion = versions.find(item => item.id === selectedVersionId) ?? versions[0];

  const notify = (message: string) => {
    setToast(message);
    window.setTimeout(() => setToast(''), 2600);
  };

  const openVersion = (id: string) => {
    setSelectedVersionId(id);
    setPage('version-detail');
  };

  const resetDemo = () => {
    setVersions(initialVersions);
    setEvents(initialRepositoryEvents);
    setSelectedVersionId('v10');
    setPage('projects');
    setGuideDone([]);
    setModal(null);
    setAnalysisStage('idle');
    setAnalysisSources([]);
    setAiSuggestions(initialAiSuggestions);
    setWriteResult(null);
    setEditingSection(null);
    setWorkspace(initialWorkspaceState);
    notify('演示数据已恢复');
  };

  const startAiAnalysis = (files: string[]) => {
    const incremental = aiSuggestions.some(item => item.status === 'accepted') || Boolean(writeResult);
    setAnalysisSources(files);
    setWriteResult(null);
    const source = incremental
      ? initialAiSuggestions.filter(item => ['project_profile', 'requirement', 'plan_task', 'risk', 'stakeholder', 'progress_update'].includes(item.kind)).map(item => {
          if (item.kind === 'requirement') return { ...item, action: 'update' as const, currentValue: '人工确认后回写业务邮件', suggestedValue: '补充失败重试和回写审计要求' };
          if (item.kind === 'plan_task') return { ...item, action: 'complete' as const, currentValue: '进行中', suggestedValue: '资料明确记录原型评审已完成' };
          if (item.kind === 'risk') return { ...item, action: 'duplicate' as const, currentValue: '已有相似部署风险', suggestedValue: '关联并补充本次证据' };
          return item;
        })
      : initialAiSuggestions;
    setAiSuggestions(source.map(item => ({ ...item, status: 'pending', selected: item.action !== 'conflict' && item.action !== 'duplicate' })));
    setModal(null);
    setPage('ai-organizer');
    setAnalysisStage('parsing');
    window.setTimeout(() => setAnalysisStage('analyzing'), 850);
    window.setTimeout(() => setAnalysisStage('ready'), 1850);
  };

  const applyAiSuggestions = () => {
    const accepted = aiSuggestions.filter(item => item.status === 'pending' && item.selected && item.action !== 'conflict' && item.action !== 'duplicate');
    const operationId = Date.now();
    const activityBatchKey = `ai-review-${operationId}`;
    const aiDeliveryId = `v-ai-${operationId}`;
    const result: AiWriteResult = {
      profiles: accepted.filter(item => item.kind === 'project_profile').length,
      requirements: accepted.filter(item => item.kind === 'requirement').length,
      decisions: accepted.filter(item => item.kind === 'decision').length,
      phases: accepted.filter(item => item.kind === 'plan_phase').length,
      tasks: accepted.filter(item => item.kind === 'plan_task').length,
      risks: accepted.filter(item => item.kind === 'risk').length,
      stakeholders: accepted.filter(item => item.kind === 'stakeholder').length,
      progress: accepted.filter(item => item.kind === 'progress_update').length,
      deliveries: accepted.filter(item => item.kind === 'delivery_draft').length,
    };
    setWorkspace(current => {
      let next: PrototypeWorkspaceState = {
        ...current,
        requirements: [...current.requirements],
        decisions: [...current.decisions],
        phases: [...current.phases],
        tasks: [...current.tasks],
        progress: [...current.progress],
        events: [...current.events],
        risks: [...current.risks],
        stakeholders: [...current.stakeholders],
      };
      accepted.forEach(item => {
        if (item.kind === 'project_profile') {
          next = { ...next, profile: { ...item.payload, origin: 'ai_confirmed' } };
        }
        if (item.kind === 'requirement') {
          const existingIndex = next.requirements.findIndex(value => value.title === item.payload.title || (item.action === 'update' && value.id === 'REQ-005'));
          const existing = existingIndex >= 0 ? next.requirements[existingIndex] : undefined;
          const requirement = {
            id: existing?.id ?? nextPrototypeCode('REQ', next.requirements),
            title: item.payload.title,
            customerStatement: item.payload.customerStatement,
            businessValue: item.payload.businessValue,
            priority: item.payload.priority,
            status: existing?.status ?? ('confirmed' as const),
            owner: item.payload.suggestedOwner || existing?.owner || undefined,
            sourceName: item.sourceName,
            updatedAt: '刚刚',
            taskIds: existing?.taskIds ?? [],
            origin: 'ai_confirmed' as const,
          };
          next.requirements = existingIndex >= 0 ? next.requirements.map((value, index) => index === existingIndex ? requirement : value) : [requirement, ...next.requirements];
        }
        if (item.kind === 'decision') {
          const existing = next.decisions.find(value => value.title === item.payload.title);
          const decision = { id: existing?.id ?? nextPrototypeCode('DEC', next.decisions), ...item.payload, status: 'confirmed' as const, sourceName: item.sourceName, origin: 'ai_confirmed' as const };
          next.decisions = existing ? next.decisions.map(value => value.id === existing.id ? decision : value) : [decision, ...next.decisions];
        }
        if (item.kind === 'plan_phase') {
          const existing = next.phases.find(value => value.title === item.payload.title);
          const phase = { id: existing?.id ?? nextPrototypeCode('PHASE', next.phases), ...item.payload, status: existing?.status ?? ('not_started' as const), origin: 'ai_confirmed' as const };
          next.phases = existing ? next.phases.map(value => value.id === existing.id ? phase : value) : [...next.phases, phase];
        }
        if (item.kind === 'plan_task') {
          const existing = next.tasks.find(value => value.title === item.payload.title);
          const phaseId = next.phases.find(value => value.title === item.payload.phase)?.id ?? next.phases[0]?.id ?? '';
          const requirementId = next.requirements.find(value => item.payload.requirement.includes(value.id) || item.payload.requirement.includes(value.title))?.id;
          const task = {
            id: existing?.id ?? nextPrototypeCode('TASK', next.tasks), phaseId, title: item.payload.title, description: item.payload.description,
            owner: item.payload.suggestedOwner || existing?.owner || undefined, priority: item.payload.priority,
            status: item.action === 'complete' ? ('done' as const) : existing?.status ?? ('todo' as const), progress: item.action === 'complete' ? 100 : existing?.progress ?? 0,
            plannedStart: item.payload.plannedStart, plannedEnd: item.payload.plannedEnd, dependency: item.payload.dependency,
            requirementIds: requirementId ? [requirementId] : existing?.requirementIds ?? [], expectedOutcome: item.payload.expectedOutcome,
            actualOutcome: item.action === 'complete' ? '资料明确记录该任务已完成。' : existing?.actualOutcome ?? '', origin: 'ai_confirmed' as const,
          };
          next.tasks = existing ? next.tasks.map(value => value.id === existing.id ? task : value) : [task, ...next.tasks];
          if (requirementId) next.requirements = next.requirements.map(value => value.id === requirementId && !value.taskIds.includes(task.id) ? { ...value, taskIds: [...value.taskIds, task.id] } : value);
        }
        if (item.kind === 'progress_update') {
          const existing = next.progress.find(value => value.title === item.payload.title);
          const progress = { id: existing?.id ?? nextPrototypeCode('PROG', next.progress), ...item.payload, origin: 'ai_confirmed' as const };
          next.progress = existing ? next.progress.map(value => value.id === existing.id ? progress : value) : [progress, ...next.progress];
        }
        if (item.kind === 'risk') {
          const existing = next.risks.find(value => value.description === item.payload.description);
          const risk = { id: existing?.id ?? nextPrototypeCode('RISK', next.risks), description: item.payload.description, impact: item.payload.impact, likelihood: item.payload.likelihood, mitigation: item.payload.mitigation, owner: item.payload.suggestedOwner || undefined, status: 'open' as const, origin: 'ai_confirmed' as const };
          next.risks = existing ? next.risks.map(value => value.id === existing.id ? risk : value) : [risk, ...next.risks];
        }
        if (item.kind === 'stakeholder') {
          const existing = next.stakeholders.find(value => value.name === item.payload.name);
          const stakeholder = { id: existing?.id ?? nextPrototypeCode('STAKE', next.stakeholders), ...item.payload, origin: 'ai_confirmed' as const };
          next.stakeholders = existing ? next.stakeholders.map(value => value.id === existing.id ? stakeholder : value) : [stakeholder, ...next.stakeholders];
        }
      });
      if (accepted.length) {
        const progressSuggestion = accepted.find(item => item.kind === 'progress_update');
        const progressRecord = progressSuggestion?.kind === 'progress_update' ? next.progress.find(item => item.title === progressSuggestion.payload.title) : undefined;
        const newEvents: PrototypeProjectEvent[] = accepted.map((item, index) => {
          const target = aiSuggestionEventTarget(item, next, aiDeliveryId);
          return {
            id: `EVT-AI-${operationId}-${index + 1}`,
            category: aiSuggestionEventCategory(item.kind),
            actionType: `ai_${item.action}`,
            importance: 'detail',
            title: `AI确认写入：${aiSuggestionEventTitle(item)}`,
            summary: `已写入${item.destination}，可以继续在正式页面手工修改。`,
            occurredAt: prototypeNow(),
            actor: current.project.owner,
            origin: 'ai_confirmed',
            batchKey: activityBatchKey,
            ...target,
          };
        });
        next.events = [{
          id: `EVT-AI-${operationId}-SUMMARY`,
          category: 'progress',
          actionType: 'ai_batch_accepted',
          importance: 'key',
          title: progressRecord?.title || `AI项目整理已确认写入${accepted.length}条建议`,
          summary: progressRecord ? [progressRecord.completed, progressRecord.inProgress, progressRecord.blockers, progressRecord.nextStep].filter(Boolean).join(' ') : `本次内容已分别写入概览、需求、决策、项目计划、风险、关键人或交付。`,
          occurredAt: progressRecord?.occurredAt || prototypeNow(),
          actor: current.project.owner,
          origin: 'ai_confirmed',
          batchKey: activityBatchKey,
          targetType: progressRecord ? 'progress' : 'project',
          targetId: progressRecord?.id,
        }, ...newEvents, ...next.events];
      }
      return next;
    });
    const delivery = accepted.find(item => item.kind === 'delivery_draft');
    if (delivery?.kind === 'delivery_draft' && !versions.some(version => version.versionNo === delivery.payload.versionNo)) {
      const next: DeliveryVersion = {
        id: aiDeliveryId,
        versionNo: delivery.payload.versionNo,
        name: delivery.payload.name,
        status: 'draft',
        scope: delivery.payload.scope,
        requirements: [{ id: 'REQ-005', title: delivery.payload.requirements, status: 'confirmed' }],
        artifacts: delivery.payload.artifacts.startsWith('待补充') ? [] : [{ id: `a-ai-${Date.now()}`, type: 'document', name: delivery.payload.artifacts, detail: 'AI从资料提取，待项目成员核对' }],
        tests: [],
        environment: delivery.payload.environment.startsWith('待补充') ? undefined : delivery.payload.environment,
        knownIssues: delivery.payload.knownIssues ? [delivery.payload.knownIssues] : [],
        feedback: delivery.payload.feedback.startsWith('待补充') ? undefined : delivery.payload.feedback,
        owner: '陈家韵',
        origin: 'ai_confirmed',
      };
      setVersions(current => [next, ...current]);
      setSelectedVersionId(next.id);
    }
    setAiSuggestions(current => current.map(item => accepted.some(value => value.id === item.id) ? { ...item, status: 'accepted', selected: false } : item));
    setWriteResult(result);
    setAnalysisStage('applied');
    setPage('ai-organizer');
    notify(`已模拟写入${accepted.length}条确认内容`);
  };

  const updateSelectedVersion = (section: DeliveryEditSection, values: Record<string, string>) => {
    const versionBeforeUpdate = versions.find(version => version.id === selectedVersionId);
    setVersions(current => current.map(version => {
      if (version.id !== selectedVersionId) return version;
      if (section === 'identity') return { ...version, versionNo: values.versionNo || version.versionNo, name: values.name || version.name };
      if (section === 'scope') return { ...version, scope: values.scope || version.scope };
      if (section === 'requirement') return { ...version, requirements: [...version.requirements, { id: values.code || 'REQ-NEW', title: values.title || '新增需求', status: 'confirmed' }] };
      if (section === 'artifact') return { ...version, artifacts: [...version.artifacts, { id: `a-${Date.now()}`, type: (values.type || 'document') as DeliveryVersion['artifacts'][number]['type'], name: values.name || '新增交付物', detail: values.detail || '待补充说明' }] };
      if (section === 'test') return { ...version, tests: [...version.tests, { id: `t-${Date.now()}`, name: values.name || '新增测试记录', passed: Number(values.passed || 0), failed: Number(values.failed || 0), conclusion: values.conclusion || '待补充结论' }] };
      if (section === 'environment') return { ...version, environment: values.environment || version.environment };
      if (section === 'issue') return { ...version, knownIssues: [...version.knownIssues, values.issue || '待补充问题'] };
      return { ...version, feedback: values.feedback || version.feedback, acceptance: values.acceptance || version.acceptance };
    }));
    if (versionBeforeUpdate) {
      const sectionLabel: Record<DeliveryEditSection, string> = { identity: '版本名称', scope: '交付范围', requirement: '关联需求', artifact: '交付物', test: '测试记录', environment: '部署环境', issue: '已知问题', feedback: '客户反馈与验收' };
      setWorkspace(current => appendWorkspaceEvent(current, { category: 'delivery', actionType: `delivery_${section}_updated`, importance: section === 'test' || section === 'feedback' ? 'key' : 'normal', title: `补充${versionBeforeUpdate.versionNo}${sectionLabel[section]}`, summary: '交付版本内容已更新，可在版本详情继续查看和维护。', occurredAt: prototypeNow(), actor: current.project.owner, origin: 'manual', targetType: 'delivery', targetId: versionBeforeUpdate.id }));
    }
    setEditingSection(null);
    notify('交付版本内容已更新，仅保存在本次演示中');
  };

  const createVersion = () => {
    const next: DeliveryVersion = {
      id: `v-${Date.now()}`,
      versionNo: 'V1.1',
      name: '邮件自动回写增强版',
      status: 'draft',
      scope: '在现有字段抽取结果基础上，增加人工确认后的邮件回写流程。',
      requirements: [{ id: 'REQ-005', title: '支持确认后回写业务邮件', status: 'confirmed' }],
      artifacts: [],
      tests: [],
      knownIssues: [],
      owner: '陈家韵',
      origin: 'manual',
    };
    setVersions(current => [next, ...current]);
    setWorkspace(current => appendWorkspaceEvent(current, { category: 'delivery', actionType: 'delivery_created', importance: 'normal', title: `创建交付草稿：${next.versionNo} ${next.name}`, summary: next.scope, occurredAt: prototypeNow(), actor: current.project.owner, origin: 'manual', targetType: 'delivery', targetId: next.id }));
    setSelectedVersionId(next.id);
    setModal(null);
    setPage('version-detail');
    notify('V1.1草稿已建立，仅保存在本次演示中');
  };

  const linkRepositoryEvent = () => {
    if (!linkingEventId) return;
    setEvents(current => current.map(event => event.id === linkingEventId
      ? { ...event, status: 'linked', versionId: 'v10', requirementId: event.id === 'gh5' ? 'REQ-001' : 'REQ-003' }
      : event));
    const linkedEvent = events.find(event => event.id === linkingEventId);
    if (linkedEvent) setWorkspace(current => appendWorkspaceEvent(current, { category: 'delivery', actionType: 'repository_event_linked', importance: 'detail', title: `关联代码记录：${linkedEvent.title}`, summary: '代码记录已关联到交付版本和对应需求。', occurredAt: prototypeNow(), actor: current.project.owner, origin: 'github_sync', batchKey: `github-link-${linkedEvent.id}`, targetType: 'delivery', targetId: 'v10' }));
    setModal(null);
    setLinkingEventId(null);
    notify('代码记录已关联到V1.0和对应需求');
  };

  const acceptVersion = () => {
    const version = versions.find(item => item.id === selectedVersionId);
    setVersions(current => current.map(version => version.id === selectedVersionId
      ? { ...version, status: 'accepted', acceptance: '客户代表于2026年10月12日确认验收通过。' }
      : version));
    if (version) setWorkspace(current => appendWorkspaceEvent(current, { category: 'delivery', actionType: 'delivery_accepted', importance: 'key', title: `${version.versionNo} ${version.name}已通过客户验收`, summary: '客户验收结论已记录，交付闭环完成。', occurredAt: prototypeNow(), actor: current.project.owner, origin: 'manual', targetType: 'delivery', targetId: version.id }));
    setModal(null);
    notify('版本已标记为客户验收通过');
  };

  const contentProps = {
    role,
    versions,
    selectedVersion,
    events,
    setPage,
    openVersion,
    notify,
    setModal,
    setLinkingEventId,
    analysisStage,
    analysisSources,
    aiSuggestions,
    writeResult,
    setAiSuggestions,
    openAiUpload: () => setModal('ai-upload'),
    applyAiSuggestions,
    reviewRemaining: () => setAnalysisStage('ready'),
    editVersionSection: setEditingSection,
    workspace,
    setWorkspace,
  };

  const activePath = page === 'dashboard' ? '/dashboard'
    : page === 'my-tasks' ? '/my-tasks'
    : page === 'projects' || ['overview', 'plan', 'timeline', 'requirements', 'decisions', 'sources', 'delivery', 'version-detail', 'github', 'ai-organizer'].includes(page) ? '/projects'
      : `/${page}`;

  const navigateMain = (path: string) => {
    if (path === '/projects') setPage('projects');
    else if (path === '/dashboard') setPage('dashboard');
    else if (path === '/my-tasks') setPage('my-tasks');
    else notify('这是现有工作台功能，本原型重点演示新增板块');
  };

  const headerRight = <div className="flex flex-wrap items-center justify-end gap-2">
    <span className="rounded-md bg-violet-100 px-2 py-1 text-[11px] font-semibold text-violet-700">本地原型</span>
    <span className="hidden text-xs text-slate-400 sm:inline">所有操作均为模拟，不影响生产数据</span>
    <button onClick={() => setGuideOpen(true)} className="flex items-center gap-1.5 rounded-lg bg-red-50 px-3 py-2 text-xs font-semibold text-red-600"><HelpCircle className="h-4 w-4" />如何体验</button>
    <label className="flex items-center gap-2 rounded-lg border border-slate-200 bg-slate-50 px-3 py-2 text-xs text-slate-500">角色<select aria-label="当前角色" value={role} onChange={event => setRole(event.target.value as DemoRole)} className="bg-transparent font-semibold text-slate-800 outline-none">{Object.entries(roleLabels).map(([value, label]) => <option key={value} value={value}>{label}</option>)}</select></label>
    <button onClick={resetDemo} className="flex items-center gap-1.5 rounded-lg border border-slate-200 px-3 py-2 text-xs font-medium text-slate-600 hover:bg-slate-50"><RefreshCcw className="h-4 w-4" />重置</button>
  </div>;

  const sidebarExtra = <div className="mt-4 border-t border-slate-100 pt-4"><p className="mb-2 px-3 text-[10px] uppercase tracking-wider text-slate-400">客户快速访问</p>{['演示客户', '演示会展企业', '演示服务企业'].map(customer => <button key={customer} onClick={() => customer === '演示客户' ? setPage('overview') : notify('本原型仅准备了演示客户项目数据')} className="flex w-full items-center gap-3 rounded-lg px-3 py-2 text-left text-sm text-slate-500 hover:bg-slate-100 hover:text-slate-800"><Briefcase className="h-4 w-4" />{customer}</button>)}</div>;
  const sidebarFooter = <div><div className="flex items-center gap-2"><div className="flex h-7 w-7 items-center justify-center rounded-full bg-red-50 text-xs font-bold text-red-600">陈</div><div><p className="text-xs font-medium text-slate-700">陈家韵</p><p className="text-[10px] text-slate-400">{roleLabels[role]} · 模拟身份</p></div></div><p className="mt-2 text-[10px] text-slate-400">本地原型 · 不连接生产</p></div>;

  return <WorkspaceFrame navItems={prototypeNavItems} activePath={activePath} onNavigate={navigateMain} sidebarExtra={sidebarExtra} sidebarFooter={sidebarFooter} headerRight={headerRight}>
    <div className="mx-auto max-w-[1500px] space-y-4">
      <div className="rounded-xl border border-red-100 bg-white px-4 py-3 text-sm text-slate-600 shadow-sm"><span className="mr-2 rounded-full bg-red-100 px-2 py-1 text-[10px] font-bold text-red-600">新增规划</span>这是在当前FDE工作台基础上增加的新能力。带有“新增规划”标识的区域尚未进入生产系统。</div>
      <div className="prototype-enter">
        {page === 'dashboard' && <ExistingDashboard onOpenProject={() => setPage('projects')} />}
        {page === 'projects' && <PrototypeProjectList project={workspace.project} onOpenProject={() => setPage('overview')} />}
        {page === 'my-tasks' && <PrototypeMyTasks role={role} workspace={workspace} setWorkspace={setWorkspace} notify={notify} />}
        {['overview', 'plan', 'timeline', 'requirements', 'decisions', 'sources', 'delivery', 'version-detail', 'github', 'ai-organizer'].includes(page) && <IntegratedProjectPage page={page} {...contentProps} />}
      </div>
    </div>
    {guideOpen && <ExperienceGuide done={guideDone} onToggle={step => setGuideDone(current => current.includes(step) ? current.filter(item => item !== step) : [...current, step])} onClose={() => setGuideOpen(false)} onGo={target => { setPage(target); setGuideOpen(false); }} />}
    {toast && <div className="fixed bottom-6 left-1/2 z-50 flex -translate-x-1/2 items-center gap-2 rounded-xl bg-slate-900 px-4 py-3 text-sm text-white shadow-xl"><CheckCircle2 className="h-4 w-4 text-emerald-400" />{toast}</div>}
    {modal === 'create-version' && <CreateVersionModal onClose={() => setModal(null)} onCreate={createVersion} />}
    {modal === 'link-event' && <LinkEventModal event={events.find(item => item.id === linkingEventId)} onClose={() => setModal(null)} onConfirm={linkRepositoryEvent} />}
    {modal === 'accept-version' && selectedVersion && <AcceptVersionModal version={selectedVersion} onClose={() => setModal(null)} onConfirm={acceptVersion} />}
    {modal === 'ai-upload' && <AiUploadModal onClose={() => setModal(null)} onStart={startAiAnalysis} />}
    {editingSection && selectedVersion && <EditVersionSectionModal section={editingSection} version={selectedVersion} onClose={() => setEditingSection(null)} onSave={values => updateSelectedVersion(editingSection, values)} />}
  </WorkspaceFrame>;
}

type PageProps = {
  role: DemoRole;
  versions: DeliveryVersion[];
  selectedVersion?: DeliveryVersion;
  events: RepositoryEvent[];
  setPage: (page: PrototypePage) => void;
  openVersion: (id: string) => void;
  notify: (message: string) => void;
  setModal: (modal: Modal) => void;
  setLinkingEventId: (id: string | null) => void;
  analysisStage: AiAnalysisStage;
  analysisSources: string[];
  aiSuggestions: AiSuggestion[];
  writeResult: AiWriteResult | null;
  setAiSuggestions: (suggestions: AiSuggestion[]) => void;
  openAiUpload: () => void;
  applyAiSuggestions: () => void;
  reviewRemaining: () => void;
  editVersionSection: (section: DeliveryEditSection) => void;
  workspace: PrototypeWorkspaceState;
  setWorkspace: Dispatch<SetStateAction<PrototypeWorkspaceState>>;
};

function ExistingDashboard({ onOpenProject }: { onOpenProject: () => void }) {
  return <div className="space-y-5"><PageHeading eyebrow="已有功能" title="工作台" description="沿用当前工作台入口；新增能力会汇总为少量待办，不改变现有工作方式。" />
    <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-4"><Metric icon={FolderKanban} label="进行中项目" value="6" detail="其中1个需要关注" tone="red" /><Metric icon={ListChecks} label="我的任务" value="4" detail="1项今天到期" tone="blue" /><Metric icon={Bot} label="AI待确认" value="5" detail="来自演示客户项目资料" tone="violet" /><Metric icon={AlertTriangle} label="项目风险" value="2" detail="暂无高风险项目" tone="amber" /></div>
    <section className="rounded-2xl border border-slate-200 bg-white p-5 shadow-sm"><div className="flex items-center justify-between"><div><h2 className="font-bold">我的进行中项目</h2><p className="mt-1 text-xs text-slate-500">仍然从这里进入项目空间</p></div><button onClick={onOpenProject} className="text-sm font-semibold text-red-600">查看全部项目 →</button></div><button onClick={onOpenProject} className="mt-4 flex w-full items-center justify-between rounded-xl border border-slate-100 p-4 text-left hover:bg-slate-50"><div><p className="font-semibold">DemoWorkspace演示客户邮件处理智能体系统</p><p className="mt-1 text-xs text-slate-400">需求确认 · 负责人 陈家韵 · 最近更新 今天</p></div><ChevronRight className="h-5 w-5 text-slate-300" /></button></section>
  </div>;
}

function PrototypeProjectList({ project, onOpenProject }: { project: PrototypeWorkspaceState['project']; onOpenProject: () => void }) {
  return <div className="space-y-5"><div className="flex flex-wrap items-end justify-between gap-3"><div><div className="flex items-center gap-2"><h1 className="text-2xl font-bold text-slate-900">项目</h1><ExistingBadge /></div><p className="mt-1 text-sm text-slate-500">一个客户可以拥有多个商机和项目，历史资料不会被强制归入虚构项目。</p></div><button className="flex items-center gap-2 rounded-lg bg-[#ed1c24] px-4 py-2.5 text-sm font-semibold text-white"><Plus className="h-4 w-4" />新建商机或项目</button></div>
    <section className="rounded-xl border border-slate-200 bg-white p-4 shadow-sm"><div className="grid gap-3 md:grid-cols-[1fr_150px_150px_180px]"><div className="relative"><Search className="absolute left-3 top-3 h-4 w-4 text-slate-400" /><input className="h-10 w-full rounded-lg border border-slate-200 pl-9 pr-3 text-sm" placeholder="搜索项目编号、名称或客户" /></div>{['全部类型', '进行中', '全部客户'].map(item => <div key={item} className="flex h-10 items-center justify-between rounded-lg border border-slate-200 px-3 text-sm text-slate-600">{item}<ChevronDown className="h-4 w-4" /></div>)}</div></section>
    <section className="overflow-hidden rounded-xl border border-slate-200 bg-white shadow-sm"><div className="grid grid-cols-[130px_1.5fr_90px_110px_100px_1fr_80px_100px] gap-3 border-b bg-slate-50 px-4 py-3 text-xs font-semibold text-slate-500"><span>项目编号</span><span>项目</span><span>类型</span><span>负责人</span><span>状态</span><span>下一步</span><span>风险</span><span>最近更新</span></div><button onClick={onOpenProject} className="grid w-full grid-cols-[130px_1.5fr_90px_110px_100px_1fr_80px_100px] items-center gap-3 px-4 py-4 text-left text-sm hover:bg-red-50/40"><span className="font-mono text-xs text-slate-500">{project.code}</span><span><strong className="block text-slate-900">{project.name}</strong><span className="text-xs text-slate-400">{project.customer}</span></span><span className="text-blue-700">项目</span><span>{project.owner}</span><span>{project.status === 'active' ? '进行中' : project.status === 'on_hold' ? '已暂停' : '已完成'}</span><span className="truncate text-slate-600">准备下一阶段交付</span><span className="text-amber-700">{project.riskLevel === 'high' ? '高' : project.riskLevel === 'medium' ? '中' : '低'}</span><span className="text-slate-400">今天</span></button></section>
    <p className="rounded-xl bg-blue-50 p-4 text-sm text-blue-800"><strong>体验入口：</strong>点击演示客户项目，通过“上传资料并让AI整理项目”体验从资料到项目计划、进展、需求和交付的完整流程。</p>
  </div>;
}

function IntegratedProjectPage({ page, ...props }: PageProps & { page: PrototypePage }) {
  const [identityOpen, setIdentityOpen] = useState(false);
  const activeTab = page === 'version-detail' || page === 'github' ? 'delivery' : page;
  const pendingCount = props.aiSuggestions.filter(item => item.status === 'pending').length;
  const tabs: ProjectTabItem[] = [
    { value: 'overview', label: '概览' },
    { value: 'plan', label: '项目计划', icon: ListChecks },
    { value: 'timeline', label: '项目进展', icon: Clock3 },
    { value: 'requirements', label: '需求', icon: ClipboardList },
    { value: 'decisions', label: '决策', icon: Gavel },
    { value: 'sources', label: '会议与资料', icon: FileArchive },
    { value: 'delivery', label: '交付', icon: PackageCheck, planned: true },
    { value: 'ai-organizer', label: `AI整理${pendingCount > 0 ? ` ${pendingCount}` : ''}`, icon: Bot, accent: 'violet' },
  ];
  return <div className="space-y-5"><div className="flex flex-wrap items-start justify-between gap-3"><div><button onClick={() => props.setPage('projects')} className="mb-2 flex items-center gap-1 text-sm text-slate-500 hover:text-slate-900"><ArrowLeft className="h-4 w-4" />项目列表</button><div className="flex flex-wrap items-center gap-2"><h1 className="text-2xl font-bold text-slate-900">{props.workspace.project.name}</h1><span className="rounded-full bg-blue-50 px-2 py-1 text-xs text-blue-700">项目</span><span className="rounded-full bg-slate-100 px-2 py-1 text-xs text-slate-700">{props.workspace.project.status === 'active' ? '进行中' : props.workspace.project.status === 'on_hold' ? '已暂停' : '已完成'}</span><MockBadge /></div><p className="mt-1 text-sm text-slate-500">{props.workspace.project.code} · {props.workspace.project.customer} · 负责人 {props.workspace.project.owner}</p></div>{roleCanManage(props.role) ? <button onClick={() => setIdentityOpen(true)} className="flex items-center gap-2 rounded-lg border border-slate-200 bg-white px-3 py-2 text-sm"><Pencil className="h-4 w-4" />编辑项目</button> : <span className="rounded-lg bg-slate-100 px-3 py-2 text-xs text-slate-500">只读项目设置</span>}</div>
    <Tabs value={activeTab} onValueChange={value => props.setPage(value as PrototypePage)}><ProjectTabsBar items={tabs} />
      <TabsContent value="overview" className="mt-4"><OverviewPage {...props} /></TabsContent>
      <TabsContent value="plan" className="mt-4"><ProjectDataPanel kind="plan" role={props.role} workspace={props.workspace} setWorkspace={props.setWorkspace} notify={props.notify} /></TabsContent>
      <TabsContent value="timeline" className="mt-4"><ProjectDataPanel kind="timeline" role={props.role} workspace={props.workspace} setWorkspace={props.setWorkspace} notify={props.notify} versions={props.versions} onNavigate={props.setPage} onOpenVersion={props.openVersion} /></TabsContent>
      <TabsContent value="requirements" className="mt-4"><ProjectDataPanel kind="requirements" role={props.role} workspace={props.workspace} setWorkspace={props.setWorkspace} notify={props.notify} /></TabsContent>
      <TabsContent value="decisions" className="mt-4"><ProjectDataPanel kind="decisions" role={props.role} workspace={props.workspace} setWorkspace={props.setWorkspace} notify={props.notify} /></TabsContent>
      <TabsContent value="sources" className="mt-4"><ProjectDataPanel kind="sources" role={props.role} workspace={props.workspace} setWorkspace={props.setWorkspace} notify={props.notify} onAiUpload={roleCanEdit(props.role) ? props.openAiUpload : undefined} /></TabsContent>
      <TabsContent value="delivery" className="mt-4">{page === 'version-detail' && props.selectedVersion ? <VersionDetailPage {...props} /> : page === 'github' ? <GithubPage {...props} /> : <DeliveryPage {...props} />}</TabsContent>
      <TabsContent value="ai-organizer" className="mt-4"><ProjectAiOrganizer role={props.role} stage={props.analysisStage} sources={props.analysisSources} suggestions={props.aiSuggestions} writeResult={props.writeResult} onUpload={props.openAiUpload} onChange={props.setAiSuggestions} onApply={props.applyAiSuggestions} onNavigate={props.setPage} onReviewRemaining={props.reviewRemaining} /></TabsContent>
    </Tabs>{identityOpen && <ProjectIdentityDrawer open={identityOpen} role={props.role} workspace={props.workspace} setWorkspace={props.setWorkspace} notify={props.notify} onClose={() => setIdentityOpen(false)} />}
  </div>;
}

function ExperienceGuide({ done, onToggle, onClose, onGo }: { done: number[]; onToggle: (step: number) => void; onClose: () => void; onGo: (target: PrototypePage) => void }) {
  const steps: Array<{ title: string; purpose: string; target: PrototypePage }> = [
    { title: '进入演示客户项目', purpose: '确认新增能力仍在原项目空间中。', target: 'projects' },
    { title: '检查项目计划表', purpose: '查看阶段、任务、待分配统计，并体验新增或编辑任务。', target: 'plan' },
    { title: '分配需求并安排任务', purpose: '在需求台账中指定需求负责人，再创建关联执行任务。', target: 'requirements' },
    { title: '上传项目资料', purpose: '从概览或会议资料进入统一AI整理流程。', target: 'overview' },
    { title: '观察自动解析', purpose: '上传后无需逐份点击，系统会自动解析并分析。', target: 'ai-organizer' },
    { title: '审核不同板块建议', purpose: '分辨概览、需求、计划、进展、风险和交付建议。', target: 'ai-organizer' },
    { title: '修改并选择建议', purpose: '大段证据默认折叠，只处理真正需要确认的内容。', target: 'ai-organizer' },
    { title: '确认并写入项目', purpose: '负责人一键写入已选择且没有冲突的建议。', target: 'ai-organizer' },
    { title: '检查正式项目板块', purpose: '确认需求、计划、进展和交付都出现对应变化。', target: 'requirements' },
    { title: '补充交付草稿', purpose: '在交付详情继续填写测试、部署和客户反馈。', target: 'delivery' },
  ];
  return <div className="fixed inset-0 z-50 flex justify-end bg-slate-950/30"><button aria-label="关闭体验说明" className="flex-1" onClick={onClose} /><aside className="prototype-enter prototype-scrollbar h-full w-full max-w-md overflow-y-auto bg-white p-5 shadow-2xl"><div className="flex items-start justify-between"><div><p className="text-xs font-bold text-violet-600">{steps.length}步完整体验路线</p><h2 className="mt-1 text-xl font-bold">如何使用这个原型</h2><p className="mt-2 text-sm leading-6 text-slate-500">先体验原有手工维护，再体验AI辅助录入。完成后勾选，所有操作都只影响模拟数据。</p></div><button onClick={onClose} className="rounded-lg bg-slate-100 p-2"><X className="h-4 w-4" /></button></div><div className="mt-5 h-2 overflow-hidden rounded-full bg-slate-100"><div className="h-full bg-emerald-500 transition-all" style={{ width: `${done.length / steps.length * 100}%` }} /></div><p className="mt-2 text-xs text-slate-400">已完成 {done.length}/{steps.length}</p><div className="mt-5 space-y-3">{steps.map((step, index) => <div key={step.title} className={`rounded-xl border p-3 ${done.includes(index) ? 'border-emerald-200 bg-emerald-50' : 'border-slate-200'}`}><div className="flex items-start gap-3"><button onClick={() => onToggle(index)} className={`mt-0.5 flex h-5 w-5 shrink-0 items-center justify-center rounded border ${done.includes(index) ? 'border-emerald-500 bg-emerald-500 text-white' : 'border-slate-300'}`}>{done.includes(index) && <Check className="h-3 w-3" />}</button><div className="flex-1"><p className="text-sm font-semibold">{index + 1}. {step.title}</p><p className="mt-1 text-xs leading-5 text-slate-500">{step.purpose}</p></div><button onClick={() => onGo(step.target)} className="text-xs font-semibold text-violet-600">前往</button></div></div>)}</div></aside></div>;
}

function ExistingBadge() { return <span className="rounded-full bg-slate-100 px-2 py-1 text-[10px] font-semibold text-slate-500">已有功能</span>; }
function PlannedBadge() { return <span className="rounded-full bg-red-100 px-2 py-1 text-[10px] font-semibold text-red-600">新增规划</span>; }
function MockBadge() { return <span className="rounded-full bg-violet-100 px-2 py-1 text-[10px] font-semibold text-violet-700">模拟数据</span>; }

function OverviewPage({ role, versions, events, setPage, openVersion, openAiUpload, writeResult, workspace, setWorkspace, notify }: PageProps) {
  const current = versions.find(item => item.status === 'accepted') ?? versions[0];
  return <div className="space-y-4"><section className="rounded-2xl border border-violet-200 bg-gradient-to-r from-violet-600 to-indigo-600 p-5 text-white shadow-sm"><div className="flex flex-wrap items-center justify-between gap-4"><div><div className="flex items-center gap-2"><PlannedBadge /><span className="text-xs font-semibold text-violet-100">AI项目助理</span></div><h2 className="mt-2 text-xl font-black">上传资料，自动整理整个项目</h2><p className="mt-2 max-w-3xl text-sm leading-6 text-violet-100">从会议纪要、PRD和交付说明中形成项目概览、需求、决策、计划、进展、风险、关键人和交付建议，统一审核后再写入。</p></div>{roleCanEdit(role) ? <button onClick={openAiUpload} className="flex items-center gap-2 rounded-xl bg-white px-4 py-2.5 text-sm font-semibold text-violet-700 shadow-sm"><Bot className="h-4 w-4" />上传资料并让AI整理项目</button> : <span className="rounded-xl bg-white/15 px-4 py-2 text-sm text-violet-50">普通团队成员仅可查看</span>}</div></section><div className="flex items-center gap-2"><ExistingBadge /><p className="text-xs text-slate-500">概览保留现有信息结构，AI确认后的内容进入对应正式板块。</p></div>
    <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4"><Metric icon={ListChecks} label="项目任务" value={workspace.tasks.length} detail={`${workspace.tasks.filter(item => item.status === 'done').length}项已完成`} tone="blue" /><Metric icon={UserRoundCheck} label="待分配" value={workspace.tasks.filter(item => !item.owner).length} detail="需求与任务分开分配" tone="amber" /><Metric icon={Clock3} label="进行中任务" value={workspace.tasks.filter(item => item.status === 'in_progress').length} detail="可在项目计划更新" tone="green" /><Metric icon={ShieldCheck} label="开放风险" value={workspace.risks.filter(item => item.status !== 'closed').length} detail={`项目风险等级：${workspace.project.riskLevel === 'high' ? '高' : workspace.project.riskLevel === 'medium' ? '中' : '低'}`} tone="red" /></div>
    <OverviewManualSections role={role} workspace={workspace} setWorkspace={setWorkspace} notify={notify} />
    <div className="grid gap-4 lg:grid-cols-[2fr_1fr]"><div className="space-y-4"><Section title="当前项目记忆状态" icon={Bot}><div className="space-y-2 text-sm text-slate-600"><p>当前修订号：18</p><p>摘要状态：已更新</p><p className="rounded-lg bg-blue-50 p-3 text-blue-700">AI只会生成待确认建议；未经负责人确认，不会修改需求、决策、任务或项目状态。</p></div></Section>
      <section className="rounded-2xl border border-red-100 bg-white p-5 shadow-sm"><div className="flex flex-wrap items-center justify-between gap-3"><div><div className="flex items-center gap-2"><PlannedBadge /><h2 className="font-bold">最新交付</h2></div><p className="mt-1 text-xs text-slate-500">在概览中补充最重要的交付状态，不替代原有内容。</p></div><button onClick={() => openVersion(current?.id ?? 'v10')} className="text-sm font-semibold text-red-600">查看{current?.versionNo}详情 →</button></div>{current && <div className="mt-4 flex flex-wrap items-center gap-4 rounded-xl bg-slate-950 p-4 text-white"><div className="flex-1"><p className="text-xs text-slate-400">{current.versionNo}</p><p className="mt-1 font-bold">{current.name}</p></div><StatusPill status={current.status} /><div className="text-right text-xs text-slate-300">{current.tests.reduce((sum, item) => sum + item.passed, 0)}项测试通过<br />{current.requirements.length}项需求已关联</div></div>}</section>
      </div>
      <div className="space-y-4"><Section title="项目成员" icon={Users}><div className="space-y-3">{[['陈家韵', '负责人 · FDE'], ['刘明', '开发'], ['王琪', '审核人']].map(([name, memberRole]) => <div key={name} className="flex items-center justify-between rounded-lg bg-slate-50 p-3"><p className="text-sm font-medium">{name}</p><p className="text-xs text-slate-500">{memberRole}</p></div>)}</div></Section><Section title="需要关注" icon={AlertTriangle}><div className="space-y-3">{workspace.tasks.some(item => !item.owner) && <AttentionItem tone="amber" title={`${workspace.tasks.filter(item => !item.owner).length}项任务待分配`} text="由项目负责人或管理员安排执行人" action="去项目计划" onClick={() => setPage('plan')} />}{writeResult && <AttentionItem tone="violet" title="AI整理结果已写入" text="可以在各正式页面继续手工修改" action="查看结果" onClick={() => setPage('ai-organizer')} />}<AttentionItem tone="amber" title={`${events.filter(item => item.status === 'unmatched').length}条代码记录待确认`} text="在交付标签内处理" action="去交付" onClick={() => setPage('delivery')} /></div></Section></div>
    </div>
  </div>;
}

function DeliveryPage({ role, versions, openVersion, setModal }: PageProps) {
  return <div className="space-y-6">
    <PageHeading eyebrow="交付版本链" title="交付版本" description="把需求、Demo、代码、测试、部署和客户反馈围绕版本组织起来。AI可以生成草稿，项目成员仍可继续补充。" action={roleCanEdit(role) ? <PrimaryButton onClick={() => setModal('create-version')}><Plus className="h-4 w-4" />创建交付版本</PrimaryButton> : undefined} />
    <div className="grid gap-4 sm:grid-cols-2 xl:grid-cols-4"><Metric icon={PackageCheck} label="交付版本" value={versions.length} detail="包含历史版本" tone="red" /><Metric icon={BadgeCheck} label="客户已验收" value={versions.filter(item => item.status === 'accepted').length} detail="已完成交付闭环" tone="green" /><Metric icon={TestTube2} label="测试失败项" value={versions.reduce((sum, version) => sum + version.tests.reduce((s, test) => s + test.failed, 0), 0)} detail="阻塞版本验收" tone="amber" /><Metric icon={AlertTriangle} label="待补完整信息" value={versions.filter(item => getVersionWarnings(item).length > 0).length} detail="缺资料或存在问题" tone="violet" /></div>
    <div className="space-y-4">{versions.map(version => {
      const warnings = getVersionWarnings(version);
      const passed = version.tests.reduce((sum, test) => sum + test.passed, 0);
      const failed = version.tests.reduce((sum, test) => sum + test.failed, 0);
      return <button key={version.id} onClick={() => openVersion(version.id)} className="group grid w-full gap-5 rounded-2xl border border-slate-200 bg-white p-5 text-left shadow-sm transition hover:-translate-y-0.5 hover:border-red-200 hover:shadow-md lg:grid-cols-[1fr_170px_170px_44px]">
        <div className="min-w-0"><div className="flex flex-wrap items-center gap-2"><span className="text-lg font-black text-slate-900">{version.versionNo}</span><span className="font-semibold text-slate-800">{version.name}</span><StatusPill status={version.status} /><OriginBadge origin={version.origin || 'manual'} /></div><p className="mt-2 line-clamp-2 text-sm leading-6 text-slate-500">{version.scope}</p><div className="mt-3 flex flex-wrap gap-2">{version.requirements.slice(0, 4).map(requirement => <span key={requirement.id} className="rounded-lg bg-slate-100 px-2 py-1 text-[11px] text-slate-600">{requirement.id}</span>)}</div></div>
        <div><p className="text-xs text-slate-400">测试结果</p><p className="mt-2 text-sm font-semibold text-slate-800">{passed > 0 ? `${passed}项通过` : '暂无测试'}</p><p className={`mt-1 text-xs ${failed > 0 ? 'text-red-600' : 'text-slate-400'}`}>{failed > 0 ? `${failed}项失败` : '无失败项'}</p></div>
        <div><p className="text-xs text-slate-400">完整度检查</p>{warnings.length === 0 ? <p className="mt-2 flex items-center gap-1.5 text-sm font-medium text-emerald-700"><CheckCircle2 className="h-4 w-4" />资料完整</p> : <><p className="mt-2 text-sm font-medium text-amber-700">{warnings.length}项待补充</p><p className="mt-1 line-clamp-1 text-xs text-slate-400">{warnings[0]}</p></>}</div>
        <div className="flex items-center justify-end"><ChevronRight className="h-5 w-5 text-slate-300 transition group-hover:translate-x-1 group-hover:text-red-500" /></div>
      </button>;
    })}</div>
  </div>;
}

function VersionDetailPage({ role, selectedVersion: version, setPage, setModal, editVersionSection }: PageProps) {
  if (!version) return null;
  const warnings = getVersionWarnings(version);
  const canEditVersion = roleCanEdit(role) && version.status !== 'accepted';
  const canAccept = roleCanManage(role) && version.tests.length > 0 && version.tests.every(test => test.failed === 0) && version.requirements.length > 0 && Boolean(version.environment);
  return <div className="space-y-6">
    <button onClick={() => setPage('delivery')} className="flex items-center gap-2 text-sm text-slate-500 hover:text-slate-900"><ArrowLeft className="h-4 w-4" />返回交付版本</button>
    <section className="overflow-hidden rounded-2xl border border-slate-200 bg-white shadow-sm"><div className="bg-slate-950 px-6 py-6 text-white"><div className="flex flex-wrap items-start justify-between gap-4"><div><div className="flex items-center gap-2"><span className="text-sm font-bold text-red-400">{version.versionNo}</span><StatusPill status={version.status} /></div><h1 className="mt-2 text-2xl font-black">{version.name}</h1><p className="mt-2 max-w-3xl text-sm leading-6 text-slate-300">{version.scope}</p></div><div className="flex flex-wrap gap-2">{canEditVersion && <><SecondaryDarkButton onClick={() => editVersionSection('identity')}>编辑版本名称</SecondaryDarkButton><SecondaryDarkButton onClick={() => editVersionSection('scope')}>编辑交付范围</SecondaryDarkButton></>}{roleCanEdit(role) && <SecondaryDarkButton onClick={() => setModal('create-version')}>复制为新版本</SecondaryDarkButton>}{version.status !== 'accepted' && <button disabled={!canAccept} onClick={() => setModal('accept-version')} title={canAccept ? '' : '测试、需求或部署信息不完整'} className="rounded-xl bg-emerald-500 px-4 py-2 text-sm font-semibold text-white disabled:cursor-not-allowed disabled:bg-slate-700">标记客户验收</button>}</div></div></div>
      <div className="grid divide-y divide-slate-100 md:grid-cols-4 md:divide-x md:divide-y-0"><DetailMetric label="负责人" value={version.owner} /><DetailMetric label="发布日期" value={version.releaseDate ?? '尚未发布'} /><DetailMetric label="部署环境" value={version.environment ?? '尚未配置'} /><DetailMetric label="交付完整度" value={`${Math.max(35, 100 - warnings.length * 15)}%`} /></div>
    </section>
    {warnings.length > 0 && <section className="rounded-2xl border border-amber-200 bg-amber-50 p-5"><div className="flex items-start gap-3"><AlertTriangle className="mt-0.5 h-5 w-5 text-amber-600" /><div><h2 className="font-semibold text-amber-900">当前版本暂不具备完整验收条件</h2><div className="mt-2 flex flex-wrap gap-2">{warnings.map(item => <span key={item} className="rounded-lg bg-white px-2.5 py-1.5 text-xs text-amber-800 shadow-sm">{item}</span>)}</div></div></div></section>}
    <div className="grid gap-5 xl:grid-cols-2">
      <Section title="本版关联需求" icon={ListChecks} action={roleCanEdit(role) ? <EditButton onClick={() => editVersionSection('requirement')} label="关联需求" /> : undefined}><div className="space-y-2">{version.requirements.map(item => <div key={item.id} className="flex items-center gap-3 rounded-xl bg-slate-50 p-3"><span className="rounded-lg bg-violet-100 px-2 py-1 text-xs font-semibold text-violet-700">{item.id}</span><span className="flex-1 text-sm font-medium">{item.title}</span><CheckCircle2 className={`h-4 w-4 ${item.status === 'delivered' ? 'text-emerald-500' : 'text-blue-500'}`} /></div>)}</div></Section>
      <Section title="交付物与环境" icon={PackageCheck} action={roleCanEdit(role) ? <div className="flex gap-2"><EditButton onClick={() => editVersionSection('artifact')} label="添加交付物" /><EditButton onClick={() => editVersionSection('environment')} label="填写环境" /></div> : undefined}><div className="space-y-2">{version.artifacts.length > 0 ? version.artifacts.map(item => <div key={item.id} className="flex items-center gap-3 rounded-xl border border-slate-100 p-3"><ArtifactIcon type={item.type} /><div className="min-w-0 flex-1"><p className="truncate text-sm font-medium">{item.name}</p><p className="mt-0.5 truncate text-xs text-slate-400">{item.detail}</p></div><ExternalLink className="h-4 w-4 text-slate-300" /></div>) : <EmptyCompact text="还没有添加Demo、文档或部署信息" />}</div>{version.environment && <div className="mt-3"><InfoBlock label="部署环境" value={version.environment} /></div>}</Section>
      <Section title="测试记录" icon={TestTube2} action={roleCanEdit(role) ? <EditButton onClick={() => editVersionSection('test')} label="添加测试记录" /> : undefined}><div className="space-y-3">{version.tests.length > 0 ? version.tests.map(test => <div key={test.id} className="rounded-xl border border-slate-100 p-4"><div className="flex items-center justify-between"><p className="text-sm font-semibold">{test.name}</p><span className={`text-xs font-semibold ${test.failed > 0 ? 'text-red-600' : 'text-emerald-600'}`}>{test.failed > 0 ? '存在失败项' : '全部通过'}</span></div><div className="mt-3 flex gap-5 text-sm"><span className="text-emerald-700">通过 {test.passed}</span><span className="text-red-600">失败 {test.failed}</span></div><p className="mt-3 text-xs leading-5 text-slate-500">{test.conclusion}</p></div>) : <EmptyCompact text="缺少测试记录，当前版本不能验收" />}</div></Section>
      <Section title="客户反馈与验收" icon={UserRoundCheck} action={roleCanEdit(role) ? <EditButton onClick={() => editVersionSection('feedback')} label="补充反馈" /> : undefined}><div className="space-y-3"><InfoBlock label="客户反馈" value={version.feedback ?? '尚未记录客户反馈'} /><InfoBlock label="验收结论" value={version.acceptance ?? '尚未完成客户验收'} highlight={Boolean(version.acceptance)} /></div></Section>
    </div>
    <ImplementationChain version={version} />
    <Section title="已知问题与下一步" icon={AlertTriangle} action={roleCanEdit(role) ? <EditButton onClick={() => editVersionSection('issue')} label="添加问题" /> : undefined}>{version.knownIssues.length > 0 ? <div className="grid gap-3 md:grid-cols-2">{version.knownIssues.map((issue, index) => <div key={issue} className="flex gap-3 rounded-xl bg-red-50 p-3 text-sm text-red-800"><span className="font-bold">{index + 1}</span><span>{issue}</span></div>)}</div> : <EmptyCompact text="当前没有登记已知问题" />}</Section>
  </div>;
}

function GithubPage({ role, events, setModal, setLinkingEventId, notify }: PageProps) {
  const [tab, setTab] = useState<'all' | 'unmatched'>('unmatched');
  const shown = tab === 'unmatched' ? events.filter(item => item.status === 'unmatched') : events;
  return <div className="space-y-6">
    <PageHeading eyebrow="GitHub只读同步 · 模拟" title="代码变化自动进入项目，人只负责确认归属" description="系统只读取提交、PR、Tag和Release；无法确定归属的记录会进入待关联收件箱。" action={<button onClick={() => notify('模拟同步完成，没有访问真实GitHub')} className="flex items-center gap-2 rounded-xl border border-slate-200 bg-white px-4 py-2.5 text-sm font-medium"><RefreshCcw className="h-4 w-4" />立即同步</button>} />
    <section className="rounded-2xl border border-slate-200 bg-white p-5 shadow-sm"><div className="flex flex-wrap items-center justify-between gap-4"><div className="flex items-center gap-3"><div className="flex h-11 w-11 items-center justify-center rounded-xl bg-slate-950 text-white"><GitBranch className="h-5 w-5" /></div><div><p className="font-semibold">ARMYAMY/demo-project-mail-agent</p><p className="mt-1 text-xs text-slate-400">默认分支 main · 只读同步 · 每10分钟</p></div></div><div className="flex items-center gap-2"><span className="flex items-center gap-1.5 rounded-full bg-emerald-50 px-3 py-1 text-xs font-medium text-emerald-700"><CircleDot className="h-3 w-3" />连接正常</span><button className="rounded-lg border border-slate-200 p-2 text-slate-500"><Settings2 className="h-4 w-4" /></button></div></div></section>
    <div className="flex items-center gap-2"><FilterButton active={tab === 'unmatched'} onClick={() => setTab('unmatched')}>待关联 {events.filter(item => item.status === 'unmatched').length}</FilterButton><FilterButton active={tab === 'all'} onClick={() => setTab('all')}>全部代码动态 {events.length}</FilterButton></div>
    <section className="overflow-hidden rounded-2xl border border-slate-200 bg-white shadow-sm"><div className="grid grid-cols-[auto_1fr_auto] gap-4 border-b border-slate-100 bg-slate-50 px-5 py-3 text-xs font-semibold text-slate-500"><span>类型</span><span>代码记录</span><span>项目归属</span></div>{shown.map(event => <div key={event.id} className="grid grid-cols-[auto_1fr_auto] items-center gap-4 border-b border-slate-100 px-5 py-4 last:border-0"><RepositoryIcon kind={event.kind} /><div className="min-w-0"><p className="truncate text-sm font-semibold text-slate-800">{event.title}</p><p className="mt-1 text-xs text-slate-400">{event.author} · {event.occurredAt}{event.sha ? ` · ${event.sha}` : ''}</p></div><div>{event.status === 'linked' ? <div className="text-right"><p className="text-xs font-semibold text-emerald-700">已关联 {event.versionId === 'v10' ? 'V1.0' : 'V0.2'}</p>{event.requirementId && <p className="mt-1 text-[11px] text-slate-400">{event.requirementId}</p>}</div> : roleCanEdit(role) ? <button onClick={() => { setLinkingEventId(event.id); setModal('link-event'); }} className="rounded-lg bg-slate-900 px-3 py-2 text-xs font-semibold text-white">确认归属</button> : <span className="text-xs text-amber-700">等待负责人处理</span>}</div></div>)}
    </section>
    <div className="rounded-xl bg-blue-50 p-4 text-sm text-blue-800"><strong>原型说明：</strong>正式功能中同步失败不会影响项目业务；同步游标只在一批数据完整保存后推进，重复同步不会产生重复记录。</div>
  </div>;
}

function ImplementationChain({ version, compact = false }: { version?: DeliveryVersion; compact?: boolean }) {
  const activeVersion = version ?? initialVersions.find(item => item.id === 'v02')!;
  const passed = activeVersion.tests.reduce((sum, test) => sum + test.passed, 0);
  const failed = activeVersion.tests.reduce((sum, test) => sum + test.failed, 0);
  const nodes = [
    { label: '需求', title: activeVersion.requirements[0]?.title ?? '尚未关联需求', source: 'AI建议并经人工确认', complete: activeVersion.requirements.length > 0 },
    { label: '决策', title: '多格式统一解析', source: '人工确认', complete: true },
    { label: '任务', title: '完善箱明细解析', source: '项目计划', complete: true },
    { label: '代码', title: activeVersion.artifacts.some(item => item.type === 'repository') ? '已关联PR或提交' : '尚未关联代码记录', source: 'GitHub同步', complete: activeVersion.artifacts.some(item => item.type === 'repository') },
    { label: '版本', title: `${activeVersion.versionNo} ${activeVersion.name}`, source: '交付记录', complete: true },
    { label: '测试', title: activeVersion.tests.length ? `${passed}项通过${failed ? `，${failed}项失败` : ''}` : '缺少测试结果', source: '测试记录', complete: activeVersion.tests.length > 0 && failed === 0 },
    { label: '部署', title: activeVersion.environment ?? '尚未填写部署环境', source: '部署记录', complete: Boolean(activeVersion.environment) },
    { label: '验收', title: activeVersion.acceptance ?? '尚未获得客户验收', source: '人工确认', complete: Boolean(activeVersion.acceptance) },
  ];
  return <section className="rounded-2xl border border-blue-200 bg-white p-5 shadow-sm"><div className="flex flex-wrap items-start justify-between gap-3"><div><p className="text-xs font-bold text-blue-700">需求实现链路</p><h2 className="mt-1 font-bold">{compact ? 'REQ-003 · 提取主单字段和箱明细' : '本版需求是如何实现和交付的'}</h2><p className="mt-1 text-xs leading-5 text-slate-500">该链路根据系统中的正式关联自动生成，不需要重复录入。AI只能建议关系，不能伪造代码、测试、部署或验收。</p></div><PlannedBadge /></div><div className={`mt-4 grid gap-2 ${compact ? 'md:grid-cols-4' : 'md:grid-cols-4 xl:grid-cols-8'}`}>{nodes.map(node => <div key={node.label} className={`rounded-xl border p-3 ${node.complete ? 'border-emerald-100 bg-emerald-50/60' : 'border-amber-200 bg-amber-50'}`}><div className="flex items-center justify-between"><p className="text-[11px] font-bold text-slate-500">{node.label}</p>{node.complete ? <CheckCircle2 className="h-3.5 w-3.5 text-emerald-600" /> : <AlertTriangle className="h-3.5 w-3.5 text-amber-600" />}</div><p className="mt-2 text-xs font-semibold leading-5 text-slate-800">{node.title}</p><p className="mt-2 text-[10px] text-slate-400">来源：{node.source}</p></div>)}</div></section>;
}

function CreateVersionModal({ onClose, onCreate }: { onClose: () => void; onCreate: () => void }) {
  const [step, setStep] = useState(1);
  const steps = ['版本信息', '关联需求', '交付与测试', '完整度检查'];
  return <ModalFrame onClose={onClose} wide><div className="border-b border-slate-100 px-6 py-5"><p className="text-xs font-semibold text-red-600">创建交付版本</p><h2 className="mt-1 text-xl font-bold">V1.1 · 邮件自动回写增强版</h2><div className="mt-5 flex items-center gap-2">{steps.map((item, index) => <div key={item} className="contents"><button onClick={() => setStep(index + 1)} className={`flex items-center gap-2 rounded-lg px-2 py-1 text-xs ${step === index + 1 ? 'bg-red-50 font-semibold text-red-600' : 'text-slate-400'}`}><span className={`flex h-5 w-5 items-center justify-center rounded-full text-[10px] ${step > index + 1 ? 'bg-emerald-500 text-white' : step === index + 1 ? 'bg-red-500 text-white' : 'bg-slate-100'}`}>{step > index + 1 ? <Check className="h-3 w-3" /> : index + 1}</span>{item}</button>{index < steps.length - 1 && <div className="h-px flex-1 bg-slate-200" />}</div>)}</div></div><div className="min-h-[330px] p-6">{step === 1 && <div className="grid gap-4 sm:grid-cols-2"><FormField label="版本号" value="V1.1" /><FormField label="版本名称" value="邮件自动回写增强版" /><div className="sm:col-span-2"><FormField label="本版交付范围" value="增加人工确认后的邮件回写流程，并保留回写记录。" multiline /></div><FormField label="负责人" value="陈家韵" /><FormField label="计划发布日期" value="2026-11-05" /></div>}{step === 2 && <div><p className="text-sm font-semibold">选择本版计划解决的需求</p><div className="mt-4 space-y-2">{['REQ-005 支持确认后回写业务邮件', 'REQ-006 回写前支持人工编辑', 'REQ-007 保留邮件处理审计记录'].map((item, index) => <label key={item} className="flex items-center gap-3 rounded-xl border border-slate-200 p-4 text-sm"><input type="checkbox" defaultChecked={index === 0} className="h-4 w-4 accent-red-500" />{item}</label>)}</div></div>}{step === 3 && <div className="space-y-4"><div className="rounded-xl border border-dashed border-slate-300 p-5 text-center"><PackageCheck className="mx-auto h-8 w-8 text-slate-300" /><p className="mt-2 text-sm font-medium">稍后添加Demo、代码和部署信息</p><p className="mt-1 text-xs text-slate-400">草稿阶段允许暂时缺少这些内容</p></div><div className="rounded-xl border border-dashed border-slate-300 p-5 text-center"><TestTube2 className="mx-auto h-8 w-8 text-slate-300" /><p className="mt-2 text-sm font-medium">测试记录将在版本进入测试阶段后补充</p></div></div>}{step === 4 && <div className="space-y-3"><CheckRow good text="版本号和交付范围已填写" /><CheckRow good text="已关联1条正式需求" /><CheckRow text="尚未添加Demo或代码版本" /><CheckRow text="尚未添加测试记录" /><CheckRow text="尚未配置部署环境" /><p className="rounded-xl bg-blue-50 p-3 text-xs leading-5 text-blue-800">可以先保存为草稿；只有补齐测试和部署信息后才能发布或标记客户验收。</p></div>}</div><div className="flex justify-between border-t border-slate-100 px-6 py-4"><button onClick={onClose} className="px-3 py-2 text-sm text-slate-500">取消</button><div className="flex gap-2">{step > 1 && <button onClick={() => setStep(value => value - 1)} className="rounded-xl border border-slate-200 px-4 py-2 text-sm">上一步</button>}{step < 4 ? <button onClick={() => setStep(value => value + 1)} className="rounded-xl bg-slate-900 px-4 py-2 text-sm font-semibold text-white">下一步</button> : <button onClick={onCreate} className="rounded-xl bg-[#ed1c24] px-4 py-2 text-sm font-semibold text-white">保存草稿</button>}</div></div></ModalFrame>;
}

function EditVersionSectionModal({ section, version, onClose, onSave }: { section: DeliveryEditSection; version: DeliveryVersion; onClose: () => void; onSave: (values: Record<string, string>) => void }) {
  const [values, setValues] = useState<Record<string, string>>({
    versionNo: version.versionNo,
    scope: '增加人工确认后的邮件回写流程，并保留回写记录。',
    code: 'REQ-006', title: '回写前支持人工编辑',
    type: 'document', name: section === 'identity' ? version.name : '邮件回写交互说明', detail: '产品说明文档 · 草稿',
    passed: '12', failed: '0', conclusion: '主要流程验证通过，等待客户环境回归。',
    environment: '演示客户测试环境 · 待发布', issue: '客户邮箱权限和发信白名单仍需确认',
    feedback: '客户认可人工确认后再回写的流程。', acceptance: '',
  });
  const titles: Record<DeliveryEditSection, string> = { identity: '编辑版本名称', scope: '编辑交付范围', requirement: '关联正式需求', artifact: '添加交付物', test: '添加测试记录', environment: '填写部署环境', issue: '添加已知问题', feedback: '补充客户反馈与验收' };
  const field = (key: string, label: string, multiline = false) => <label className="block"><span className="mb-1.5 block text-xs font-medium text-slate-500">{label}</span>{multiline ? <textarea value={values[key] ?? ''} onChange={event => setValues(current => ({ ...current, [key]: event.target.value }))} className="min-h-24 w-full rounded-xl border border-slate-200 p-3 text-sm outline-none focus:border-red-300" /> : <input value={values[key] ?? ''} onChange={event => setValues(current => ({ ...current, [key]: event.target.value }))} className="h-11 w-full rounded-xl border border-slate-200 px-3 text-sm outline-none focus:border-red-300" />}</label>;
  return <ModalFrame onClose={onClose}><div className="p-6"><p className="text-xs font-semibold text-red-600">交付版本编辑</p><h2 className="mt-1 text-xl font-bold">{titles[section]}</h2><p className="mt-2 text-sm text-slate-500">AI生成的交付草稿仍可由项目成员继续补充和修正。</p><div className="mt-5 space-y-4">{section === 'identity' && <>{field('versionNo', '版本号')}{field('name', '版本名称')}</>}{section === 'scope' && field('scope', '本版交付范围', true)}{section === 'requirement' && <>{field('code', '需求编号')}{field('title', '需求标题')}</>}{section === 'artifact' && <><label className="block"><span className="mb-1.5 block text-xs font-medium text-slate-500">交付物类型</span><select value={values.type} onChange={event => setValues(current => ({ ...current, type: event.target.value }))} className="h-11 w-full rounded-xl border border-slate-200 px-3 text-sm"><option value="document">文档</option><option value="demo">Demo</option><option value="repository">代码仓库</option><option value="prompt">Prompt</option><option value="deployment">部署</option></select></label>{field('name', '名称')}{field('detail', '说明')}</>}{section === 'test' && <>{field('name', '测试名称')}<div className="grid grid-cols-2 gap-3">{field('passed', '通过数量')}{field('failed', '失败数量')}</div>{field('conclusion', '测试结论', true)}</>}{section === 'environment' && field('environment', '部署环境')}{section === 'issue' && field('issue', '已知问题', true)}{section === 'feedback' && <>{field('feedback', '客户反馈', true)}{field('acceptance', '验收结论（没有则留空）', true)}</>}</div><div className="mt-6 flex justify-end gap-2"><button onClick={onClose} className="rounded-xl border border-slate-200 px-4 py-2 text-sm">取消</button><button onClick={() => onSave(values)} className="rounded-xl bg-slate-900 px-4 py-2 text-sm font-semibold text-white">保存内容</button></div></div></ModalFrame>;
}

function LinkEventModal({ event, onClose, onConfirm }: { event?: RepositoryEvent; onClose: () => void; onConfirm: () => void }) {
  return <ModalFrame onClose={onClose}><div className="p-6"><p className="text-xs font-semibold text-blue-600">确认代码归属</p><h2 className="mt-1 text-lg font-bold">{event?.title}</h2><p className="mt-2 text-xs text-slate-400">此操作只建立关联，不会修改GitHub中的任何内容。</p><div className="mt-5 space-y-4"><SelectField label="关联交付版本" value="V1.0 第一阶段交付版" /><SelectField label="关联需求" value={event?.id === 'gh5' ? 'REQ-001 支持多格式附件' : 'REQ-003 提取主单字段和箱明细'} /><SelectField label="关系" value="本次提交实现了该需求" /></div><div className="mt-6 flex justify-end gap-2"><button onClick={onClose} className="rounded-xl border border-slate-200 px-4 py-2 text-sm">取消</button><button onClick={onConfirm} className="rounded-xl bg-slate-900 px-4 py-2 text-sm font-semibold text-white">确认关联</button></div></div></ModalFrame>;
}

function AcceptVersionModal({ version, onClose, onConfirm }: { version: DeliveryVersion; onClose: () => void; onConfirm: () => void }) {
  return <ModalFrame onClose={onClose}><div className="p-6"><div className="flex h-11 w-11 items-center justify-center rounded-xl bg-emerald-50 text-emerald-600"><BadgeCheck className="h-6 w-6" /></div><h2 className="mt-4 text-xl font-bold">确认客户已验收 {version.versionNo}？</h2><p className="mt-2 text-sm leading-6 text-slate-500">验收后版本内容将被锁定。如需修改，应创建新版本，不能覆盖历史交付。</p><div className="mt-5 rounded-xl bg-slate-50 p-4"><p className="text-xs text-slate-400">验收依据</p><p className="mt-2 text-sm">测试全部通过、部署环境正常，并已收到客户书面确认。</p></div><div className="mt-6 flex justify-end gap-2"><button onClick={onClose} className="rounded-xl border border-slate-200 px-4 py-2 text-sm">暂不验收</button><button onClick={onConfirm} className="rounded-xl bg-emerald-600 px-4 py-2 text-sm font-semibold text-white">确认客户已验收</button></div></div></ModalFrame>;
}

function PageHeading({ eyebrow, title, description, action }: { eyebrow: string; title: string; description: string; action?: React.ReactNode }) {
  return <div className="flex flex-wrap items-end justify-between gap-4"><div><p className="text-xs font-bold tracking-wide text-[#ed1c24]">{eyebrow}</p><h1 className="mt-1 text-2xl font-black tracking-tight text-slate-950 lg:text-3xl">{title}</h1><p className="mt-2 max-w-3xl text-sm leading-6 text-slate-500">{description}</p></div>{action}</div>;
}

function Metric({ icon: Icon, label, value, detail, tone }: { icon: typeof PackageCheck; label: string; value: string | number; detail: string; tone: 'red' | 'blue' | 'violet' | 'green' | 'amber' }) {
  const styles = { red: 'bg-red-50 text-red-600', blue: 'bg-blue-50 text-blue-600', violet: 'bg-violet-50 text-violet-600', green: 'bg-emerald-50 text-emerald-600', amber: 'bg-amber-50 text-amber-600' };
  return <div className="rounded-2xl border border-slate-200 bg-white p-4 shadow-sm"><div className="flex items-center gap-3"><div className={`flex h-10 w-10 items-center justify-center rounded-xl ${styles[tone]}`}><Icon className="h-5 w-5" /></div><div><p className="text-xs text-slate-400">{label}</p><p className="text-xl font-black text-slate-900">{value}</p></div></div><p className="mt-3 text-[11px] text-slate-400">{detail}</p></div>;
}

function Section({ title, icon: Icon, action, children }: { title: string; icon: typeof PackageCheck; action?: React.ReactNode; children: React.ReactNode }) {
  return <section className="rounded-2xl border border-slate-200 bg-white p-5 shadow-sm"><div className="mb-4 flex items-center justify-between gap-3"><div className="flex items-center gap-2"><Icon className="h-5 w-5 text-slate-500" /><h2 className="font-bold">{title}</h2></div>{action}</div>{children}</section>;
}

function StatusPill({ status }: { status: DeliveryStatus }) {
  const item = deliveryStatus[status];
  return <span className={`rounded-full px-2.5 py-1 text-[11px] font-semibold ${item.tone}`}>{item.label}</span>;
}

function PrimaryButton({ onClick, children }: { onClick: () => void; children: React.ReactNode }) { return <button onClick={onClick} className="flex items-center gap-2 rounded-xl bg-[#ed1c24] px-4 py-2.5 text-sm font-semibold text-white shadow-sm hover:bg-[#d9151d]">{children}</button>; }
function EditButton({ onClick, label }: { onClick: () => void; label: string }) { return <button onClick={onClick} className="flex items-center gap-1 rounded-lg border border-slate-200 px-2.5 py-1.5 text-xs font-medium text-slate-600 hover:border-red-200 hover:text-red-600"><Plus className="h-3.5 w-3.5" />{label}</button>; }
function SecondaryDarkButton({ onClick, children }: { onClick: () => void; children: React.ReactNode }) { return <button onClick={onClick} className="rounded-xl border border-slate-700 bg-slate-900 px-4 py-2 text-sm font-medium text-white hover:bg-slate-800">{children}</button>; }
function FilterButton({ active, onClick, children }: { active: boolean; onClick: () => void; children: React.ReactNode }) { return <button onClick={onClick} className={`rounded-xl px-4 py-2 text-sm font-medium ${active ? 'bg-slate-900 text-white' : 'border border-slate-200 bg-white text-slate-600'}`}>{children}</button>; }
function DetailMetric({ label, value }: { label: string; value: string }) { return <div className="p-4"><p className="text-xs text-slate-400">{label}</p><p className="mt-1 truncate text-sm font-semibold text-slate-800">{value}</p></div>; }
function InfoBlock({ label, value, highlight = false }: { label: string; value: string; highlight?: boolean }) { return <div className={`rounded-xl p-3 ${highlight ? 'bg-emerald-50' : 'bg-slate-50'}`}><p className={`text-[11px] ${highlight ? 'text-emerald-600' : 'text-slate-400'}`}>{label}</p><p className={`mt-1 text-sm leading-6 ${highlight ? 'text-emerald-900' : 'text-slate-700'}`}>{value}</p></div>; }
function EmptyCompact({ text }: { text: string }) { return <div className="rounded-xl border border-dashed border-slate-200 p-6 text-center text-sm text-slate-400">{text}</div>; }
function FormField({ label, value, multiline = false }: { label: string; value: string; multiline?: boolean }) { return <label className="block"><span className="mb-1.5 block text-xs font-medium text-slate-500">{label}</span>{multiline ? <textarea defaultValue={value} className="min-h-24 w-full rounded-xl border border-slate-200 p-3 text-sm outline-none focus:border-red-300" /> : <input defaultValue={value} className="h-11 w-full rounded-xl border border-slate-200 px-3 text-sm outline-none focus:border-red-300" />}</label>; }
function SelectField({ label, value }: { label: string; value: string }) { return <label className="block"><span className="mb-1.5 block text-xs font-medium text-slate-500">{label}</span><div className="flex h-11 items-center justify-between rounded-xl border border-slate-200 px-3 text-sm"><span>{value}</span><ChevronDown className="h-4 w-4 text-slate-400" /></div></label>; }
function CheckRow({ good = false, text }: { good?: boolean; text: string }) { return <div className={`flex items-center gap-3 rounded-xl p-3 text-sm ${good ? 'bg-emerald-50 text-emerald-800' : 'bg-amber-50 text-amber-800'}`}>{good ? <CheckCircle2 className="h-4 w-4" /> : <AlertTriangle className="h-4 w-4" />}{text}</div>; }

function ModalFrame({ onClose, children, wide = false }: { onClose: () => void; children: React.ReactNode; wide?: boolean }) {
  return <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/45 p-4 backdrop-blur-sm" onMouseDown={event => event.target === event.currentTarget && onClose()}><div className={`prototype-enter relative max-h-[92vh] w-full overflow-y-auto rounded-2xl bg-white shadow-2xl ${wide ? 'max-w-3xl' : 'max-w-xl'}`}><button onClick={onClose} className="absolute right-4 top-4 z-10 rounded-lg bg-slate-100 p-2 text-slate-500 hover:bg-slate-200"><X className="h-4 w-4" /></button>{children}</div></div>;
}

function AttentionItem({ tone, title, text, action, onClick }: { tone: 'amber' | 'violet' | 'blue'; title: string; text: string; action: string; onClick: () => void }) {
  const dot = { amber: 'bg-amber-500', violet: 'bg-violet-500', blue: 'bg-blue-500' };
  return <button onClick={onClick} className="flex w-full items-start gap-3 rounded-xl border border-slate-100 p-3 text-left hover:bg-slate-50"><span className={`mt-1.5 h-2.5 w-2.5 shrink-0 rounded-full ${dot[tone]}`} /><span className="flex-1"><span className="block text-sm font-semibold">{title}</span><span className="mt-1 block text-xs text-slate-400">{text}</span></span><span className="text-xs font-medium text-slate-500">{action}</span></button>;
}


function RepositoryIcon({ kind }: { kind: RepositoryEvent['kind'] }) { const Icon = kind === 'commit' ? GitCommitHorizontal : kind === 'pr' ? GitMerge : kind === 'tag' ? Code2 : Rocket; return <div className="flex h-9 w-9 items-center justify-center rounded-lg bg-slate-100 text-slate-600"><Icon className="h-4 w-4" /></div>; }
function ArtifactIcon({ type }: { type: DeliveryVersion['artifacts'][number]['type'] }) { const Icon = type === 'demo' ? PlayCircle : type === 'repository' ? Code2 : type === 'deployment' ? Rocket : FileText; return <div className="flex h-9 w-9 shrink-0 items-center justify-center rounded-lg bg-blue-50 text-blue-600"><Icon className="h-4 w-4" /></div>; }


function getVersionWarnings(version: DeliveryVersion) {
  const warnings: string[] = [];
  if (version.requirements.length === 0) warnings.push('未关联需求');
  if (version.artifacts.length === 0) warnings.push('缺少Demo或交付物');
  if (version.tests.length === 0) warnings.push('缺少测试记录');
  if (version.tests.some(item => item.failed > 0)) warnings.push('存在失败测试');
  if (!version.environment) warnings.push('尚未填写部署环境');
  if (!version.feedback && version.status !== 'draft') warnings.push('尚未记录客户反馈');
  return warnings;
}

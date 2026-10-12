import { useState } from 'react';
import {
  AlertTriangle,
  ArrowLeft,
  ArrowRight,
  BadgeCheck,
  BarChart3,
  BookOpenCheck,
  Bot,
  Boxes,
  Briefcase,
  FileArchive,
  FolderKanban,
  GitBranch,
  Check,
  CheckCircle2,
  ChevronDown,
  ChevronRight,
  CircleDot,
  ClipboardCheck,
  ClipboardList,
  Clock3,
  Code2,
  ExternalLink,
  FileCheck2,
  FileText,
  GitCommitHorizontal,
  GitMerge,
  Gavel,
  History,
  HelpCircle,
  LayoutDashboard,
  Lightbulb,
  Link2,
  ListChecks,
  MessageSquareQuote,
  Mic,
  PackageCheck,
  PlayCircle,
  Plus,
  RefreshCcw,
  Rocket,
  Search,
  Settings,
  Settings2,
  ShieldCheck,
  Sparkles,
  TestTube2,
  UserRoundCheck,
  UserCircle,
  Users,
  Wrench,
  X,
} from 'lucide-react';
import { WorkspaceFrame, type WorkspaceFrameNavItem } from '@/components/layout/WorkspaceFrame';
import { ProjectTabsBar, type ProjectTabItem } from '@/components/project/ProjectTabsBar';
import { Tabs, TabsContent } from '@/components/ui/tabs';
import { initialAssets, initialCandidates, initialRepositoryEvents, initialVersions } from './mockData';
import type {
  AssetCandidate,
  DeliveryStatus,
  DeliveryVersion,
  DemoRole,
  PrototypePage,
  RepositoryEvent,
  ReusableAsset,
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

const assetTypeLabels: Record<AssetCandidate['type'], string> = {
  prompt: 'Prompt',
  workflow: '工作流',
  module: '代码模块',
  test_set: '测试集',
  script: '脚本',
};

const assetStatusLabels: Record<ReusableAsset['status'], { label: string; tone: string }> = {
  candidate: { label: '候选', tone: 'bg-slate-100 text-slate-700' },
  pending_review: { label: '待审核', tone: 'bg-violet-100 text-violet-800' },
  trial: { label: '试用', tone: 'bg-blue-100 text-blue-800' },
  stable: { label: '稳定', tone: 'bg-emerald-100 text-emerald-800' },
  needs_validation: { label: '需要重新验证', tone: 'bg-amber-100 text-amber-800' },
  expired: { label: '已失效', tone: 'bg-red-100 text-red-700' },
  archived: { label: '已归档', tone: 'bg-slate-100 text-slate-500' },
};

const roleCanEdit = (role: DemoRole) => role === 'admin' || role === 'owner' || role === 'member';
const roleCanManage = (role: DemoRole) => role === 'admin' || role === 'owner';

type Modal = 'create-version' | 'link-event' | 'accept-version' | 'reuse-asset' | null;

const prototypeNavItems: WorkspaceFrameNavItem[] = [
  { path: '/dashboard', label: '工作台', icon: LayoutDashboard },
  { path: '/projects', label: '项目', icon: FolderKanban },
  { path: '/my-tasks', label: '我的任务', icon: ListChecks, badge: 4 },
  { path: '/assets', label: '资产中心', icon: Boxes, planned: true },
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
  const [candidates, setCandidates] = useState(initialCandidates);
  const [assets, setAssets] = useState(initialAssets);
  const [selectedAssetId, setSelectedAssetId] = useState('asset1');
  const [retrospectiveComplete, setRetrospectiveComplete] = useState(true);
  const [modal, setModal] = useState<Modal>(null);
  const [linkingEventId, setLinkingEventId] = useState<string | null>(null);
  const [toast, setToast] = useState('');
  const [guideOpen, setGuideOpen] = useState(false);
  const [guideDone, setGuideDone] = useState<number[]>([]);

  const selectedVersion = versions.find(item => item.id === selectedVersionId) ?? versions[0];
  const selectedAsset = assets.find(item => item.id === selectedAssetId) ?? assets[0];

  const notify = (message: string) => {
    setToast(message);
    window.setTimeout(() => setToast(''), 2600);
  };

  const openVersion = (id: string) => {
    setSelectedVersionId(id);
    setPage('version-detail');
  };

  const openAsset = (id: string) => {
    setSelectedAssetId(id);
    setPage('asset-detail');
  };

  const resetDemo = () => {
    setVersions(initialVersions);
    setEvents(initialRepositoryEvents);
    setCandidates(initialCandidates);
    setAssets(initialAssets);
    setRetrospectiveComplete(true);
    setSelectedVersionId('v10');
    setSelectedAssetId('asset1');
    setPage('projects');
    setGuideDone([]);
    setModal(null);
    notify('演示数据已恢复');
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
    };
    setVersions(current => [next, ...current]);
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
    setModal(null);
    setLinkingEventId(null);
    notify('代码记录已关联到V1.0和对应需求');
  };

  const acceptVersion = () => {
    setVersions(current => current.map(version => version.id === selectedVersionId
      ? { ...version, status: 'accepted', acceptance: '客户代表于2026年10月12日确认验收通过。' }
      : version));
    setModal(null);
    notify('版本已标记为客户验收通过');
  };

  const submitCandidate = (id: string) => {
    setCandidates(current => current.map(candidate => candidate.id === id ? { ...candidate, status: 'pending_review' } : candidate));
    notify('资产候选已提交管理员审核');
  };

  const approveCandidate = (candidate: AssetCandidate) => {
    setCandidates(current => current.map(item => item.id === candidate.id ? { ...item, status: 'approved' } : item));
    const id = `asset-${candidate.id}`;
    setAssets(current => current.some(item => item.id === id) ? current : [{
      id,
      code: `AST-2026-${String(current.length + 20).padStart(4, '0')}`,
      name: candidate.name,
      type: candidate.type,
      status: 'trial',
      maturity: 60,
      version: '1.0.0',
      description: candidate.problem,
      appliesTo: candidate.appliesTo,
      notFor: candidate.notFor,
      maintainer: candidate.maintainer,
      familiarPeople: [candidate.maintainer],
      lastValidatedAt: '2026-10-12',
      versions: [{ version: '1.0.0', publishedAt: '2026-10-12', note: '由宜运项目复盘形成首个正式版本。' }],
      usages: [{ project: 'Cargoplus宜运邮件处理智能体系统', version: '1.0.0', result: '来源项目已完成第一阶段验收', usedAt: '2026-10-12' }],
    }, ...current]);
    notify('审核通过，资产1.0.0已发布到团队资产库');
  };

  const reuseAsset = () => {
    if (!selectedAsset) return;
    setAssets(current => current.map(asset => asset.id === selectedAsset.id
      ? { ...asset, usages: [{ project: '华南供应链单据自动化', version: asset.version, result: '已引用，等待试用反馈', usedAt: '2026-10-12' }, ...asset.usages] }
      : asset));
    setModal(null);
    notify('资产已引用到新项目，并建立使用记录');
  };

  const contentProps = {
    role,
    versions,
    selectedVersion,
    events,
    candidates,
    assets,
    selectedAsset,
    retrospectiveComplete,
    setPage,
    openVersion,
    openAsset,
    notify,
    setModal,
    setLinkingEventId,
    setRetrospectiveComplete,
    submitCandidate,
    approveCandidate,
  };

  const activePath = page === 'assets' || page === 'review' || page === 'asset-detail' || page === 'reuse' ? '/assets'
    : page === 'dashboard' ? '/dashboard'
      : page === 'projects' || ['overview', 'plan', 'timeline', 'requirements', 'decisions', 'sources', 'delivery', 'version-detail', 'github', 'trace', 'retrospective', 'candidates', 'ai-inbox'].includes(page) ? '/projects'
        : `/${page}`;

  const navigateMain = (path: string) => {
    if (path === '/projects') setPage('projects');
    else if (path === '/assets') setPage('assets');
    else if (path === '/dashboard') setPage('dashboard');
    else notify('这是现有工作台功能，本原型重点演示新增板块');
  };

  const headerRight = <div className="flex flex-wrap items-center justify-end gap-2">
    <span className="rounded-md bg-violet-100 px-2 py-1 text-[11px] font-semibold text-violet-700">本地原型</span>
    <span className="hidden text-xs text-slate-400 sm:inline">所有操作均为模拟，不影响生产数据</span>
    <button onClick={() => setGuideOpen(true)} className="flex items-center gap-1.5 rounded-lg bg-red-50 px-3 py-2 text-xs font-semibold text-red-600"><HelpCircle className="h-4 w-4" />如何体验</button>
    <label className="flex items-center gap-2 rounded-lg border border-slate-200 bg-slate-50 px-3 py-2 text-xs text-slate-500">角色<select aria-label="当前角色" value={role} onChange={event => setRole(event.target.value as DemoRole)} className="bg-transparent font-semibold text-slate-800 outline-none">{Object.entries(roleLabels).map(([value, label]) => <option key={value} value={value}>{label}</option>)}</select></label>
    <button onClick={resetDemo} className="flex items-center gap-1.5 rounded-lg border border-slate-200 px-3 py-2 text-xs font-medium text-slate-600 hover:bg-slate-50"><RefreshCcw className="h-4 w-4" />重置</button>
  </div>;

  const sidebarExtra = <div className="mt-4 border-t border-slate-100 pt-4"><p className="mb-2 px-3 text-[10px] uppercase tracking-wider text-slate-400">客户快速访问</p>{['宜运', '万耀企龙', '国金证券'].map(customer => <button key={customer} onClick={() => customer === '宜运' ? setPage('overview') : notify('本原型仅准备了宜运项目数据')} className="flex w-full items-center gap-3 rounded-lg px-3 py-2 text-left text-sm text-slate-500 hover:bg-slate-100 hover:text-slate-800"><Briefcase className="h-4 w-4" />{customer}</button>)}</div>;
  const sidebarFooter = <div><div className="flex items-center gap-2"><div className="flex h-7 w-7 items-center justify-center rounded-full bg-red-50 text-xs font-bold text-red-600">陈</div><div><p className="text-xs font-medium text-slate-700">陈家韵</p><p className="text-[10px] text-slate-400">{roleLabels[role]} · 模拟身份</p></div></div><p className="mt-2 text-[10px] text-slate-400">本地原型 · 不连接生产</p></div>;

  return <WorkspaceFrame navItems={prototypeNavItems} activePath={activePath} onNavigate={navigateMain} sidebarExtra={sidebarExtra} sidebarFooter={sidebarFooter} headerRight={headerRight}>
    <div className="mx-auto max-w-[1500px] space-y-4">
      <div className="rounded-xl border border-red-100 bg-white px-4 py-3 text-sm text-slate-600 shadow-sm"><span className="mr-2 rounded-full bg-red-100 px-2 py-1 text-[10px] font-bold text-red-600">新增规划</span>这是在当前FDE工作台基础上增加的新能力。带有“新增规划”标识的区域尚未进入生产系统。</div>
      <div className="prototype-enter">
        {page === 'dashboard' && <ExistingDashboard onOpenProject={() => setPage('projects')} />}
        {page === 'projects' && <PrototypeProjectList onOpenProject={() => setPage('overview')} />}
        {['overview', 'plan', 'timeline', 'requirements', 'decisions', 'sources', 'delivery', 'version-detail', 'github', 'trace', 'retrospective', 'candidates', 'ai-inbox'].includes(page) && <IntegratedProjectPage page={page} {...contentProps} />}
        {['assets', 'review', 'asset-detail', 'reuse'].includes(page) && <IntegratedAssetCenter page={page} {...contentProps} />}
      </div>
    </div>
    {guideOpen && <ExperienceGuide done={guideDone} onToggle={step => setGuideDone(current => current.includes(step) ? current.filter(item => item !== step) : [...current, step])} onClose={() => setGuideOpen(false)} onGo={target => { setPage(target); setGuideOpen(false); }} />}
    {toast && <div className="fixed bottom-6 left-1/2 z-50 flex -translate-x-1/2 items-center gap-2 rounded-xl bg-slate-900 px-4 py-3 text-sm text-white shadow-xl"><CheckCircle2 className="h-4 w-4 text-emerald-400" />{toast}</div>}
    {modal === 'create-version' && <CreateVersionModal onClose={() => setModal(null)} onCreate={createVersion} />}
    {modal === 'link-event' && <LinkEventModal event={events.find(item => item.id === linkingEventId)} onClose={() => setModal(null)} onConfirm={linkRepositoryEvent} />}
    {modal === 'accept-version' && selectedVersion && <AcceptVersionModal version={selectedVersion} onClose={() => setModal(null)} onConfirm={acceptVersion} />}
    {modal === 'reuse-asset' && selectedAsset && <ReuseAssetModal asset={selectedAsset} onClose={() => setModal(null)} onConfirm={reuseAsset} />}
  </WorkspaceFrame>;
}

type PageProps = {
  role: DemoRole;
  versions: DeliveryVersion[];
  selectedVersion?: DeliveryVersion;
  events: RepositoryEvent[];
  candidates: AssetCandidate[];
  assets: ReusableAsset[];
  selectedAsset?: ReusableAsset;
  retrospectiveComplete: boolean;
  setPage: (page: PrototypePage) => void;
  openVersion: (id: string) => void;
  openAsset: (id: string) => void;
  notify: (message: string) => void;
  setModal: (modal: Modal) => void;
  setLinkingEventId: (id: string | null) => void;
  setRetrospectiveComplete: (value: boolean) => void;
  submitCandidate: (id: string) => void;
  approveCandidate: (candidate: AssetCandidate) => void;
};

function ExistingDashboard({ onOpenProject }: { onOpenProject: () => void }) {
  return <div className="space-y-5"><PageHeading eyebrow="已有功能" title="工作台" description="沿用当前工作台入口；新增能力会汇总为少量待办，不改变现有工作方式。" />
    <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-4"><Metric icon={FolderKanban} label="进行中项目" value="6" detail="其中1个需要关注" tone="red" /><Metric icon={ListChecks} label="我的任务" value="4" detail="1项今天到期" tone="blue" /><Metric icon={Bot} label="AI待确认" value="5" detail="来自宜运项目资料" tone="violet" /><Metric icon={AlertTriangle} label="项目风险" value="2" detail="暂无高风险项目" tone="amber" /></div>
    <section className="rounded-2xl border border-slate-200 bg-white p-5 shadow-sm"><div className="flex items-center justify-between"><div><h2 className="font-bold">我的进行中项目</h2><p className="mt-1 text-xs text-slate-500">仍然从这里进入项目空间</p></div><button onClick={onOpenProject} className="text-sm font-semibold text-red-600">查看全部项目 →</button></div><button onClick={onOpenProject} className="mt-4 flex w-full items-center justify-between rounded-xl border border-slate-100 p-4 text-left hover:bg-slate-50"><div><p className="font-semibold">Cargoplus宜运邮件处理智能体系统</p><p className="mt-1 text-xs text-slate-400">需求确认 · 负责人 陈家韵 · 最近更新 今天</p></div><ChevronRight className="h-5 w-5 text-slate-300" /></button></section>
  </div>;
}

function PrototypeProjectList({ onOpenProject }: { onOpenProject: () => void }) {
  return <div className="space-y-5"><div className="flex flex-wrap items-end justify-between gap-3"><div><div className="flex items-center gap-2"><h1 className="text-2xl font-bold text-slate-900">项目</h1><ExistingBadge /></div><p className="mt-1 text-sm text-slate-500">一个客户可以拥有多个商机和项目，历史资料不会被强制归入虚构项目。</p></div><button className="flex items-center gap-2 rounded-lg bg-[#ed1c24] px-4 py-2.5 text-sm font-semibold text-white"><Plus className="h-4 w-4" />新建商机或项目</button></div>
    <section className="rounded-xl border border-slate-200 bg-white p-4 shadow-sm"><div className="grid gap-3 md:grid-cols-[1fr_150px_150px_180px]"><div className="relative"><Search className="absolute left-3 top-3 h-4 w-4 text-slate-400" /><input className="h-10 w-full rounded-lg border border-slate-200 pl-9 pr-3 text-sm" placeholder="搜索项目编号、名称或客户" /></div>{['全部类型', '进行中', '全部客户'].map(item => <div key={item} className="flex h-10 items-center justify-between rounded-lg border border-slate-200 px-3 text-sm text-slate-600">{item}<ChevronDown className="h-4 w-4" /></div>)}</div></section>
    <section className="overflow-hidden rounded-xl border border-slate-200 bg-white shadow-sm"><div className="grid grid-cols-[130px_1.5fr_90px_110px_100px_1fr_80px_100px] gap-3 border-b bg-slate-50 px-4 py-3 text-xs font-semibold text-slate-500"><span>项目编号</span><span>项目</span><span>类型</span><span>负责人</span><span>状态</span><span>下一步</span><span>风险</span><span>最近更新</span></div><button onClick={onOpenProject} className="grid w-full grid-cols-[130px_1.5fr_90px_110px_100px_1fr_80px_100px] items-center gap-3 px-4 py-4 text-left text-sm hover:bg-red-50/40"><span className="font-mono text-xs text-slate-500">FDE-2026-0001</span><span><strong className="block text-slate-900">Cargoplus宜运邮件处理智能体系统</strong><span className="text-xs text-slate-400">宜运</span></span><span className="text-blue-700">项目</span><span>陈家韵</span><span>进行中</span><span className="truncate text-slate-600">确认第一阶段交付与复盘</span><span className="text-amber-700">中</span><span className="text-slate-400">今天</span></button></section>
    <p className="rounded-xl bg-blue-50 p-4 text-sm text-blue-800"><strong>体验入口：</strong>点击宜运项目，先看到现有项目页面，再在同一页面中体验新增的“交付”和“项目复盘”。</p>
  </div>;
}

function IntegratedProjectPage({ page, ...props }: PageProps & { page: PrototypePage }) {
  const activeTab = page === 'version-detail' || page === 'github' || page === 'trace' ? 'delivery' : page === 'candidates' ? 'retrospective' : page;
  const tabs: ProjectTabItem[] = [
    { value: 'overview', label: '概览' },
    { value: 'plan', label: '项目计划', icon: ListChecks },
    { value: 'timeline', label: '项目进展', icon: Clock3 },
    { value: 'requirements', label: '需求', icon: ClipboardList },
    { value: 'decisions', label: '决策', icon: Gavel },
    { value: 'sources', label: '会议与资料', icon: FileArchive },
    { value: 'delivery', label: '交付', icon: PackageCheck, planned: true },
    { value: 'retrospective', label: '项目复盘', icon: BookOpenCheck, planned: true },
    { value: 'ai-inbox', label: '待确认', icon: Bot, accent: 'violet' },
  ];
  return <div className="space-y-5"><div className="flex flex-wrap items-start justify-between gap-3"><div><button onClick={() => props.setPage('projects')} className="mb-2 flex items-center gap-1 text-sm text-slate-500 hover:text-slate-900"><ArrowLeft className="h-4 w-4" />项目列表</button><div className="flex flex-wrap items-center gap-2"><h1 className="text-2xl font-bold text-slate-900">Cargoplus宜运邮件处理智能体系统</h1><span className="rounded-full bg-blue-50 px-2 py-1 text-xs text-blue-700">项目</span><span className="rounded-full bg-slate-100 px-2 py-1 text-xs text-slate-700">进行中</span><MockBadge /></div><p className="mt-1 text-sm text-slate-500">FDE-2026-0001 · 宜运 · 负责人 陈家韵</p></div><button onClick={() => props.notify('项目设置沿用现有功能；正式开发时将在这里增加GitHub仓库绑定')} className="flex items-center gap-2 rounded-lg border border-slate-200 bg-white px-3 py-2 text-sm"><Settings2 className="h-4 w-4" />项目设置</button></div>
    <Tabs value={activeTab} onValueChange={value => props.setPage(value as PrototypePage)}><ProjectTabsBar items={tabs} />
      <TabsContent value="overview" className="mt-4"><OverviewPage {...props} /></TabsContent>
      <TabsContent value="plan" className="mt-4"><ExistingProjectPanel kind="plan" /></TabsContent>
      <TabsContent value="timeline" className="mt-4"><ExistingProjectPanel kind="timeline" /></TabsContent>
      <TabsContent value="requirements" className="mt-4"><ExistingProjectPanel kind="requirements" onTrace={() => props.setPage('trace')} /></TabsContent>
      <TabsContent value="decisions" className="mt-4"><ExistingProjectPanel kind="decisions" /></TabsContent>
      <TabsContent value="sources" className="mt-4"><ExistingProjectPanel kind="sources" /></TabsContent>
      <TabsContent value="delivery" className="mt-4">{page === 'version-detail' && props.selectedVersion ? <VersionDetailPage {...props} /> : page === 'github' ? <GithubPage {...props} /> : page === 'trace' ? <TracePage {...props} /> : <DeliveryPage {...props} />}</TabsContent>
      <TabsContent value="retrospective" className="mt-4">{page === 'candidates' ? <CandidatesPage {...props} /> : <RetrospectivePage {...props} />}</TabsContent>
      <TabsContent value="ai-inbox" className="mt-4"><ExistingProjectPanel kind="ai-inbox" /></TabsContent>
    </Tabs>
  </div>;
}

function ExistingProjectPanel({ kind, onTrace }: { kind: 'plan' | 'timeline' | 'requirements' | 'decisions' | 'sources' | 'ai-inbox'; onTrace?: () => void }) {
  const content = {
    plan: { title: '项目计划', text: '需求确认、POC验证、第一阶段交付三个阶段正在按现有计划推进。', rows: ['需求确认 · 已完成', 'POC验证 · 已完成', '第一阶段交付 · 进行中'] },
    timeline: { title: '项目进展', text: '集中展示已经发生的关键进展，底层操作仍可展开查看。', rows: ['10月12日 · 完成第一阶段交付梳理', '10月10日 · 验收测试52项全部通过', '9月26日 · V0.2发布到内部测试环境'] },
    requirements: { title: '需求台账', text: '每条需求有独立状态、负责人、来源和修订记录。', rows: ['REQ-001 · 支持PDF、图片、Excel和Word · 已交付', 'REQ-003 · 提取主单字段和箱明细 · 已交付', 'REQ-004 · 原文缺失字段保持为空 · 已交付'] },
    decisions: { title: '决策', text: '保留最终方案、决策依据和未采用方案的原因。', rows: ['DEC-002 · 采用多格式统一解析流程 · 已确认', 'DEC-004 · 缺失字段不推测不补写 · 已确认'] },
    sources: { title: '会议与资料', text: '原始资料和人工摘要继续按照当前权限规则管理。', rows: ['国际物流邮件智能分析系统PRD V0.1', 'CargoPlus邮件处理智能体第一阶段交付说明'] },
    'ai-inbox': { title: 'AI待确认', text: 'AI只提出带证据的建议，负责人确认后才进入正式项目数据。', rows: ['需求候选 2项', '风险候选 1项', '任务候选 2项'] },
  }[kind];
  return <section className="rounded-xl border border-slate-200 bg-white p-5 shadow-sm"><div className="flex items-center gap-2"><ExistingBadge /><h2 className="font-bold">{content.title}</h2></div><p className="mt-2 text-sm text-slate-500">{content.text}</p><div className="mt-4 space-y-2">{content.rows.map(row => <div key={row} className="flex items-center justify-between rounded-lg bg-slate-50 p-3 text-sm"><span>{row}</span>{kind === 'requirements' && onTrace && <button onClick={onTrace} className="text-xs font-semibold text-red-600">查看交付追溯</button>}</div>)}</div></section>;
}

function IntegratedAssetCenter({ page, ...props }: PageProps & { page: PrototypePage }) {
  const canReview = props.role === 'admin';
  const view = page === 'review' && canReview ? 'review' : page === 'reuse' ? 'reuse' : 'assets';
  if (page === 'asset-detail') return <AssetDetailPage {...props} />;
  return <div className="space-y-5"><div className="flex flex-wrap items-end justify-between gap-3"><div><div className="flex items-center gap-2"><h1 className="text-2xl font-bold">资产中心</h1><PlannedBadge /></div><p className="mt-1 text-sm text-slate-500">集中管理经过项目验证、可以被其他项目复用的团队能力。</p></div></div><div className="flex gap-2 overflow-x-auto rounded-xl border border-slate-200 bg-white p-1.5 shadow-sm"><FilterButton active={view === 'assets'} onClick={() => props.setPage('assets')}>正式资产</FilterButton>{canReview && <FilterButton active={view === 'review'} onClick={() => props.setPage('review')}>待审核 {props.candidates.filter(item => item.status === 'pending_review').length}</FilterButton>}<FilterButton active={false} onClick={() => props.notify('需要重新验证的资产会在正式资产列表中醒目标记')}>需要重新验证 1</FilterButton><FilterButton active={view === 'reuse'} onClick={() => props.setPage('reuse')}>新项目复用体验</FilterButton></div>{view === 'review' ? <ReviewPage {...props} /> : view === 'reuse' ? <ReusePage {...props} /> : <AssetsPage {...props} />}</div>;
}

function ExperienceGuide({ done, onToggle, onClose, onGo }: { done: number[]; onToggle: (step: number) => void; onClose: () => void; onGo: (target: PrototypePage) => void }) {
  const steps: Array<{ title: string; purpose: string; target: PrototypePage }> = [
    { title: '进入宜运项目', purpose: '确认新增能力仍在原项目空间中。', target: 'projects' },
    { title: '查看现有需求台账', purpose: '理解交付版本关联的是哪些正式需求。', target: 'requirements' },
    { title: '打开交付查看V1.0', purpose: '快速看清一版到底交付了什么。', target: 'delivery' },
    { title: '查看交付追溯', purpose: '从需求追到代码、测试和客户反馈。', target: 'trace' },
    { title: '创建V1.1草稿', purpose: '体验最小化的版本创建流程。', target: 'delivery' },
    { title: '处理GitHub待关联', purpose: '确认无法自动归属的代码记录。', target: 'github' },
    { title: '检查客户验收条件', purpose: '测试失败或资料缺失时不能误验收。', target: 'version-detail' },
    { title: '完成项目复盘', purpose: '把经验和问题从项目中沉淀出来。', target: 'retrospective' },
    { title: '提交资产候选', purpose: '负责人判断什么值得团队复用。', target: 'candidates' },
    { title: '管理员审核资产', purpose: '避免未经验证的内容进入正式资产库。', target: 'review' },
    { title: '在新项目中引用资产', purpose: '体验资产复用并记录实际效果。', target: 'reuse' },
  ];
  return <div className="fixed inset-0 z-50 flex justify-end bg-slate-950/30"><button aria-label="关闭体验说明" className="flex-1" onClick={onClose} /><aside className="prototype-enter prototype-scrollbar h-full w-full max-w-md overflow-y-auto bg-white p-5 shadow-2xl"><div className="flex items-start justify-between"><div><p className="text-xs font-bold text-red-600">15分钟体验路线</p><h2 className="mt-1 text-xl font-bold">如何使用这个原型</h2><p className="mt-2 text-sm leading-6 text-slate-500">按顺序体验即可。完成后勾选，所有操作都只影响模拟数据。</p></div><button onClick={onClose} className="rounded-lg bg-slate-100 p-2"><X className="h-4 w-4" /></button></div><div className="mt-5 h-2 overflow-hidden rounded-full bg-slate-100"><div className="h-full bg-emerald-500 transition-all" style={{ width: `${done.length / steps.length * 100}%` }} /></div><p className="mt-2 text-xs text-slate-400">已完成 {done.length}/{steps.length}</p><div className="mt-5 space-y-3">{steps.map((step, index) => <div key={step.title} className={`rounded-xl border p-3 ${done.includes(index) ? 'border-emerald-200 bg-emerald-50' : 'border-slate-200'}`}><div className="flex items-start gap-3"><button onClick={() => onToggle(index)} className={`mt-0.5 flex h-5 w-5 shrink-0 items-center justify-center rounded border ${done.includes(index) ? 'border-emerald-500 bg-emerald-500 text-white' : 'border-slate-300'}`}>{done.includes(index) && <Check className="h-3 w-3" />}</button><div className="flex-1"><p className="text-sm font-semibold">{index + 1}. {step.title}</p><p className="mt-1 text-xs leading-5 text-slate-500">{step.purpose}</p></div><button onClick={() => onGo(step.target)} className="text-xs font-semibold text-red-600">前往</button></div></div>)}</div></aside></div>;
}

function ExistingBadge() { return <span className="rounded-full bg-slate-100 px-2 py-1 text-[10px] font-semibold text-slate-500">已有功能</span>; }
function PlannedBadge() { return <span className="rounded-full bg-red-100 px-2 py-1 text-[10px] font-semibold text-red-600">新增规划</span>; }
function MockBadge() { return <span className="rounded-full bg-violet-100 px-2 py-1 text-[10px] font-semibold text-violet-700">模拟数据</span>; }

function OverviewPage({ versions, events, candidates, assets, setPage, openVersion }: PageProps) {
  const current = versions.find(item => item.status === 'accepted') ?? versions[0];
  return <div className="space-y-4"><div className="flex items-center gap-2"><ExistingBadge /><p className="text-xs text-slate-500">概览保留现有信息结构，只增加少量交付与复用提示。</p></div>
    <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4"><Metric icon={ListChecks} label="项目任务" value="6" detail="共9项" tone="blue" /><Metric icon={CheckCircle2} label="行动事项" value="3" detail="共7项" tone="green" /><Metric icon={Clock3} label="待完成里程碑" value="1" detail="共3个" tone="amber" /><Metric icon={ShieldCheck} label="风险等级" value="中" detail="资料修订 18" tone="red" /></div>
    <div className="grid gap-4 lg:grid-cols-[2fr_1fr]"><div className="space-y-4"><Section title="项目目标" icon={FolderKanban}><p className="text-sm leading-7 text-slate-700">解决国际物流邮件及附件人工处理效率低、易出错的问题；支持从PDF、图片、Excel和Word中提取约定信息，以JSON结构返回，原文没有的信息保持为空。</p></Section><Section title="当前项目记忆状态" icon={Bot}><div className="space-y-2 text-sm text-slate-600"><p>当前修订号：18</p><p>摘要状态：已更新</p><p className="rounded-lg bg-blue-50 p-3 text-blue-700">AI只会生成待确认建议；未经负责人确认，不会修改需求、决策、任务或项目状态。</p></div></Section>
      <section className="rounded-2xl border border-red-100 bg-white p-5 shadow-sm"><div className="flex flex-wrap items-center justify-between gap-3"><div><div className="flex items-center gap-2"><PlannedBadge /><h2 className="font-bold">最新交付</h2></div><p className="mt-1 text-xs text-slate-500">在概览中补充最重要的交付状态，不替代原有内容。</p></div><button onClick={() => openVersion(current?.id ?? 'v10')} className="text-sm font-semibold text-red-600">查看{current?.versionNo}详情 →</button></div>{current && <div className="mt-4 flex flex-wrap items-center gap-4 rounded-xl bg-slate-950 p-4 text-white"><div className="flex-1"><p className="text-xs text-slate-400">{current.versionNo}</p><p className="mt-1 font-bold">{current.name}</p></div><StatusPill status={current.status} /><div className="text-right text-xs text-slate-300">{current.tests.reduce((sum, item) => sum + item.passed, 0)}项测试通过<br />{current.requirements.length}项需求已关联</div></div>}</section>
      <section className="rounded-2xl border border-violet-100 bg-white p-5 shadow-sm"><div className="flex items-center gap-2"><PlannedBadge /><h2 className="font-bold">可复用资产推荐</h2></div><p className="mt-2 text-sm text-slate-500">项目概览只显示与当前项目最相关的少量资产。</p><div className="mt-4 grid gap-3 sm:grid-cols-2">{assets.slice(0, 2).map(asset => <button key={asset.id} onClick={() => setPage('assets')} className="rounded-xl bg-violet-50 p-3 text-left"><p className="text-sm font-semibold text-violet-900">{asset.name}</p><p className="mt-1 text-xs text-violet-600">{asset.version} · 使用{asset.usages.length}次</p></button>)}</div></section></div>
      <div className="space-y-4"><Section title="项目成员" icon={Users}><div className="space-y-3">{[['陈家韵', '负责人 · FDE'], ['刘明', '开发'], ['王琪', '审核人']].map(([name, role]) => <div key={name} className="flex items-center justify-between rounded-lg bg-slate-50 p-3"><p className="text-sm font-medium">{name}</p><p className="text-xs text-slate-500">{role}</p></div>)}</div></Section><Section title="需要关注" icon={AlertTriangle}><div className="space-y-3"><AttentionItem tone="amber" title={`${events.filter(item => item.status === 'unmatched').length}条代码记录待确认`} text="在交付标签内处理" action="去交付" onClick={() => setPage('delivery')} /><AttentionItem tone="violet" title={`${candidates.filter(item => item.status === 'pending_review').length}项资产等待审核`} text="管理员在资产中心处理" action="查看" onClick={() => setPage('assets')} /></div></Section></div>
    </div>
  </div>;
}

function DeliveryPage({ role, versions, openVersion, setModal }: PageProps) {
  return <div className="space-y-6">
    <PageHeading eyebrow="交付版本链" title="每一版到底交付了什么，一页说清" description="把需求、Demo、代码、测试、部署和客户反馈围绕版本组织起来。" action={roleCanEdit(role) ? <PrimaryButton onClick={() => setModal('create-version')}><Plus className="h-4 w-4" />创建交付版本</PrimaryButton> : undefined} />
    <div className="grid gap-4 sm:grid-cols-2 xl:grid-cols-4"><Metric icon={PackageCheck} label="交付版本" value={versions.length} detail="包含历史版本" tone="red" /><Metric icon={BadgeCheck} label="客户已验收" value={versions.filter(item => item.status === 'accepted').length} detail="可进入项目复盘" tone="green" /><Metric icon={TestTube2} label="测试失败项" value={versions.reduce((sum, version) => sum + version.tests.reduce((s, test) => s + test.failed, 0), 0)} detail="阻塞版本验收" tone="amber" /><Metric icon={AlertTriangle} label="待补完整信息" value={versions.filter(item => getVersionWarnings(item).length > 0).length} detail="缺资料或存在问题" tone="violet" /></div>
    <div className="space-y-4">{versions.map(version => {
      const warnings = getVersionWarnings(version);
      const passed = version.tests.reduce((sum, test) => sum + test.passed, 0);
      const failed = version.tests.reduce((sum, test) => sum + test.failed, 0);
      return <button key={version.id} onClick={() => openVersion(version.id)} className="group grid w-full gap-5 rounded-2xl border border-slate-200 bg-white p-5 text-left shadow-sm transition hover:-translate-y-0.5 hover:border-red-200 hover:shadow-md lg:grid-cols-[1fr_170px_170px_44px]">
        <div className="min-w-0"><div className="flex flex-wrap items-center gap-2"><span className="text-lg font-black text-slate-900">{version.versionNo}</span><span className="font-semibold text-slate-800">{version.name}</span><StatusPill status={version.status} /></div><p className="mt-2 line-clamp-2 text-sm leading-6 text-slate-500">{version.scope}</p><div className="mt-3 flex flex-wrap gap-2">{version.requirements.slice(0, 4).map(requirement => <span key={requirement.id} className="rounded-lg bg-slate-100 px-2 py-1 text-[11px] text-slate-600">{requirement.id}</span>)}</div></div>
        <div><p className="text-xs text-slate-400">测试结果</p><p className="mt-2 text-sm font-semibold text-slate-800">{passed > 0 ? `${passed}项通过` : '暂无测试'}</p><p className={`mt-1 text-xs ${failed > 0 ? 'text-red-600' : 'text-slate-400'}`}>{failed > 0 ? `${failed}项失败` : '无失败项'}</p></div>
        <div><p className="text-xs text-slate-400">完整度检查</p>{warnings.length === 0 ? <p className="mt-2 flex items-center gap-1.5 text-sm font-medium text-emerald-700"><CheckCircle2 className="h-4 w-4" />资料完整</p> : <><p className="mt-2 text-sm font-medium text-amber-700">{warnings.length}项待补充</p><p className="mt-1 line-clamp-1 text-xs text-slate-400">{warnings[0]}</p></>}</div>
        <div className="flex items-center justify-end"><ChevronRight className="h-5 w-5 text-slate-300 transition group-hover:translate-x-1 group-hover:text-red-500" /></div>
      </button>;
    })}</div>
  </div>;
}

function VersionDetailPage({ role, selectedVersion: version, setPage, setModal }: PageProps) {
  if (!version) return null;
  const warnings = getVersionWarnings(version);
  const canAccept = roleCanManage(role) && version.tests.length > 0 && version.tests.every(test => test.failed === 0) && version.requirements.length > 0 && Boolean(version.environment);
  return <div className="space-y-6">
    <button onClick={() => setPage('delivery')} className="flex items-center gap-2 text-sm text-slate-500 hover:text-slate-900"><ArrowLeft className="h-4 w-4" />返回交付版本</button>
    <section className="overflow-hidden rounded-2xl border border-slate-200 bg-white shadow-sm"><div className="bg-slate-950 px-6 py-6 text-white"><div className="flex flex-wrap items-start justify-between gap-4"><div><div className="flex items-center gap-2"><span className="text-sm font-bold text-red-400">{version.versionNo}</span><StatusPill status={version.status} /></div><h1 className="mt-2 text-2xl font-black">{version.name}</h1><p className="mt-2 max-w-3xl text-sm leading-6 text-slate-300">{version.scope}</p></div><div className="flex gap-2">{roleCanEdit(role) && <SecondaryDarkButton onClick={() => setModal('create-version')}>复制为新版本</SecondaryDarkButton>}{version.status !== 'accepted' && <button disabled={!canAccept} onClick={() => setModal('accept-version')} title={canAccept ? '' : '测试、需求或部署信息不完整'} className="rounded-xl bg-emerald-500 px-4 py-2 text-sm font-semibold text-white disabled:cursor-not-allowed disabled:bg-slate-700">标记客户验收</button>}</div></div></div>
      <div className="grid divide-y divide-slate-100 md:grid-cols-4 md:divide-x md:divide-y-0"><DetailMetric label="负责人" value={version.owner} /><DetailMetric label="发布日期" value={version.releaseDate ?? '尚未发布'} /><DetailMetric label="部署环境" value={version.environment ?? '尚未配置'} /><DetailMetric label="交付完整度" value={`${Math.max(35, 100 - warnings.length * 15)}%`} /></div>
    </section>
    {warnings.length > 0 && <section className="rounded-2xl border border-amber-200 bg-amber-50 p-5"><div className="flex items-start gap-3"><AlertTriangle className="mt-0.5 h-5 w-5 text-amber-600" /><div><h2 className="font-semibold text-amber-900">当前版本暂不具备完整验收条件</h2><div className="mt-2 flex flex-wrap gap-2">{warnings.map(item => <span key={item} className="rounded-lg bg-white px-2.5 py-1.5 text-xs text-amber-800 shadow-sm">{item}</span>)}</div></div></div></section>}
    <div className="grid gap-5 xl:grid-cols-2">
      <Section title="本版关联需求" icon={ListChecks} action={<button onClick={() => setPage('trace')} className="text-xs font-medium text-red-600">查看完整追溯</button>}><div className="space-y-2">{version.requirements.map(item => <div key={item.id} className="flex items-center gap-3 rounded-xl bg-slate-50 p-3"><span className="rounded-lg bg-violet-100 px-2 py-1 text-xs font-semibold text-violet-700">{item.id}</span><span className="flex-1 text-sm font-medium">{item.title}</span><CheckCircle2 className={`h-4 w-4 ${item.status === 'delivered' ? 'text-emerald-500' : 'text-blue-500'}`} /></div>)}</div></Section>
      <Section title="交付物与环境" icon={PackageCheck}><div className="space-y-2">{version.artifacts.length > 0 ? version.artifacts.map(item => <div key={item.id} className="flex items-center gap-3 rounded-xl border border-slate-100 p-3"><ArtifactIcon type={item.type} /><div className="min-w-0 flex-1"><p className="truncate text-sm font-medium">{item.name}</p><p className="mt-0.5 truncate text-xs text-slate-400">{item.detail}</p></div><ExternalLink className="h-4 w-4 text-slate-300" /></div>) : <EmptyCompact text="还没有添加Demo、文档或部署信息" />}</div></Section>
      <Section title="测试记录" icon={TestTube2}><div className="space-y-3">{version.tests.length > 0 ? version.tests.map(test => <div key={test.id} className="rounded-xl border border-slate-100 p-4"><div className="flex items-center justify-between"><p className="text-sm font-semibold">{test.name}</p><span className={`text-xs font-semibold ${test.failed > 0 ? 'text-red-600' : 'text-emerald-600'}`}>{test.failed > 0 ? '存在失败项' : '全部通过'}</span></div><div className="mt-3 flex gap-5 text-sm"><span className="text-emerald-700">通过 {test.passed}</span><span className="text-red-600">失败 {test.failed}</span></div><p className="mt-3 text-xs leading-5 text-slate-500">{test.conclusion}</p></div>) : <EmptyCompact text="缺少测试记录，当前版本不能验收" />}</div></Section>
      <Section title="客户反馈与验收" icon={UserRoundCheck}><div className="space-y-3"><InfoBlock label="客户反馈" value={version.feedback ?? '尚未记录客户反馈'} /><InfoBlock label="验收结论" value={version.acceptance ?? '尚未完成客户验收'} highlight={Boolean(version.acceptance)} /></div></Section>
    </div>
    <Section title="已知问题与下一步" icon={AlertTriangle}>{version.knownIssues.length > 0 ? <div className="grid gap-3 md:grid-cols-2">{version.knownIssues.map((issue, index) => <div key={issue} className="flex gap-3 rounded-xl bg-red-50 p-3 text-sm text-red-800"><span className="font-bold">{index + 1}</span><span>{issue}</span></div>)}</div> : <EmptyCompact text="当前没有登记已知问题" />}</Section>
  </div>;
}

function GithubPage({ role, events, setModal, setLinkingEventId, notify }: PageProps) {
  const [tab, setTab] = useState<'all' | 'unmatched'>('unmatched');
  const shown = tab === 'unmatched' ? events.filter(item => item.status === 'unmatched') : events;
  return <div className="space-y-6">
    <PageHeading eyebrow="GitHub只读同步 · 模拟" title="代码变化自动进入项目，人只负责确认归属" description="系统只读取提交、PR、Tag和Release；无法确定归属的记录会进入待关联收件箱。" action={<button onClick={() => notify('模拟同步完成，没有访问真实GitHub')} className="flex items-center gap-2 rounded-xl border border-slate-200 bg-white px-4 py-2.5 text-sm font-medium"><RefreshCcw className="h-4 w-4" />立即同步</button>} />
    <section className="rounded-2xl border border-slate-200 bg-white p-5 shadow-sm"><div className="flex flex-wrap items-center justify-between gap-4"><div className="flex items-center gap-3"><div className="flex h-11 w-11 items-center justify-center rounded-xl bg-slate-950 text-white"><GitBranch className="h-5 w-5" /></div><div><p className="font-semibold">ARMYAMY/cargoplus-mail-agent</p><p className="mt-1 text-xs text-slate-400">默认分支 main · 只读同步 · 每10分钟</p></div></div><div className="flex items-center gap-2"><span className="flex items-center gap-1.5 rounded-full bg-emerald-50 px-3 py-1 text-xs font-medium text-emerald-700"><CircleDot className="h-3 w-3" />连接正常</span><button className="rounded-lg border border-slate-200 p-2 text-slate-500"><Settings2 className="h-4 w-4" /></button></div></div></section>
    <div className="flex items-center gap-2"><FilterButton active={tab === 'unmatched'} onClick={() => setTab('unmatched')}>待关联 {events.filter(item => item.status === 'unmatched').length}</FilterButton><FilterButton active={tab === 'all'} onClick={() => setTab('all')}>全部代码动态 {events.length}</FilterButton></div>
    <section className="overflow-hidden rounded-2xl border border-slate-200 bg-white shadow-sm"><div className="grid grid-cols-[auto_1fr_auto] gap-4 border-b border-slate-100 bg-slate-50 px-5 py-3 text-xs font-semibold text-slate-500"><span>类型</span><span>代码记录</span><span>项目归属</span></div>{shown.map(event => <div key={event.id} className="grid grid-cols-[auto_1fr_auto] items-center gap-4 border-b border-slate-100 px-5 py-4 last:border-0"><RepositoryIcon kind={event.kind} /><div className="min-w-0"><p className="truncate text-sm font-semibold text-slate-800">{event.title}</p><p className="mt-1 text-xs text-slate-400">{event.author} · {event.occurredAt}{event.sha ? ` · ${event.sha}` : ''}</p></div><div>{event.status === 'linked' ? <div className="text-right"><p className="text-xs font-semibold text-emerald-700">已关联 {event.versionId === 'v10' ? 'V1.0' : 'V0.2'}</p>{event.requirementId && <p className="mt-1 text-[11px] text-slate-400">{event.requirementId}</p>}</div> : roleCanEdit(role) ? <button onClick={() => { setLinkingEventId(event.id); setModal('link-event'); }} className="rounded-lg bg-slate-900 px-3 py-2 text-xs font-semibold text-white">确认归属</button> : <span className="text-xs text-amber-700">等待负责人处理</span>}</div></div>)}
    </section>
    <div className="rounded-xl bg-blue-50 p-4 text-sm text-blue-800"><strong>原型说明：</strong>正式功能中同步失败不会影响项目业务；同步游标只在一批数据完整保存后推进，重复同步不会产生重复记录。</div>
  </div>;
}

function TracePage({ setPage, openVersion }: PageProps) {
  const nodes = [
    { code: 'REQ-003', title: '附件内容提取', detail: '已交付', icon: ListChecks, tone: 'violet' },
    { code: 'DEC-002', title: '多格式统一解析', detail: '已确认', icon: ClipboardCheck, tone: 'orange' },
    { code: 'TASK-008', title: '完善箱明细解析', detail: '已完成', icon: CheckCircle2, tone: 'blue' },
    { code: 'PR #18', title: '多格式解析流程', detail: '已合并', icon: GitMerge, tone: 'slate' },
    { code: 'V0.2', title: '字段提取优化版', detail: '已发布', icon: PackageCheck, tone: 'red' },
    { code: '46/49', title: '字段准确率回归', detail: '3项待修复', icon: TestTube2, tone: 'amber' },
    { code: '宜运环境', title: '客户试用反馈', detail: '主流程可用', icon: UserRoundCheck, tone: 'green' },
  ];
  return <div className="space-y-6"><PageHeading eyebrow="需求到交付追溯" title="从客户提出的问题，一路看到最终交付" description="每个节点都能回到对应的正式记录，避免只有结果、不知道为什么这样做。" />
    <section className="rounded-2xl border border-slate-200 bg-white p-5 shadow-sm"><div className="flex flex-wrap items-center justify-between gap-4"><div><p className="text-xs font-semibold text-violet-700">当前追溯对象</p><h2 className="mt-1 text-lg font-bold">REQ-003 · 提取主单字段和箱明细</h2></div><select className="rounded-xl border border-slate-200 bg-white px-3 py-2 text-sm"><option>REQ-003 提取主单字段和箱明细</option><option>REQ-004 原文缺失字段保持为空</option></select></div></section>
    <section className="prototype-grid-bg rounded-2xl border border-slate-200 bg-white p-6 shadow-sm"><div className="prototype-scrollbar overflow-x-auto"><div className="flex min-w-[1300px] items-stretch gap-3">{nodes.map((node, index) => <div key={node.code} className="contents"><button onClick={() => node.code === 'V0.2' ? openVersion('v02') : setPage(node.code.startsWith('PR') ? 'github' : 'overview')} className="group w-[150px] rounded-2xl border border-slate-200 bg-white p-4 text-left shadow-sm transition hover:-translate-y-1 hover:shadow-md"><div className={`mb-4 flex h-10 w-10 items-center justify-center rounded-xl ${toneClasses(node.tone)}`}><node.icon className="h-5 w-5" /></div><p className="text-xs font-bold text-slate-400">{node.code}</p><p className="mt-1 text-sm font-semibold leading-5">{node.title}</p><p className="mt-3 text-xs text-slate-500">{node.detail}</p></button>{index < nodes.length - 1 && <div className="flex items-center"><ArrowRight className="h-5 w-5 text-slate-300" /></div>}</div>)}</div></div></section>
    <div className="grid gap-5 lg:grid-cols-3"><TraceSummary icon={FileCheck2} title="证据完整" text="需求来源、决策依据、代码和测试均有正式记录。" /><TraceSummary icon={AlertTriangle} title="仍有3项测试失败" text="V0.2没有被错误标记为客户已验收。" tone="amber" /><TraceSummary icon={BadgeCheck} title="已由V1.0完成" text="相关问题在V1.0中修复并通过52项测试。" tone="green" /></div>
  </div>;
}

function RetrospectivePage({ role, retrospectiveComplete, setRetrospectiveComplete, setPage, notify }: PageProps) {
  return <div className="space-y-6"><PageHeading eyebrow="项目验收与复盘" title="把项目经验留下来，而不只留下一个版本号" description="复盘内容由项目团队确认，系统只帮助整理，不自动把AI意见当成事实。" />
    <div className="grid gap-5 xl:grid-cols-[1fr_340px]">
      <div className="space-y-5"><Section title="目标完成情况" icon={BadgeCheck}><div className="grid gap-3 sm:grid-cols-3"><CompletionCard value="4/4" label="核心需求已交付" good /><CompletionCard value="52/52" label="验收测试通过" good /><CompletionCard value="2" label="后续优化事项" /></div><p className="mt-4 text-sm leading-7 text-slate-600">第一阶段完成了多格式附件识别、约定字段抽取、标准JSON输出和缺失字段保护。客户已确认主流程可用，下一阶段重点为邮件自动回写和复杂扫描件优化。</p></Section>
        <Section title="做得好的地方" icon={CheckCircle2}><BulletList items={['在开发前先锁定字段定义和“不填、不猜、不编造”原则。', '需求、测试用例和交付版本保持了清晰关联。', '通过低置信度提示保留人工复核边界。']} /></Section>
        <Section title="问题与经验" icon={AlertTriangle}><BulletList items={['扫描件质量差异较大，需要在项目前期确认样本覆盖范围。', 'Excel合并单元格会影响字段定位，应提前准备异常样本。', '只看整体准确率不够，还要单独验证高风险关键字段。']} tone="amber" /></Section>
        <Section title="建议沉淀的团队资产" icon={Sparkles}><div className="grid gap-3 md:grid-cols-2">{['字段抽取Prompt', '多格式解析工作流', '防编造校验模块', '异常样本测试集', 'OCR复核脚本'].map(item => <div key={item} className="flex items-center gap-3 rounded-xl border border-violet-100 bg-violet-50 p-3 text-sm font-medium text-violet-900"><Sparkles className="h-4 w-4" />{item}</div>)}</div></Section></div>
      <aside className="space-y-4"><section className="sticky top-24 rounded-2xl border border-slate-200 bg-white p-5 shadow-sm"><h2 className="font-bold">复盘完成度</h2><div className="mt-4 space-y-3">{['目标完成情况', '关键决策回顾', '风险与问题', '可复用内容', '后续建议'].map(item => <div key={item} className="flex items-center gap-2 text-sm"><CheckCircle2 className="h-4 w-4 text-emerald-500" /><span>{item}</span></div>)}</div><div className="mt-5 rounded-xl bg-slate-50 p-3"><div className="flex justify-between text-xs"><span className="text-slate-500">总体完成度</span><strong>100%</strong></div><div className="mt-2 h-2 overflow-hidden rounded-full bg-slate-200"><div className="h-full w-full bg-emerald-500" /></div></div>{retrospectiveComplete ? <button onClick={() => setPage('candidates')} className="mt-5 flex w-full items-center justify-center gap-2 rounded-xl bg-violet-600 py-3 text-sm font-semibold text-white"><Sparkles className="h-4 w-4" />查看5项资产候选</button> : <button disabled={!roleCanManage(role)} onClick={() => { setRetrospectiveComplete(true); notify('复盘已确认，资产候选已生成'); }} className="mt-5 w-full rounded-xl bg-slate-900 py-3 text-sm font-semibold text-white disabled:bg-slate-300">确认完成复盘</button>}</section></aside>
    </div>
  </div>;
}

function CandidatesPage({ role, candidates, submitCandidate }: PageProps) {
  return <div className="space-y-6"><PageHeading eyebrow="资产候选" title="从项目成果中，挑出真正值得复用的能力" description="候选不会自动进入资产库；项目负责人确认价值、管理员审核后才会正式发布。" />
    <div className="grid gap-4 sm:grid-cols-3"><Metric icon={Sparkles} label="候选总数" value={candidates.length} detail="来自宜运项目复盘" tone="violet" /><Metric icon={Clock3} label="等待负责人提交" value={candidates.filter(item => item.status === 'candidate').length} detail="需要确认适用边界" tone="amber" /><Metric icon={ClipboardCheck} label="等待管理员审核" value={candidates.filter(item => item.status === 'pending_review').length} detail="审核后成为正式资产" tone="blue" /></div>
    <div className="grid gap-4 xl:grid-cols-2">{candidates.map(candidate => <section key={candidate.id} className="rounded-2xl border border-slate-200 bg-white p-5 shadow-sm"><div className="flex items-start justify-between gap-4"><div><div className="flex items-center gap-2"><span className="rounded-lg bg-violet-100 px-2 py-1 text-[11px] font-semibold text-violet-700">{assetTypeLabels[candidate.type]}</span><span className="text-[11px] text-slate-400">来源 {candidate.sourceVersion}</span></div><h2 className="mt-3 text-lg font-bold">{candidate.name}</h2></div><CandidateStatus status={candidate.status} /></div><p className="mt-3 text-sm leading-6 text-slate-600">{candidate.problem}</p><div className="mt-4 grid gap-3 sm:grid-cols-2"><InfoBlock label="适用场景" value={candidate.appliesTo} /><InfoBlock label="不适用条件" value={candidate.notFor} /></div><div className="mt-4 flex items-center justify-between border-t border-slate-100 pt-4"><p className="text-xs text-slate-500">建议维护人：<strong className="text-slate-700">{candidate.maintainer}</strong></p>{candidate.status === 'candidate' && roleCanManage(role) && <button onClick={() => submitCandidate(candidate.id)} className="rounded-xl bg-slate-900 px-4 py-2 text-xs font-semibold text-white">确认价值并提交审核</button>}{candidate.status === 'pending_review' && <span className="text-xs font-medium text-violet-700">等待管理员审核</span>}{candidate.status === 'approved' && <span className="text-xs font-medium text-emerald-700">已进入资产库</span>}</div></section>)}</div>
  </div>;
}

function AssetsPage({ assets, openAsset }: PageProps) {
  const [query, setQuery] = useState('');
  const filtered = assets.filter(item => `${item.name}${item.description}${item.appliesTo}`.toLowerCase().includes(query.toLowerCase()));
  return <div className="space-y-6"><PageHeading eyebrow="团队资产中心" title="不用再问“谁做过类似项目”" description="查找经过验证的Prompt、工作流、代码模块、测试集和脚本，并看到它们真实使用过的项目。" />
    <div className="flex flex-wrap gap-3 rounded-2xl border border-slate-200 bg-white p-4 shadow-sm"><div className="relative min-w-[260px] flex-1"><Search className="absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-slate-400" /><input value={query} onChange={event => setQuery(event.target.value)} placeholder="搜索场景、使用说明或资产名称" className="h-11 w-full rounded-xl border border-slate-200 pl-10 pr-3 text-sm outline-none focus:border-red-300" /></div><select className="rounded-xl border border-slate-200 bg-white px-3 text-sm text-slate-600"><option>全部类型</option><option>Prompt</option><option>工作流</option><option>代码模块</option><option>测试集</option></select><select className="rounded-xl border border-slate-200 bg-white px-3 text-sm text-slate-600"><option>全部成熟度</option><option>稳定</option><option>试用</option><option>需要重新验证</option></select></div>
    <div className="grid gap-4 xl:grid-cols-3">{filtered.map(asset => <button key={asset.id} onClick={() => openAsset(asset.id)} className="group rounded-2xl border border-slate-200 bg-white p-5 text-left shadow-sm transition hover:-translate-y-0.5 hover:border-red-200 hover:shadow-md"><div className="flex items-start justify-between"><div className="flex h-11 w-11 items-center justify-center rounded-xl bg-slate-100 text-slate-700"><AssetIcon type={asset.type} /></div><span className={`rounded-full px-2.5 py-1 text-[11px] font-semibold ${assetStatusLabels[asset.status].tone}`}>{assetStatusLabels[asset.status].label}</span></div><p className="mt-4 text-xs font-semibold text-slate-400">{asset.code} · {asset.version}</p><h2 className="mt-1 text-lg font-bold group-hover:text-red-600">{asset.name}</h2><p className="mt-2 line-clamp-2 text-sm leading-6 text-slate-500">{asset.description}</p><div className="mt-4 flex items-center gap-4 border-t border-slate-100 pt-4 text-xs text-slate-500"><span>使用 {asset.usages.length} 次</span><span>成熟度 {asset.maturity}%</span><span className="ml-auto">维护人 {asset.maintainer}</span></div></button>)}</div>
  </div>;
}

function ReviewPage({ role, candidates, approveCandidate }: PageProps) {
  const pending = candidates.filter(item => item.status === 'pending_review');
  return <div className="space-y-6"><PageHeading eyebrow="管理员审核" title="只有经过审核的成果，才能成为正式团队资产" description="审核适用范围、使用说明、依赖和维护责任，避免把一次性项目代码误当成通用能力。" />
    {role !== 'admin' && <div className="rounded-2xl border border-amber-200 bg-amber-50 p-5 text-sm text-amber-800"><strong>当前角色只能查看审核状态。</strong> 切换为“管理员”可以体验通过和发布操作。</div>}
    <div className="space-y-4">{pending.length === 0 ? <EmptyState icon={BadgeCheck} title="没有待审核资产" text="所有候选都已经处理完成。" /> : pending.map(candidate => <section key={candidate.id} className="rounded-2xl border border-slate-200 bg-white p-5 shadow-sm"><div className="grid gap-5 lg:grid-cols-[1fr_240px]"><div><div className="flex flex-wrap items-center gap-2"><span className="rounded-lg bg-violet-100 px-2 py-1 text-xs font-semibold text-violet-700">{assetTypeLabels[candidate.type]}</span><span className="text-xs text-slate-400">宜运项目 · {candidate.sourceVersion}</span></div><h2 className="mt-3 text-lg font-bold">{candidate.name}</h2><p className="mt-2 text-sm leading-6 text-slate-600">{candidate.problem}</p><div className="mt-4 grid gap-3 sm:grid-cols-2"><InfoBlock label="适用场景" value={candidate.appliesTo} /><InfoBlock label="明确不适用" value={candidate.notFor} /></div></div><aside className="rounded-xl bg-slate-50 p-4"><p className="text-xs text-slate-400">审核建议</p><p className="mt-2 text-sm font-medium">以1.0.0试用版发布</p><p className="mt-1 text-xs leading-5 text-slate-500">先在2个相似项目中验证，再决定是否升级为稳定资产。</p><div className="mt-4 flex gap-2"><button disabled={role !== 'admin'} onClick={() => approveCandidate(candidate)} className="flex-1 rounded-lg bg-emerald-600 py-2 text-xs font-semibold text-white disabled:bg-slate-300">通过并发布</button><button disabled={role !== 'admin'} className="rounded-lg border border-slate-200 bg-white px-3 py-2 text-xs text-slate-600 disabled:text-slate-300">退回</button></div></aside></div></section>)}</div>
  </div>;
}

function AssetDetailPage({ selectedAsset: asset, setPage, setModal, role }: PageProps) {
  if (!asset) return null;
  return <div className="space-y-6"><button onClick={() => setPage('assets')} className="flex items-center gap-2 text-sm text-slate-500 hover:text-slate-900"><ArrowLeft className="h-4 w-4" />返回资产中心</button>
    <section className="rounded-2xl border border-slate-200 bg-white p-6 shadow-sm"><div className="flex flex-wrap items-start justify-between gap-5"><div className="max-w-3xl"><div className="flex items-center gap-2"><span className="text-xs font-semibold text-slate-400">{asset.code}</span><span className={`rounded-full px-2.5 py-1 text-[11px] font-semibold ${assetStatusLabels[asset.status].tone}`}>{assetStatusLabels[asset.status].label}</span></div><h1 className="mt-3 text-2xl font-black">{asset.name}</h1><p className="mt-3 text-sm leading-7 text-slate-600">{asset.description}</p></div>{roleCanEdit(role) && <button onClick={() => setModal('reuse-asset')} className="flex items-center gap-2 rounded-xl bg-[#ed1c24] px-5 py-3 text-sm font-semibold text-white shadow-sm"><Rocket className="h-4 w-4" />引用到新项目</button>}</div><div className="mt-6 grid gap-3 sm:grid-cols-2 lg:grid-cols-4"><DetailMetric label="当前版本" value={asset.version} /><DetailMetric label="成熟度" value={`${asset.maturity}%`} /><DetailMetric label="历史使用" value={`${asset.usages.length}个项目`} /><DetailMetric label="最近验证" value={asset.lastValidatedAt} /></div></section>
    <div className="grid gap-5 xl:grid-cols-[1.2fr_.8fr]"><div className="space-y-5"><Section title="适用边界" icon={ShieldCheck}><div className="grid gap-3 md:grid-cols-2"><InfoBlock label="适用场景" value={asset.appliesTo} highlight /><InfoBlock label="不适用条件" value={asset.notFor} /></div></Section><Section title="版本历史" icon={History}><div className="space-y-3">{asset.versions.map(version => <div key={version.version} className="flex gap-4 rounded-xl border border-slate-100 p-4"><div className="flex h-9 w-9 items-center justify-center rounded-lg bg-slate-900 text-xs font-bold text-white">{version.version.split('.')[0]}</div><div><p className="text-sm font-semibold">版本 {version.version}</p><p className="mt-1 text-xs text-slate-400">{version.publishedAt}</p><p className="mt-2 text-sm text-slate-600">{version.note}</p></div></div>)}</div></Section><Section title="使用项目与实际效果" icon={Rocket}><div className="space-y-3">{asset.usages.map((usage, index) => <div key={`${usage.project}-${index}`} className="rounded-xl bg-slate-50 p-4"><div className="flex items-center justify-between gap-3"><p className="text-sm font-semibold">{usage.project}</p><span className="text-xs text-slate-400">{usage.usedAt}</span></div><p className="mt-2 text-xs text-slate-500">使用版本 {usage.version}</p><p className="mt-2 text-sm text-emerald-700">{usage.result}</p></div>)}</div></Section></div>
      <aside className="space-y-5"><Section title="负责人和熟悉人员" icon={Users}><div className="rounded-xl bg-red-50 p-4"><p className="text-xs text-red-500">正式维护人</p><p className="mt-1 font-bold text-red-900">{asset.maintainer}</p></div><div className="mt-4 flex flex-wrap gap-2">{asset.familiarPeople.map(person => <span key={person} className="rounded-full bg-slate-100 px-3 py-1.5 text-xs text-slate-700">{person}</span>)}</div></Section><Section title="来源追溯" icon={Link2}><p className="text-sm font-semibold">Cargoplus宜运邮件处理智能体系统</p><p className="mt-1 text-xs text-slate-400">来源版本 V1.0 · 第一阶段交付版</p><button onClick={() => setPage('trace')} className="mt-4 text-xs font-semibold text-red-600">查看项目证据链 →</button></Section></aside>
    </div>
  </div>;
}

function ReusePage({ assets, selectedAsset, openAsset, setModal, role }: PageProps) {
  const recommended = assets.filter(item => item.status === 'stable' || item.status === 'trial');
  return <div className="space-y-6"><PageHeading eyebrow="新项目复用推荐" title="华南供应链单据自动化" description="根据项目目标和资料类型，优先推荐近期验证、已有成功使用记录的团队资产。" />
    <section className="rounded-2xl border border-blue-200 bg-gradient-to-r from-blue-50 to-violet-50 p-5"><div className="flex gap-4"><div className="flex h-11 w-11 shrink-0 items-center justify-center rounded-xl bg-white text-blue-600 shadow-sm"><Sparkles className="h-5 w-5" /></div><div><h2 className="font-bold text-slate-900">系统找到了 {recommended.length} 项高匹配资产</h2><p className="mt-1 text-sm leading-6 text-slate-600">项目同样需要处理PDF、Excel和图片，并要求结构化输出；优先复用宜运项目已经验证的解析与校验能力。</p></div></div></section>
    <div className="grid gap-5 xl:grid-cols-[1fr_340px]"><div className="space-y-4">{recommended.map((asset, index) => <section key={asset.id} className="rounded-2xl border border-slate-200 bg-white p-5 shadow-sm"><div className="flex flex-wrap items-start justify-between gap-4"><div className="flex gap-4"><div className="flex h-12 w-12 items-center justify-center rounded-xl bg-emerald-50 text-emerald-600"><AssetIcon type={asset.type} /></div><div><div className="flex items-center gap-2"><span className="text-[11px] font-semibold text-emerald-700">匹配度 {index === 0 ? '94%' : '87%'}</span><span className={`rounded-full px-2 py-0.5 text-[10px] ${assetStatusLabels[asset.status].tone}`}>{assetStatusLabels[asset.status].label}</span></div><h2 className="mt-1 text-lg font-bold">{asset.name}</h2><p className="mt-1 text-xs text-slate-400">{asset.version} · 最近验证 {asset.lastValidatedAt}</p></div></div>{roleCanEdit(role) && <button onClick={() => { openAsset(asset.id); setModal('reuse-asset'); }} className="rounded-xl bg-slate-900 px-4 py-2.5 text-sm font-semibold text-white">引用此资产</button>}</div><p className="mt-4 text-sm leading-6 text-slate-600">{asset.description}</p><div className="mt-4 flex flex-wrap gap-2"><span className="rounded-lg bg-slate-100 px-2.5 py-1 text-xs text-slate-600">已用于{asset.usages.length}个项目</span><span className="rounded-lg bg-slate-100 px-2.5 py-1 text-xs text-slate-600">维护人 {asset.maintainer}</span><span className="rounded-lg bg-slate-100 px-2.5 py-1 text-xs text-slate-600">成熟度 {asset.maturity}%</span></div></section>)}</div><aside><section className="sticky top-24 rounded-2xl border border-slate-200 bg-white p-5 shadow-sm"><h2 className="font-bold">引用后会记录什么</h2><div className="mt-4 space-y-4">{['采用的资产版本', '本项目使用目的', '是否进行定制修改', '实际使用效果', '遇到的问题和改进建议'].map((item, index) => <div key={item} className="flex gap-3"><span className="flex h-6 w-6 shrink-0 items-center justify-center rounded-full bg-slate-100 text-[11px] font-bold text-slate-500">{index + 1}</span><p className="text-sm text-slate-600">{item}</p></div>)}</div><p className="mt-5 rounded-xl bg-emerald-50 p-3 text-xs leading-5 text-emerald-800">这些反馈会回到资产详情，帮助团队判断它是否真正稳定、是否需要升级。</p>{selectedAsset && <button onClick={() => openAsset(selectedAsset.id)} className="mt-4 w-full text-xs font-semibold text-red-600">查看当前选中资产</button>}</section></aside></div>
  </div>;
}

function CreateVersionModal({ onClose, onCreate }: { onClose: () => void; onCreate: () => void }) {
  const [step, setStep] = useState(1);
  const steps = ['版本信息', '关联需求', '交付与测试', '完整度检查'];
  return <ModalFrame onClose={onClose} wide><div className="border-b border-slate-100 px-6 py-5"><p className="text-xs font-semibold text-red-600">创建交付版本</p><h2 className="mt-1 text-xl font-bold">V1.1 · 邮件自动回写增强版</h2><div className="mt-5 flex items-center gap-2">{steps.map((item, index) => <div key={item} className="contents"><button onClick={() => setStep(index + 1)} className={`flex items-center gap-2 rounded-lg px-2 py-1 text-xs ${step === index + 1 ? 'bg-red-50 font-semibold text-red-600' : 'text-slate-400'}`}><span className={`flex h-5 w-5 items-center justify-center rounded-full text-[10px] ${step > index + 1 ? 'bg-emerald-500 text-white' : step === index + 1 ? 'bg-red-500 text-white' : 'bg-slate-100'}`}>{step > index + 1 ? <Check className="h-3 w-3" /> : index + 1}</span>{item}</button>{index < steps.length - 1 && <div className="h-px flex-1 bg-slate-200" />}</div>)}</div></div><div className="min-h-[330px] p-6">{step === 1 && <div className="grid gap-4 sm:grid-cols-2"><FormField label="版本号" value="V1.1" /><FormField label="版本名称" value="邮件自动回写增强版" /><div className="sm:col-span-2"><FormField label="本版交付范围" value="增加人工确认后的邮件回写流程，并保留回写记录。" multiline /></div><FormField label="负责人" value="陈家韵" /><FormField label="计划发布日期" value="2026-11-05" /></div>}{step === 2 && <div><p className="text-sm font-semibold">选择本版计划解决的需求</p><div className="mt-4 space-y-2">{['REQ-005 支持确认后回写业务邮件', 'REQ-006 回写前支持人工编辑', 'REQ-007 保留邮件处理审计记录'].map((item, index) => <label key={item} className="flex items-center gap-3 rounded-xl border border-slate-200 p-4 text-sm"><input type="checkbox" defaultChecked={index === 0} className="h-4 w-4 accent-red-500" />{item}</label>)}</div></div>}{step === 3 && <div className="space-y-4"><div className="rounded-xl border border-dashed border-slate-300 p-5 text-center"><PackageCheck className="mx-auto h-8 w-8 text-slate-300" /><p className="mt-2 text-sm font-medium">稍后添加Demo、代码和部署信息</p><p className="mt-1 text-xs text-slate-400">草稿阶段允许暂时缺少这些内容</p></div><div className="rounded-xl border border-dashed border-slate-300 p-5 text-center"><TestTube2 className="mx-auto h-8 w-8 text-slate-300" /><p className="mt-2 text-sm font-medium">测试记录将在版本进入测试阶段后补充</p></div></div>}{step === 4 && <div className="space-y-3"><CheckRow good text="版本号和交付范围已填写" /><CheckRow good text="已关联1条正式需求" /><CheckRow text="尚未添加Demo或代码版本" /><CheckRow text="尚未添加测试记录" /><CheckRow text="尚未配置部署环境" /><p className="rounded-xl bg-blue-50 p-3 text-xs leading-5 text-blue-800">可以先保存为草稿；只有补齐测试和部署信息后才能发布或标记客户验收。</p></div>}</div><div className="flex justify-between border-t border-slate-100 px-6 py-4"><button onClick={onClose} className="px-3 py-2 text-sm text-slate-500">取消</button><div className="flex gap-2">{step > 1 && <button onClick={() => setStep(value => value - 1)} className="rounded-xl border border-slate-200 px-4 py-2 text-sm">上一步</button>}{step < 4 ? <button onClick={() => setStep(value => value + 1)} className="rounded-xl bg-slate-900 px-4 py-2 text-sm font-semibold text-white">下一步</button> : <button onClick={onCreate} className="rounded-xl bg-[#ed1c24] px-4 py-2 text-sm font-semibold text-white">保存草稿</button>}</div></div></ModalFrame>;
}

function LinkEventModal({ event, onClose, onConfirm }: { event?: RepositoryEvent; onClose: () => void; onConfirm: () => void }) {
  return <ModalFrame onClose={onClose}><div className="p-6"><p className="text-xs font-semibold text-blue-600">确认代码归属</p><h2 className="mt-1 text-lg font-bold">{event?.title}</h2><p className="mt-2 text-xs text-slate-400">此操作只建立关联，不会修改GitHub中的任何内容。</p><div className="mt-5 space-y-4"><SelectField label="关联交付版本" value="V1.0 第一阶段交付版" /><SelectField label="关联需求" value={event?.id === 'gh5' ? 'REQ-001 支持多格式附件' : 'REQ-003 提取主单字段和箱明细'} /><SelectField label="关系" value="本次提交实现了该需求" /></div><div className="mt-6 flex justify-end gap-2"><button onClick={onClose} className="rounded-xl border border-slate-200 px-4 py-2 text-sm">取消</button><button onClick={onConfirm} className="rounded-xl bg-slate-900 px-4 py-2 text-sm font-semibold text-white">确认关联</button></div></div></ModalFrame>;
}

function AcceptVersionModal({ version, onClose, onConfirm }: { version: DeliveryVersion; onClose: () => void; onConfirm: () => void }) {
  return <ModalFrame onClose={onClose}><div className="p-6"><div className="flex h-11 w-11 items-center justify-center rounded-xl bg-emerald-50 text-emerald-600"><BadgeCheck className="h-6 w-6" /></div><h2 className="mt-4 text-xl font-bold">确认客户已验收 {version.versionNo}？</h2><p className="mt-2 text-sm leading-6 text-slate-500">验收后版本内容将被锁定。如需修改，应创建新版本，不能覆盖历史交付。</p><div className="mt-5 rounded-xl bg-slate-50 p-4"><p className="text-xs text-slate-400">验收依据</p><p className="mt-2 text-sm">测试全部通过、部署环境正常，并已收到客户书面确认。</p></div><div className="mt-6 flex justify-end gap-2"><button onClick={onClose} className="rounded-xl border border-slate-200 px-4 py-2 text-sm">暂不验收</button><button onClick={onConfirm} className="rounded-xl bg-emerald-600 px-4 py-2 text-sm font-semibold text-white">确认客户已验收</button></div></div></ModalFrame>;
}

function ReuseAssetModal({ asset, onClose, onConfirm }: { asset: ReusableAsset; onClose: () => void; onConfirm: () => void }) {
  return <ModalFrame onClose={onClose}><div className="p-6"><p className="text-xs font-semibold text-red-600">引用团队资产</p><h2 className="mt-1 text-xl font-bold">{asset.name}</h2><p className="mt-2 text-sm text-slate-500">使用版本 {asset.version}，引用后会在资产和项目两侧建立使用记录。</p><div className="mt-5 space-y-4"><SelectField label="目标项目" value="华南供应链单据自动化" /><SelectField label="使用目的" value="复用多格式附件解析能力" /><SelectField label="使用方式" value="先原样试用，评估后再决定是否定制" /></div><div className="mt-5 rounded-xl bg-amber-50 p-3 text-xs leading-5 text-amber-800">引用资产不等于复制一份无法追踪的代码。系统会记录采用版本、使用效果和后续反馈。</div><div className="mt-6 flex justify-end gap-2"><button onClick={onClose} className="rounded-xl border border-slate-200 px-4 py-2 text-sm">取消</button><button onClick={onConfirm} className="rounded-xl bg-[#ed1c24] px-4 py-2 text-sm font-semibold text-white">确认引用</button></div></div></ModalFrame>;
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

function CandidateStatus({ status }: { status: AssetCandidate['status'] }) {
  const map = { candidate: ['等待负责人确认', 'bg-amber-50 text-amber-700'], pending_review: ['等待管理员审核', 'bg-violet-50 text-violet-700'], approved: ['已发布', 'bg-emerald-50 text-emerald-700'], rejected: ['已退回', 'bg-red-50 text-red-700'] } as const;
  return <span className={`shrink-0 rounded-full px-2.5 py-1 text-[11px] font-semibold ${map[status][1]}`}>{map[status][0]}</span>;
}

function PrimaryButton({ onClick, children }: { onClick: () => void; children: React.ReactNode }) { return <button onClick={onClick} className="flex items-center gap-2 rounded-xl bg-[#ed1c24] px-4 py-2.5 text-sm font-semibold text-white shadow-sm hover:bg-[#d9151d]">{children}</button>; }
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

function CompletionCard({ value, label, good = false }: { value: string; label: string; good?: boolean }) { return <div className={`rounded-xl p-4 ${good ? 'bg-emerald-50' : 'bg-slate-50'}`}><p className={`text-xl font-black ${good ? 'text-emerald-700' : 'text-slate-800'}`}>{value}</p><p className="mt-1 text-xs text-slate-500">{label}</p></div>; }
function BulletList({ items, tone = 'green' }: { items: string[]; tone?: 'green' | 'amber' }) { return <div className="space-y-3">{items.map(item => <div key={item} className="flex items-start gap-3 text-sm leading-6 text-slate-600"><CheckCircle2 className={`mt-1 h-4 w-4 shrink-0 ${tone === 'green' ? 'text-emerald-500' : 'text-amber-500'}`} />{item}</div>)}</div>; }
function TraceSummary({ icon: Icon, title, text, tone = 'blue' }: { icon: typeof FileCheck2; title: string; text: string; tone?: 'blue' | 'amber' | 'green' }) { const styles = { blue: 'bg-blue-50 text-blue-600', amber: 'bg-amber-50 text-amber-600', green: 'bg-emerald-50 text-emerald-600' }; return <div className="rounded-2xl border border-slate-200 bg-white p-5 shadow-sm"><div className={`flex h-10 w-10 items-center justify-center rounded-xl ${styles[tone]}`}><Icon className="h-5 w-5" /></div><h3 className="mt-4 font-bold">{title}</h3><p className="mt-2 text-sm leading-6 text-slate-500">{text}</p></div>; }

function RepositoryIcon({ kind }: { kind: RepositoryEvent['kind'] }) { const Icon = kind === 'commit' ? GitCommitHorizontal : kind === 'pr' ? GitMerge : kind === 'tag' ? Code2 : Rocket; return <div className="flex h-9 w-9 items-center justify-center rounded-lg bg-slate-100 text-slate-600"><Icon className="h-4 w-4" /></div>; }
function AssetIcon({ type }: { type: AssetCandidate['type'] }) { const Icon = type === 'prompt' ? FileText : type === 'workflow' ? GitBranch : type === 'module' ? Code2 : type === 'test_set' ? TestTube2 : Wrench; return <Icon className="h-5 w-5" />; }
function ArtifactIcon({ type }: { type: DeliveryVersion['artifacts'][number]['type'] }) { const Icon = type === 'demo' ? PlayCircle : type === 'repository' ? Code2 : type === 'deployment' ? Rocket : FileText; return <div className="flex h-9 w-9 shrink-0 items-center justify-center rounded-lg bg-blue-50 text-blue-600"><Icon className="h-4 w-4" /></div>; }

function EmptyState({ icon: Icon, title, text }: { icon: typeof BadgeCheck; title: string; text: string }) { return <div className="rounded-2xl border border-dashed border-slate-300 bg-white p-12 text-center"><Icon className="mx-auto h-10 w-10 text-emerald-400" /><h2 className="mt-4 font-bold">{title}</h2><p className="mt-2 text-sm text-slate-400">{text}</p></div>; }

function toneClasses(tone: string) { const styles: Record<string, string> = { violet: 'bg-violet-50 text-violet-600', orange: 'bg-orange-50 text-orange-600', blue: 'bg-blue-50 text-blue-600', slate: 'bg-slate-100 text-slate-600', red: 'bg-red-50 text-red-600', amber: 'bg-amber-50 text-amber-600', green: 'bg-emerald-50 text-emerald-600' }; return styles[tone] ?? styles.slate; }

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

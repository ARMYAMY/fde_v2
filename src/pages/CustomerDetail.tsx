import { useState, useMemo, useLayoutEffect, useRef, type ComponentProps } from 'react';
import { useParams, Link, useNavigate, useSearchParams, useLocation, createPath } from 'react-router';
import { newVisitPath } from '@/features/knowledge-pack/newVisitContext';
import VisitAiSummaryCard from '@/components/VisitAiSummaryCard';
import VisitMaterialBatches from '@/components/customer/VisitMaterialBatches';
import CustomerCommitmentArchive from '@/features/customer/CustomerCommitmentArchive';
import { ArchiveEntry } from '@/features/knowledge-pack/ArchiveEntry';
import VisitBriefDrawer from '@/components/VisitBriefDrawer';
import LegacyRecordsDrawer from '@/components/LegacyRecordsDrawer';
import {
  Target, AlertTriangle, MessageSquareQuote, HelpCircle,
  Zap, FileText, Pencil, Check, X,
  Shield, Sparkles, Users, Tag, Loader2, Trash2,
  BarChart3, Calendar, CheckCircle2, Circle, Plus, Flag, Milestone, FolderKanban,
} from 'lucide-react';
import { trpc, type RouterOutputs } from '@/providers/trpc';
import { PENDING_VISIT_MATERIALS } from '@contracts/visitMaterials';
import { compareVisitsByDate, validDate } from '../../domain/customer/visitOrder';
import { useConfirm } from '@/components/common/AppConfirm';
import { useAuth } from '@/hooks/useAuth';
import { useNotify } from '@/components/common/AppNotifications';
import { useApiCustomers } from '@/hooks/useApiCustomers';
import { useStages } from '@/hooks/useStages';
import { useMilestones } from '@/hooks/useMilestones';
import {
  useCustomerModules,
  usePocScenarioMutations,
  usePainPointMutations,
  useAiOpportunityMutations,
  useTalkTrackMutations,
  useFaqItemMutations,
  useRiskItemMutations,
  useCustomerUpdate,
} from '@/hooks/useCustomerModules';
import { Card, CardContent } from '@/components/ui/card';
import { Button } from '@/components/ui/button';
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs';
import SectionCard from '@/components/common/SectionCard';
import RiskBadge from '@/components/common/RiskBadge';
import PriorityBadge from '@/components/common/PriorityBadge';
import CopyButton from '@/components/common/CopyButton';
import EditableList from '@/components/common/EditableList';
import {
  PocEditForm, PainEditForm, OppEditForm,
  TalkEditForm, FaqEditForm, RiskEditForm,
} from '@/components/customer/EditForms';
import MethodologyEditForm from '@/components/customer/MethodologyEditForm';
import ProfileEditForm from '@/components/customer/ProfileEditForm';
import StakeholderCard from '@/components/customer/StakeholderCard';
import CustomerOwnerDialog from '@/components/customer/CustomerOwnerDialog';
import CustomerMasterDialog from '@/components/customer/CustomerMasterDialog';
import CustomerOverview from '@/features/customer/CustomerOverview';
import ContactPrivacySettings from '@/features/customer/ContactPrivacySettings';
import { customerOverviewModel } from '@/features/customer/customerOverviewModel';
import type {
  PainPoint, AiOpportunity, TalkTrack,
  FaqItem, RiskItem, PocScenario,
} from '@/types/customer';

const TAB_CONFIG = [
  { value: 'overview', label: '一分钟速览', icon: FileText },
  { value: 'progress', label: '本周进展', icon: BarChart3 },
  { value: 'milestones', label: '关键节点', icon: Milestone },
  { value: 'poc', label: 'POC场景', icon: Target },
  { value: 'pains', label: '痛点', icon: AlertTriangle },
  { value: 'opportunities', label: 'AI机会', icon: Zap },
  { value: 'methodology', label: '方法论', icon: Sparkles },
  { value: 'talktracks', label: '话术', icon: MessageSquareQuote },
  { value: 'faq', label: 'FAQ', icon: HelpCircle },
  { value: 'risks', label: '风险', icon: Shield },
  { value: 'profile', label: '画像与团队', icon: Users },
  { value: 'quotes', label: '报价', icon: FileText },
];

const CUSTOMER_VIEWS = [
  { value: 'overview', label: '客户概览', icon: FileText },
  { value: 'visits', label: '沟通记录', icon: Calendar },
  { value: 'projects', label: '关联项目', icon: FolderKanban },
  { value: 'talktracks', label: '沟通话术', icon: MessageSquareQuote },
] as const;
type CustomerView = typeof CUSTOMER_VIEWS[number]['value'];

const RISK_CATEGORY_LABELS: Record<string, string> = {
  general: '通用',
};

const DB_ONLY_FIELDS = ['id', 'createdAt', 'updatedAt', 'customerId', 'evidence_quote', 'evidence_conclusion', 'needs_internal_confirmation'] as const;

function stripDbFields<T>(item: Record<string, unknown>): T {
  const rest: Record<string, unknown> = { ...item };
  for (const key of DB_ONLY_FIELDS) delete rest[key];
  return rest as unknown as T;
}

const asArr = <T,>(v: unknown, fallback: T[] = []): T[] => {
  if (Array.isArray(v)) return v as T[];
  return fallback;
};

function formatVisitTime(visit: { visitAt: Date | null; createdAt: Date | null }): string {
  const visitAt = validDate(visit.visitAt);
  if (visitAt) return `拜访时间 ${visitAt.toLocaleString('zh-CN')}`;
  const createdAt = validDate(visit.createdAt);
  return createdAt ? `登记时间 ${createdAt.toLocaleString('zh-CN')}` : '时间未记录';
}

export default function CustomerDetail() {
  const location = useLocation();
  const { customerId: customerNameParam } = useParams<{ customerId: string }>();
  const routeName = customerNameParam || '';
  const [searchParams, setSearchParams] = useSearchParams();
  const requestedView = CUSTOMER_VIEWS.find(view => view.value === searchParams.get('view'))?.value;
  const meetingMode = searchParams.get('scope') === 'meeting';
  function changeView(view: CustomerView, options?: { meeting?: boolean; visit?: string }) {
    const next = new URLSearchParams(searchParams);
    next.set('view', view);
    if (options?.meeting !== undefined) {
      if (options.meeting) next.set('scope', 'meeting');
      else next.delete('scope');
    }
    if (options?.visit) {
      if (options.visit !== searchParams.get('visit')) {
        next.delete('materialBatch'); next.delete('materialVersion');
      }
      next.set('visit', options.visit);
    }
    setSearchParams(next);
  }
  const groupParam = searchParams.get('groupId');
  const requestedGroupId = groupParam && /^\d+$/.test(groupParam) ? Number(groupParam) : 0;
  const validGroupId = Number.isSafeInteger(requestedGroupId) && requestedGroupId > 0;
  const navigate = useNavigate();
  const { user, isAdmin } = useAuth();
  const { deleteCustomer, isDeleting } = useApiCustomers();
  const utils = trpc.useUtils();
  const confirmDialog = useConfirm();
  const notify = useNotify();

  const masterQuery = trpc.customerGroup.getMaster.useQuery(
    validGroupId ? { groupId: requestedGroupId } : { name: routeName },
    { enabled: validGroupId || (groupParam === null && !!routeName), retry: false }
  );
  const needsLegacyLookup = groupParam === null && !!routeName && masterQuery.isSuccess && !masterQuery.data;
  // 兼容早期客户名链接及未关联客户组的拜访。
  const primaryVisitsQuery = trpc.customer.listByName.useQuery(
    { name: routeName },
    { enabled: needsLegacyLookup, retry: false }
  );

  // 历史链接可能把 slug 当路由参数：名称查不到时用 getBySlug 取回名称再按名称查询。
  const needsSlugFallback =
    needsLegacyLookup &&
    primaryVisitsQuery.isSuccess &&
    (primaryVisitsQuery.data?.length ?? 0) === 0;
  const slugLookupQuery = trpc.customer.getBySlug.useQuery(
    { slug: routeName },
    { enabled: needsSlugFallback, retry: false }
  );
  const fallbackName = needsSlugFallback ? slugLookupQuery.data?.name || '' : '';
  const fallbackVisitsQuery = trpc.customer.listByName.useQuery(
    { name: fallbackName },
    { enabled: !!fallbackName && fallbackName !== routeName, retry: false }
  );

  const legacyVisits = primaryVisitsQuery.data?.length
    ? primaryVisitsQuery.data
    : fallbackVisitsQuery.data;
  const legacyGroupId = needsLegacyLookup ? legacyVisits?.find(visit => visit.customerGroupId)?.customerGroupId ?? 0 : 0;
  const legacyMasterQuery = trpc.customerGroup.getMaster.useQuery(
    { groupId: legacyGroupId },
    { enabled: legacyGroupId > 0, retry: false }
  );
  const master = masterQuery.data ?? legacyMasterQuery.data;
  const allVisits = master?.visits ?? (needsLegacyLookup ? legacyVisits : undefined);
  const visitsLoading =
    masterQuery.isLoading ||
    legacyMasterQuery.isLoading ||
    primaryVisitsQuery.isLoading ||
    (needsSlugFallback && slugLookupQuery.isLoading) ||
    (!!fallbackName && fallbackVisitsQuery.isLoading);
  const customerName = fallbackName || routeName;

  const sortedVisits = useMemo(() => {
    if (!allVisits) return [];
    return [...allVisits].sort(compareVisitsByDate);
  }, [allVisits]);

  const confirmedVisit = sortedVisits.find(visit => visit.source !== PENDING_VISIT_MATERIALS);
  const linkedVisit = slugLookupQuery.data?.source === PENDING_VISIT_MATERIALS
    ? slugLookupQuery.data.slug : null;
  const mainView = requestedView ?? (linkedVisit || (sortedVisits.length > 0 && !confirmedVisit) ? 'visits' : 'overview');
  const customer = sortedVisits.find(visit => visit.slug === (searchParams.get('visit') ?? linkedVisit))
    ?? confirmedVisit ?? sortedVisits[0];
  const isPendingVisit = customer?.source === PENDING_VISIT_MATERIALS;

  // 业务子项优先使用主档负责人；组职责与拜访整条删除另行判定。
  const groupId = customer?.customerGroupId ?? 0;
  const groupAccess = trpc.customerGroup.getBusinessState.useQuery(
    { groupId },
    { enabled: groupId > 0, retry: false }
  );
  const canWriteVisit = Boolean(
    user && (isAdmin || (master?.ownerUserId != null ? master.ownerUserId === user.id : customer?.userId === user.id))
  );
  const canWriteGroup = Boolean(
    user && (isAdmin || groupAccess.data?.canWrite === true)
  );
  const canEditGroupChild = master?.ownerUserId != null ? canWriteVisit : canWriteGroup;
  const canDeleteVisit = Boolean(isAdmin);

  // ── Data from selected visit ──
  const numericId = customer?.id;
  const slug = customer?.slug || '';
  const name = master?.name ?? customer?.name ?? customerName;
  const industry = master?.industry ?? (isPendingVisit ? confirmedVisit?.industry ?? customer?.industry : customer?.industry) ?? '未知行业';
  const summary = customer?.summary || '';
  const data = (customer?.data || {}) as Record<string, unknown>;
  const oneMinuteBrief = String(data.one_minute_brief || summary || '');
  const commStrategy = (data.communication_strategy || {}) as Record<string, unknown>;
  const visitPlaybook = (data.visit_playbook || {}) as Record<string, unknown>;
  const trainingPath = (data.training_path || {}) as Record<string, unknown>;
  const glossary = asArr<Record<string, unknown>>(data.glossary);
  const customerProfile = (data.customer_profile || {}) as Record<string, unknown>;

  // ── Module data (from DB + fallback) ──
  const customerUpdate = useCustomerUpdate();
  const moduleVisitId = mainView === 'overview' && !meetingMode ? confirmedVisit?.id : numericId;
  const {
    isOverviewLoading: modulesLoading,
    isOverviewError: modulesError,
    reloadOverview,
    pocScenarios, painPoints, aiOpportunities,
    talkTracks: talkTracksList, faqItems, riskItems,
    openQuestions,
  } = useCustomerModules(moduleVisitId || 0);
  const pocMut = usePocScenarioMutations(numericId);
  const painMut = usePainPointMutations(numericId);
  const oppMut = useAiOpportunityMutations(numericId);
  const talkMut = useTalkTrackMutations(numericId);
  const faqMut = useFaqItemMutations(numericId);
  const riskMut = useRiskItemMutations(numericId);

  // ── States ──
  const [activeTab, setActiveTab] = useState('overview');
  const [editingBrief, setEditingBrief] = useState(false);
  const [editingMethodology, setEditingMethodology] = useState(false);
  const [editingProfile, setEditingProfile] = useState(false);
  const [editBriefVal, setEditBriefVal] = useState('');
  const privacyEditScope = master?.contactPrivacy
    ? `${user?.id}:${master.id}:${master.contactPrivacy.version}:${master.contactPrivacy.anonymous}` : null;
  const observedPrivacyEditScope = useRef<string | null>(null);
  useLayoutEffect(() => {
    // A query reset temporarily removes the master. Keep the last known policy
    // so reloading the same version does not discard an unchanged draft.
    if (privacyEditScope === null || privacyEditScope === observedPrivacyEditScope.current) return;
    observedPrivacyEditScope.current = privacyEditScope;
    setEditingBrief(false); setEditBriefVal('');
    setEditingMethodology(false); setEditingProfile(false);
  }, [privacyEditScope]);

  // ── DB items → frontend types (filter empty) ──
  const dbPocs: PocScenario[] = pocScenarios.map(item => stripDbFields<PocScenario>(item as unknown as Record<string, unknown>)).filter(p => p.name?.trim());
  const dbPains: PainPoint[] = painPoints.map(item => {
    const { evidence_quote, evidence_conclusion, ...rest } = item as unknown as Record<string, unknown>;
    return { ...stripDbFields(rest), evidence: evidence_quote ? { quote: String(evidence_quote), conclusion: evidence_conclusion ? String(evidence_conclusion) : undefined } : undefined } as PainPoint;
  }).filter(p => p.pain?.trim());
  const dbOpps: AiOpportunity[] = aiOpportunities.map(item => stripDbFields<AiOpportunity>(item as unknown as Record<string, unknown>)).filter(o => o.scenario?.trim());
  const dbTalks: TalkTrack[] = talkTracksList.map(item => stripDbFields<TalkTrack>(item as unknown as Record<string, unknown>)).filter(t => t.script?.trim());
  const dbFaqs: FaqItem[] = faqItems.map(item => {
    const { needs_internal_confirmation, ...rest } = item as unknown as Record<string, unknown>;
    return { ...stripDbFields(rest), needs_internal_confirmation: needs_internal_confirmation === 1 } as FaqItem;
  }).filter(f => f.question?.trim());
  const dbRisks: RiskItem[] = riskItems.map(item => stripDbFields<RiskItem>(item as unknown as Record<string, unknown>)).filter(r => r.risk?.trim());

  const invalidateAll = () => {
    utils.pocScenario.listByCustomer.invalidate({ customerId: numericId! });
    utils.painPoint.listByCustomer.invalidate({ customerId: numericId! });
    utils.aiOpportunity.listByCustomer.invalidate({ customerId: numericId! });
    utils.talkTrack.listByCustomer.invalidate({ customerId: numericId! });
    utils.faqItem.listByCustomer.invalidate({ customerId: numericId! });
    utils.riskItem.listByCustomer.invalidate({ customerId: numericId! });
  };

  const pocToApi = (item: PocScenario) => ({ name: item.name, goal: item.goal, successCriteria: item.success_criteria, steps: item.steps, keyPoints: item.key_points, likelyQuestions: item.likely_questions });

  const handleAddPoc = async (item: PocScenario) => { await pocMut.create({ customerId: numericId!, ...pocToApi(item) } as unknown as Parameters<typeof pocMut.create>[0]); await invalidateAll(); };
  const handleUpdatePoc = async (index: number, item: PocScenario) => { const dbItem = pocScenarios[index]; if (!dbItem) return; await pocMut.update({ id: (dbItem as unknown as Record<string, number>).id, ...pocToApi(item) } as unknown as Parameters<typeof pocMut.update>[0]); await invalidateAll(); };
  const handleDeletePoc = async (index: number) => { const dbItem = pocScenarios[index]; if (!dbItem) return; await pocMut.delete({ id: (dbItem as unknown as Record<string, number>).id }); await invalidateAll(); };

  const handleAddPain = async (item: PainPoint) => { const { evidence, ...rest } = item; await painMut.create({ customerId: numericId!, ...rest, evidenceQuote: evidence?.quote, evidenceConclusion: evidence?.conclusion } as unknown as Parameters<typeof painMut.create>[0]); await invalidateAll(); };
  const handleUpdatePain = async (index: number, item: PainPoint) => { const dbItem = painPoints[index]; if (!dbItem) return; await painMut.update({ id: (dbItem as unknown as Record<string, number>).id, ...item } as unknown as Parameters<typeof painMut.update>[0]); await invalidateAll(); };
  const handleDeletePain = async (index: number) => { const dbItem = painPoints[index]; if (!dbItem) return; await painMut.delete({ id: (dbItem as unknown as Record<string, number>).id }); await invalidateAll(); };

  const handleAddOpp = async (item: AiOpportunity) => { await oppMut.create({ customerId: numericId!, ...item } as unknown as Parameters<typeof oppMut.create>[0]); await invalidateAll(); };
  const handleUpdateOpp = async (index: number, item: AiOpportunity) => { const dbItem = aiOpportunities[index]; if (!dbItem) return; await oppMut.update({ id: (dbItem as unknown as Record<string, number>).id, ...item } as unknown as Parameters<typeof oppMut.update>[0]); await invalidateAll(); };
  const handleDeleteOpp = async (index: number) => { const dbItem = aiOpportunities[index]; if (!dbItem) return; await oppMut.delete({ id: (dbItem as unknown as Record<string, number>).id }); await invalidateAll(); };

  const handleAddTalk = async (item: TalkTrack) => { await talkMut.create({ customerId: numericId!, ...item } as unknown as Parameters<typeof talkMut.create>[0]); await invalidateAll(); };
  const handleUpdateTalk = async (index: number, item: TalkTrack) => { const dbItem = talkTracksList[index]; if (!dbItem) return; await talkMut.update({ id: (dbItem as unknown as Record<string, number>).id, ...item } as unknown as Parameters<typeof talkMut.update>[0]); await invalidateAll(); };
  const handleDeleteTalk = async (index: number) => { const dbItem = talkTracksList[index]; if (!dbItem) return; await talkMut.delete({ id: (dbItem as unknown as Record<string, number>).id }); await invalidateAll(); };

  const handleAddFaq = async (item: FaqItem) => { const { needs_internal_confirmation, ...rest } = item; await faqMut.create({ customerId: numericId!, ...rest, needsInternalConfirmation: !!needs_internal_confirmation } as unknown as Parameters<typeof faqMut.create>[0]); await invalidateAll(); };
  const handleUpdateFaq = async (index: number, item: FaqItem) => { const dbItem = faqItems[index]; if (!dbItem) return; const { needs_internal_confirmation, ...rest } = item; await faqMut.update({ id: (dbItem as unknown as Record<string, number>).id, ...rest, needsInternalConfirmation: !!needs_internal_confirmation } as unknown as Parameters<typeof faqMut.update>[0]); await invalidateAll(); };
  const handleDeleteFaq = async (index: number) => { const dbItem = faqItems[index]; if (!dbItem) return; await faqMut.delete({ id: (dbItem as unknown as Record<string, number>).id }); await invalidateAll(); };

  const handleAddRisk = async (item: RiskItem) => { await riskMut.create({ customerId: numericId!, ...item } as unknown as Parameters<typeof riskMut.create>[0]); await invalidateAll(); };
  const handleUpdateRisk = async (index: number, item: RiskItem) => { const dbItem = riskItems[index]; if (!dbItem) return; await riskMut.update({ id: (dbItem as unknown as Record<string, number>).id, ...item } as unknown as Parameters<typeof riskMut.update>[0]); await invalidateAll(); };
  const handleDeleteRisk = async (index: number) => { const dbItem = riskItems[index]; if (!dbItem) return; await riskMut.delete({ id: (dbItem as unknown as Record<string, number>).id }); await invalidateAll(); };

  // ── Visit delete handler ──
  const handleDeleteVisit = async () => {
    if (!customer) return;
    const visitLabel = customer.visitNumber ? `第${customer.visitNumber}次拜访${customer.visitPurpose ? `(${customer.visitPurpose})` : ''}` : (customer.meetingContext || '本次');
    const confirmed = await confirmDialog({
      title: `删除「${visitLabel}」拜访记录？`,
      description: `将同时删除该拜访记录下的痛点、AI机会、话术、FAQ 等全部关联数据，此操作不可恢复。客户「${customer.name}」保留。`,
      confirmLabel: '确认删除',
      tone: 'danger',
      icon: Trash2,
    });
    if (confirmed) {
      await deleteCustomer(slug);
      await Promise.all([
        utils.customer.listByName.invalidate({ name: customerName }),
        utils.customer.list.invalidate(),
        utils.customerGroup.directory.invalidate(),
        utils.customerGroup.getMaster.invalidate(),
      ]);
      if (!master && sortedVisits.length <= 1) {
        navigate('/customers');
      }
    }
  };

  if (visitsLoading) {
    return <div className="flex items-center justify-center py-20"><Loader2 className="w-8 h-8 text-[#ed1c24] animate-spin" /></div>;
  }

  if ([masterQuery, legacyMasterQuery, primaryVisitsQuery, slugLookupQuery, fallbackVisitsQuery]
    .some(query => query.error?.data?.code === 'FORBIDDEN')) {
    return <div className="py-12 text-center">
      <p role="alert">暂无该客户主档的查看权限</p>
      <Link className="text-sm underline" to="/customers">返回客户目录</Link>
    </div>;
  }

  if (masterQuery.isError || legacyMasterQuery.isError || (needsLegacyLookup && (
    primaryVisitsQuery.isError || (needsSlugFallback && slugLookupQuery.isError) || (!!fallbackName && fallbackVisitsQuery.isError)
  ))) {
    return <p className="py-12 text-center text-sm text-red-600" role="alert">客户详情暂时无法加载，请刷新重试。</p>;
  }

  if (!customer && !master) {
    return <div className="flex items-center justify-center py-20"><p className="text-[#a1a1aa]">未找到客户</p></div>;
  }

  const pocList = dbPocs;
  const painList = dbPains;
  const oppList = dbOpps;
  const talkList = dbTalks;
  const faqList = dbFaqs;
  const riskList = dbRisks;

  const stats = [
    { label: '痛点', count: painList.length, icon: AlertTriangle, color: 'text-amber-600 bg-amber-50' },
    { label: 'AI机会', count: oppList.length, icon: Zap, color: 'text-red-600 bg-red-50' },
    { label: '话术', count: talkList.length, icon: MessageSquareQuote, color: 'text-purple-600 bg-purple-50' },
    { label: 'FAQ', count: faqList.length, icon: HelpCircle, color: 'text-green-600 bg-green-50' },
  ];

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <Link to="/customers" aria-label="客户总览" className="text-sm text-slate-500 hover:text-[#ed1c24]">← 返回客户列表</Link>
        {mainView === 'overview' && <nav aria-label="客户概览视图" className="flex gap-2">
          <Button variant={!meetingMode ? 'default' : 'outline'} size="sm" aria-pressed={!meetingMode}
            onClick={() => changeView('overview', { meeting: false })}>累积判断</Button>
          <Button variant={meetingMode ? 'default' : 'outline'} size="sm" aria-pressed={meetingMode}
            onClick={() => changeView('overview', { meeting: true })}>单次会议</Button>
        </nav>}
      </div>

      <header className="flex flex-wrap items-start justify-between gap-4 pb-2">
        <div className="min-w-0 flex-1 basis-80">
          <h1 className="flex items-start gap-3 text-3xl font-bold text-slate-800">
            <Users className="mt-1 size-7 shrink-0 text-[#ed1c24]" aria-hidden="true" />
            <span className="min-w-0 break-all">{name}</span>
          </h1>
          {master ? <CustomerMasterSummary master={master} onOpenVisits={() => changeView('visits', { visit: sortedVisits[0]?.slug })} /> :
            <p className="mt-3 text-sm text-slate-500">{industry}</p>}
        </div>
        <div className="flex flex-wrap gap-2">
          {master && confirmedVisit && <VisitBriefDrawer customerGroupId={master.id} customerName={name} canWrite={canEditGroupChild} />}
          {master && user && master.canWrite && <CustomerMasterDialog master={master} trigger={
            <Button variant="outline" size="sm"><Pencil className="size-4" />编辑客户资料</Button>
          } />}
          <Button asChild size="sm"><Link to={master?.id ? newVisitPath(master.id, createPath(location)) : '/process-recording'} state={{ knowledgePackFrom: createPath(location) }}><Plus className="size-4" />记录拜访</Link></Button>
        </div>
      </header>

      <nav aria-label="客户详情页签" className="grid grid-cols-2 gap-3 pb-2 lg:grid-cols-4">
        {CUSTOMER_VIEWS.map(view => {
          const Icon = view.icon;
          const next = new URLSearchParams(searchParams);
          next.set('view', view.value);
          return <Link key={view.value} to={`?${next}`} aria-current={mainView === view.value ? 'page' : undefined}
            className={`inline-flex min-w-0 items-center justify-center gap-2 rounded-xl border px-3 py-4 text-sm font-medium shadow-sm focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-red-600 ${mainView === view.value ? 'border-red-200 bg-red-50 text-red-700' : 'border-slate-200 bg-white text-slate-500 hover:border-slate-400 hover:text-slate-800'}`}>
            <Icon className="size-4" />{view.label}
          </Link>;
        })}
      </nav>

      {mainView === 'overview' && !meetingMode && <CustomerOverview
        model={customerOverviewModel(confirmedVisit, { pocScenarios, painPoints })}
        onOpenMeeting={confirmedVisit ? () => changeView('overview', { meeting: true, visit: confirmedVisit.slug }) : undefined}
        onOpenMaterials={confirmedVisit ? () => changeView('visits', { visit: confirmedVisit.slug }) : undefined}
        moduleStatus={modulesLoading ?
          <p role="status" className="py-8 text-sm text-slate-500">正在读取客户业务资料…</p> : modulesError ?
          <div role="alert" className="rounded-xl border border-red-200 bg-red-50 p-5 text-sm text-red-800">
            <p>客户业务资料读取失败，请重试。</p>
            <Button variant="outline" size="sm" className="mt-3" onClick={() => { void reloadOverview(); }}>
              重新读取业务资料
            </Button>
          </div> : undefined}
        archive={
        <SectionCard title="累积判断">
          {master?.canWrite && user && <ArchiveEntry kind="snapshot" key={user.id+":"+master.id}
            actorId={user.id} customerGroupId={master.id}/>}
          {master ? <CustomerCommitmentArchive groupId={master.id} />
            : <p className="text-sm text-zinc-500">此历史客户尚未关联主档，请从各次沟通查看资料。</p>}
        </SectionCard>
        }
      />}

      {mainView === 'projects' && (master ? <CustomerRelatedProjects groupId={master.id} /> :
        <SectionCard title="关联项目"><p className="text-sm text-zinc-500">该历史客户尚未关联客户主档，暂无可汇总的项目。</p></SectionCard>)}

      {mainView === 'visits' && <div className="space-y-4">
        <SectionCard title="沟通记录">
          {sortedVisits.length === 0 && <p className="text-sm text-zinc-500">暂无拜访记录</p>}
          <div className="grid gap-3 md:grid-cols-2">
            {sortedVisits.map((visit, index) => <button key={visit.slug} type="button" aria-pressed={customer?.slug === visit.slug}
              onClick={() => changeView('visits', { visit: visit.slug })}
              className={`min-w-0 rounded-lg border p-4 text-left ${customer?.slug === visit.slug ? 'border-red-600 bg-red-50/40' : 'border-zinc-200 hover:border-zinc-400'}`}>
              <span className="block break-words text-sm font-medium">{visit.visitNumber ? `第${visit.visitNumber}次拜访` : visit.meetingContext || `拜访 #${sortedVisits.length - index}`}{visit.visitPurpose ? ` · ${visit.visitPurpose}` : ''}</span>
              <span className="mt-2 block text-xs text-zinc-500">{formatVisitTime(visit)}</span>
              <span className="mt-2 block text-xs text-zinc-600">{visit.source === PENDING_VISIT_MATERIALS ? '已保存，待整理' : '已有沟通资料'}</span>
            </button>)}
          </div>
        </SectionCard>
        {customer && <>
          {!isPendingVisit && <Button variant="outline" size="sm" onClick={() => changeView('overview', { meeting: true, visit: customer.slug })}>查看本次会议分析</Button>}
          <PendingVisitMaterials key={customer.id} visitId={customer.id} customerGroupId={customer.customerGroupId} isRegisteredVisit={isPendingVisit} purpose={customer.visitPurpose} visitAt={customer.visitAt} />
        </>}
      </div>}

      {((mainView === 'overview' && meetingMode) || mainView === 'talktracks') && !customer &&
        <SectionCard title={mainView === 'talktracks' ? '沟通话术' : '单次会议'}><p className="text-sm text-zinc-500">暂无拜访记录</p></SectionCard>}

      {customer && ((mainView === 'overview' && meetingMode) || mainView === 'talktracks') && <>
      <div className="flex flex-wrap gap-2">
        <Button variant="outline" size="sm" onClick={() => changeView('visits', { visit: customer.slug })}>返回沟通记录</Button>
        <Button variant="outline" size="sm" onClick={() => changeView('visits', { visit: customer.slug })}>查看原始资料</Button>
      </div>
      {/* ── Battle Card ── */}
      <Card className="bg-[#18181b] text-white border-0">
        <CardContent className="p-6">
          <div className="flex flex-col lg:flex-row lg:items-start justify-between gap-4 mb-4">
            <div className="flex-1">
              <div className="flex items-center gap-3 mb-2 flex-wrap">
                <h2 className="break-all text-xl font-bold">{mainView === 'talktracks' ? '沟通话术' : '单次会议'}</h2>
                <span className="px-2 py-0.5 bg-white/10 text-white/80 text-xs rounded-full">{industry}</span>
                {customer?.visitNumber && (
                  <span className="px-2 py-0.5 bg-amber-500/20 text-amber-300 text-xs rounded-full">
                    第{customer.visitNumber}次拜访{customer.visitPurpose ? ` - ${customer.visitPurpose}` : ''}
                  </span>
                )}
                {customer?.createdByName && (
                  <span className="px-2 py-0.5 bg-white/10 text-white/60 text-xs rounded-full">
                    由 {customer.createdByName} 上传
                  </span>
                )}
                {customer?.customerGroupId != null && <BusinessStateBadge groupId={customer.customerGroupId} canWrite={canWriteGroup} />}
                <StageBadge customerId={numericId || 0} groupId={customer?.customerGroupId} stageId={customer?.stageId} canWrite={customer?.customerGroupId != null ? canWriteGroup : canWriteVisit} />
              </div>
              <p className="text-white/70 text-sm max-w-2xl">{oneMinuteBrief || summary || ''}</p>
            </div>
            <div className="flex flex-wrap gap-2">
              {!master && customer?.customerGroupId != null && confirmedVisit && (
                <VisitBriefDrawer customerGroupId={customer.customerGroupId} customerName={name} canWrite={canEditGroupChild} />
              )}
              {customer?.customerGroupId != null && (
                <LegacyRecordsDrawer customerGroupId={customer.customerGroupId} />
              )}
              {canDeleteVisit && sortedVisits.length > 1 && (
                <button
                  onClick={handleDeleteVisit}
                  disabled={isDeleting}
                  className="inline-flex items-center gap-2 px-4 py-2 bg-white/10 text-white/80 text-sm rounded-lg hover:bg-red-500/20 hover:text-red-300 transition-colors disabled:opacity-50"
                  title="删除本次拜访"
                >
                  <Trash2 className="w-4 h-4" />
                  删除本次
                </button>
              )}
              {canDeleteVisit && sortedVisits.length === 1 && customer.source !== 'builtin' && (
                <button
                  onClick={handleDeleteVisit}
                  disabled={isDeleting}
                  className="inline-flex items-center gap-2 px-4 py-2 bg-white/10 text-white/80 text-sm rounded-lg hover:bg-red-500/20 hover:text-red-300 transition-colors disabled:opacity-50"
                >
                  <Trash2 className="w-4 h-4" />
                  删除
                </button>
              )}
            </div>
          </div>

          {/* Meeting Context Switcher */}
          {sortedVisits.length > 0 && (
            <div className="mb-4 pb-4 border-b border-white/10">
              <p className="text-white/70 text-xs mb-2">沟通记录</p>
              <div className="flex flex-wrap gap-2">
                {sortedVisits.map((v, i) => (
                  <button
                    key={v.slug}
                    onClick={() => changeView(mainView, { visit: v.slug })}
                    aria-pressed={v.slug === customer?.slug}
                    className={`px-3 py-1.5 rounded-lg text-xs font-medium transition-colors ${
                      v.slug === customer?.slug
                        ? 'bg-[#ed1c24] text-white'
                        : 'bg-white/10 text-white/60 hover:bg-white/20 hover:text-white'
                    }`}
                  >
                    {v.visitNumber ? `第${v.visitNumber}次拜访${v.visitPurpose ? ` - ${v.visitPurpose}` : ''}` : (v.meetingContext || `拜访 #${sortedVisits.length - i}`)}
                    {v.source === PENDING_VISIT_MATERIALS ? (
                      <span className="ml-2">已保存，待整理</span>
                    ) : (
                      <span className="ml-1 opacity-60">{validDate(v.visitAt)?.toLocaleDateString('zh-CN') ?? formatVisitTime(v)}</span>
                    )}
                  </button>
                ))}
              </div>
            </div>
          )}

          {mainView === 'overview' && !isPendingVisit && <div className="grid grid-cols-2 md:grid-cols-4 gap-4">
            <div><p className="text-white/40 text-xs mb-1">AI 成熟度</p><p className="text-sm font-medium text-white/90">{(data.customer_profile as Record<string, unknown>)?.ai_maturity ? String((data.customer_profile as Record<string, unknown>).ai_maturity) : '未评估'}</p></div>
            <div><p className="text-white/40 text-xs mb-1">首推 POC</p><p className="text-sm font-medium text-white/90">{pocList[0]?.name || '无'}</p></div>
            <div><p className="text-white/40 text-xs mb-1">拜访红线</p><p className="text-sm font-medium text-red-300">{riskList.filter(r => r.level === 'high').length > 0 ? `${riskList.filter(r => r.level === 'high').length} 条` : '无'}</p></div>
            <div><p className="text-white/40 text-xs mb-1">话术数</p><p className="text-sm font-medium text-green-300">{talkList.length} 条</p></div>
          </div>}
        </CardContent>
      </Card>

      {/* ── AI 拜访总结 + 环比（v2.1）── */}
      {isPendingVisit && customer && (
        <>
          <p className="text-sm text-zinc-500">{mainView === 'talktracks' ? '本次资料待整理，暂无沟通话术。' : '本次资料已保存，尚无会议分析。'}</p>
          <PendingVisitMaterials visitId={customer.id} purpose={customer.visitPurpose} visitAt={customer.visitAt} />
        </>
      )}
      {mainView === 'overview' && !isPendingVisit && numericId != null && (
        <VisitAiSummaryCard visitId={numericId} customerGroupId={customer?.customerGroupId} />
      )}

      {!isPendingVisit && <>
      {/* ── Quick Stats ── */}
      {mainView === 'overview' && <div className="grid grid-cols-2 gap-3 md:grid-cols-4">
        {stats.map(stat => {
          const Icon = stat.icon;
          return (
            <button
              key={stat.label}
              onClick={() => setActiveTab({ '痛点': 'pains', 'AI机会': 'opportunities', '话术': 'talktracks', 'FAQ': 'faq' }[stat.label] || 'overview')}
              className="flex items-center gap-3 p-4 bg-white rounded-xl border border-[#f4f4f5] hover:border-[#ed1c24] hover:shadow-md transition-all text-left"
            >
              <div className={`w-10 h-10 rounded-lg flex items-center justify-center ${stat.color.split(' ')[1]}`}>
                <Icon className={`w-5 h-5 ${stat.color.split(' ')[0]}`} />
              </div>
              <div>
                <p className="text-xl font-bold text-[#18181b]">{stat.count}</p>
                <p className="text-xs text-[#71717a]">{stat.label}</p>
              </div>
            </button>
          );
        })}
      </div>}

      {/* ── Tabs ── */}
      <Tabs value={mainView === 'talktracks' ? 'talktracks' : activeTab} onValueChange={setActiveTab}>
        {mainView === 'overview' && <TabsList className="bg-white border border-[#f4f4f5] p-1 flex flex-wrap h-auto gap-1">
          {TAB_CONFIG.map(t => {
            const Icon = t.icon;
            return (
              <TabsTrigger key={t.value} value={t.value} className="data-[state=active]:bg-[#18181b] data-[state=active]:text-white flex items-center gap-1.5 px-3 py-2 text-xs">
                <Icon className="w-3.5 h-3.5" />
                {t.label}
              </TabsTrigger>
            );
          })}
        </TabsList>}

        {/* Overview */}
        <TabsContent value="overview" className="space-y-4">
          <SectionCard title="一分钟速览"
            action={!editingBrief && canWriteVisit ? (
              <button onClick={() => { setEditBriefVal(oneMinuteBrief); setEditingBrief(true); }} className="text-xs text-[#ed1c24] hover:underline flex items-center gap-1">
                <Pencil className="w-3 h-3" /> 编辑
              </button>
            ) : undefined}>
            {editingBrief ? (
              <div className="space-y-2">
                <textarea value={editBriefVal} onChange={e => setEditBriefVal(e.target.value)} rows={6}
                  className="w-full p-3 text-sm rounded-lg border border-[#e4e4e7] focus:outline-none focus:ring-2 focus:ring-[#ed1c24]" />
                <div className="flex gap-2">
                  <button onClick={async () => { setEditingBrief(false); const newData = { ...data, one_minute_brief: editBriefVal }; await customerUpdate.update({ slug, data: newData }); }} className="px-3 py-1.5 bg-[#ed1c24] text-white text-xs rounded-lg flex items-center gap-1"><Check className="w-3 h-3" /> 保存</button>
                  <button onClick={() => { setEditBriefVal(oneMinuteBrief); setEditingBrief(false); }} className="px-3 py-1.5 border text-[#71717a] text-xs rounded-lg flex items-center gap-1"><X className="w-3 h-3" /> 取消</button>
                </div>
              </div>
            ) : (<p className="text-sm text-[#3f3f46] leading-relaxed">{oneMinuteBrief}</p>)}
          </SectionCard>

          <div className="grid md:grid-cols-2 gap-4">
            <SectionCard title="客户画像">
              <div className="space-y-3">
                {(() => {
                  const cp = customerProfile as Record<string, unknown>;
                  const coreBusiness = asArr<string>(cp.core_business);
                  const knownProjects = asArr<string>(cp.known_projects);
                  const keyConstraints = asArr<string>(cp.key_constraints);
                  const currentTools = asArr<string>(cp.current_tools);
                  const psize = cp.size as string | undefined;
                  const plocation = cp.location as string | undefined;
                  const pregions = cp.regions as string | undefined;
                  return (
                    <>
                      {coreBusiness.length > 0 && (
                        <div>
                          <span className="text-xs text-[#71717a]">核心业务</span>
                          <div className="flex flex-wrap gap-1 mt-1">
                            {coreBusiness.map(b => (<span key={b} className="px-2 py-0.5 bg-zinc-100 text-zinc-600 text-xs rounded">{b}</span>))}
                          </div>
                        </div>
                      )}
                      {knownProjects.length > 0 && (
                        <div className="mt-2">
                          <span className="text-xs text-[#71717a]">已知项目</span>
                          <ul className="mt-1 space-y-1">{knownProjects.map(p => (<li key={p} className="text-xs text-[#3f3f46] flex items-center gap-1"><Target className="w-3 h-3 text-[#ed1c24]" /> {p}</li>))}</ul>
                        </div>
                      )}
                      {keyConstraints.length > 0 && (
                        <div className="mt-2">
                          <span className="text-xs text-[#71717a]">关键约束</span>
                          <div className="flex flex-wrap gap-1 mt-1">{keyConstraints.map(c => (<span key={c} className="px-2 py-0.5 bg-orange-50 text-orange-600 text-xs rounded">{c}</span>))}</div>
                        </div>
                      )}
                      {psize && <p className="text-xs text-[#71717a]">规模: <span className="text-[#3f3f46]">{psize}</span></p>}
                      {plocation && <p className="text-xs text-[#71717a]">地域: <span className="text-[#3f3f46]">{plocation}</span></p>}
                      {pregions && <p className="text-xs text-[#71717a]">覆盖区域: <span className="text-[#3f3f46]">{pregions}</span></p>}
                      {currentTools.length > 0 && (
                        <div className="mt-2">
                          <span className="text-xs text-[#71717a]">现有工具</span>
                          <div className="flex flex-wrap gap-1 mt-1">{currentTools.map(t => (<span key={t} className="px-2 py-0.5 bg-red-50 text-red-600 text-xs rounded">{t}</span>))}</div>
                        </div>
                      )}
                    </>
                  );
                })()}
              </div>
            </SectionCard>

            <SectionCard title="关键人地图">
              <div className="space-y-3">
                {asArr<Record<string, unknown>>(data.stakeholders).map((s, i) => (
                  <StakeholderCard key={i} stakeholder={s} />
                ))}
              </div>
            </SectionCard>
          </div>

          {(() => {
            const questions = openQuestions.map(q => { const record = q as unknown as Record<string, unknown>; return typeof record.question === "string" ? record.question : String(record.question ?? ""); }).filter(Boolean);
            if (questions.length === 0) return null;
            return (
              <SectionCard title="待确认问题">
                <ul className="space-y-2">{questions.map((text, i) => (<li key={i} className="text-sm text-[#3f3f46] flex items-start gap-2"><span className="text-[#a1a1aa] mt-0.5">{i + 1}.</span>{text}</li>))}</ul>
              </SectionCard>
            );
          })()}
        </TabsContent>

        {/* POC */}
        <TabsContent value="poc" className="space-y-4">
          <EditableList<PocScenario> items={pocList} addLabel="添加POC场景" emptyText="暂无POC场景，点击添加" onAdd={handleAddPoc} onUpdate={handleUpdatePoc} onDelete={handleDeletePoc} createEmpty={() => ({ name: '', goal: '', success_criteria: [], steps: [], key_points: [], likely_questions: [] })} EditForm={PocEditForm} readOnly={!canWriteVisit}
            renderItem={(item) => (<div><p className="text-sm font-medium text-[#18181b]">{item.name}</p><p className="text-xs text-[#71717a] mt-0.5">{item.goal}</p></div>)}
            renderExpand={(item) => (<div className="space-y-3"><div className="space-y-2">{item.success_criteria && item.success_criteria.length > 0 && (<div><label className="text-xs text-[#71717a] block mb-1">成功标准</label><ul className="space-y-1">{item.success_criteria.map((c, i) => (<li key={i} className="text-sm text-[#3f3f46] flex items-center gap-2"><span className="w-5 h-5 bg-green-100 text-green-600 rounded-full flex items-center justify-center text-[10px] flex-shrink-0">{i + 1}</span>{c}</li>))}</ul></div>)}</div></div>)} />
        </TabsContent>

        {/* Pains */}
        <TabsContent value="pains" className="space-y-4">
          <EditableList<PainPoint> items={painList} addLabel="添加痛点" emptyText="暂无痛点，点击添加" onAdd={handleAddPain} onUpdate={handleUpdatePain} onDelete={handleDeletePain} createEmpty={() => ({ pain: '', impact: '', urgency: 'medium' })} EditForm={PainEditForm} readOnly={!canWriteVisit}
            renderItem={(item) => (<div className="space-y-1"><div className="flex items-center gap-2"><span className={`px-2 py-0.5 text-[10px] rounded-full font-medium ${item.urgency === 'high' ? 'bg-red-100 text-red-600' : item.urgency === 'medium' ? 'bg-orange-100 text-orange-600' : 'bg-zinc-100 text-zinc-500'}`}>{item.urgency === 'high' ? '紧急' : item.urgency === 'medium' ? '中等' : '低'}</span><p className="text-sm font-medium text-[#18181b]">{item.pain}</p></div><p className="text-xs text-[#71717a]">{item.impact}</p></div>)}
            renderExpand={(item) => (<div className="space-y-2">{item.evidence && (<div className="p-2 bg-[#fafafa] rounded-lg border border-[#f4f4f5]"><p className="text-xs text-[#a1a1aa] italic">&ldquo;{item.evidence.quote}&rdquo;</p>{item.evidence.conclusion && <p className="text-xs text-[#71717a] mt-1">→ {item.evidence.conclusion}</p>}</div>)}</div>)} />
        </TabsContent>

        {/* Opportunities */}
        <TabsContent value="opportunities" className="space-y-4">
          <EditableList<AiOpportunity> items={oppList} addLabel="添加AI机会" emptyText="暂无AI机会，点击添加" onAdd={handleAddOpp} onUpdate={handleUpdateOpp} onDelete={handleDeleteOpp} createEmpty={() => ({ scenario: '', type: 'explicit', priority: 'P2' })} EditForm={OppEditForm} readOnly={!canWriteVisit}
            renderItem={(item) => (<div className="space-y-1"><div className="flex items-center gap-2"><PriorityBadge priority={item.priority || 'P2'} /><span className={`px-2 py-0.5 text-[10px] rounded-full ${item.type === 'explicit' ? 'bg-red-50 text-red-600' : 'bg-purple-50 text-purple-600'}`}>{item.type === 'explicit' ? '明确需求' : '潜在需求'}</span></div><p className="text-sm font-medium text-[#18181b]">{item.scenario}</p></div>)}
            renderExpand={(item) => (<div className="space-y-2">{item.value && <p className="text-xs text-[#71717a]"><span className="font-medium">价值:</span> {item.value}</p>}{item.difficulty && <p className="text-xs text-[#71717a]"><span className="font-medium">难度:</span> {item.difficulty}</p>}</div>)} />
        </TabsContent>

        {/* Methodology */}
        <TabsContent value="methodology" className="space-y-4">
          <SectionCard title="方法论"
            action={!editingMethodology && canWriteVisit ? (
              <button onClick={() => setEditingMethodology(true)} className="text-xs text-[#ed1c24] hover:underline flex items-center gap-1"><Pencil className="w-3 h-3" /> 编辑</button>
            ) : undefined}>
            {editingMethodology ? (
              <MethodologyEditForm commStrategy={commStrategy as unknown as ComponentProps<typeof MethodologyEditForm>['commStrategy']} visitPlaybook={visitPlaybook as unknown as ComponentProps<typeof MethodologyEditForm>['visitPlaybook']} trainingPath={trainingPath as unknown as ComponentProps<typeof MethodologyEditForm>['trainingPath']} glossary={glossary as unknown as ComponentProps<typeof MethodologyEditForm>['glossary']}
                onSave={async (saved) => { setEditingMethodology(false); const newData = { ...data, ...saved }; await customerUpdate.update({ slug, data: newData }); }}
                onCancel={() => setEditingMethodology(false)} />
            ) : (
              <>
                <SectionCard title="沟通策略">
                  <div className="space-y-4">
                    <div><label className="text-xs text-[#71717a] block mb-1">核心信息</label><p className="text-sm text-[#3f3f46]">{String((commStrategy as Record<string, unknown>).core_message ?? (commStrategy as Record<string, unknown>).main_line ?? '未设置')}</p></div>
                    {(() => { const kp = asArr<string>((commStrategy as Record<string, unknown>).key_points); return kp.length > 0 ? (<div><label className="text-xs text-[#71717a] block mb-1">关键要点</label><div className="flex flex-wrap gap-1">{kp.map((p, i) => (<span key={i} className="px-2 py-1 bg-red-50 text-red-600 text-xs rounded-full">{p}</span>))}</div></div>) : null; })()}
                    {(() => { const at = asArr<string>((commStrategy as Record<string, unknown>).avoid_topics); return at.length > 0 ? (<div><label className="text-xs text-red-400 block mb-1">避免话题</label><ul className="space-y-1">{at.map((a, i) => (<li key={i} className="text-xs text-red-600 flex items-center gap-1"><AlertTriangle className="w-3 h-3" /> {a}</li>))}</ul></div>) : null; })()}
                    {Boolean((commStrategy as Record<string, unknown>).recommended_approach ?? (commStrategy as Record<string, unknown>).best_message) && (<div className="p-3 bg-red-50 rounded-lg border border-red-100"><label className="text-xs text-red-600 font-medium block mb-1">最佳实践</label><p className="text-sm text-[#3f3f46]">{String((commStrategy as Record<string, unknown>).recommended_approach ?? (commStrategy as Record<string, unknown>).best_message ?? '')}</p></div>)}
                  </div>
                </SectionCard>

                {(() => { const vp = visitPlaybook; const openingScript = vp?.opening_script as string | undefined; const preMeeting = vp?.pre_meeting as Record<string, unknown> | undefined; const postMeeting = vp?.post_meeting as Record<string, unknown> | undefined; if (!openingScript && !preMeeting && !postMeeting) return null; return (
                  <SectionCard title="拜访指南概览">
                    <div className="space-y-4">
                      {openingScript && (<div><label className="text-xs text-[#71717a] block mb-1">开场话术</label><div className="p-3 bg-[#fafafa] rounded-lg border border-[#f4f4f5] flex items-start gap-2"><p className="text-sm text-[#3f3f46] italic flex-1">&ldquo;{openingScript}&rdquo;</p><CopyButton text={openingScript} /></div></div>)}
                    </div>
                  </SectionCard>
                ); })()}

                {(() => { const tp = trainingPath; const quickStart = asArr<string>(tp?.quick_start); const learningGoals = asArr<string>(tp?.learning_goals); const deepDive = asArr<string>(tp?.deep_dive); const recommendedOrder = asArr<string>(tp?.recommended_order); const practiceScenarios = asArr<string>(tp?.practice_scenarios); const hasAny = quickStart.length > 0 || learningGoals.length > 0 || deepDive.length > 0 || recommendedOrder.length > 0 || practiceScenarios.length > 0; if (!hasAny) return null; return (
                  <SectionCard title="学习路径">
                    <div className="space-y-3">
                      {(quickStart.length > 0 || learningGoals.length > 0) && (<div><label className="text-xs text-[#71717a] block mb-1">快速入门</label><div className="flex flex-wrap gap-1">{(quickStart.length > 0 ? quickStart : learningGoals).map((item, i) => (<span key={i} className="px-2 py-1 bg-green-50 text-green-600 text-xs rounded-full">{item}</span>))}</div></div>)}
                      {deepDive.length > 0 && (<div><label className="text-xs text-[#71717a] block mb-1">深入学习</label><div className="flex flex-wrap gap-1">{deepDive.map((item, i) => (<span key={i} className="px-2 py-1 bg-purple-50 text-purple-600 text-xs rounded-full">{item}</span>))}</div></div>)}
                      {recommendedOrder.length > 0 && (<div><label className="text-xs text-[#71717a] block mb-1">推荐学习顺序</label><div className="space-y-1">{recommendedOrder.map((item, i) => (<div key={i} className="flex items-center gap-2 text-xs"><span className="w-5 h-5 bg-[#ed1c24] text-white rounded-full flex items-center justify-center text-[10px]">{i + 1}</span><span className="text-[#3f3f46]">{item}</span></div>))}</div></div>)}
                      {practiceScenarios.length > 0 && (<div><label className="text-xs text-[#71717a] block mb-1">练习场景</label><div className="flex flex-wrap gap-1">{practiceScenarios.map((item, i) => (<span key={i} className="px-2 py-1 bg-orange-50 text-orange-600 text-xs rounded-full">{item}</span>))}</div></div>)}
                    </div>
                  </SectionCard>
                ); })()}

                {glossary.length > 0 && (
                  <SectionCard title="术语表">
                    <div className="space-y-2">{glossary.map((g, i) => { const entry = g as Record<string, unknown>; const term = String(entry.term || ''); const def = String(entry.definition || entry.meaning || ''); if (!term) return null; return (<div key={i} className="flex items-start gap-3 p-2 bg-[#fafafa] rounded-lg"><Tag className="w-4 h-4 text-[#ed1c24] flex-shrink-0 mt-0.5" /><div><span className="text-sm font-medium text-[#18181b]">{term}</span>{def && <p className="text-xs text-[#71717a]">{def}</p>}</div></div>); })}</div>
                  </SectionCard>
                )}
              </>
            )}
          </SectionCard>
        </TabsContent>

        {/* Talk Tracks */}
        <TabsContent value="talktracks" className="space-y-4">
          <EditableList<TalkTrack> items={talkList} addLabel="添加话术" emptyText="暂无话术，点击添加" onAdd={handleAddTalk} onUpdate={handleUpdateTalk} onDelete={handleDeleteTalk} createEmpty={() => ({ scene: '', script: '', type: 'value_guidance' })} EditForm={TalkEditForm} readOnly={!canWriteVisit}
            renderItem={(item) => (
              <div>
                <div className="flex items-center gap-2 flex-wrap">
                  {item.scene && <span className="px-2 py-0.5 bg-amber-50 text-amber-700 text-xs font-medium rounded">{item.scene}</span>}
                  {item.type && (<span className={`px-2 py-0.5 text-[10px] rounded font-medium ${item.type === 'value_guidance' ? 'bg-red-50 text-red-600' : item.type === 'tech_explanation' ? 'bg-purple-50 text-purple-600' : item.type === 'risk_clarification' ? 'bg-orange-50 text-orange-600' : item.type === 'objection_handling' ? 'bg-red-50 text-red-600' : 'bg-green-50 text-green-600'}`}>{{ value_guidance: '价值引导', tech_explanation: '技术解释', risk_clarification: '风险澄清', objection_handling: '异议处理', next_step: '推进下一步' }[item.type] || item.type}</span>)}
                </div>
                <p className="text-sm text-[#3f3f46] mt-1.5 leading-relaxed line-clamp-2">{item.script}</p>
              </div>
            )}
            renderExpand={(item) => (
              <div className="space-y-2">
                <div className="flex items-start gap-2"><CopyButton text={item.script} /></div>
                {item.intent && <p className="text-xs text-[#71717a]">意图: {item.intent}</p>}
                {item.risk && <p className="text-xs text-orange-600">&#9888; {item.risk}</p>}
              </div>
            )} />
        </TabsContent>

        {/* FAQ */}
        <TabsContent value="faq" className="space-y-4">
          <EditableList<FaqItem> items={faqList} addLabel="添加FAQ" emptyText="暂无FAQ，点击添加" onAdd={handleAddFaq} onUpdate={handleUpdateFaq} onDelete={handleDeleteFaq} createEmpty={() => ({ question: '', answer: '', risk: 'low' })} EditForm={FaqEditForm} readOnly={!canWriteVisit}
            renderItem={(item) => (<div className="space-y-1"><div className="flex items-center gap-2"><p className="text-sm font-medium text-[#18181b]">{item.question}</p>{item.risk && <RiskBadge level={item.risk} />}</div><p className="text-xs text-[#71717a] line-clamp-2">{item.answer}</p></div>)}
            renderExpand={(item) => (<div className="space-y-2"><div className="p-3 bg-[#fafafa] rounded-lg border border-[#f4f4f5] flex items-start gap-2"><p className="text-sm text-[#3f3f46] leading-relaxed flex-1">{item.answer}</p><CopyButton text={item.answer} /></div>{item.needs_internal_confirmation && <p className="text-xs text-orange-600">&#9888; 需内部确认</p>}</div>)} />
        </TabsContent>

        {/* Risks */}
        <TabsContent value="risks" className="space-y-4">
          <EditableList<RiskItem> items={riskList} addLabel="添加风险" emptyText="暂无风险项，点击添加" onAdd={handleAddRisk} onUpdate={handleUpdateRisk} onDelete={handleDeleteRisk} createEmpty={() => ({ risk: '', level: 'medium', category: 'general' })} EditForm={RiskEditForm} readOnly={!canWriteVisit}
            renderItem={(item) => (<div className="space-y-1"><div className="flex items-center gap-2"><RiskBadge level={item.level || 'medium'} />{item.category && <span className="px-2 py-0.5 bg-zinc-100 text-zinc-500 text-[10px] rounded">{RISK_CATEGORY_LABELS[item.category] ?? item.category}</span>}</div><p className="text-sm font-medium text-[#18181b]">{item.risk}</p></div>)}
            renderExpand={(item) => (<div className="space-y-2">{item.mitigation && <p className="text-xs text-[#71717a]"><span className="font-medium">缓解措施:</span> {item.mitigation}</p>}</div>)} />
        </TabsContent>

        {/* Profile */}
        <TabsContent value="profile" className="space-y-4">
          <SectionCard title="画像与团队"
            action={!editingProfile && canWriteVisit ? (
              <button onClick={() => setEditingProfile(true)} className="text-xs text-[#ed1c24] hover:underline flex items-center gap-1"><Pencil className="w-3 h-3" /> 编辑</button>
            ) : undefined}>
            {editingProfile ? (
              <ProfileEditForm profile={customerProfile as unknown as ComponentProps<typeof ProfileEditForm>['profile']} stakeholders={asArr<Record<string, unknown>>(data.stakeholders) as unknown as ComponentProps<typeof ProfileEditForm>['stakeholders']}
                onSave={async (savedProfile, savedStk) => {
                  const newData = { ...data, customer_profile: savedProfile, stakeholders: savedStk };
                  try {
                    await customerUpdate.update({ slug, data: newData });
                    setEditingProfile(false);
                    notify.success('画像与团队已保存');
                  } catch (err) {
                    notify.error('画像与团队保存失败', err instanceof Error ? err.message : '请稍后重试');
                  }
                }}
                onCancel={() => setEditingProfile(false)} />
            ) : (
              <>
                <SectionCard title="客户画像">
                  <div className="space-y-3">
                    {(() => {
                      const cp = customerProfile as Record<string, unknown>;
                      const coreBusiness = asArr<string>(cp.core_business);
                      const knownProjects = asArr<string>(cp.known_projects);
                      const keyConstraints = asArr<string>(cp.key_constraints);
                      const currentTools = asArr<string>(cp.current_tools);
                      const psize = cp.size as string | undefined;
                      const plocation = cp.location as string | undefined;
                      const pregions = cp.regions as string | undefined;
                      return (
                        <>
                          {coreBusiness.length > 0 && (<div><span className="text-xs text-[#71717a]">核心业务</span><div className="flex flex-wrap gap-1 mt-1">{coreBusiness.map(b => (<span key={b} className="px-2 py-0.5 bg-zinc-100 text-zinc-600 text-xs rounded">{b}</span>))}</div></div>)}
                          {knownProjects.length > 0 && (<div className="mt-2"><span className="text-xs text-[#71717a]">已知项目</span><ul className="mt-1 space-y-1">{knownProjects.map(p => (<li key={p} className="text-xs text-[#3f3f46] flex items-center gap-1"><Target className="w-3 h-3 text-[#ed1c24]" /> {p}</li>))}</ul></div>)}
                          {keyConstraints.length > 0 && (<div className="mt-2"><span className="text-xs text-[#71717a]">关键约束</span><div className="flex flex-wrap gap-1 mt-1">{keyConstraints.map(c => (<span key={c} className="px-2 py-0.5 bg-orange-50 text-orange-600 text-xs rounded">{c}</span>))}</div></div>)}
                          {psize && <p className="text-xs text-[#71717a]">规模: <span className="text-[#3f3f46]">{psize}</span></p>}
                          {plocation && <p className="text-xs text-[#71717a]">地域: <span className="text-[#3f3f46]">{plocation}</span></p>}
                          {pregions && <p className="text-xs text-[#71717a]">覆盖区域: <span className="text-[#3f3f46]">{pregions}</span></p>}
                          {currentTools.length > 0 && (<div className="mt-2"><span className="text-xs text-[#71717a]">现有工具</span><div className="flex flex-wrap gap-1 mt-1">{currentTools.map(t => (<span key={t} className="px-2 py-0.5 bg-red-50 text-red-600 text-xs rounded">{t}</span>))}</div></div>)}
                        </>
                      );
                    })()}
                  </div>
                </SectionCard>

                <SectionCard title="关键人地图">
                  <div className="space-y-3">
                    {asArr<Record<string, unknown>>(data.stakeholders).map((s, i) => (
                      <StakeholderCard key={i} stakeholder={s} />
                    ))}
                  </div>
                </SectionCard>
              </>
            )}
          </SectionCard>
        </TabsContent>

        {/* Quotes（报价：客户维度全部报价与状态，来自报价系统同一事实源） */}
        <TabsContent value="quotes" className="space-y-4">
          {customer?.customerGroupId != null ? (
            <CustomerQuotes customerGroupId={customer.customerGroupId} customerName={name} />
          ) : (
            <Card><CardContent className="p-8 text-center text-sm text-[#71717a]">
              该客户尚未建立客户主档（客户组），无法按客户维度汇总报价。可在报价系统中用同名客户保存一次报价以自动关联。
            </CardContent></Card>
          )}
        </TabsContent>

        {/* Weekly Progress */}
        <TabsContent value="progress" className="space-y-4">
          <CustomerWeeklyProgress customerId={numericId || 0} canWrite={canWriteVisit} />
        </TabsContent>

        {/* Milestones */}
        <TabsContent value="milestones" className="space-y-4">
          <CustomerMilestones customerId={numericId || 0} customerGroupId={customer?.customerGroupId} canWrite={customer?.customerGroupId != null ? canEditGroupChild : canWriteVisit} />
        </TabsContent>
      </Tabs>
      </>}
      </>}
    </div>
  );
}

function CustomerMasterSummary({ master, onOpenVisits }: {
  master: NonNullable<RouterOutputs['customerGroup']['getMaster']>;
  onOpenVisits: () => void;
}) {
  return (
    <div aria-label="客户主档" className="mt-3 flex min-w-0 flex-wrap items-center gap-x-5 gap-y-3 text-sm text-slate-500">
      <dl className="flex min-w-0 max-w-full flex-wrap items-center gap-x-5 gap-y-3">
        <div className="min-w-0 max-w-full"><dt className="sr-only">所属行业</dt><dd className="break-all rounded-md bg-slate-100 px-2.5 py-1.5">{master.industry ?? '行业未记录'}</dd></div>
        <div className="flex min-w-0 max-w-full gap-1"><dt className="shrink-0">重点方向阶段 ·</dt><dd className="min-w-0 break-all">{master.focusStageName || '待明确'}</dd></div>
        <div className="flex min-w-0 max-w-full gap-1"><dt className="shrink-0"><span className="sr-only">客户负责人</span><span aria-hidden="true">跟进人</span></dt><dd className="min-w-0 break-all">{master.initialFollowerName || '未指定'}</dd></div>
        <div className="flex gap-1"><dt>最近拜访</dt><dd>{master.visits.length > 0 ? <button type="button" onClick={onOpenVisits} aria-label="查看最近拜访" className="text-left hover:text-[#ed1c24]">
          {validDate(master.lastVisitAt)?.toLocaleDateString('zh-CN') ?? '—'}
        </button> : '—'}</dd></div>
        <div><dt className="sr-only">拜访数</dt><dd>{master.visits.length} 次拜访</dd></div>
      </dl>
      {master.canTransferOwner && <CustomerOwnerDialog key={master.id + ':' + master.ownerUserId} master={master} />}
      <ContactPrivacySettings key={'privacy:' + master.id + ':' + master.ownerUserId} groupId={master.id} />
      {master.visits.length === 0 && <span>暂无拜访记录</span>}
    </div>
  );
}

function CustomerRelatedProjects({ groupId }: { groupId: number }) {
  const flags = trpc.project.featureFlags.useQuery(undefined, { retry: false });
  const projects = trpc.project.list.useInfiniteQuery(
    { customerGroupId: groupId, limit: 30 },
    { enabled: flags.data?.projectSpace === true, getNextPageParam: page => page.nextCursor, retry: false },
  );
  const related = projects.data?.pages.flatMap(page => page.items) ?? [];
  return <SectionCard title="关联项目">
          <div className="space-y-3 text-sm">
            {flags.isLoading && <p role="status" className="text-zinc-500">正在读取项目入口…</p>}
            {flags.isError && <div role="alert">暂时无法读取项目入口。<Button variant="outline" size="sm" onClick={() => void flags.refetch()}>重试</Button></div>}
            {flags.isSuccess && !flags.data.projectSpace && <p className="text-zinc-500">项目空间尚未启用</p>}
            {projects.isLoading && <p role="status" className="text-zinc-500">正在加载项目…</p>}
            {projects.isError && <div role="alert" className="text-red-600">暂时无法加载关联项目。<Button variant="outline" size="sm" onClick={() => void projects.refetch()}>重试</Button></div>}
            {projects.isSuccess && related.length === 0 && <p className="text-zinc-500">暂无可查看的关联项目</p>}
            {related.length > 0 && <ul className="flex flex-wrap gap-3">
              {related.map(project => <li key={project.id}>
                <Link to={`/projects/${project.id}`} className="break-all text-primary underline-offset-2 hover:underline">{project.name}</Link>
              </li>)}
            </ul>}
            {projects.hasNextPage && <Button variant="outline" size="sm" disabled={projects.isFetchingNextPage}
              onClick={() => void projects.fetchNextPage()}>加载更多项目</Button>}
          </div>
    </SectionCard>;
}

function PendingVisitMaterials({ visitId, customerGroupId, isRegisteredVisit = false, purpose, visitAt }: {
  visitId: number;
  customerGroupId?: number | null;
  isRegisteredVisit?: boolean;
  purpose: string | null;
  visitAt: Date | null;
}) {
  const materials = trpc.customer.getVisitMaterials.useQuery({ visitId }, { retry: false });
  return (<>
    <SectionCard title="拜访资料">
      <dl className="grid gap-3 text-sm sm:grid-cols-2">
        <div><dt className="text-zinc-500">拜访时间</dt><dd>{validDate(visitAt)?.toLocaleString('zh-CN') ?? '—'}</dd></div>
        <div><dt className="text-zinc-500">拜访目的</dt><dd>{purpose || '—'}</dd></div>
        {materials.data && <>
          <div><dt className="text-zinc-500">参与人</dt><dd>{materials.data.participants || '—'}</dd></div>
          <div>
            <dt className="text-zinc-500">材料版本</dt>
            <dd>第 {materials.data.version} 版{materials.data.fileName ? ` · ${materials.data.fileName}` : ''}</dd>
          </div>
        </>}
      </dl>
      {materials.isLoading && <p role="status" className="mt-4 text-sm text-zinc-500">正在读取材料…</p>}
      {materials.error && <div role="alert" className="mt-4 text-sm text-red-700">{materials.error.message}<Button variant="outline" size="sm" className="ml-2" onClick={() => void materials.refetch()} disabled={materials.isFetching}>重新读取</Button></div>}
      {materials.isSuccess && !materials.data && <LegacyVisitTranscript key={visitId} visitId={visitId} />}
      {materials.data && (
        <details className="mt-4">
          <summary className="cursor-pointer text-sm font-medium">查看原文</summary>
          <p className="mt-3 whitespace-pre-wrap break-words rounded-lg bg-zinc-50 p-4 text-sm">{materials.data.content}</p>
        </details>
      )}
    </SectionCard>
    {materials.isSuccess && customerGroupId != null && <VisitMaterialBatches customerGroupId={customerGroupId} visitId={visitId} isRegisteredVisit={isRegisteredVisit} />}
  </>);
}

function LegacyVisitTranscript({ visitId }: { visitId: number }) {
  const transcript = trpc.visitAnalysis.transcript.useQuery({ customerId: visitId }, { retry: false });
  return <>
    {transcript.isLoading && <p role="status" className="mt-4 text-sm text-zinc-500">正在读取原稿…</p>}
    {transcript.error && <div role="alert" className="mt-4 text-sm text-red-700">
      {transcript.error.message}
      <Button variant="outline" size="sm" className="ml-2" onClick={() => void transcript.refetch()} disabled={transcript.isFetching}>重新读取</Button>
    </div>}
    {transcript.isSuccess && !transcript.data.found && <p className="mt-4 text-sm text-zinc-500">未找到本次拜访的原文。</p>}
    {transcript.data?.found && <>
      <p className="mt-4 text-xs text-zinc-500">历史原稿（未登记材料版本）</p>
      <details className="mt-3">
        <summary className="cursor-pointer text-sm font-medium">查看原文</summary>
        <p className="mt-3 whitespace-pre-wrap break-words rounded-lg bg-zinc-50 p-4 text-sm">{transcript.data.content}</p>
      </details>
    </>}
  </>;
}

// ── Stage Badge Component ───────────────────────────

function BusinessStateBadge({ groupId, canWrite }: { groupId: number; canWrite: boolean }) {
  const utils = trpc.useUtils();
  const stateQuery = trpc.customerGroup.getBusinessState.useQuery({ groupId });
  const mutation = trpc.customerGroup.setBusinessState.useMutation({
    onSuccess: async () => {
      await stateQuery.refetch();
      await utils.customer.listByName.invalidate();
      await utils.aggregate.listActiveProjectProgress.invalidate();
      await utils.stage.funnelStats.invalidate();
    },
  });
  const value = stateQuery.data?.primaryBusinessState ?? 'opportunity';
  if (!canWrite) {
    return (
      <span className="rounded-full border border-white/20 bg-white/10 px-2 py-0.5 text-xs text-white/80">
        {value === 'project' ? '项目' : '商机'}
      </span>
    );
  }
  return (
    <select
      value={value}
      disabled={mutation.isPending || stateQuery.isLoading}
      onChange={(event) => mutation.mutate({
        groupId,
        primaryBusinessState: event.target.value as 'opportunity' | 'project',
      })}
      className="rounded-full border border-white/20 bg-white/10 px-2 py-0.5 text-xs text-white focus:outline-none"
      title="当前主要业务状态标签；切换后阶段会重置到该类型的第一阶段"
    >
      <option value="opportunity" className="text-[#18181b]">商机</option>
      <option value="project" className="text-[#18181b]">项目</option>
    </select>
  );
}

function StageBadge({ customerId, groupId, stageId, canWrite }: { customerId: number; groupId?: number | null; stageId?: number | null; canWrite: boolean }) {
  const { list } = useStages();
  const utils = trpc.useUtils();
  const stateQuery = trpc.customerGroup.getBusinessState.useQuery(
    { groupId: groupId ?? 0 },
    { enabled: !!groupId },
  );
  const updateStage = trpc.customer.updateStage.useMutation({
    onSuccess: () => {
      utils.customer.listByName.invalidate();
      utils.customer.list.invalidate();
      utils.stage.funnelStats.invalidate();
    },
  });
  const updateGroupStage = trpc.customerGroup.setStage.useMutation({
    onSuccess: () => {
      utils.customer.listByName.invalidate();
      utils.customer.list.invalidate();
      utils.stage.funnelStats.invalidate();
      utils.aggregate.listActiveProjectProgress.invalidate();
      if (groupId) stateQuery.refetch();
    },
  });
  const [editing, setEditing] = useState(false);

  if (!customerId) return null;

  const effectiveStageId = stateQuery.data?.currentStageId ?? stageId;
  const currentStage = list.data?.find(s => s.id === effectiveStageId);
  const businessState = stateQuery.data?.primaryBusinessState;
  const stages = (list.data || []).filter((stage) => !businessState || stage.stageType === businessState);

  if (editing) {
    return (
      <div className="flex items-center gap-2">
        <select
          value={effectiveStageId || ''}
          onChange={(e) => {
            const val = e.target.value;
            if (val === '') return; // Don't save empty
            const newStageId = parseInt(val);
            if (groupId) updateGroupStage.mutate({ groupId, stageId: newStageId });
            else updateStage.mutate({ customerId, stageId: newStageId });
            setEditing(false);
          }}
          className="px-2 py-1 bg-white/10 text-white text-xs rounded border border-white/20 focus:outline-none focus:ring-2 focus:ring-[#ed1c24]"
        >
          <option value="" className="text-[#18181b]">未设置</option>
          {stages.map(s => (
            <option key={s.id} value={s.id} className="text-[#18181b]">{s.name}</option>
          ))}
        </select>
        <button onClick={() => setEditing(false)} className="text-white/60 hover:text-white text-xs">
          <X className="w-3 h-3" />
        </button>
      </div>
    );
  }

  const style = {
    backgroundColor: currentStage ? currentStage.color + '40' : '#a1a1aa40',
    color: currentStage ? currentStage.color : '#a1a1aa',
    border: `1px solid ${currentStage ? currentStage.color + '60' : '#a1a1aa60'}`,
  };
  if (!canWrite) {
    return (
      <span className="flex items-center gap-1 px-2 py-0.5 text-xs rounded-full" style={style}>
        {currentStage ? currentStage.name : '未设置'}
      </span>
    );
  }
  return (
    <button
      onClick={() => setEditing(true)}
      className="flex items-center gap-1 px-2 py-0.5 text-xs rounded-full transition-colors"
      style={style}
      title="点击编辑阶段"
    >
      {currentStage ? currentStage.name : '未设置'}
      <Pencil className="w-2.5 h-2.5" />
    </button>
  );
}

// ── Customer Weekly Progress Component ──────────────

function CustomerWeeklyProgress({ customerId, canWrite }: { customerId: number; canWrite: boolean }) {
  const [weekStart, setWeekStart] = useState(() => {
    const d = new Date();
    const day = d.getDay();
    const diff = d.getDate() - day + (day === 0 ? -6 : 1);
    d.setDate(diff);
    d.setHours(0, 0, 0, 0);
    return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
  });

  const progressQuery = trpc.weeklyProgress.getByWeek.useQuery(
    { customerId, weekStart },
    { enabled: !!customerId }
  );

  const wpUtils = trpc.useUtils();
  const upsert = trpc.weeklyProgress.upsert.useMutation({
    onSuccess: () => {
      progressQuery.refetch();
      wpUtils.weeklyProgress.listByWeek.invalidate();
    },
  });

  const [editDynamic, setEditDynamic] = useState('');
  const [editAction, setEditAction] = useState('');
  const [editPlan, setEditPlan] = useState('');
  const [editBlockers, setEditBlockers] = useState('');
  const [editResolution, setEditResolution] = useState('');
  const [isEditing, setIsEditing] = useState(false);

  const progress = progressQuery.data;

  const handleEdit = () => {
    setEditDynamic(progress?.customerDynamic || '');
    setEditAction(progress?.ourAction || '');
    setEditPlan(progress?.nextPlan || '');
    setEditBlockers(progress?.blockers || '');
    setEditResolution(progress?.resolution || '');
    setIsEditing(true);
  };

  const handleSave = () => {
    upsert.mutate({
      customerId,
      weekStart,
      customerDynamic: editDynamic || undefined,
      ourAction: editAction || undefined,
      nextPlan: editPlan || undefined,
      blockers: editBlockers || undefined,
      resolution: editResolution || undefined,
    }, {
      onSuccess: () => setIsEditing(false),
    });
  };

  const weekLabel = (() => {
    const start = new Date(weekStart);
    const end = new Date(start);
    end.setDate(end.getDate() + 6);
    return `${start.getMonth() + 1}/${start.getDate()} - ${end.getMonth() + 1}/${end.getDate()}`;
  })();

  return (
    <div className="space-y-4">
      {/* Week selector */}
      <div className="flex items-center justify-between bg-white p-4 rounded-xl border border-[#e4e4e7]">
        <div className="flex items-center gap-2">
          <button
            onClick={() => {
              const [y, m, d] = weekStart.split('-').map(Number);
              const date = new Date(y, m - 1, d);
              date.setDate(date.getDate() - 7);
              setWeekStart(`${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}-${String(date.getDate()).padStart(2, '0')}`);
            }}
            className="p-1 text-[#71717a] hover:text-[#18181b] hover:bg-[#fafafa] rounded"
          >
            ←
          </button>
          <span className="text-sm font-medium text-[#18181b]">{weekLabel}</span>
          <button
            onClick={() => {
              const [y, m, d] = weekStart.split('-').map(Number);
              const date = new Date(y, m - 1, d);
              date.setDate(date.getDate() + 7);
              setWeekStart(`${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}-${String(date.getDate()).padStart(2, '0')}`);
            }}
            className="p-1 text-[#71717a] hover:text-[#18181b] hover:bg-[#fafafa] rounded"
          >
            →
          </button>
        </div>
        {!isEditing ? (
          canWrite ? (
            <button
              onClick={handleEdit}
              className="flex items-center gap-1 px-3 py-1.5 text-xs text-[#ed1c24] hover:bg-[#ed1c24]/10 rounded-lg transition-colors"
            >
              <Pencil className="w-3 h-3" />
              {progress ? '编辑' : '填写'}
            </button>
          ) : null
        ) : (
          <div className="flex items-center gap-2">
            <button
              onClick={() => setIsEditing(false)}
              className="px-3 py-1.5 text-xs text-[#71717a] hover:bg-[#fafafa] rounded-lg"
            >
              取消
            </button>
            <button
              onClick={handleSave}
              disabled={upsert.isPending}
              className="px-3 py-1.5 bg-[#ed1c24] text-white text-xs rounded-lg hover:bg-[#d00018] disabled:opacity-50"
            >
              {upsert.isPending ? '保存中...' : '保存'}
            </button>
          </div>
        )}
      </div>

      {isEditing ? (
        <div className="space-y-4 bg-white p-5 rounded-xl border border-[#e4e4e7]">
          <div>
            <label className="block text-sm font-medium text-[#3f3f46] mb-2">客户动态</label>
            <textarea
              value={editDynamic}
              onChange={e => setEditDynamic(e.target.value)}
              placeholder="客户侧发生了什么变化..."
              rows={4}
              className="w-full px-3 py-2 border border-[#e4e4e7] rounded-lg text-sm focus:outline-none focus:ring-2 focus:ring-[#ed1c24]/20 resize-none"
            />
          </div>
          <div>
            <label className="block text-sm font-medium text-[#3f3f46] mb-2">我方行动</label>
            <textarea
              value={editAction}
              onChange={e => setEditAction(e.target.value)}
              placeholder="我们本周做了什么..."
              rows={4}
              className="w-full px-3 py-2 border border-[#e4e4e7] rounded-lg text-sm focus:outline-none focus:ring-2 focus:ring-[#ed1c24]/20 resize-none"
            />
          </div>
          <div>
            <label className="block text-sm font-medium text-[#3f3f46] mb-2">下周计划</label>
            <textarea
              value={editPlan}
              onChange={e => setEditPlan(e.target.value)}
              placeholder="下周准备做什么..."
              rows={3}
              className="w-full px-3 py-2 border border-[#e4e4e7] rounded-lg text-sm focus:outline-none focus:ring-2 focus:ring-[#ed1c24]/20 resize-none"
            />
          </div>
          <div>
            <label className="block text-sm font-medium text-[#3f3f46] mb-2">卡点</label>
            <textarea
              value={editBlockers}
              onChange={e => setEditBlockers(e.target.value)}
              placeholder="本周遇到的阻碍/卡点..."
              rows={3}
              className="w-full px-3 py-2 border border-[#e4e4e7] rounded-lg text-sm focus:outline-none focus:ring-2 focus:ring-[#ed1c24]/20 resize-none"
            />
          </div>
          <div>
            <label className="block text-sm font-medium text-[#3f3f46] mb-2">解决方案</label>
            <textarea
              value={editResolution}
              onChange={e => setEditResolution(e.target.value)}
              placeholder="针对卡点的解决措施/进展..."
              rows={3}
              className="w-full px-3 py-2 border border-[#e4e4e7] rounded-lg text-sm focus:outline-none focus:ring-2 focus:ring-[#ed1c24]/20 resize-none"
            />
          </div>
        </div>
      ) : progress?.customerDynamic || progress?.ourAction || progress?.nextPlan || progress?.blockers || progress?.resolution ? (
        <div className="space-y-4">
          {progress.customerDynamic && (
            <SectionCard title="客户动态">
              <p className="text-sm text-[#3f3f46] leading-relaxed">{progress.customerDynamic}</p>
            </SectionCard>
          )}
          {progress.ourAction && (
            <SectionCard title="我方行动">
              <p className="text-sm text-[#3f3f46] leading-relaxed">{progress.ourAction}</p>
            </SectionCard>
          )}
          {progress.nextPlan && (
            <SectionCard title="下周计划">
              <p className="text-sm text-[#3f3f46] leading-relaxed">{progress.nextPlan}</p>
            </SectionCard>
          )}
          {progress.blockers && (
            <SectionCard title="卡点">
              <p className="text-sm text-[#3f3f46] leading-relaxed">{progress.blockers}</p>
            </SectionCard>
          )}
          {progress.resolution && (
            <SectionCard title="解决方案">
              <p className="text-sm text-[#3f3f46] leading-relaxed">{progress.resolution}</p>
            </SectionCard>
          )}
        </div>
      ) : (
        <div className="bg-white rounded-xl p-8 border border-[#e4e4e7] text-center">
          <p className="text-sm text-[#a1a1aa]">本周暂无进展记录</p>
          {canWrite && (
            <button
              onClick={handleEdit}
              className="mt-3 px-4 py-2 bg-[#ed1c24] text-white text-sm rounded-lg hover:bg-[#d00018] transition-colors"
            >
              填写本周进展
            </button>
          )}
        </div>
      )}
    </div>
  );
}

// ── Customer Milestones Component ───────────────────

export function CustomerMilestones({ customerId, customerGroupId, canWrite }: { customerId: number; customerGroupId?: number | null; canWrite: boolean }) {
  const { listByCustomer, create, toggleStatus, deleteMilestone, importTemplate } = useMilestones(customerId, customerGroupId);
  const [isAdding, setIsAdding] = useState(false);
  const [editTitle, setEditTitle] = useState('');
  const [editDate, setEditDate] = useState('');
  const [editType, setEditType] = useState<'milestone' | 'visit' | 'deadline'>('milestone');
  const [editNote, setEditNote] = useState('');

  const handleAdd = () => {
    if (!editTitle.trim() || !editDate) return;
    create.mutate({
      customerId,
      customerGroupId: customerGroupId ?? undefined,
      title: editTitle.trim(),
      date: editDate,
      type: editType,
      note: editNote || undefined,
    }, {
      onSuccess: () => {
        setIsAdding(false);
        setEditTitle('');
        setEditDate('');
        setEditType('milestone');
        setEditNote('');
      },
    });
  };

  const milestones = listByCustomer.data || [];
  const upcoming = milestones.filter(m => m.status !== 'done');
  const done = milestones.filter(m => m.status === 'done');

  const typeIcon = (type: string) => {
    switch (type) {
      case 'visit': return <Calendar className="w-4 h-4 text-[#ed1c24]" />;
      case 'deadline': return <Flag className="w-4 h-4 text-[#f97316]" />;
      default: return <Milestone className="w-4 h-4 text-[#22c55e]" />;
    }
  };

  const typeLabel = (type: string) => {
    switch (type) {
      case 'visit': return '拜访';
      case 'deadline': return '截止';
      default: return '里程碑';
    }
  };

  return (
    <div className="space-y-4">
      {/* Add button */}
      {canWrite && <div className="flex justify-end gap-2">
        <button
          onClick={() => {
            const today = new Date();
            const startDate = `${today.getFullYear()}-${String(today.getMonth() + 1).padStart(2, '0')}-${String(today.getDate()).padStart(2, '0')}`;
            importTemplate.mutate({ customerId, customerGroupId: customerGroupId ?? undefined, template: 'poc_standard', startDate });
          }}
          disabled={importTemplate.isPending}
          className="flex items-center gap-2 px-4 py-2 bg-white border border-[#e4e4e7] text-[#3f3f46] text-sm rounded-lg hover:bg-[#f8fafc] disabled:opacity-50"
        >
          <Flag className="w-4 h-4" />
          导入 POC 标准流程
        </button>
        <button
          onClick={() => {
            setIsAdding(!isAdding);
            const d = new Date();
            setEditDate(`${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`);
          }}
          className="flex items-center gap-2 px-4 py-2 bg-[#ed1c24] text-white text-sm rounded-lg hover:bg-[#d00018] transition-colors"
        >
          <Plus className="w-4 h-4" />
          新增节点
        </button>
      </div>}

      {/* Add form */}
      {isAdding && (
        <div className="bg-white p-5 rounded-xl border border-[#e4e4e7] space-y-3">
          <div className="grid grid-cols-2 gap-3">
            <div>
              <label className="block text-xs text-[#71717a] mb-1">标题</label>
              <input
                value={editTitle}
                onChange={e => setEditTitle(e.target.value)}
                placeholder="如：POC启动"
                className="w-full px-3 py-2 border border-[#e4e4e7] rounded-lg text-sm focus:outline-none focus:ring-2 focus:ring-[#ed1c24]/20"
              />
            </div>
            <div>
              <label className="block text-xs text-[#71717a] mb-1">日期</label>
              <input
                type="date"
                value={editDate}
                onChange={e => setEditDate(e.target.value)}
                className="w-full px-3 py-2 border border-[#e4e4e7] rounded-lg text-sm focus:outline-none focus:ring-2 focus:ring-[#ed1c24]/20"
              />
            </div>
          </div>
          <div className="grid grid-cols-2 gap-3">
            <div>
              <label className="block text-xs text-[#71717a] mb-1">类型</label>
              <select
                value={editType}
                onChange={e => setEditType(e.target.value as 'milestone' | 'visit' | 'deadline')}
                className="w-full px-3 py-2 border border-[#e4e4e7] rounded-lg text-sm focus:outline-none focus:ring-2 focus:ring-[#ed1c24]/20"
              >
                <option value="milestone">里程碑</option>
                <option value="visit">拜访</option>
                <option value="deadline">截止</option>
              </select>
            </div>
            <div>
              <label className="block text-xs text-[#71717a] mb-1">备注</label>
              <input
                value={editNote}
                onChange={e => setEditNote(e.target.value)}
                placeholder="可选"
                className="w-full px-3 py-2 border border-[#e4e4e7] rounded-lg text-sm focus:outline-none focus:ring-2 focus:ring-[#ed1c24]/20"
              />
            </div>
          </div>
          <div className="flex justify-end gap-2">
            <button
              onClick={() => setIsAdding(false)}
              className="px-3 py-1.5 text-xs text-[#71717a] hover:bg-[#fafafa] rounded-lg"
            >
              取消
            </button>
            <button
              onClick={handleAdd}
              disabled={!editTitle.trim() || !editDate || create.isPending}
              className="px-3 py-1.5 bg-[#ed1c24] text-white text-xs rounded-lg hover:bg-[#d00018] disabled:opacity-50"
            >
              {create.isPending ? '添加中...' : '添加'}
            </button>
          </div>
        </div>
      )}

      {/* Upcoming milestones */}
      {upcoming.length > 0 && (
        <div>
          <h3 className="text-sm font-semibold text-[#18181b] mb-3">待完成 ({upcoming.length})</h3>
          <div className="space-y-2">
            {upcoming.map(m => (
              <div key={m.id} className={`bg-white p-4 rounded-xl border flex items-center gap-4 ${m.status === 'overdue' ? 'border-red-300 bg-red-50/40' : 'border-[#e4e4e7]'}`}>
                {m.canWrite ? (
                  <button
                    onClick={() => toggleStatus.mutate({ id: m.id! })}
                    className="flex-shrink-0 text-[#d4d4d8] hover:text-[#22c55e] transition-colors"
                    title="标记为完成"
                  >
                    <Circle className="w-5 h-5" />
                  </button>
                ) : (
                  <Circle className="w-5 h-5 flex-shrink-0 text-[#d4d4d8]" />
                )}
                <div className="flex-1">
                  <div className="flex items-center gap-2">
                    {typeIcon(m.type)}
                    <span className="text-sm font-medium text-[#18181b]">{m.title}</span>
                    <span className="px-1.5 py-0.5 bg-[#fafafa] text-[#71717a] text-[10px] rounded">{typeLabel(m.type)}</span>
                    {m.status === 'overdue' && <span className="px-1.5 py-0.5 bg-red-100 text-red-700 text-[10px] rounded">已逾期</span>}
                    {m.status === 'in_progress' && <span className="px-1.5 py-0.5 bg-red-100 text-red-700 text-[10px] rounded">进行中</span>}
                  </div>
                  <div className="flex items-center gap-3 mt-1">
                    <span className="text-xs text-[#71717a]">{m.date}</span>
                    {m.note && <span className="text-xs text-[#a1a1aa]">{m.note}</span>}
                  </div>
                </div>
                {m.canWrite && (
                  <button
                    onClick={() => m.id && deleteMilestone.mutate({ id: m.id })}
                    className="text-[#d4d4d8] hover:text-red-500 transition-colors"
                    title="删除节点"
                  >
                    <X className="w-4 h-4" />
                  </button>
                )}
              </div>
            ))}
          </div>
        </div>
      )}

      {/* Completed milestones */}
      {done.length > 0 && (
        <div>
          <h3 className="text-sm font-semibold text-[#a1a1aa] mb-3">已完成 ({done.length})</h3>
          <div className="space-y-2">
            {done.map(m => (
              <div key={m.id} className="bg-white p-4 rounded-xl border border-[#f4f4f5] flex items-center gap-4 opacity-60">
                {m.canWrite ? (
                  <button
                    onClick={() => toggleStatus.mutate({ id: m.id! })}
                    className="flex-shrink-0 text-[#22c55e]"
                    title="标记为未完成"
                  >
                    <CheckCircle2 className="w-5 h-5" />
                  </button>
                ) : (
                  <CheckCircle2 className="w-5 h-5 flex-shrink-0 text-[#22c55e]" />
                )}
                <div className="flex-1">
                  <div className="flex items-center gap-2">
                    {typeIcon(m.type)}
                    <span className="text-sm font-medium text-[#18181b] line-through">{m.title}</span>
                    <span className="px-1.5 py-0.5 bg-[#fafafa] text-[#a1a1aa] text-[10px] rounded">{typeLabel(m.type)}</span>
                  </div>
                  <span className="text-xs text-[#a1a1aa]">{m.date}</span>
                </div>
                {m.canWrite && (
                  <button
                    onClick={() => m.id && deleteMilestone.mutate({ id: m.id })}
                    className="text-[#d4d4d8] hover:text-red-500 transition-colors"
                    title="删除节点"
                  >
                    <X className="w-4 h-4" />
                  </button>
                )}
              </div>
            ))}
          </div>
        </div>
      )}

      {milestones.length === 0 && (
        <div className="bg-white rounded-xl p-8 border border-[#e4e4e7] text-center">
          <p className="text-sm text-[#a1a1aa]">暂无关键节点</p>
          {canWrite && <p className="text-xs text-[#d4d4d8] mt-1">点击上方按钮添加第一个节点</p>}
        </div>
      )}
    </div>
  );
}

// ── Customer Quotes（客户维度报价列表，2026-11-16 主数据关联打通新增）──

function CustomerQuotes({ customerGroupId, customerName }: { customerGroupId: number; customerName: string }) {
  const navigate = useNavigate();
  const query = trpc.quote.listByCustomer.useQuery(
    { customerGroupId },
    { enabled: Number.isInteger(customerGroupId) && customerGroupId > 0, retry: false }
  );
  const items = query.data?.items ?? [];
  const totalCents = items.reduce((sum, row) => sum + (row.totalCents ?? 0), 0);
  const statusLabels: Record<string, string> = {
    draft: '草稿', pending_approval: '待审批', approved: '已批准待发送', sent: '已发出', accepted: '已成交', rejected: '落选', archived: '已归档',
  };
  const statusClass: Record<string, string> = {
    draft: 'bg-zinc-100 text-zinc-600', pending_approval: 'bg-amber-50 text-amber-700',
    sent: 'bg-red-50 text-red-700', accepted: 'bg-emerald-50 text-emerald-700',
    rejected: 'bg-red-50 text-red-600', archived: 'bg-zinc-100 text-zinc-400',
  };

  if (query.isLoading) {
    return <div className="flex items-center justify-center py-10"><Loader2 className="w-5 h-5 text-[#71717a] animate-spin" /><span className="ml-2 text-sm text-[#71717a]">正在加载该客户的报价…</span></div>;
  }
  if (query.error) {
    return <Card><CardContent className="p-6 text-sm text-red-600">报价加载失败：{query.error.message}</CardContent></Card>;
  }
  return (
    <Card>
      <CardContent className="p-5">
        <div className="flex flex-wrap items-baseline justify-between gap-2 mb-4">
          <div>
            <h3 className="font-semibold text-[#18181b]">{customerName} · 报价记录</h3>
            <p className="text-xs text-[#71717a] mt-1">共 {items.length} 份报价 · 合计 {totalCents > 0 ? `¥${(totalCents / 100).toLocaleString('zh-CN', { maximumFractionDigits: 2 })}` : '¥0'}（含各状态）</p>
          </div>
          <button onClick={() => navigate(`/quotes/builder?customerGroupId=${customerGroupId}&customerName=${encodeURIComponent(customerName)}`)} className="text-xs text-[#ed1c24] hover:underline">去新建报价 →</button>
        </div>
        {items.length === 0 ? (
          <div className="text-center py-8 text-sm text-[#a1a1aa]">
            该客户还没有报价。报价系统中保存时选择「{customerName}」即可在这里看到全部报价与状态。
          </div>
        ) : (
          <div className="space-y-2">
            {items.map(row => (
              <button
                key={row.id}
                onClick={() => navigate(`/quotes/${row.id}`)}
                className="w-full text-left p-3 bg-white rounded-lg border border-[#f4f4f5] hover:border-[#ed1c24] hover:shadow-sm transition-all"
              >
                <div className="flex items-start justify-between gap-3">
                  <div className="min-w-0">
                    <p className="text-sm font-medium text-[#18181b] truncate">{row.title}</p>
                    <p className="text-xs text-[#71717a] mt-0.5">
                      <span className="font-mono">{row.quoteNo}</span> · v{row.currentRevisionNo} · 负责人 {row.ownerName || row.ownerUsername || '-'} · 更新于 {row.updatedAt ? new Date(row.updatedAt).toLocaleDateString('zh-CN') : '-'}
                    </p>
                  </div>
                  <div className="flex flex-col items-end gap-1 shrink-0">
                    <span className="text-sm font-semibold tabular-nums text-[#18181b]">¥{((row.totalCents ?? 0) / 100).toLocaleString('zh-CN', { maximumFractionDigits: 2 })}</span>
                    <span className={`px-2 py-0.5 text-[10px] rounded-full font-medium ${statusClass[row.status] ?? 'bg-zinc-100 text-zinc-500'}`}>{statusLabels[row.status] ?? row.status}</span>
                  </div>
                </div>
              </button>
            ))}
          </div>
        )}
      </CardContent>
    </Card>
  );
}

import { useRef, useState } from 'react';
import { Link } from 'react-router';
import {
  ChevronLeft,
  ChevronRight,
  Printer,
  Loader2,
  Sparkles,
  Edit3,
  Save,
  X,
  FileText,
  Calendar,
  CheckCircle2,
  Circle,
  Users,
  Briefcase,
  AlertTriangle,
  MessageSquareQuote,
  ClipboardList,
  TrendingUp,
} from 'lucide-react';
// Note: Edit3 is imported above and used in the edit button
import { trpc } from '@/providers/trpc';
import { useAuth } from '@/hooks/useAuth';
import {
  generateWeeklyReport,
  regenerateSection,
  type WeeklyReportContent,
  type AggregatedWeekData,
} from '@/lib/weeklyReportAi';
import { isCancelledError } from '@/lib/senseaudio';
import { ReportGroup } from '@/components/weekly-report/ReportGroup';
import { OverviewStats } from '@/components/weekly-report/OverviewStats';
import {
  StringListSection,
  ProjectDetailSection,
} from '@/components/weekly-report/ReportSection';
import { GameIcon } from "@/components/icons/GameIcon";
import { presetIconSvg } from "@/components/icons/presetIcons";
import {
  classifyWeekStart,
  formatWeekRangeLabel,
  getBeijingWeekStart,
  shiftWeekStart,
  weekNumberForWeekStart,
} from "@contracts/week";

// ── Helpers ──────────────────────────────────────────────

/** 未来周仅可浏览，不可生成；当前周与历史周保持可用。 */
const FUTURE_WEEK_NOTICE = '该周期尚未开始，暂不可生成';

// ── Default empty content ────────────────────────────────

const emptyContent: WeeklyReportContent = {
  workSummary: {
    customerVisits: [],
    communications: [],
    projectAdvancement: [],
    opportunityTracking: [],
  },
  projectDetails: [],
  opportunityResults: {
    newCustomers: [],
    newTalkTracks: [],
    sedimentedExperience: [],
    potentialOpportunities: [],
  },
  risksAndIssues: {
    businessIssues: [],
    projectRisks: [],
    pendingCoordination: [],
  },
  nextWeekPlan: {
    goals: [],
    keyActions: [],
    focusAreas: [],
  },
};

// ── Generate steps ───────────────────────────────────────

interface GenStep {
  label: string;
  done: boolean;
}

// ── Main Component ───────────────────────────────────────

export default function WeeklyReport() {
  const { user } = useAuth();
  const utils = trpc.useUtils();

  const [currentWeek, setCurrentWeek] = useState(() => getBeijingWeekStart());
  // 统一北京时间周一为周期起点；未来周不允许生成。
  const weekStatus = classifyWeekStart(currentWeek);
  const isFutureWeek = weekStatus === 'future';
  const [isGenerating, setIsGenerating] = useState(false);
  const [generateSteps, setGenerateSteps] = useState<GenStep[]>([]);
  const [aiStreamChars, setAiStreamChars] = useState(0);
  const [cancelNotice, setCancelNotice] = useState('');
  const abortRef = useRef<AbortController | null>(null);
  const [isEditing, setIsEditing] = useState(false);
  const [editedContent, setEditedContent] =
    useState<WeeklyReportContent | null>(null);
  const [regeneratingSection, setRegeneratingSection] = useState<
    string | null
  >(null);
  const [error, setError] = useState('');
  // Scope: by default only customers with new visits or progress this week;
  // includeAll = fallback to all customers when the scoped set is empty.
  const [includeAll, setIncludeAll] = useState(false);

  // Fetch existing report for this week
  const reportQuery = trpc.weeklyReport.getByWeek.useQuery(
    { weekStart: currentWeek },
    { enabled: !!currentWeek },
  );

  // 未来周没有实际进展数据，后端也拒绝聚合，前端不发起请求。
  const aggregateQuery = trpc.weeklyReport.aggregateData.useQuery(
    { weekStart: currentWeek, includeAll },
    { enabled: !!currentWeek && !isFutureWeek },
  );

  // Mutations
  const saveMutation = trpc.weeklyReport.save.useMutation({
    onSuccess: () => {
      utils.weeklyReport.getByWeek.invalidate();
    },
  });

  const updateMutation = trpc.weeklyReport.update.useMutation({
    onSuccess: () => {
      utils.weeklyReport.getByWeek.invalidate();
    },
  });

  const updateSectionMutation =
    trpc.weeklyReport.updateSection.useMutation({
      onSuccess: () => {
        utils.weeklyReport.getByWeek.invalidate();
      },
    });

  // ── Navigation ──────────────────────────────────────

  const goToWeek = (weekStart: string | null) => {
    if (!weekStart) return;
    setCurrentWeek(weekStart);
    setIsEditing(false);
    setEditedContent(null);
    setError('');
    setCancelNotice('');
  };

  const goPrevWeek = () => goToWeek(shiftWeekStart(currentWeek, -1));
  const goNextWeek = () => goToWeek(shiftWeekStart(currentWeek, 1));
  const goThisWeek = () => goToWeek(getBeijingWeekStart());

  // ── Generate weekly report via AI ───────────────────

  const handleGenerate = async () => {
    if (isFutureWeek) {
      setError(`${FUTURE_WEEK_NOTICE}。周报仅支持生成当前周与历史周。`);
      return;
    }
    if (!aggregateQuery.data) {
      setError('无法获取本周数据聚合。');
      return;
    }

    setIsGenerating(true);
    setError('');

    const aggregatedData = aggregateQuery.data as unknown as AggregatedWeekData;

    const steps: GenStep[] = [
      { label: `聚合本周数据（${aggregatedData.totalCustomers}个客户）`, done: false },
      { label: 'AI 分析生成结构化周报', done: false },
      { label: '保存周报到数据库', done: false },
    ];
    setGenerateSteps(steps);

    try {
      // Step 1: aggregate (already done by query)
      await new Promise((r) => setTimeout(r, 500));
      steps[0].done = true;
      setGenerateSteps([...steps]);

      // Step 2: AI generate
      setAiStreamChars(0);
      const controller = new AbortController();
      abortRef.current = controller;
      const content = await generateWeeklyReport(
        aggregatedData,
        (accumulated) => setAiStreamChars(accumulated.length),
        controller.signal,
      );
      steps[1].done = true;
      setGenerateSteps([...steps]);

      // Step 3: save
      await saveMutation.mutateAsync({
        weekStart: currentWeek,
        title: `第${weekNumberForWeekStart(currentWeek)}周团队周报`,
        content: content as unknown as Record<string, unknown>,
        rawContent: content as unknown as Record<string, unknown>,
        aggregatedData: aggregatedData as unknown as Record<string, unknown>,
        createdBy: user?.id,
      });
      steps[2].done = true;
      setGenerateSteps([...steps]);
    } catch (err) {
      if (isCancelledError(err)) {
        setCancelNotice('已取消生成。本周数据已保留，你可以随时重新生成。');
      } else {
        const msg = err instanceof Error ? err.message : '生成失败';
        setError(msg);
      }
    } finally {
      abortRef.current = null;
      setIsGenerating(false);
      setAiStreamChars(0);
      setTimeout(() => setGenerateSteps([]), 1000);
    }
  };

  const handleCancelGenerate = () => {
    abortRef.current?.abort();
  };

  // ── Regenerate a single section ─────────────────────

  const handleRegenerateSection = async (sectionKey: string) => {
    if (isFutureWeek) {
      setError(`${FUTURE_WEEK_NOTICE}。周报仅支持生成当前周与历史周。`);
      return;
    }
    if (!aggregateQuery.data || !reportQuery.data) return;

    setRegeneratingSection(sectionKey);
    setError('');

    try {
      const aggregatedData = aggregateQuery.data as unknown as AggregatedWeekData;
      const result = await regenerateSection(aggregatedData, sectionKey);

      await updateSectionMutation.mutateAsync({
        id: reportQuery.data.id,
        sectionKey,
        sectionData: result[sectionKey],
      });
    } catch (err) {
      const msg = err instanceof Error ? err.message : '重新生成失败';
      setError(msg);
    } finally {
      setRegeneratingSection(null);
    }
  };

  // ── Edit mode ───────────────────────────────────────

  const startEditing = () => {
    if (!reportQuery.data) return;
    const content = reportQuery.data.content as unknown as WeeklyReportContent;
    setEditedContent(JSON.parse(JSON.stringify(content)));
    setIsEditing(true);
  };

  const cancelEditing = () => {
    setIsEditing(false);
    setEditedContent(null);
  };

  const saveEdits = async () => {
    if (!editedContent || !reportQuery.data) return;
    await updateMutation.mutateAsync({
      id: reportQuery.data.id,
      content: editedContent as unknown as Record<string, unknown>,
    });
    setIsEditing(false);
    setEditedContent(null);
  };

  // ── Print ───────────────────────────────────────────

  const handlePrint = () => {
    window.print();
  };

  // ── Derived state ───────────────────────────────────

  const weekLabel = formatWeekRangeLabel(currentWeek) ?? currentWeek;
  const weekNum = weekNumberForWeekStart(currentWeek);
  const isThisWeek = weekStatus === 'current';

  const report = reportQuery.data;
  const hasReport = !!report;

  // Normalize stored content against the expected shape so older/legacy
  // reports with missing sections don't crash the renderer.
  const rawContent: Partial<WeeklyReportContent> | null = isEditing && editedContent
    ? editedContent
    : hasReport
      ? (report!.content as unknown as Partial<WeeklyReportContent>)
      : null;

  const content: WeeklyReportContent = rawContent
    ? {
        workSummary: { ...emptyContent.workSummary, ...(rawContent.workSummary || {}) },
        projectDetails: rawContent.projectDetails || [],
        opportunityResults: { ...emptyContent.opportunityResults, ...(rawContent.opportunityResults || {}) },
        risksAndIssues: { ...emptyContent.risksAndIssues, ...(rawContent.risksAndIssues || {}) },
        nextWeekPlan: { ...emptyContent.nextWeekPlan, ...(rawContent.nextWeekPlan || {}) },
      }
    : emptyContent;

  const isLoading = reportQuery.isLoading;

  // Compute stats for overview
  const aggData = aggregateQuery.data as AggregatedWeekData | undefined;
  const customerCount = aggData?.totalCustomers ?? 0;
  const projectCount = content.projectDetails.length;
  const highRiskCount = aggData?.customers.reduce((sum, c) => {
    return sum + (c.risks?.filter((r) => r.level === 'high').length ?? 0);
  }, 0) ?? 0;
  const newTalkTrackCount = aggData?.newTalkTracks.length ?? 0;

  // Count total items in a group
  const countWorkSummary = (c: WeeklyReportContent) =>
    c.workSummary.customerVisits.length +
    c.workSummary.communications.length +
    c.workSummary.projectAdvancement.length +
    c.workSummary.opportunityTracking.length;

  const countOpportunityResults = (c: WeeklyReportContent) =>
    c.opportunityResults.newCustomers.length +
    c.opportunityResults.newTalkTracks.length +
    c.opportunityResults.sedimentedExperience.length +
    c.opportunityResults.potentialOpportunities.length;

  const countRisks = (c: WeeklyReportContent) =>
    c.risksAndIssues.businessIssues.length +
    c.risksAndIssues.projectRisks.length +
    c.risksAndIssues.pendingCoordination.length;

  const countNextWeekPlan = (c: WeeklyReportContent) =>
    c.nextWeekPlan.goals.length +
    c.nextWeekPlan.keyActions.length +
    c.nextWeekPlan.focusAreas.length;

  return (
    <div className="max-w-5xl mx-auto">
      <style>{`
        @media print {
          @page { size: A4; margin: 12mm 10mm; }
          .report-group {
            break-inside: auto !important;
            page-break-inside: auto !important;
            overflow: visible !important;
            box-shadow: none !important;
          }
          .report-project-card {
            break-inside: auto !important;
            page-break-inside: auto !important;
            background: #ffffff !important;
          }
          .report-group-header, .report-banner {
            -webkit-print-color-adjust: exact;
            print-color-adjust: exact;
          }
          .report-banner { background: #18181b !important; }
        }
      `}</style>
      {/* Header */}
      <div className="flex items-center justify-between mb-6 no-print">
        <div>
          <h1 className="flex items-center gap-2.5 text-2xl font-bold text-[#18181b]"><span aria-hidden className="flex h-9 w-9 shrink-0 items-center justify-center rounded-lg bg-[#ed1c24]/10 text-[#ed1c24]"><GameIcon svg={presetIconSvg.weeklyReport} size={20} /></span>团队周报</h1>
          <p className="text-sm text-[#71717a] mt-1">
            第{weekNum}周（{weekLabel}）
            {isThisWeek && (
              <span className="text-[#ed1c24] font-medium ml-2">本周</span>
            )}
            {isFutureWeek && (
              <span className="text-amber-600 font-medium ml-2">未来周</span>
            )}
          </p>
        </div>
        <div className="flex items-center gap-2">
          {hasReport && !isEditing && (
            <>
              <button
                onClick={startEditing}
                className="flex items-center gap-2 px-4 py-2 border border-[#e4e4e7] text-[#3f3f46] text-sm rounded-lg hover:bg-[#fafafa] transition-colors"
              >
                <Edit3 className="w-4 h-4" />
                编辑
              </button>
              <button
                onClick={handlePrint}
                className="flex items-center gap-2 px-4 py-2 bg-[#18181b] text-white text-sm rounded-lg hover:bg-[#2a3342] transition-colors"
              >
                <Printer className="w-4 h-4" />
                导出PDF
              </button>
            </>
          )}
          {isEditing && (
            <>
              <button
                onClick={cancelEditing}
                className="flex items-center gap-2 px-4 py-2 border border-[#e4e4e7] text-[#71717a] text-sm rounded-lg hover:bg-[#fafafa] transition-colors"
              >
                <X className="w-4 h-4" />
                取消
              </button>
              <button
                onClick={saveEdits}
                disabled={updateMutation.isPending}
                className="flex items-center gap-2 px-4 py-2 bg-[#ed1c24] text-white text-sm rounded-lg hover:bg-[#d00018] transition-colors disabled:opacity-50"
              >
                {updateMutation.isPending ? (
                  <Loader2 className="w-4 h-4 animate-spin" />
                ) : (
                  <Save className="w-4 h-4" />
                )}
                保存修改
              </button>
            </>
          )}
        </div>
      </div>

      {/* Week Navigation */}
      <div className="flex items-center justify-between mb-6 bg-white rounded-xl p-4 border border-[#e4e4e7] no-print">
        <button
          onClick={goPrevWeek}
          className="flex items-center gap-1 px-3 py-2 text-sm text-[#71717a] hover:text-[#18181b] hover:bg-[#fafafa] rounded-lg transition-colors"
        >
          <ChevronLeft className="w-4 h-4" />
          上周
        </button>
        <div className="text-center">
          <div className="text-lg font-semibold text-[#18181b]">
            第{weekNum}周（{weekLabel}）
            {isFutureWeek && (
              <span className="text-xs font-medium text-amber-600 ml-2">未来周</span>
            )}
          </div>
          {!isThisWeek && (
            <button
              onClick={goThisWeek}
              className="text-xs text-[#ed1c24] hover:underline mt-1"
            >
              回到本周
            </button>
          )}
        </div>
        <button
          onClick={goNextWeek}
          className="flex items-center gap-1 px-3 py-2 text-sm text-[#71717a] hover:text-[#18181b] hover:bg-[#fafafa] rounded-lg transition-colors"
        >
          下周
          <ChevronRight className="w-4 h-4" />
        </button>
      </div>

      {/* Future week notice */}
      {isFutureWeek && (
        <div
          role="status"
          className="mb-4 p-4 bg-amber-50 border border-amber-200 rounded-xl flex items-start gap-3 no-print"
        >
          <AlertTriangle className="w-5 h-5 text-amber-500 flex-shrink-0 mt-0.5" />
          <div>
            <p className="text-sm font-medium text-amber-800">{FUTURE_WEEK_NOTICE}</p>
            <p className="text-xs text-amber-700 mt-1">
              周报仅支持生成当前周与历史周，周期以北京时间周一为起点。
            </p>
          </div>
        </div>
      )}

      {/* Error */}
      {error && (
        <div className="mb-4 p-4 bg-red-50 border border-red-200 rounded-xl flex items-start gap-3 no-print">
          <X className="w-5 h-5 text-red-500 flex-shrink-0 mt-0.5" />
          <p className="text-sm text-red-700">{error}</p>
        </div>
      )}

      {/* Cancel notice */}
      {cancelNotice && !error && (
        <div className="mb-4 p-4 bg-zinc-50 border border-zinc-200 rounded-xl flex items-start gap-3 no-print">
          <AlertTriangle className="w-5 h-5 text-zinc-400 flex-shrink-0 mt-0.5" />
          <p className="text-sm text-zinc-600 flex-1">{cancelNotice}</p>
          <button
            type="button"
            onClick={() => setCancelNotice('')}
            className="text-zinc-400 hover:text-zinc-600"
          >
            <X className="w-4 h-4" />
          </button>
        </div>
      )}

      {/* Generating overlay with steps */}
      {isGenerating && (
        <div className="mb-4 p-6 bg-red-50 border border-red-200 rounded-xl no-print">
          <div className="flex items-center gap-3 mb-4">
            <Loader2 className="w-6 h-6 text-[#ed1c24] animate-spin flex-shrink-0" />
            <div className="flex-1">
              <p className="text-sm font-medium text-[#18181b]">
                正在生成周报...
              </p>
              <p className="text-xs text-[#71717a] mt-0.5">
                使用 qwen3.8-27b 模型分析本周数据
              </p>
            </div>
            <button
              type="button"
              onClick={handleCancelGenerate}
              className="inline-flex items-center gap-1.5 px-3 py-1.5 border border-red-300 text-red-600 text-xs rounded-lg hover:bg-red-100 transition-colors"
            >
              取消生成
            </button>
          </div>
          <div className="space-y-2.5 ml-9">
            {generateSteps.map((step, idx) => (
              <div key={idx} className="flex items-center gap-2.5">
                {step.done ? (
                  <CheckCircle2 className="w-4 h-4 text-green-500 flex-shrink-0" />
                ) : (
                  <Circle className="w-4 h-4 text-[#bfdbfe] flex-shrink-0" />
                )}
                <span
                  className={
                    step.done
                      ? 'text-sm text-green-600'
                      : 'text-sm text-[#71717a]'
                  }
                >
                  {step.label}
                  {idx === 1 && !step.done && aiStreamChars > 0 && (
                    <span className="text-xs text-[#ed1c24] ml-2">
                      已生成 {aiStreamChars} 字…
                    </span>
                  )}
                </span>
              </div>
            ))}
          </div>
        </div>
      )}

      {/* Loading state */}
      {isLoading && (
        <div className="flex items-center justify-center h-64">
          <Loader2 className="w-8 h-8 text-[#ed1c24] animate-spin" />
        </div>
      )}

      {/* No report — show generate button with preview */}
      {!isLoading && !hasReport && !isGenerating && (
        <div className="bg-white rounded-2xl border border-[#e4e4e7] p-10 text-center">
          <div className="w-16 h-16 bg-red-50 rounded-2xl flex items-center justify-center mx-auto mb-4">
            <FileText className="w-8 h-8 text-[#ed1c24]" />
          </div>
          <h2 className="text-lg font-semibold text-[#18181b] mb-2">
            {isFutureWeek ? '该周期尚未开始' : '本周尚未生成周报'}
          </h2>
          <p className="text-sm text-[#71717a] mb-4 max-w-md mx-auto">
            {isFutureWeek
              ? `${FUTURE_WEEK_NOTICE}。周报仅支持生成当前周与历史周，周期以北京时间周一为起点。`
              : '点击下方按钮，AI 将聚合本周有新拜访或有项目进展的客户动态，生成一份结构化的全团队周报。'}
          </p>

          {/* Coverage scope */}
          {aggData && (
            <div className="mb-6 max-w-md mx-auto">
              <div className="flex items-center justify-center gap-4 text-xs text-[#71717a] mb-2">
                <span className="inline-flex items-center gap-1">
                  <span className="w-2 h-2 rounded-full bg-[#ed1c24]" />
                  本周新拜访 <b className="text-[#18181b]">{aggData.newVisitCount ?? 0}</b> 个客户
                </span>
                <span className="inline-flex items-center gap-1">
                  <span className="w-2 h-2 rounded-full bg-[#10b981]" />
                  本周有进展 <b className="text-[#18181b]">{aggData.progressCount ?? 0}</b> 个客户
                </span>
              </div>
              {aggData.totalCustomers === 0 && !includeAll ? (
                <div className="text-xs text-amber-600 bg-amber-50 rounded-lg px-3 py-2">
                  本周暂无新拜访记录和项目进展记录。可{' '}
                  <button onClick={() => setIncludeAll(true)} className="underline font-medium">
                    使用全部客户生成
                  </button>
                </div>
              ) : includeAll ? (
                <div className="text-xs text-[#71717a]">
                  已切换为覆盖全部 {aggData.totalCustomers} 个客户 ·{' '}
                  <button onClick={() => setIncludeAll(false)} className="underline text-[#ed1c24]">
                    恢复按本周范围
                  </button>
                </div>
              ) : (
                aggData.customers.length > 0 && (
                  <p className="text-xs text-[#a1a1aa]">
                    覆盖：{aggData.customers.map(c => c.name).join('、')}
                  </p>
                )
              )}
            </div>
          )}

          {/* Data preview */}
          {aggData && (
            <div className="grid grid-cols-2 lg:grid-cols-4 gap-3 mb-6 max-w-2xl mx-auto">
              <div className="bg-[#eff6ff] rounded-lg p-3">
                <Users className="w-4 h-4 text-[#ed1c24] mx-auto mb-1" />
                <div className="text-lg font-bold text-[#18181b]">
                  {customerCount}
                </div>
                <div className="text-xs text-[#71717a]">本周客户</div>
              </div>
              <div className="bg-[#eef2ff] rounded-lg p-3">
                <Briefcase className="w-4 h-4 text-[#6366f1] mx-auto mb-1" />
                <div className="text-lg font-bold text-[#18181b]">
                  {projectCount}
                </div>
                <div className="text-xs text-[#71717a]">推进项目</div>
              </div>
              <div className="bg-[#fef2f2] rounded-lg p-3">
                <AlertTriangle className="w-4 h-4 text-[#ef4444] mx-auto mb-1" />
                <div className="text-lg font-bold text-[#18181b]">
                  {highRiskCount}
                </div>
                <div className="text-xs text-[#71717a]">高风险项</div>
              </div>
              <div className="bg-[#ecfdf5] rounded-lg p-3">
                <MessageSquareQuote className="w-4 h-4 text-[#10b981] mx-auto mb-1" />
                <div className="text-lg font-bold text-[#18181b]">
                  {newTalkTrackCount}
                </div>
                <div className="text-xs text-[#71717a]">新增话术</div>
              </div>
            </div>
          )}

          <button
            onClick={handleGenerate}
            disabled={isFutureWeek || !aggregateQuery.data || (aggregateQuery.data.totalCustomers === 0 && !includeAll)}
            title={isFutureWeek ? FUTURE_WEEK_NOTICE : undefined}
            className="inline-flex items-center gap-2 px-6 py-3 bg-gradient-to-r from-[#ed1c24] to-[#7c3aed] text-white text-sm font-medium rounded-lg hover:opacity-90 transition-opacity disabled:opacity-50 disabled:cursor-not-allowed"
          >
            <Sparkles className="w-4 h-4" />
            AI 生成本周周报
          </button>
        </div>
      )}

      {/* Report content */}
      {!isLoading && hasReport && (
        <div className="space-y-4">
          {/* Title banner */}
          <div className="report-banner bg-gradient-to-r from-[#18181b] to-[#1e3a8a] text-white rounded-xl p-6">
            <div className="flex items-center gap-2 text-red-300 text-xs mb-2">
              <Calendar className="w-3.5 h-3.5" />
              第{weekNum}周 · {weekLabel}
            </div>
            <h2 className="text-xl font-bold">
              {report.title || `第${weekNum}周团队周报`}
            </h2>
            <div className="mt-3 flex items-center gap-2 flex-wrap text-xs text-red-200/90">
              <span className="px-2 py-0.5 rounded-full bg-white/10">覆盖 {customerCount} 个客户</span>
              <span className="px-2 py-0.5 rounded-full bg-white/10">{projectCount} 个项目</span>
              <span className="px-2 py-0.5 rounded-full bg-white/10">{newTalkTrackCount} 条新话术</span>
              {highRiskCount > 0 && (
                <span className="px-2 py-0.5 rounded-full bg-red-400/25 text-red-200">{highRiskCount} 项高风险</span>
              )}
              {report.createdAt && (
                <span className="ml-auto text-red-300/70">
                  生成于 {new Date(report.createdAt).toLocaleString('zh-CN', { month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit' })}
                </span>
              )}
            </div>
          </div>

          {/* Overview stats */}
          <OverviewStats
            customerCount={customerCount}
            projectCount={projectCount}
            highRiskCount={highRiskCount}
            newTalkTrackCount={newTalkTrackCount}
          />

          {/* Group 1: Work Summary */}
          <ReportGroup
            index="一"
            title="本周工作汇总"
            icon={<ClipboardList className="w-5 h-5 text-[#ed1c24]" />}
            accentColor="#ed1c24"
            badge={`${countWorkSummary(content)} 条`}
          >
            <StringListSection
              title="客户拜访"
              accentColor="#ed1c24"
              items={content.workSummary.customerVisits}
              isEditing={isEditing}
              onItemsChange={(items) => {
                if (editedContent) {
                  setEditedContent({
                    ...editedContent,
                    workSummary: {
                      ...editedContent.workSummary,
                      customerVisits: items,
                    },
                  });
                }
              }}
              onRegenerate={() => handleRegenerateSection('workSummary')}
              regenerating={regeneratingSection === 'workSummary'}
            />
            <StringListSection
              title="对接沟通"
              accentColor="#ed1c24"
              items={content.workSummary.communications}
              isEditing={isEditing}
              onItemsChange={(items) => {
                if (editedContent) {
                  setEditedContent({
                    ...editedContent,
                    workSummary: {
                      ...editedContent.workSummary,
                      communications: items,
                    },
                  });
                }
              }}
              onRegenerate={() => handleRegenerateSection('workSummary')}
              regenerating={regeneratingSection === 'workSummary'}
            />
            <StringListSection
              title="项目推进"
              accentColor="#ed1c24"
              items={content.workSummary.projectAdvancement}
              isEditing={isEditing}
              onItemsChange={(items) => {
                if (editedContent) {
                  setEditedContent({
                    ...editedContent,
                    workSummary: {
                      ...editedContent.workSummary,
                      projectAdvancement: items,
                    },
                  });
                }
              }}
              onRegenerate={() => handleRegenerateSection('workSummary')}
              regenerating={regeneratingSection === 'workSummary'}
            />
            <StringListSection
              title="商机跟进"
              accentColor="#ed1c24"
              items={content.workSummary.opportunityTracking}
              isEditing={isEditing}
              onItemsChange={(items) => {
                if (editedContent) {
                  setEditedContent({
                    ...editedContent,
                    workSummary: {
                      ...editedContent.workSummary,
                      opportunityTracking: items,
                    },
                  });
                }
              }}
              onRegenerate={() => handleRegenerateSection('workSummary')}
              regenerating={regeneratingSection === 'workSummary'}
            />
          </ReportGroup>

          {/* Group 2: Project Details */}
          <ReportGroup
            index="二"
            title="项目进度明细"
            icon={<TrendingUp className="w-5 h-5 text-[#6366f1]" />}
            accentColor="#6366f1"
            badge={`${content.projectDetails.length} 个项目`}
          >
            <ProjectDetailSection
              projects={content.projectDetails}
              isEditing={isEditing}
              onProjectsChange={(projects) => {
                if (editedContent) {
                  setEditedContent({
                    ...editedContent,
                    projectDetails: projects,
                  });
                }
              }}
              onRegenerate={() => handleRegenerateSection('projectDetails')}
              regenerating={regeneratingSection === 'projectDetails'}
            />
          </ReportGroup>

          {/* Group 3: Opportunity Results */}
          <ReportGroup
            index="三"
            title="商机沉淀成果"
            icon={<Sparkles className="w-5 h-5 text-[#10b981]" />}
            accentColor="#10b981"
            badge={`${countOpportunityResults(content)} 条`}
          >
            <StringListSection
              title="新增客户"
              accentColor="#10b981"
              items={content.opportunityResults.newCustomers}
              isEditing={isEditing}
              onItemsChange={(items) => {
                if (editedContent) {
                  setEditedContent({
                    ...editedContent,
                    opportunityResults: {
                      ...editedContent.opportunityResults,
                      newCustomers: items,
                    },
                  });
                }
              }}
              onRegenerate={() => handleRegenerateSection('opportunityResults')}
              regenerating={regeneratingSection === 'opportunityResults'}
            />
            <StringListSection
              title="新增话术"
              accentColor="#10b981"
              items={content.opportunityResults.newTalkTracks}
              isEditing={isEditing}
              onItemsChange={(items) => {
                if (editedContent) {
                  setEditedContent({
                    ...editedContent,
                    opportunityResults: {
                      ...editedContent.opportunityResults,
                      newTalkTracks: items,
                    },
                  });
                }
              }}
              onRegenerate={() => handleRegenerateSection('opportunityResults')}
              regenerating={regeneratingSection === 'opportunityResults'}
            />
            <StringListSection
              title="沉淀经验"
              accentColor="#10b981"
              items={content.opportunityResults.sedimentedExperience}
              isEditing={isEditing}
              onItemsChange={(items) => {
                if (editedContent) {
                  setEditedContent({
                    ...editedContent,
                    opportunityResults: {
                      ...editedContent.opportunityResults,
                      sedimentedExperience: items,
                    },
                  });
                }
              }}
              onRegenerate={() => handleRegenerateSection('opportunityResults')}
              regenerating={regeneratingSection === 'opportunityResults'}
            />
            <StringListSection
              title="潜在商机"
              accentColor="#10b981"
              items={content.opportunityResults.potentialOpportunities}
              isEditing={isEditing}
              onItemsChange={(items) => {
                if (editedContent) {
                  setEditedContent({
                    ...editedContent,
                    opportunityResults: {
                      ...editedContent.opportunityResults,
                      potentialOpportunities: items,
                    },
                  });
                }
              }}
              onRegenerate={() => handleRegenerateSection('opportunityResults')}
              regenerating={regeneratingSection === 'opportunityResults'}
            />
          </ReportGroup>

          {/* Group 4: Risks and Issues */}
          <ReportGroup
            index="四"
            title="问题与风险汇总"
            icon={<AlertTriangle className="w-5 h-5 text-[#ef4444]" />}
            accentColor="#ef4444"
            badge={`${countRisks(content)} 条`}
          >
            <StringListSection
              title="业务问题"
              accentColor="#ef4444"
              items={content.risksAndIssues.businessIssues}
              isEditing={isEditing}
              onItemsChange={(items) => {
                if (editedContent) {
                  setEditedContent({
                    ...editedContent,
                    risksAndIssues: {
                      ...editedContent.risksAndIssues,
                      businessIssues: items,
                    },
                  });
                }
              }}
              onRegenerate={() => handleRegenerateSection('risksAndIssues')}
              regenerating={regeneratingSection === 'risksAndIssues'}
            />
            <StringListSection
              title="项目风险"
              accentColor="#ef4444"
              items={content.risksAndIssues.projectRisks}
              isEditing={isEditing}
              onItemsChange={(items) => {
                if (editedContent) {
                  setEditedContent({
                    ...editedContent,
                    risksAndIssues: {
                      ...editedContent.risksAndIssues,
                      projectRisks: items,
                    },
                  });
                }
              }}
              onRegenerate={() => handleRegenerateSection('risksAndIssues')}
              regenerating={regeneratingSection === 'risksAndIssues'}
            />
            <StringListSection
              title="待协调事项"
              accentColor="#ef4444"
              items={content.risksAndIssues.pendingCoordination}
              isEditing={isEditing}
              onItemsChange={(items) => {
                if (editedContent) {
                  setEditedContent({
                    ...editedContent,
                    risksAndIssues: {
                      ...editedContent.risksAndIssues,
                      pendingCoordination: items,
                    },
                  });
                }
              }}
              onRegenerate={() => handleRegenerateSection('risksAndIssues')}
              regenerating={regeneratingSection === 'risksAndIssues'}
            />
          </ReportGroup>

          {/* Group 5: Next Week Plan */}
          <ReportGroup
            index="五"
            title="下周工作计划"
            icon={<Calendar className="w-5 h-5 text-[#8b5cf6]" />}
            accentColor="#8b5cf6"
            badge={`${countNextWeekPlan(content)} 条`}
          >
            <StringListSection
              title="下周目标"
              accentColor="#8b5cf6"
              items={content.nextWeekPlan.goals}
              isEditing={isEditing}
              onItemsChange={(items) => {
                if (editedContent) {
                  setEditedContent({
                    ...editedContent,
                    nextWeekPlan: {
                      ...editedContent.nextWeekPlan,
                      goals: items,
                    },
                  });
                }
              }}
              onRegenerate={() => handleRegenerateSection('nextWeekPlan')}
              regenerating={regeneratingSection === 'nextWeekPlan'}
            />
            <StringListSection
              title="关键动作"
              accentColor="#8b5cf6"
              items={content.nextWeekPlan.keyActions}
              isEditing={isEditing}
              onItemsChange={(items) => {
                if (editedContent) {
                  setEditedContent({
                    ...editedContent,
                    nextWeekPlan: {
                      ...editedContent.nextWeekPlan,
                      keyActions: items,
                    },
                  });
                }
              }}
              onRegenerate={() => handleRegenerateSection('nextWeekPlan')}
              regenerating={regeneratingSection === 'nextWeekPlan'}
            />
            <StringListSection
              title="重点关注领域"
              accentColor="#8b5cf6"
              items={content.nextWeekPlan.focusAreas}
              isEditing={isEditing}
              onItemsChange={(items) => {
                if (editedContent) {
                  setEditedContent({
                    ...editedContent,
                    nextWeekPlan: {
                      ...editedContent.nextWeekPlan,
                      focusAreas: items,
                    },
                  });
                }
              }}
              onRegenerate={() => handleRegenerateSection('nextWeekPlan')}
              regenerating={regeneratingSection === 'nextWeekPlan'}
            />
          </ReportGroup>

          {/* Customer quick links */}
          {aggData &&
            aggData.customers.length > 0 && (
              <div className="bg-white rounded-xl border border-[#e4e4e7] p-5">
                <h3 className="text-sm font-semibold text-[#18181b] mb-3">
                  本周涉及客户
                </h3>
                <div className="flex flex-wrap gap-2">
                  {aggData.customers.map((c) => (
                    <Link
                      key={c.id}
                      to={`/customers/${c.name}`}
                      className="px-3 py-1.5 text-xs text-[#ed1c24] bg-red-50 rounded-full hover:bg-red-100 transition-colors"
                    >
                      {c.name}
                    </Link>
                  ))}
                </div>
              </div>
            )}
        </div>
      )}

      {/* Footer with regenerate full report */}
      {hasReport && !isEditing && !isGenerating && (
        <div className="mt-6 flex justify-center no-print">
          <button
            onClick={handleGenerate}
            disabled={isGenerating || isFutureWeek}
            title={isFutureWeek ? FUTURE_WEEK_NOTICE : undefined}
            className="inline-flex items-center gap-2 px-4 py-2 border border-[#e4e4e7] text-[#71717a] text-sm rounded-lg hover:bg-[#fafafa] transition-colors disabled:opacity-50 disabled:cursor-not-allowed"
          >
            <Sparkles className="w-4 h-4" />
            重新生成完整周报
          </button>
        </div>
      )}
    </div>
  );
}

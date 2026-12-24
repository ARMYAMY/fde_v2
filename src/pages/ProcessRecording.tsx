import { VisitArchive } from "@/features/knowledge-pack/VisitArchive";
import { projectSuggestions, projectPayload } from "@/features/knowledge-pack/projectSuggestions";
import { ScopePicker, ProjectReview, type Workspace } from "@/features/knowledge-pack/ProjectReview";
import { useState, useRef, useCallback, useEffect } from 'react';
import { Link, parsePath, useLocation } from 'react-router';
import {

  Upload,
  Mic,
  FileText,
  Loader2,
  CheckCircle,
  AlertCircle,
  FileAudio,
  Sparkles,
  Save,
  RotateCcw,
  Key,
  ChevronRight,
  X,
  Type,
} from 'lucide-react';
import { useTextFiles } from '@/features/knowledge-pack/useTextFiles';
import {
  transcribeAudio,
  processTranscript,
  extractJsonFromResponse,
  isCancelledError,
} from '@/lib/senseaudio';
import { trpc } from '@/providers/trpc';
import { useAuth } from '@/hooks/useAuth';
import { useAiServiceStatus } from '@/hooks/useAiServiceStatus';
import { Card, CardContent } from '@/components/ui/card';
import { Input } from '@/components/ui/input';
import { IntakeWorkspace } from "@/features/knowledge-pack/IntakeWorkspace";
import { IntakeHeader } from "@/features/knowledge-pack/IntakeHeader";
import { Completion } from "@/features/knowledge-pack/Completion";
import { SampleReview } from "@/features/knowledge-pack/SampleReview";
import { SupplementLink } from "@/features/knowledge-pack/SupplementLink";
import { ArchiveEntry } from "@/features/knowledge-pack/ArchiveEntry";
import { findProjectDetailTab } from '@/components/project/projectDetailTabs';
import { createBusinessId } from '@/lib/businessId';
import { MAX_VISIT_MATERIAL_LENGTH } from '@contracts/visitMaterials';
import { KnowledgePackReview } from '@/components/knowledge-pack/KnowledgePackReview';
import { invalidReviewNumbers, reviewRecord } from '@/components/knowledge-pack/reviewFields';
import { parseMaterialContext } from '@/components/knowledge-pack/materialContext';
import { ExistingVisitRecording } from '@/components/knowledge-pack/ExistingVisitRecording';
import { RecordingDraftTransitions } from '@/features/knowledge-pack/RecordingDraftTransitions';
import { parseNewVisitContext } from '@/features/knowledge-pack/newVisitContext';
import type { NewVisitContext } from '@/features/knowledge-pack/newVisitContext';
import { hydrateDraft, storeDraftFile } from '@/features/knowledge-pack/draftArchive';
import { CustomerIdentityFields } from '@/features/customer/CustomerIdentityFields';
import { initialState, restoreDraft, saveState as persistDraft, clearSavedState as removeDraft } from '@/features/knowledge-pack/recordingDraft';
import type { RecordingDraft as ProcessState, RestoredDraft, Step, Mode } from '@/features/knowledge-pack/recordingDraft';

/** 与后端 visitAt 校验一致的 5 分钟时钟容差；datetime-local 的 max 取本地时间。 */
const VISIT_AT_FUTURE_TOLERANCE_MS = 5 * 60 * 1000;

function toDateTimeLocalValue(date: Date): string {
  const pad = (value: number) => String(value).padStart(2, '0');
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}T${pad(date.getHours())}:${pad(date.getMinutes())}`;
}

/**
 * 拜访时间上限只在读取时计算（现在 + 5 分钟时钟容差）。
 * 收成模块函数，避免组件作用域内的 Date.now() 被 react-hooks/purity 判成渲染期不纯调用。
 */
function visitAtMaxValue(): string {
  return toDateTimeLocalValue(new Date(Date.now() + VISIT_AT_FUTURE_TOLERANCE_MS));
}

/** 生成客户知识包的主 CTA：纯色品牌红，禁用态保持高对比，音频/文字两种模式共用。 */
const processCtaClass = 'w-full inline-flex items-center justify-center gap-2 px-5 py-3 rounded-lg bg-[#ed1c24] text-white text-sm font-medium transition-colors hover:bg-[#d00018] disabled:cursor-not-allowed disabled:bg-zinc-100 disabled:text-zinc-500 disabled:opacity-100';

/** 客户信息区的原生 select：与 ui/Input 的 h-9 尺寸体系对齐。 */
const formSelectClass = 'h-9 w-full rounded-md border border-[#e4e4e7] bg-white px-3 text-sm text-[#18181b] shadow-xs focus:outline-none focus:ring-2 focus:ring-[#ed1c24]';

type BusyStep = Extract<Step, 'transcribing' | 'processing'>;

function interruptedNotice(step: BusyStep): string {
  return step === 'transcribing'
    ? '上次的语音转写在页面刷新时被中断，不会自动重新发起转写。客户信息已保留，请重新选择音频文件后再转写。'
    : '上次的 AI 生成在页面刷新时被中断，不会自动重新发起模型请求。客户信息与已取得的文字已保留，可直接重新生成客户知识包。';
}

function returnDestination(source: unknown) {
  if (typeof source === 'string') {
    const { pathname } = parsePath(source);
    const customer = pathname?.match(/^\/customers\/([^/\\]+)\/?$/);
    if (customer && !/^(?:\.|%2e){1,2}$/i.test(customer[1])) {
      return { path: source, label: '返回客户详情' };
    }
    const project = pathname?.match(/^\/projects\/(\d+)(?:\/([^/]+))?\/?$/);
    if (project && Number.isSafeInteger(Number(project[1])) && Number(project[1]) > 0
        && (!project[2] || findProjectDetailTab(project[2]))) {
      return { path: source, label: '返回项目详情' };
    }
  }
  return { path: '/customers', label: '返回客户总览' };
}

export default function ProcessRecording() {
  const location = useLocation();
  const { user } = useAuth();
  const search = location.search ?? '';
  const context = parseMaterialContext(search);
  const newContext = parseNewVisitContext(search);
  if (newContext === 'invalid' || (newContext && context)) return <main className="p-6"><p role="alert">新拜访客户引用无效，请从客户详情重新进入。</p><Link to="/customers">返回客户总览</Link></main>;
  if (context === 'invalid') return <main className="p-6"><p role="alert">原拜访材料引用不完整或无效，请从客户沟通记录重新进入。不会改为新建拜访。</p><Link to="/customers">返回客户总览</Link></main>;
  if (context) return <>
    <ExistingVisitRecording context={context} />
    {user && context.kind==="review" && context.taskId && context.resultId &&
      <div className="kp-workspace"><ArchiveEntry key={user.id+":"+search} kind="review" actorId={user.id}
        source={{...context.ref,taskId:context.taskId,summaryId:context.resultId}}/></div>}
  </>;
  return <NewVisitRecording key={`${user?.id ?? 0}:${location.key ?? 'direct'}:${search}`} context={newContext} />;
}

function NewVisitRecording({ context }: { context: NewVisitContext | null }) {
  const { user } = useAuth();
  const userId = user?.id ?? 0;
  const saveState = (value: ProcessState) => persistDraft(userId, value);
  const mounted = useRef(true);
  useEffect(() => { mounted.current = true; return () => { mounted.current = false; }; }, []);
  const clearSavedState = (id?: string) => { if (mounted.current) removeDraft(userId, id); };
  const location = useLocation();
  const navigationState = location.state;
  const contextKey = `${location.key ?? 'direct'}:${context?.customerGroupId ?? ''}:${context?.returnTo ?? ''}`;
  const { available: hasTeamAi, isLoading: aiLoading, isError: aiStateError, refetch: refreshAi } = useAiServiceStatus();
  // Try to restore saved state on mount
  const hasNavigationSource = !context && navigationState?.knowledgePackFrom !== undefined;
  const [bootState] = useState<RestoredDraft>(() => {
    const restored = restoreDraft(userId);
    if (hasNavigationSource && restored.state.handledContextKey !== contextKey) {
      return { ...restored, state: { ...restored.state,
        returnTo: returnDestination(navigationState.knowledgePackFrom).path, handledContextKey: contextKey } };
    }
    return restored;
  });
  const [state, setState] = useState<ProcessState>(bootState.state);
  const back = returnDestination(state.returnTo);
  const [transitionBusy, setTransitionBusy] = useState(false);
  const transitionLock = useRef(false);
  const changeTransitionBusy = useCallback((busy: boolean) => {
    transitionLock.current = busy;
    setTransitionBusy(busy);
  }, []);
  const audioSelection = useRef(0);
  const draftGeneration = useRef(0);
  const [dragOver, setDragOver] = useState(false);
  const [saving, setSaving] = useState(false);
  const [registeredVisitSlug, setRegisteredVisitSlug] = useState<string | null>(null);
  const [savedVisitSlug, setSavedVisitSlug] = useState<string | null>(null);
  const [streamText, setStreamText] = useState('');
  const [cancelNotice, setCancelNotice] = useState(() => bootState.interrupted ? interruptedNotice(bootState.interrupted)
    : bootState.state.audioFileInfo && !bootState.state.audioStorageId
      ? `上次选中的音频${bootState.state.audioFileInfo.name}尚未持久保存，请重新选择原音频。` : '');
  const abortRef = useRef<AbortController | null>(null);
  const transcribeAbortRef = useRef<AbortController | null>(null);
  const fileInputRef = useRef<HTMLInputElement>(null);
  const textFileInputRef = useRef<HTMLInputElement>(null);
  const materialSaveInFlight = useRef(false);
  const packSaveInFlight = useRef(false);
  const [reviewDraftSaveFailed, setReviewDraftSaveFailed] = useState(false);
  const utils = trpc.useUtils();
  const workspace = state.workspace ?? {};
  const projectMode = workspace.scope === "both" || workspace.scope === "project";
  const onlyProject = workspace.scope === "project";
  const projectReady = !projectMode || (!!workspace.projectName?.trim() &&
    (!onlyProject || !!state.customerGroupId) && (!workspace.target || workspace.target.customerGroupId === state.customerGroupId));
  const receipt = workspace.receipt;
  const [sample,setSample] = useState(false);
  const [draftEpoch,setDraftEpoch] = useState(0);
  const materialText = [state.mode === "audio" ? state.transcript?.text : state.textInput,workspace.supplement]
    .filter(part=>part?.trim()).join("\n\n");
  const patchWorkspace = (patch: Workspace) => update({ workspace: { ...workspace, ...patch } });

  const createFromPack = trpc.customer.createFromPack.useMutation({
    onSuccess: () => {
      utils.customer.list.invalidate();
      utils.customerGroup.getMaster.invalidate();
      utils.customerGroup.directory.invalidate();
      utils.customerGroup.list.invalidate();
    },
  });

  // Auto-save state to localStorage on every change
  const update = useCallback((partial: Partial<ProcessState>) => {
    if (!mounted.current) return;
    setState(prev => {
      if (!mounted.current) return prev;
      const next = { ...prev, ...partial };
      // Don't save if we're in saved state
      if (next.step !== 'saved') {
        if (!persistDraft(userId, next) && !next.error) {
          next.error = '浏览器无法保存当前草稿，材料仍在本页。请保留本页并释放存储空间后重试。';
        }
      }
      return next;
    });
  }, [userId]);

  const textFiles = useTextFiles(bootState.state, input => update({ ...input, file: null, audioStorageId: null, audioFileInfo: null }), userId);
  const replaceDraft = (draft: ProcessState) => {
    setSample(false);
    setDraftEpoch(epoch=>epoch+1);
    draftGeneration.current++;
    transcribeAbortRef.current?.abort();
    abortRef.current?.abort();
    audioSelection.current++;
    textFiles.replace(draft.textFiles, draft.textInput);
    setRegisteredVisitSlug(null); setSavedVisitSlug(null); setStreamText('');
    setCancelNotice(draft.audioFileInfo && !draft.audioStorageId && !draft.file
      ? `上次选中的音频${draft.audioFileInfo.name}尚未持久保存，请重新选择原音频。` : '');
    setReviewDraftSaveFailed(false); setState(draft);
  };
  useEffect(() => {
    let active = true;
    const selection = audioSelection.current;
    if (bootState.interrupted || hasNavigationSource) persistDraft(userId, bootState.state);
    if (bootState.state.audioStorageId) {
      void hydrateDraft(userId, bootState.state).then(draft => {
        if (active && audioSelection.current === selection) setState(previous => ({ ...previous, file: draft.file }));
      }).catch(failure => { if (active) setCancelNotice(failure instanceof Error ? failure.message : '原音频无法读取，请重新选择。'); });
    }
    return () => { active = false; audioSelection.current++; };
  }, [bootState, userId, hasNavigationSource]);

  // ── Mode Switch ─────────────────────────────────────────

  const switchMode = (mode: Mode) => {
    if (transitionLock.current || materialSaveInFlight.current || state.mode === mode) return;
    audioSelection.current++;
    textFiles.clear();
    setStreamText('');
    setCancelNotice('');
    setReviewDraftSaveFailed(false);
    // 仅清理上一种输入方式的材料及生成状态；客户归属与拜访信息由 update 保留并存入草稿。
    update({
      step: 'upload', mode, file: null, transcript: null, textInput: '',
      rawResponse: '', parsedJson: null, error: '', materialSubmissionId: null,
      textFileName: null, textFileStatus: null, textFiles: [], reviewNumberDrafts: {}, audioStorageId: null, audioFileInfo: null,
    });
  };

  // ── File Upload (Audio) ─────────────────────────────────

  const handleAudioFileSelect = useCallback(async (file: File) => {
    if (transitionLock.current || materialSaveInFlight.current || packSaveInFlight.current) return;
    const validTypes = [
      'audio/wav', 'audio/mp3', 'audio/mpeg', 'audio/ogg', 'audio/flac',
      'audio/aac', 'audio/mp4', 'audio/m4a', 'audio/webm', 'video/mp4',
    ];
    const validExts = ['.wav', '.mp3', '.ogg', '.flac', '.aac', '.m4a', '.mp4', '.webm'];
    const isValidType = validTypes.includes(file.type);
    const isValidExt = validExts.some(ext => file.name.toLowerCase().endsWith(ext));

    if (!isValidType && !isValidExt) {
      update({ error: '不支持的文件格式。请上传 wav, mp3, ogg, flac, aac, m4a, mp4 格式的音频文件。' });
      return;
    }
    if (file.size > 10 * 1024 * 1024) {
      update({ error: '文件大小超过 10MB 限制。' });
      return;
    }
    const audioStorageId = createBusinessId();
    const audioFileInfo = { name: file.name, size: file.size, lastModified: file.lastModified };
    const pending = { ...state, mode:"audio" as const, file, audioStorageId, audioFileInfo, error: '' };
    if (!persistDraft(userId, pending)) {
      setCancelNotice('浏览器无法保存新的音频选择，当前草稿和原音频已保留。请释放存储空间后重新选择。');
      return;
    }
    const selection = ++audioSelection.current;
    setState(pending);
    try {
      await storeDraftFile(userId, file, audioStorageId);
      if (selection !== audioSelection.current) return;
      update({ file, audioStorageId, audioFileInfo, error: '' });
    } catch {
      if (selection !== audioSelection.current) return;
      update({ file, audioStorageId: null, audioFileInfo, error: '' });
      setCancelNotice(`浏览器未能持久保存音频${file.name}，文件仍在本页。请保留本页，释放存储空间后重新选择。`);
    }
  }, [state, update, userId]);

  const handleRemoveAudio = () => {
    if (transitionLock.current) return;
    const cleared = { ...state, file: null, audioStorageId: null, audioFileInfo: null, error: '' };
    if (!persistDraft(userId, cleared)) {
      setCancelNotice('浏览器未能保存移除操作，原音频仍保留在当前草稿中。请释放存储空间后重试。');
      return;
    }
    audioSelection.current++;
    setState(cleared);
    setCancelNotice('');
    if (fileInputRef.current) fileInputRef.current.value = '';
  };

  const handleAudioDrop = useCallback((e: React.DragEvent) => {
    e.preventDefault();
    if (transitionLock.current) return;
    setDragOver(false);
    const file = e.dataTransfer.files[0];
    if (file) handleAudioFileSelect(file);
  }, [handleAudioFileSelect]);

  // ── File Upload (Text) ──────────────────────────────────

  const handleTextFileSelect = (files: File[]) => {
    if (!transitionLock.current && !materialSaveInFlight.current && !packSaveInFlight.current) textFiles.append(files);
  };

  const chooseMaterials = (files:File[]) => {
    if (!files.length || transitionLock.current || saving) return;
    const audio = files.filter(file=>/\.(wav|mp3|ogg|flac|aac|m4a|mp4|webm)$/i.test(file.name));
    if (state.file || state.transcript || (audio.length && (files.length!==1 || state.textFiles.length))) {
      update({error:"当前支持多份文字或单份录音。请先移除原材料，或将转写结果转为文字。"});
      return;
    }
    if (audio.length) { void handleAudioFileSelect(audio[0]); return; }
    if (state.mode!=="text") switchMode("text");
    handleTextFileSelect(files);
  };

  const handleTextDrop = (e: React.DragEvent) => {
    e.preventDefault();
    if (transitionLock.current) return;
    setDragOver(false);
    handleTextFileSelect(Array.from(e.dataTransfer.files));
  };

  // ── Step 1: Transcribe (Audio mode) ─────────────────────

  const handleTranscribe = async () => {
    if (transitionLock.current || !state.file) return;
    if (!hasTeamAi) {
      update({ error: 'AI服务暂不可用，请联系管理员。' });
      return;
    }
    setCancelNotice('');
    update({ step: 'transcribing', error: '' });
    const controller = new AbortController();
    transcribeAbortRef.current = controller;
    const generation = draftGeneration.current;
    const currentRequest = () => mounted.current && generation === draftGeneration.current
      && transcribeAbortRef.current === controller;

    try {
      const result = await transcribeAudio(state.file, {
        model: 'seed-asr-2.0',
        language: 'zh',
        responseFormat: 'verbose_json',
        signal: controller.signal,
      });
      if (currentRequest()) update({ step: 'upload', transcript: result, textInput: result.text });
    } catch (err: unknown) {
      if (!currentRequest()) return;
      if (isCancelledError(err)) {
        update({ step: 'upload', error: '' });
        setCancelNotice('已取消转写：录音文件仍保留，可重新开始。');
      } else {
        const msg = err instanceof Error ? err.message : '转写失败';
        update({ step: 'upload', error: msg });
      }
    } finally {
      if (transcribeAbortRef.current === controller) transcribeAbortRef.current = null;
    }
  };

  const handleCancelTranscribe = () => {
    transcribeAbortRef.current?.abort();
  };

  // 离开页面时中止仍在等待的转写/生成请求，避免后台连接长时间占用。
  useEffect(() => {
    return () => {
      transcribeAbortRef.current?.abort();
      abortRef.current?.abort();
    };
  }, []);

  // ── Step 2: AI Process ──────────────────────────────────

  const handleProcess = async () => {
    if (transitionLock.current) return;
    if (state.mode === 'text' && state.textFileStatus !== null) return;
    if (materialText.length > MAX_VISIT_MATERIAL_LENGTH) {
      update({ error: '正文超过长度限制，请缩短后再生成。' });
      return;
    }
    let transcriptText = materialText;
    if (!projectReady) return update({error:"请核对项目和客户的关联。"});
    if (!workspace.materials && !transcriptText.trim()) {
      update({ error: state.mode === 'audio' ? '请先完成语音转写。' : '请输入或上传转写文字内容。' });
      return;
    }
    if (!state.customerName.trim()) {
      update({ error: '请输入客户名称。' });
      return;
    }
    // 行业是保存时的必填项；在创建 AbortController、发出模型请求前拦截，避免生成后才要求补填。
    if (!onlyProject && !state.customerIndustry.trim()) {
      update({ error: '请选择客户行业。' });
      return;
    }
    setStreamText('');
    setCancelNotice('');
    const controller = new AbortController();
    abortRef.current = controller;
    const generation = draftGeneration.current;
    const currentRequest = () => mounted.current && generation === draftGeneration.current
      && abortRef.current === controller;
    update({ step: 'processing', error: '' });

    try {
      if (workspace.materials) {
        const {draftId,refs,contentDigest}=workspace.materials;
        const verified=await utils.client.knowledgePack.materials.analyze.mutate({draftId,refs});
        if (!currentRequest()) return;
        controller.signal.throwIfAborted();
        if (verified.contentDigest!==contentDigest) throw Error("材料已变化，请重新核对");
        transcriptText=verified.content;
      }
      const response = await processTranscript(transcriptText, {
        instruction:workspace.instruction?.trim(),
        workspace: projectMode ? { projectName: workspace.projectName!, onlyProject } : undefined,
        customerName: state.customerName,
        customerIndustry: state.customerIndustry,
        participants: state.participants,
        visitNumber: state.visitNumber,
        visitPurpose: state.visitPurpose,
        onProgress: (accumulated) => { if (currentRequest()) setStreamText(accumulated); },
        signal: controller.signal,
      });

      if (!currentRequest()) return;
      const json = extractJsonFromResponse(response);
      const pack = reviewRecord(json) ? { ...json } : null;
      if (projectMode && pack) { delete pack.projectChanges; delete pack.projectItems; }
      update({
        workspace: projectMode && reviewRecord(json) ? {
          ...workspace, requestId: createBusinessId(), archive:undefined,
          ...projectSuggestions(json.projectChanges, transcriptText, workspace.target,json.projectItems),
        } : { ...workspace, requestId:createBusinessId(), omitted:[], archive:undefined },
        step: 'review',
        rawResponse: response,
        parsedJson: projectMode && pack ? (onlyProject ? {} : pack) : json,
        reviewNumberDrafts: {},
        error: json ? '' : 'AI 返回的内容无法解析为有效 JSON，建议点击“重新处理”重试，或查看原始响应手动处理。',
      });
    } catch (err: unknown) {
      if (!currentRequest()) return;
      if (isCancelledError(err)) {
        const generated = streamText.length;
        update({ step: 'upload', error: '' });
        setCancelNotice(
          generated > 0
            ? `已取消生成。本次模型已输出 ${generated} 字后中止，你可以稍后重试。`
            : '已取消生成。',
        );
      } else {
        const msg = err instanceof Error ? err.message : 'AI 处理失败';
        update({ step: 'upload', error: msg });
      }
    } finally {
      if (currentRequest()) setStreamText('');
      if (abortRef.current === controller) abortRef.current = null;
    }
  };

  const handleCancelProcess = () => {
    abortRef.current?.abort();
  };

  // ── Step 3: Save ────────────────────────────────────────

  const handleReviewEdit = (parsedJson: object, reviewNumberDrafts: Record<string, string>) => {
    const edited = { ...state, parsedJson, reviewNumberDrafts, workspace:{...workspace,archive:undefined} };
    setReviewDraftSaveFailed(!saveState(edited));
    setState(edited);
  };

  const lookupSubmission = async () => {
    const requestId=workspace.requestId;
    if (!requestId || state.materialSubmissionId!==requestId || transitionLock.current || packSaveInFlight.current) return;
    packSaveInFlight.current=true;
    setSaving(true);
    try {
      const available=await utils.client.knowledgePack.availability.query();
      if (!available.review) return update({error:"独立回执尚未启用。可保留当前内容，用原提交号重试保存。"});
      const saved=await utils.client.knowledgePack.getReceipt.query({requestId});
      if (!saved) return update({error:"未查到本次提交的回执，请核对后用原提交号重试。"});
      if (!("submission" in saved) || saved.requestId!==requestId ||
        (state.customerGroupId!=null && state.customerGroupId!==saved.customerGroupId) ||
        (workspace.target && saved.projectId!==null && workspace.target.id!==saved.projectId))
        return update({error:"回执与当前客户或项目不一致，未更改草稿。"});
      update({step:"saved",error:"",workspace:{...workspace,receipt:{
        slug:saved.slug,projectId:saved.projectId,customerCount:saved.fields.length,
        projectCount:saved.itemRefs.length,archiveCount:saved.facts.length,
      }}});
      clearSavedState(requestId);
      void utils.invalidate();
    } catch {
      update({error:"暂时无法读取回执，请核对账号和访问权限后重试。"});
    } finally {
      packSaveInFlight.current=false;
      setSaving(false);
    }
  };

  const handleAdopt = async () => {
    if (transitionLock.current || packSaveInFlight.current || !workspace.requestId || !reviewRecord(state.parsedJson)) return;
    const data = Object.fromEntries(Object.entries(state.parsedJson).filter(([k]) => !workspace.omitted?.includes(k)));
    const project = projectPayload(workspace,materialText);
    if (project?.items?.some(item=>!item.text.trim() || (item.kind==="task" && !item.requirement)))
      return update({error:"请填写选中条目，并为每项任务关联需求。"});
    const saveVisit = !onlyProject && Object.keys(data).length > 0;
    if (!saveVisit && !project) return update({ error: "请先选择要采纳的变化" });
    if (project && Object.values(project.changes).some(v => !v?.trim()))
      return update({ error: "请填写选中的项目字段，或取消勾选" });
    const customerGroupId = state.customerGroupId ?? undefined;
    if (!saveVisit && !customerGroupId) return update({ error: "新项目需要一并采纳新客户信息" });
    const requestId = workspace.requestId;
    if (!saveState({...state,materialSubmissionId:requestId})) return update({error:"无法保存提交号，请释放浏览器空间后重试。"});
    update({materialSubmissionId:requestId});
    packSaveInFlight.current = true;
    setSaving(true);
    try {
      let text=materialText;
      if (workspace.materials) {
        const {draftId,refs,contentDigest}=workspace.materials;
        const verified=await utils.client.knowledgePack.materials.preview.mutate({draftId,refs,visit:null});
        if (verified.contentDigest!==contentDigest) throw Error("材料已变化，请重新核对");
        text=verified.content;
      }
      const result = await utils.client.knowledgePack.adopt.mutate({
        requestId:workspace.requestId,customerGroupId,materials:workspace.materials,
        project:project ? {...project,sourceText:text} : undefined,
        visit: saveVisit ? {
          slug: workspace.requestId, customerGroupId, name: state.customerName, industry: state.customerIndustry,
          summary: typeof data.customer_summary === "string" ? data.customer_summary : "",
          data, visitNumber: state.visitNumber, visitPurpose: state.visitPurpose,
          visitAt: state.visitAt ? Math.floor(new Date(state.visitAt).getTime()/1000) : undefined,
          archive:workspace.archive, participants:state.participants, transcriptText:text,
          transcriptSource: state.mode === "audio" ? "upload" : "paste",
        } : undefined,
      });
      update({ step: "saved", error: "", workspace: { ...workspace, receipt: {
        slug: result.slug, projectId: result.projectId,
        archiveCount:saveVisit ? workspace.archive?.choices.length : undefined,
        customerCount: saveVisit ? Object.keys(data).length : 0,
        projectCount: result.itemRefs.length,
      } } });
      clearSavedState(requestId);
      void utils.invalidate();
    } catch (cause) {
      update({ error: cause instanceof Error ? cause.message : "采纳失败，请核对后重试" });
    } finally {
      packSaveInFlight.current = false;
      setSaving(false);
    }
  };

  const handleSave = async () => {
    if (transitionLock.current || packSaveInFlight.current || !reviewRecord(state.parsedJson) || !Object.keys(state.parsedJson).length || !state.customerName) return;
    if (invalidReviewNumbers(state.reviewNumberDrafts)) return;
    if (!state.customerIndustry) {
      update({ error: '请选择客户行业' });
      return;
    }
    if (!state.visitNumber || state.visitNumber < 1) {
      update({ error: '请填写第几次拜访' });
      return;
    }
    const chosen = Object.fromEntries(Object.entries(state.parsedJson).filter(([key])=>!workspace.omitted?.includes(key)));
    if (!Object.keys(chosen).length) return update({error:"请先选择要采纳的变化"});
    const saveId = workspace.requestId ?? state.materialSubmissionId ?? createBusinessId();
    update({ materialSubmissionId: saveId });
    packSaveInFlight.current = true;
    setSaving(true);

    const summary = typeof chosen.customer_summary==="string" ? chosen.customer_summary : "";

    // v2.1：取出原稿文本，随材料包一起上传给后端（用于拜访总结/环比分析）
    const transcriptText = materialText;
    const visitAtSec = state.visitAt
      ? Math.floor(new Date(state.visitAt).getTime() / 1000)
      : undefined;

    try {
      const result = await createFromPack.mutateAsync({
        slug:saveId, requestId:saveId, archive:workspace.archive,
        name: state.customerName,
        industry: state.customerIndustry || '未知行业',
        summary,
        data: chosen,
        userId: user?.id,
        visitNumber: state.visitNumber,
        visitPurpose: state.visitPurpose,
        participants:state.participants, transcriptText: transcriptText.trim() || undefined,
        transcriptSource: state.mode === 'audio' ? 'upload' : 'paste',
        customerGroupId: state.customerGroupId ?? undefined,
        newCustomerGroupName: state.customerGroupId == null ? state.customerName.trim() : undefined,
        visitAt: visitAtSec,
      });
      setSavedVisitSlug(result.slug);
      update({ step: 'saved', error: '' });
      clearSavedState(saveId);
      if (result.analysisTaskId) {
        setCancelNotice('材料包已保存，AI 正在后台生成本次拜访总结与环比分析，稍后可在客户详情页查看');
      }
    } catch (err: unknown) {
      const msg = err instanceof Error ? err.message : '保存失败';
      update({ error: `保存到数据库失败: ${msg}` });
    } finally {
      packSaveInFlight.current = false;
      setSaving(false);
    }
  };

  const handleSaveMaterials = async () => {
    if (transitionLock.current || materialSaveInFlight.current || state.textFileStatus === 'reading') return;
    if (state.textFileStatus === 'invalid') {
      update({ error: '当前文件无法读取，请重新选择文件或修正正文。' });
      return;
    }
    if (!state.customerName.trim() || !materialText.trim()) {
      update({ error: '请选择客户或填写新客户名称，并粘贴正文或上传可读文件。' });
      return;
    }
    if (materialText.length > MAX_VISIT_MATERIAL_LENGTH) {
      update({ error: '正文超过长度限制，请缩短后再保存。' });
      return;
    }
    const visitAt = state.visitAt ? Math.floor(new Date(state.visitAt).getTime() / 1000) : undefined;
    if (visitAt !== undefined && (!Number.isFinite(visitAt) || state.visitAt > visitAtMaxValue())) {
      update({ error: '请填写有效且不晚于当前时间的拜访时间。' });
      return;
    }
    const materialSubmissionId = state.materialSubmissionId ?? createBusinessId();
    const draft = { ...state, materialSubmissionId, error: '' };
    const fullDraftSaved = saveState(draft);
    // 大文件可能放不进草稿；保留同一提交标识，重新提供原文即可安全重试。
    if (!fullDraftSaved && !saveState({
      ...draft, textInput: '', textFiles: [], transcript: null, rawResponse: '', parsedJson: null,
      error: draft.textFileName
        ? '浏览器仅保留了拜访信息。请重新选择同名原文件，再重试本次登记。'
        : '浏览器仅保留了拜访信息。请重新粘贴原文，再重试本次登记。',
    })) {
      update({ error: '浏览器无法保存本次登记的重试信息。请保留本页输入，释放浏览器存储空间或允许网站存储后重试。' });
      return;
    }
    update({ materialSubmissionId, error: '' });
    materialSaveInFlight.current = true;
    setSaving(true);
    try {
      const result = await utils.client.customer.saveVisitMaterials.mutate({
        submissionId: materialSubmissionId,
        customerGroupId: state.customerGroupId ?? undefined,
        newCustomerName: state.customerGroupId == null ? state.customerName.trim() : undefined,
        visitAt,
        visitNumber: state.visitNumber,
        visitPurpose: state.visitPurpose.trim() || undefined,
        participants: state.participants.trim() || undefined,
        content: materialText,
        fileName: workspace.supplement?.trim() ? undefined : state.textFileName ?? undefined,
      });
      setRegisteredVisitSlug(result.slug);
      setSavedVisitSlug(result.slug);
      update({ step: 'saved', customerName: result.customerName });
      clearSavedState(materialSubmissionId);
      void utils.customer.list.invalidate();
      void utils.customer.listByName.invalidate();
      void utils.customerGroup.list.invalidate();
      void utils.customerGroup.getMaster.invalidate();
      void utils.customerGroup.directory.invalidate();
    } catch (error) {
      const message = error instanceof Error ? error.message : '保存资料失败，请重试。';
      update({ error: fullDraftSaved ? message : `${message} 如需刷新，请保留原文件或复制正文以便重试。` });
    } finally {
      materialSaveInFlight.current = false;
      setSaving(false);
    }
  };

  const handleReset = () => {
    textFiles.clear();
    audioSelection.current++;
    setRegisteredVisitSlug(null); setSavedVisitSlug(null);
    setState({ ...initialState, returnTo: state.returnTo, handledContextKey: contextKey });
    clearSavedState();
  };

  // 解析失败/需要调整时回到输入页重试：保留客户信息与材料，只清空上一次模型结果。
  const handleRetry = () => {
    if (packSaveInFlight.current) return;
    setStreamText('');
    setReviewDraftSaveFailed(false);
    update({ step: 'upload', error: '', rawResponse: '', parsedJson: null, reviewNumberDrafts: {} });
    setCancelNotice('已保留客户信息与材料，可直接重新生成客户知识包。');
  };

  const canProcess = (!!workspace.materials || (state.mode === 'audio'
    ? !!state.transcript?.text
    : !!materialText.trim()))
    && !!state.customerName.trim()
    && projectReady && (onlyProject || !!state.customerIndustry.trim())
    && state.visitNumber > 0 && materialText.length <= MAX_VISIT_MATERIAL_LENGTH;

  const processDisabledReason = materialText.length > MAX_VISIT_MATERIAL_LENGTH ? "正文超过长度限制，请缩短后再生成。" : !projectReady ? '请选择关联客户并填写或选择项目。' : !hasTeamAi
    ? 'AI 服务暂不可用，请联系管理员后再生成。'
    : !workspace.materials && state.mode === 'audio' && !state.transcript?.text
      ? '请先上传录音并完成语音转写，再生成客户知识包。'
      : !workspace.materials && state.mode === 'text' && !materialText.trim()
        ? '请先粘贴或上传转写文字，再生成客户知识包。'
        : !state.customerName.trim()
          ? '请填写客户名称。'
          : !onlyProject && !state.customerIndustry.trim()
            ? '请选择客户行业。'
            : '';

  const savedVisitPath = savedVisitSlug && state.customerGroupId != null
    ? `/customers/${encodeURIComponent(state.customerName)}?${new URLSearchParams({ groupId: String(state.customerGroupId), view: 'visits', visit: savedVisitSlug })}`
    : savedVisitSlug ? `/customers/${encodeURIComponent(savedVisitSlug)}` : '/customers';

  const hint = onlyProject ? "从本次资料整理项目变化，保留原有客户关系。" : projectMode
    ? "从一次沟通中整理客户和项目信息，核对后采纳。"
    : "将本次沟通资料整理成客户知识包，核对后保存；也可先保存资料，稍后处理。";
  const draftSaved = !reviewDraftSaveFailed && !state.error && !!(state.customerName || materialText || state.file);
  if (sample) return <div className="kp-workspace"><SampleReview scope="customer" close={()=>setSample(false)}/></div>;

  // ── Render ──────────────────────────────────────────────

  return (
    <div className="kp-workspace space-y-5">
      <RecordingDraftTransitions key={contextKey} userId={userId} state={state} context={context} contextKey={contextKey}
        blocked={saving || state.step === 'processing' || state.step === 'transcribing'} onReplace={replaceDraft} onBusy={changeTransitionBusy} />
      <fieldset disabled={transitionBusy} className="contents" aria-label="拜访资料录入">
      {(!projectMode || state.step!=="upload") && <IntakeHeader back={back} saved={draftSaved} hint={hint}
        step={state.step==="saved" ? 2 : state.step==="review" || state.step==="processing" ? 1 : 0}/>}

      {/* API Key Warning */}
      {!hasTeamAi && !aiLoading && (
        <Card className="border-orange-200 bg-orange-50/50">
          <CardContent className="p-4 flex items-center gap-3">
            <Key className="w-5 h-5 text-orange-500 flex-shrink-0" />
            <div className="flex-1">
              <p className="text-sm text-orange-800">{aiStateError ? 'AI服务状态获取失败，请重试' : 'AI服务暂不可用，请联系管理员'}</p>
              <p className="text-xs text-orange-600">已填写的内容保留，无需配置个人Key。</p>
            </div>
            <button
              onClick={() => void refreshAi()}
              className="inline-flex items-center gap-1 px-3 py-1.5 bg-orange-100 text-orange-700 text-xs rounded-lg hover:bg-orange-200 transition-colors"
            >
              重试 <ChevronRight className="w-3 h-3" />
            </button>
          </CardContent>
        </Card>
      )}

      {state.step==="upload" && !projectMode && <ScopePicker value={workspace} update={patchWorkspace} disabled={saving}/>}

      {/* Error */}
      {state.error && !(projectMode && state.step==="upload") && (
        <Card className="border-red-200 bg-red-50/50">
          <CardContent className="p-4 flex items-start gap-3">
            <AlertCircle className="w-5 h-5 text-red-500 flex-shrink-0 mt-0.5" />
            <p role="alert" className="text-sm text-red-700">{state.error}</p>
          </CardContent>
        </Card>
      )}

      {/* Cancel notice */}
      {cancelNotice && !state.error && (
        <Card className="border-zinc-200 bg-zinc-50/50">
          <CardContent className="p-4 flex items-start gap-3">
            <AlertCircle className="w-5 h-5 text-zinc-400 flex-shrink-0 mt-0.5" />
            <div className="flex-1">
              <p className="text-sm text-zinc-600">{cancelNotice}</p>
            </div>
            <button
              type="button"
              onClick={() => setCancelNotice('')}
              className="text-zinc-400 hover:text-zinc-600"
            >
              <X className="w-4 h-4" />
            </button>
          </CardContent>
        </Card>
      )}

      {/* ═══════════════════════════════════════════ */
      /*  MODE: UPLOAD                              */}
      {/* ═══════════════════════════════════════════ */}
      {state.step === "upload" && projectMode && <IntakeWorkspace key={draftEpoch} back={back} hint={hint}
        draftSaved={draftSaved} state={state} saving={saving || transitionBusy} hasTeamAi={hasTeamAi}
        update={patch=>update(patch.file===null ? {...patch,audioStorageId:null,audioFileInfo:null} : patch)}
        removeAudio={handleRemoveAudio} maxTime={visitAtMaxValue()} switchMode={switchMode}
        textFiles={textFiles} chooseMaterials={chooseMaterials} handleTranscribe={handleTranscribe}
        canProcess={canProcess} processDisabledReason={processDisabledReason}
        handleProcess={handleProcess} handleSaveMaterials={handleSaveMaterials}/>}
      {state.step === 'upload' && !projectMode && (
        <div className="kp-split min-w-0">
          {/* Metadata Form */}
          <Card className="h-fit min-w-0">
            <CardContent className="p-5 space-y-4">
              <h2 className="text-sm font-semibold text-zinc-900">客户与本次拜访</h2>
              <div className="grid sm:grid-cols-2 gap-4">
                <CustomerIdentityFields value={state} disabled={saving} onChange={patch => update({
                  ...patch, ...(patch.customerGroupId !== undefined && patch.customerGroupId !== state.customerGroupId
                    ? { workspace: { ...workspace, target: undefined, projectName: "" } } : {}),
                })} />
                <div>
                  <label className="block text-sm font-medium text-[#3f3f46] mb-1.5">
                    第几次拜访 <span className="text-red-500">*</span>
                  </label>
                  <select
                    disabled={saving}
                    value={state.visitNumber}
                    onChange={e => update({ visitNumber: parseInt(e.target.value) || 1 })}
                    className={formSelectClass}
                  >
                    {[1,2,3,4,5,6,7,8,9,10].map(n => (
                      <option key={n} value={n}>第 {n} 次拜访</option>
                    ))}
                  </select>
                </div>
                <div>
                  <label className="block text-sm font-medium text-[#3f3f46] mb-1.5">
                    补充说明 <span className="text-[#a1a1aa]">(可选)</span>
                  </label>
                  <Input
                    disabled={saving}
                    value={state.visitPurpose}
                    onChange={e => update({ visitPurpose: e.target.value })}
                    placeholder="例如：技术交流、首次破冰、Demo演示..."
                  />
                </div>
                <div>
                  <label className="block text-sm font-medium text-[#3f3f46] mb-1.5">
                    拜访时间 <span className="text-[#a1a1aa]">(先保存资料时可留空)</span>
                  </label>
                  <Input
                    disabled={saving}
                    type="datetime-local"
                    value={state.visitAt}
                    max={visitAtMaxValue()}
                    onChange={e => update({ visitAt: e.target.value })}
                  />
                </div>
              </div>
              <div>
                <label className="block text-sm font-medium text-[#3f3f46] mb-1.5">参会角色</label>
                <Input
                  disabled={saving}
                  value={state.participants}
                  onChange={e => update({ participants: e.target.value })}
                  placeholder="例如：客户CTO、我方FDE"
                />
              </div>
              {state.customerGroupId && <SupplementLink groupId={state.customerGroupId}/>}
              {!!workspace.supplement && <label className="block">补充文字
                <textarea value={workspace.supplement} className="w-full rounded-md border p-2"
                  onChange={event=>patchWorkspace({supplement:event.target.value})}/></label>}
              <button type="button" className="kp-link" disabled={saving || state.textFileStatus==="reading"}
                onClick={()=>setSample(true)}>预览内置样例</button>
            </CardContent>
          </Card>

          <div className="min-w-0 space-y-5">
            <div><h2 className="text-sm font-semibold text-zinc-900">添加拜访资料</h2><p className="mt-1 text-xs leading-5 text-zinc-500">可上传多份文字资料，或使用录音转写。切换输入方式前请保留原材料。</p></div>
          {/* Mode Switcher */}
          <Card>
            <CardContent className="p-5">
              <p className="text-xs text-[#71717a] mb-3 font-medium">选择输入方式</p>
              <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                <button
                  onClick={() => switchMode('audio')}
                  className={`flex items-center gap-3 p-4 rounded-xl border-2 transition-all text-left ${
                    state.mode === 'audio'
                      ? 'border-[#ed1c24] bg-red-50'
                      : 'border-[#e4e4e7] hover:border-[#ed1c24]/50'
                  }`}
                >
                  <div className={`w-10 h-10 rounded-lg flex items-center justify-center ${
                    state.mode === 'audio' ? 'bg-[#ed1c24] text-white' : 'bg-zinc-100 text-zinc-500'
                  }`}>
                    <Mic className="w-5 h-5" />
                  </div>
                  <div>
                    <p className="text-sm font-medium text-[#18181b]">上传录音文件</p>
                    <p className="text-xs text-[#71717a]">自动语音转写 + AI 处理</p>
                  </div>
                </button>
                <button
                  onClick={() => switchMode('text')}
                  className={`flex items-center gap-3 p-4 rounded-xl border-2 transition-all text-left ${
                    state.mode === 'text'
                      ? 'border-[#ed1c24] bg-red-50'
                      : 'border-[#e4e4e7] hover:border-[#ed1c24]/50'
                  }`}
                >
                  <div className={`w-10 h-10 rounded-lg flex items-center justify-center ${
                    state.mode === 'text' ? 'bg-[#ed1c24] text-white' : 'bg-zinc-100 text-zinc-500'
                  }`}>
                    <Type className="w-5 h-5" />
                  </div>
                  <div>
                    <p className="text-sm font-medium text-[#18181b]">上传转写文字</p>
                    <p className="text-xs text-[#71717a]">直接 AI 处理，跳过转写</p>
                  </div>
                </button>
              </div>
            </CardContent>
          </Card>

          {/* ═══ Audio Mode ═══ */}
          {state.mode === 'audio' && (
            <Card>
              <CardContent className="p-6 space-y-5">
                {/* Audio Drop Zone */}
                {!state.transcript && (
                  <div
                    onDrop={handleAudioDrop}
                    onDragOver={e => { e.preventDefault(); if (!transitionLock.current) setDragOver(true); }}
                    onDragLeave={() => setDragOver(false)}
                    onClick={() => fileInputRef.current?.click()}
                    className={`relative border-2 border-dashed rounded-2xl p-10 text-center cursor-pointer transition-all ${
                      dragOver
                        ? 'border-[#ed1c24] bg-red-50/50'
                        : 'border-[#e4e4e7] hover:border-[#ed1c24] hover:bg-[#fafafa]'
                    }`}
                  >
                    <input
                      ref={fileInputRef}
                      type="file"
                      accept=".wav,.mp3,.ogg,.flac,.aac,.m4a,.mp4,.webm,audio/*,video/*"
                      onChange={e => {
                        const f = e.target.files?.[0];
                        if (f) handleAudioFileSelect(f);
                      }}
                      className="hidden"
                    />
                    <div className="w-14 h-14 bg-red-50 rounded-2xl flex items-center justify-center mx-auto mb-4">
                      <Upload className="w-7 h-7 text-[#ed1c24]" />
                    </div>
                    <p className="text-sm font-medium text-[#18181b] mb-1">点击或拖拽上传音频文件</p>
                    <p className="text-xs text-[#71717a]">支持 wav, mp3, ogg, flac, aac, m4a, mp4 格式，最大 10MB</p>
                  </div>
                )}

                {/* File info */}
                {state.file && !state.transcript && (
                  <div className="flex items-center gap-3 p-3 bg-[#fafafa] rounded-lg border border-[#f4f4f5]">
                    <FileAudio className="w-5 h-5 text-[#ed1c24]" />
                    <div className="flex-1 min-w-0">
                      <p className="text-sm font-medium text-[#18181b] truncate">{state.file.name}</p>
                      <p className="text-xs text-[#71717a]">{(state.file.size / 1024 / 1024).toFixed(2)} MB</p>
                    </div>
                    <button aria-label="移除音频"
                      onClick={e => {
                        e.stopPropagation();
                        handleRemoveAudio();
                      }}
                      className="p-1 rounded hover:bg-black/5 text-[#a1a1aa]"
                    >
                      <X className="w-4 h-4" />
                    </button>
                  </div>
                )}

                {/* Transcribe button */}
                {state.file && !state.transcript && (
                  <button
                    onClick={handleTranscribe}
                    disabled={!state.customerName.trim() || !hasTeamAi}
                    className="w-full inline-flex items-center justify-center gap-2 px-5 py-3 bg-[#ed1c24] text-white text-sm font-medium rounded-lg hover:bg-[#d00018] transition-colors disabled:opacity-50 disabled:cursor-not-allowed"
                  >
                    <Mic className="w-4 h-4" />
                    开始语音转写
                  </button>
                )}

                {/* Transcript preview */}
                {state.transcript && (
                  <div className="space-y-4">
                    <div className="flex items-center justify-between">
                      <h3 className="text-sm font-semibold text-[#18181b] flex items-center gap-2">
                        <CheckCircle className="w-4 h-4 text-green-500" />
                        转写完成
                      </h3>
                      <span className="text-xs text-[#71717a]">
                        时长：{(state.transcript.duration / 1000).toFixed(1)}s
                        {state.transcript.segments && ` · ${state.transcript.segments.length} 片段`}
                      </span>
                    </div>
                    <div className="p-4 bg-[#fafafa] rounded-lg border border-[#f4f4f5] max-h-64 overflow-y-auto">
                      <p className="text-sm text-[#3f3f46] leading-relaxed whitespace-pre-wrap">
                        {state.transcript.text}
                      </p>
                    </div>
                    {state.transcript.segments && state.transcript.segments.length > 0 && (
                      <details className="text-sm">
                        <summary className="cursor-pointer text-[#ed1c24] hover:underline text-xs">
                          查看分段详情 ({state.transcript.segments.length} 段)
                        </summary>
                        <div className="mt-3 space-y-2 max-h-48 overflow-y-auto">
                          {state.transcript.segments.map((seg, i) => (
                            <div key={i} className="p-2 bg-[#fafafa] rounded border border-[#f4f4f5] text-xs">
                              <div className="flex items-center gap-2 text-[#a1a1aa] mb-1">
                                <span>{(seg.start / 1000).toFixed(1)}s</span>
                                {seg.speaker && <span className="px-1.5 py-0.5 bg-red-50 text-red-600 rounded">{seg.speaker}</span>}
                              </div>
                              <p className="text-[#3f3f46]">{seg.text}</p>
                            </div>
                          ))}
                        </div>
                      </details>
                    )}
                  </div>
                )}

                {/* Process button：音频模式始终可见，未完成转写或信息不全时禁用并说明原因 */}
                <button
                  onClick={handleProcess}
                  disabled={!canProcess || !hasTeamAi}
                  className={processCtaClass}
                >
                  <Sparkles className="w-4 h-4" />
                  {projectMode ? "下一步：预览与核对" : "使用 AI 生成客户知识包"}
                </button>
                {(!canProcess || !hasTeamAi) && processDisabledReason && (
                  <p data-testid="process-cta-reason" className="text-center text-xs text-[#71717a]">
                    {processDisabledReason}
                  </p>
                )}
              </CardContent>
            </Card>
          )}

          {/* ═══ Text Mode ═══ */}
          {state.mode === 'text' && (
            <Card>
              <CardContent className="p-6 space-y-5">
                {/* Text file upload */}
                <div className="flex items-center gap-3">
                  <button
                    type="button"
                    onClick={() => textFileInputRef.current?.click()}
                    disabled={saving}
                    className="inline-flex items-center gap-2 px-4 py-2 border border-[#e4e4e7] text-[#3f3f46] text-sm rounded-lg hover:bg-[#fafafa] transition-colors"
                  >
                    <Upload className="w-4 h-4" />
                    上传文字文件
                  </button>
                  <input
                    ref={textFileInputRef}
                    type="file"
                    accept=".txt,.md,.doc,.docx"
                    multiple
                    aria-label="上传文字文件"
                    onChange={e => {
                      const files = Array.from(e.target.files ?? []);
                      e.target.value = '';
                      handleTextFileSelect(files);
                    }}
                    className="hidden"
                  />
                  <span className="text-xs text-[#a1a1aa]">支持 txt, md, doc, docx 格式</span>
                </div>

                <p className="text-xs text-zinc-500">可多选或继续追加，每份不超过 5MB，合并正文不超过 {MAX_VISIT_MATERIAL_LENGTH} 字符。重新选择会替换失败项。</p>
                {state.textFiles.length > 0 && (
                  <ul aria-label="已选文字文件" aria-live="polite" className="space-y-2">
                    {state.textFiles.map(file => (
                      <li key={file.id} className="flex min-w-0 items-center gap-3 rounded-lg border border-zinc-100 bg-zinc-50 p-3">
                        <FileText aria-hidden="true" className="h-5 w-5 shrink-0 text-[#ed1c24]" />
                        <div className="min-w-0 flex-1">
                          <p className="break-all text-sm font-medium text-zinc-900">{file.name}</p>
                          <p className="text-xs text-zinc-500">{file.status === 'reading' ? '正在读取…' : file.status === 'invalid' ? file.error : '已读取'}</p>
                        </div>
                        {file.status === 'invalid' && (file.fileStorageId || file.originalFile) && <button
                          type="button" disabled={saving} aria-label={`重新读取 ${file.name}`}
                          onClick={() => void textFiles.retry(file.id)} className="shrink-0 text-xs text-zinc-600 underline">
                          重新读取
                        </button>}
                        {file.status==="ready" && <label className="kp-use">
                          <input type="checkbox" checked={!file.excluded} aria-label={"使用材料 "+file.name}
                            disabled={saving} onChange={()=>textFiles.toggle(file.id)}/>使用
                        </label>}
                        <button type="button" aria-label={`移除 ${file.name}`} disabled={saving}
                          onClick={() => textFiles.remove(file.id)}
                          className="flex h-12 w-12 shrink-0 items-center justify-center rounded text-zinc-500 hover:bg-black/5 focus-visible:outline-2 focus-visible:outline-[#ed1c24]">
                          <X aria-hidden="true" className="h-4 w-4" />
                        </button>
                      </li>
                    ))}
                  </ul>
                )}
                {state.textFiles.length > 1 && <p className="text-xs text-zinc-500">登记时按清单顺序保存合并正文，原文件保留在当前浏览器的草稿中。编辑下方正文将改为手工输入并清除文件清单。</p>}

                {/* Text input area */}
                <div
                  onDrop={handleTextDrop}
                  onDragOver={e => { e.preventDefault(); if (!transitionLock.current) setDragOver(true); }}
                  onDragLeave={() => setDragOver(false)}
                  className={`relative border-2 rounded-2xl transition-all ${
                    dragOver ? 'border-[#ed1c24] bg-red-50/50' : 'border-[#e4e4e7]'
                  }`}
                >
                  <textarea
                    value={state.textInput}
                    aria-label="拜访原文"
                    disabled={saving}
                    onChange={e => {
                      textFiles.clear(e.target.value);
                      update({ textInput: e.target.value, file: null, textFileName: null, textFileStatus: null, textFiles: [], error: '' });
                    }}
                    placeholder="请粘贴或拖拽上传录音转写文字内容...&#10;&#10;建议保留：&#10;- 说话人标识（如：发言人1、发言人2）&#10;- 时间戳&#10;- 原始对话内容&#10;&#10;AI 会基于此内容生成完整的客户知识包。"
                    className="w-full h-72 p-5 text-sm text-[#3f3f46] leading-relaxed bg-transparent resize-none focus:outline-none rounded-2xl"
                    style={{ minHeight: 280 }}
                  />
                  {state.textInput && (
                    <div className="absolute bottom-3 right-3 text-xs text-[#a1a1aa]">
                      {state.textInput.length} 字符
                    </div>
                  )}
                </div>

                <button
                  type="button"
                  hidden={projectMode}
                  onClick={handleSaveMaterials}
                  disabled={saving || state.textFileStatus === 'reading'}
                  className="w-full inline-flex items-center justify-center gap-2 px-5 py-3 rounded-lg border border-zinc-300 text-zinc-700 text-sm font-medium hover:bg-zinc-50 disabled:opacity-50"
                >
                  <Save className="w-4 h-4" />
                  {saving ? '保存中…' : '先保存资料'}
                </button>
                {state.textFileStatus === 'reading' && <p role="status" className="text-xs text-zinc-500">正在读取文件…</p>}
                <button
                  onClick={handleProcess}
                  disabled={saving || !canProcess || !hasTeamAi || state.textFileStatus !== null}
                  className={processCtaClass}
                >
                  <Sparkles className="w-4 h-4" />
                  {projectMode ? "下一步：预览与核对" : "使用 AI 生成客户知识包"}
                </button>
                {(!canProcess || !hasTeamAi) && processDisabledReason && (
                  <p data-testid="process-cta-reason" className="text-center text-xs text-[#71717a]">
                    {processDisabledReason}
                  </p>
                )}
              </CardContent>
            </Card>
          )}
          <div className="kp-sheet kp-prompt">
            <label>补充说明（可选）
              <input className="block mt-2 w-full rounded-md border p-2" type="text" maxLength={1000}
                placeholder="如：重点整理客户本次新增的需求" disabled={saving}
                value={workspace.instruction ?? ""} onChange={e=>patchWorkspace({instruction:e.target.value})}/>
            </label>
            <p>仅用于本轮分析，不会写入拜访原文。</p>
          </div>
          </div>
        </div>
      )}

      {/* ═══════════════════════════════════════════ */
      /*  STEP: TRANSCRIBING                        */}
      {/* ═══════════════════════════════════════════ */}
      {state.step === 'transcribing' && (
        <Card>
          <CardContent className="p-10 text-center space-y-4">
            <Loader2 className="w-10 h-10 text-[#ed1c24] animate-spin mx-auto" />
            <p className="text-lg font-medium text-[#18181b]">正在语音转写...</p>
            <p className="text-sm text-[#71717a]">使用 SenseAudio ASR Pro 模型识别音频内容</p>
            {state.file && (
              <p className="text-xs text-[#a1a1aa]">
                文件：{state.file.name} ({(state.file.size / 1024 / 1024).toFixed(2)} MB)
              </p>
            )}
            <p className="text-xs text-[#a1a1aa]">如长时间无响应，可取消后重新发起，已选文件会保留。</p>
            <button
              type="button"
              onClick={handleCancelTranscribe}
              className="inline-flex items-center gap-1.5 px-4 py-2 border border-zinc-300 text-zinc-600 text-sm rounded-lg hover:bg-zinc-50 hover:text-zinc-800 transition-colors"
            >
              <X className="w-4 h-4" />
              取消转写
            </button>
          </CardContent>
        </Card>
      )}

      {/* ═══════════════════════════════════════════ */
      /*  STEP: PROCESSING                          */}
      {/* ═══════════════════════════════════════════ */}
      {state.step === 'processing' && (
        <Card>
          <CardContent className="p-10 text-center space-y-4">
            <div className="relative w-16 h-16 mx-auto">
              <Loader2 className="w-16 h-16 text-[#ed1c24] animate-spin" />
              <Sparkles className="w-6 h-6 text-[#7c3aed] absolute inset-0 m-auto" />
            </div>
            <p className="text-lg font-medium text-[#18181b]">AI 正在处理内容...</p>
            <p className="text-sm text-[#71717a] max-w-md mx-auto">
              正在分析{state.mode === 'audio' ? '转写' : '文字'}内容，提取客户画像、痛点、场景及待核对事项。
            </p>
            <div className="flex flex-wrap justify-center gap-2 mt-4">
              {['客户画像', '业务痛点', 'AI场景', '拜访策略', '话术库', 'FAQ', '风险红线'].map(tag => (
                <span key={tag} className="px-2 py-1 bg-red-50 text-red-600 text-xs rounded-full">
                  {tag}
                </span>
              ))}
            </div>
            {streamText ? (
              <div className="mt-4 text-left max-w-xl mx-auto w-full">
                <p className="text-xs text-[#71717a] mb-1.5 text-center">
                  已生成 {streamText.length} 字，实时输出中…
                </p>
                <div className="p-3 bg-[#fafafa] rounded-lg border border-[#f4f4f5] max-h-32 overflow-y-auto">
                  <pre className="text-xs text-[#a1a1aa] whitespace-pre-wrap break-all font-mono">
                    {streamText.slice(-800)}
                  </pre>
                </div>
              </div>
            ) : (
              <p className="text-xs text-[#a1a1aa] mt-2">正在等待模型响应…（连续 20 分钟无响应将自动报错）</p>
            )}
            <button
              type="button"
              onClick={handleCancelProcess}
              className="mt-4 inline-flex items-center gap-1.5 px-4 py-2 border border-zinc-300 text-zinc-600 text-sm rounded-lg hover:bg-zinc-50 hover:text-zinc-800 transition-colors"
            >
              <X className="w-4 h-4" />
              取消生成
            </button>
          </CardContent>
        </Card>
      )}

      {/* ═══════════════════════════════════════════ */
      /*  STEP: REVIEW                              */}
      {/* ═══════════════════════════════════════════ */}
      {state.step === 'review' && (
        <div className="space-y-4">
          {reviewRecord(state.parsedJson) ? <ProjectReview value={workspace} update={patch=>patchWorkspace(patch.omitted ? {...patch,archive:undefined} : patch)}
            customer={state.parsedJson} original={state.rawResponse} source={materialText} disabled={saving}>
            {!onlyProject && <KnowledgePackReview
            value={state.parsedJson} disabled={saving} numberDrafts={state.reviewNumberDrafts}
            draftSaved={!reviewDraftSaveFailed} onChange={handleReviewEdit}
          />}
          {!onlyProject && <VisitArchive groupId={state.customerGroupId} disabled={saving} value={workspace.archive}
            data={Object.fromEntries(Object.entries(state.parsedJson).filter(([key])=>!workspace.omitted?.includes(key)))}
            change={archive=>patchWorkspace({archive})}/>}
          </ProjectReview> : <Card><CardContent className="p-5 space-y-3"><h2 className="font-semibold">本次结果尚不能保存</h2><p className="text-sm text-zinc-600">AI 返回的内容无法自动解析为 JSON 知识包对象，请查看原始响应或重新处理。客户信息和资料仍保留。</p></CardContent></Card>}
          {reviewDraftSaveFailed && <p role="alert" className="rounded-lg border border-amber-200 bg-amber-50 p-3 text-sm text-amber-800">浏览器无法保存当前修改草稿，内容仍在本页。关闭页面前请先保存知识包。</p>}
          {invalidReviewNumbers(state.reviewNumberDrafts) && <p role="alert" className="text-sm text-red-600">有数字字段尚未填写正确，请修正标红字段后保存。</p>}
          <details className="min-w-0 rounded-lg border border-zinc-200 bg-white p-4"><summary className="cursor-pointer text-xs font-medium text-zinc-500">查看原始 AI 响应（只读）</summary><pre className="mt-3 max-h-72 overflow-y-auto whitespace-pre-wrap break-all text-xs leading-6 text-zinc-600">{state.rawResponse || JSON.stringify(state.parsedJson, null, 2)}</pre></details>

          {workspace.requestId && workspace.requestId===state.materialSubmissionId &&
            <button type="button" className="kp-link" disabled={saving} onClick={()=>void lookupSubmission()}>
              查询上次提交回执
            </button>}
          <div className="flex flex-wrap gap-3">
            <button
              onClick={projectMode ? handleAdopt : handleSave}
              disabled={!reviewRecord(state.parsedJson) || (!projectMode && !Object.keys(state.parsedJson).length) || invalidReviewNumbers(state.reviewNumberDrafts) || saving}
              className="flex-1 inline-flex items-center justify-center gap-2 px-5 py-3 bg-[#ed1c24] text-white text-sm font-medium rounded-lg hover:bg-[#d00018] transition-colors disabled:opacity-50 disabled:cursor-not-allowed"
            >
              {saving ? <Loader2 className="w-4 h-4 animate-spin" /> : <Save className="w-4 h-4" />}
              {saving ? '保存中...' : projectMode ? '采纳所选变化' : '保存到客户知识库'}
            </button>
            <button
              onClick={handleRetry}
              disabled={saving}
              className="inline-flex items-center gap-2 px-5 py-3 border border-[#e4e4e7] text-[#71717a] text-sm font-medium rounded-lg hover:bg-[#fafafa] transition-colors"
            >
              <RotateCcw className="w-4 h-4" />
              重新处理
            </button>
          </div>
        </div>
      )}

      {/* ═══════════════════════════════════════════ */
      /*  STEP: SAVED                               */}
      {/* ═══════════════════════════════════════════ */}
      {state.step==="saved" && receipt && <Completion {...receipt} onReset={handleReset}/>}
      {state.step === 'saved' && !receipt && (
        <Card>
          <CardContent className="p-10 text-center space-y-5">
            <div className="w-16 h-16 bg-green-50 rounded-2xl flex items-center justify-center mx-auto">
              <CheckCircle className="w-10 h-10 text-green-500" />
            </div>
            <div>
              <p role="status" className="text-lg font-medium text-[#18181b]">
                {registeredVisitSlug ? '已保存，待整理'  : '客户知识包已保存'}
              </p>
              {!registeredVisitSlug && workspace.archive && <p>已同步到累计档案 {workspace.archive.choices.length} 项</p>}
              <p className="text-sm text-[#71717a] mt-1">
                {registeredVisitSlug ? `${state.customerName} 的拜访资料已保存到沟通记录` : `${state.customerName} 的知识包已添加到客户知识库`}
              </p>
            </div>
            <div className="flex justify-center gap-3">
              <Link
                to={savedVisitPath}
                className="inline-flex items-center gap-2 px-5 py-2.5 bg-[#ed1c24] text-white text-sm rounded-lg hover:bg-[#d00018] transition-colors"
              >
                {registeredVisitSlug ? '查看沟通记录' : '查看客户知识库'}
              </Link>
              <button
                onClick={handleReset}
                className="inline-flex items-center gap-2 px-5 py-2.5 border border-[#e4e4e7] text-[#71717a] text-sm rounded-lg hover:bg-[#fafafa] transition-colors"
              >
                <RotateCcw className="w-4 h-4" />
                处理新录音
              </button>
            </div>
          </CardContent>
        </Card>
      )}
      </fieldset>
    </div>
  );
}

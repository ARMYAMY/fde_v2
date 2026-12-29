import type { TranscriptionResult } from '@/lib/senseaudio';
import type { Workspace } from './ProjectReview';
import type { TextFileEntry } from './textFiles';
import { textFileInput } from './textFiles';

export type Step = 'upload' | 'transcribing' | 'processing' | 'review' | 'saved';
export type Mode = 'audio' | 'text';

export interface RecordingDraft {
  workspace?: Workspace;
  step: Step;
  mode: Mode;
  file: File | null;
  transcript: TranscriptionResult | null;
  textInput: string;
  rawResponse: string;
  parsedJson: object | null;
  error: string;
  customerName: string;
  customerIndustry: string;
  visitNumber: number;
  visitPurpose: string;
  participants: string;
  customerGroupId: number | null; // v2.1：选中的客户分组（null = 新建）
  visitAt: string;                // v2.1：真实拜访时间（datetime-local）
  materialSubmissionId: string | null;
  textFileName: string | null;
  textFileStatus: 'reading' | 'invalid' | null;
  textFiles: TextFileEntry[];
  reviewNumberDrafts: Record<string, string>;
  returnTo: string | null;
  handledContextKey: string | null;
  audioStorageId: string | null;
  audioFileInfo: { name: string; size: number; lastModified: number } | null;
}

export const initialState: RecordingDraft = {
  step: 'upload',
  mode: 'audio',
  file: null,
  transcript: null,
  textInput: '',
  rawResponse: '',
  parsedJson: null,
  error: '',
  customerName: '',
  customerIndustry: '',
  visitNumber: 1,
  visitPurpose: '',
  participants: '',
  customerGroupId: null,
  visitAt: '',
  materialSubmissionId: null,
  textFileName: null,
  textFileStatus: null,
  textFiles: [],
  reviewNumberDrafts: {},
  returnTo: null,
  handledContextKey: null,
  audioFileInfo: null,
  audioStorageId: null,
};

export const LEGACY_DRAFT_KEY = 'fde_generate_state';
export const draftStorageKey = (userId: number) => `${LEGACY_DRAFT_KEY}:${userId}`;

type BusyStep = Extract<Step, 'transcribing' | 'processing'>;

export function readDraft(key: string): Partial<RecordingDraft> | null {
  try {
    const parsed: unknown = JSON.parse(localStorage.getItem(key) || 'null');
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed)
      ? parsed as Partial<RecordingDraft> : null;
  } catch { return null; }
}

export function loadSavedState(userId: number) {
  return readDraft(draftStorageKey(userId));
}

export function saveState(userId: number, state: RecordingDraft): boolean {
  try {
    localStorage.setItem(draftStorageKey(userId), JSON.stringify({
      ...state, file: null,
      textFiles: state.textFiles.map(entry => ({ ...entry, originalFile: undefined })),
      textInput: state.textFiles.some(file => file.status === 'ready') ? '' : state.textInput,
      transcript: state.transcript ? { text: state.transcript.text } : null,
    }));
    return true;
  } catch { return false; }
}

export function clearSavedState(userId: number, materialSubmissionId?: string) {
  try {
    if (!materialSubmissionId || loadSavedState(userId)?.materialSubmissionId === materialSubmissionId) {
      localStorage.removeItem(draftStorageKey(userId));
    }
  } catch { /* The page keeps the current material. */ }
}

export function hasDraftContent(state: RecordingDraft): boolean {
  return Boolean(state.workspace?.materials || state.workspace?.projectName || state.workspace?.supplement || state.workspace?.instruction || state.customerName.trim() || state.file || state.audioFileInfo || state.transcript?.text
    || state.textInput || state.textFiles.length || state.parsedJson || state.rawResponse
    || state.visitPurpose || state.participants || state.visitAt || state.materialSubmissionId);
}

export interface RestoredDraft {
  state: RecordingDraft;
  interrupted: BusyStep | null;
}

/** 恢复草稿：忙状态说明前台请求已随刷新丢失，归一到输入页并提示，绝不自动重发模型请求。 */
export function restoreDraft(userId: number): RestoredDraft {
  return normalizeDraft(loadSavedState(userId));
}

export function normalizeDraft(saved: Partial<RecordingDraft> | null): RestoredDraft {
  if (!saved) return { state: initialState, interrupted: null };

  const merged = { ...initialState, ...saved } as RecordingDraft;
  // 老草稿仅保留单文件名和正文；作为一份已读取材料继续兼容。
  merged.textFiles = saved.textFiles ?? (merged.textFileName && merged.textInput ? [{
    id: 'legacy-text-file', name: merged.textFileName, size: 0,
    status: 'ready', text: merged.textInput,
  }] : []);
  merged.textFiles = merged.textFiles.map(file => file.status === 'reading'
    ? { ...file, status: 'invalid', error: '文件读取中断，请重新选择文件或修正正文。' } : file);
  if (merged.textFiles.some(file => file.status === 'ready')) {
    merged.textInput = textFileInput(merged.textFiles).textInput;
  }
  if (merged.textFileStatus === 'reading') {
    merged.textFileStatus = 'invalid';
    merged.error = '文件读取中断，请重新选择文件或修正正文。';
  }
  if (merged.step === 'transcribing' || merged.step === 'processing') {
    const interrupted = merged.step;
    const normalized: RecordingDraft = {
      ...merged,
      step: 'upload',
      rawResponse: '',
      parsedJson: null,
      error: '',
    };
    return { state: normalized, interrupted };
  }
  return { state: merged, interrupted: null };
}

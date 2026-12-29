// SenseTime token-plan API relay (server-side)
// API Base (upstream): https://token.sensetime.com/api/v1

const API_BASE = '/api/ai';
function sessionHeaders(): Record<string, string> {
  // 登录态由 HttpOnly Cookie 承担（同源请求自动携带）。
  return {};
}

// ── Settings ──────────────────────────────────────────────

// Provider credentials live only on the server. Never import the old local key.

// ── Types ─────────────────────────────────────────────────

export type AsrModel = 'seed-asr-2.0';

export interface TranscriptionSegment {
  id: number;
  start: number; // ms
  end: number;   // ms
  text: string;
  speaker?: string;
  translation?: string;
}

export interface TranscriptionResult {
  text: string;
  duration: number;
  audio_info: {
    duration: number;
    format: string;
  };
  segments?: TranscriptionSegment[];
  words?: Array<{ word: string; start: number; end: number }>;
}

export interface ChatMessage {
  role: 'system' | 'user' | 'assistant';
  content: string;
}

export interface ChatCompletionResult {
  content: string;
  usage?: {
    prompt_tokens: number;
    completion_tokens: number;
    total_tokens: number;
  };
}


// ── Timeout & Streaming Infrastructure ────────────────────

// 空闲超时：连续 20 分钟没有收到任何数据才判定超时
export const REQUEST_TIMEOUT_MS = 20 * 60 * 1000;

function timeoutError(): Error {
  return new Error(`请求超时：超过 ${REQUEST_TIMEOUT_MS / 60000} 分钟未收到响应数据，请稍后重试`);
}

/** 用户主动取消时抛出的错误 */
export class CancelledError extends Error {
  constructor() {
    super('已取消');
    this.name = 'CancelledError';
  }
}

/** 判断错误是否为用户主动取消 */
export function isCancelledError(err: unknown): boolean {
  return err instanceof CancelledError;
}

/**
 * 转写失败的可读错误。
 * - status：HTTP 状态（网络中断/超时可能没有）
 * - retryable：原样重试有机会成功（网关 502/503/504、上游繁忙、超时等）
 */
export class TranscriptionError extends Error {
  readonly status?: number;
  readonly retryable: boolean;

  constructor(message: string, options: { status?: number; retryable?: boolean } = {}) {
    super(message);
    this.name = 'TranscriptionError';
    this.status = options.status;
    this.retryable = options.retryable ?? false;
  }
}

export function isTranscriptionError(err: unknown): err is TranscriptionError {
  return err instanceof TranscriptionError;
}

/**
 * fetch with absolute timeout (for non-streaming requests like ASR)
 */
async function fetchWithTimeout(
  url: string,
  init: RequestInit,
  timeoutMs: number = REQUEST_TIMEOUT_MS,
  externalSignal?: AbortSignal,
): Promise<Response> {
  if (externalSignal?.aborted) {
    throw new CancelledError();
  }
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  // 外部取消信号 → 中止内部请求（用 reason 区分取消与超时）
  const onExternalAbort = () => controller.abort('cancelled');
  externalSignal?.addEventListener('abort', onExternalAbort);
  try {
    return await fetch(url, { ...init, signal: controller.signal });
  } catch (err) {
    if (controller.signal.aborted && controller.signal.reason === 'cancelled') {
      throw new CancelledError();
    }
    if (err instanceof DOMException && err.name === 'AbortError') {
      throw timeoutError();
    }
    throw err;
  } finally {
    clearTimeout(timer);
    externalSignal?.removeEventListener('abort', onExternalAbort);
  }
}

/**
 * Non-streaming request whose timeout covers the whole exchange, including
 * reading the response body. A proxy can send 200 headers and then stall; the
 * old header-only timer would leave that request pending forever.
 */
async function fetchTextWithinTimeout(
  url: string,
  init: RequestInit,
  timeoutMs: number,
  externalSignal?: AbortSignal,
): Promise<{ response: Response; text: string }> {
  if (externalSignal?.aborted) throw new CancelledError();
  const controller = new AbortController();
  let timedOut = false,
    externalCancelled = false;
  const timer = setTimeout(() => {
    timedOut = true;
    controller.abort();
  }, timeoutMs);
  const onExternalAbort = () => {
    externalCancelled = true;
    controller.abort();
  };
  externalSignal?.addEventListener('abort', onExternalAbort, { once: true });
  try {
    const response = await fetch(url, { ...init, signal: controller.signal });
    const text = await response.text();
    return { response, text };
  } catch (err) {
    if (externalCancelled) throw new CancelledError();
    if (timedOut || (err instanceof DOMException && err.name === 'AbortError')) {
      throw timeoutError();
    }
    throw err;
  } finally {
    clearTimeout(timer);
    externalSignal?.removeEventListener('abort', onExternalAbort);
  }
}

/**
 * Read an SSE stream from a chat completions response.
 * Idle timeout: the timer resets on every received chunk, so the request
 * only fails if NO data arrives for REQUEST_TIMEOUT_MS — long generations
 * with steady output will never be killed.
 */
async function readChatStream(
  response: Response,
  onProgress?: (accumulated: string) => void,
  externalSignal?: AbortSignal,
): Promise<string> {
  if (!response.body) {
    throw new Error('响应不包含数据流');
  }

  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  let accumulated = '';
  let buffer = '';
  let done = false;
  let terminalError: Error | undefined;

  // 空闲超时计时器：每次收到数据就重置；连续 20 分钟无数据则中止
  let timer: ReturnType<typeof setTimeout> | null = null;
  let onAbort: ((err: Error) => void) | null = null;
  const abortPromise = new Promise<never>((_, reject) => {
    onAbort = (err: Error) => reject(err);
  });
  const rearm = () => {
    if (timer) clearTimeout(timer);
    timer = setTimeout(() => {
      terminalError = timeoutError();
      reader.cancel().catch(() => {});
      onAbort?.(terminalError);
    }, REQUEST_TIMEOUT_MS);
  };
  // 外部取消信号
  const onExternalAbort = () => {
    terminalError = new CancelledError();
    if (timer) clearTimeout(timer);
    reader.cancel().catch(() => {});
    onAbort?.(terminalError);
  };
  if (externalSignal?.aborted) {
    await reader.cancel().catch(() => {});
    throw new CancelledError();
  }
  externalSignal?.addEventListener('abort', onExternalAbort);
  rearm();

  try {
    while (!done) {
      const { value, done: streamDone } = await Promise.race([
        reader.read(),
        abortPromise,
      ]);
      if (streamDone) break;
      rearm();

      buffer += decoder.decode(value, { stream: true });
      const lines = buffer.split('\n');
      buffer = lines.pop() || '';

      for (const rawLine of lines) {
        const line = rawLine.trim();
        if (!line.startsWith('data:')) continue;
        const payload = line.slice(5).trim();
        if (payload === '[DONE]') {
          done = true;
          break;
        }
        try {
          const json = JSON.parse(payload);
          if (json.error) throw new Error(json.error.message || 'AI生成中断，请重试');
          const delta: string = json.choices?.[0]?.delta?.content
            ?? json.choices?.[0]?.message?.content
            ?? '';
          if (delta) {
            accumulated += delta;
            onProgress?.(accumulated);
          }
        } catch (error) {
          // Lines are complete here; malformed data must not become partial success.
          throw error instanceof Error ? error : new Error('AI响应无效');
        }
      }
    }
  } finally {
    if (timer) clearTimeout(timer);
    externalSignal?.removeEventListener('abort', onExternalAbort);
    await reader.cancel().catch(() => {});
    reader.releaseLock();
  }

  if (terminalError) throw terminalError;
  if (!done || !accumulated.trim()) throw new Error('AI生成未完整完成，请重试');
  return accumulated;
}

/**
 * Streaming chat completion with qwen3.8-27b model.
 * Falls back to non-streaming if the server does not support SSE.
 */
export async function chatCompletionStream(
  messages: ChatMessage[],
  options: {
    purpose?: 'knowledge_package' | 'weekly_report' | 'weekly_section';
    model?: string;
    temperature?: number;
    maxTokens?: number;
    onProgress?: (accumulated: string) => void;
    signal?: AbortSignal;
  } = {},
): Promise<ChatCompletionResult> {
  const {
    purpose = 'knowledge_package',
    temperature = 0.3,
    maxTokens = 8000,
    onProgress,
    signal,
  } = options;

  const response = await fetchWithTimeout(`${API_BASE}/chat`, {
    method: 'POST',
    headers: {
      ...sessionHeaders(),
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({
      purpose,
      messages,
      temperature,
      max_tokens: maxTokens,
      stream: true,
    }),
  }, REQUEST_TIMEOUT_MS, signal);

  if (!response.ok) {
    const errorText = await response.text().catch(() => 'Unknown error');
    let errorMsg = `Chat请求失败 (${response.status})`;
    try {
      const errJson = JSON.parse(errorText);
      errorMsg = errJson.error?.message || errJson.message || errorMsg;
    } catch {
      errorMsg = errorText || errorMsg;
    }
    throw new Error(errorMsg);
  }

  const contentType = response.headers.get('content-type') || '';
  if (!contentType.includes('text/event-stream')) {
    // 服务端不支持流式时退化为普通 JSON 响应
    const data = await response.json();
    const content: string = data.choices?.[0]?.message?.content || '';
    onProgress?.(content);
    return { content, usage: data.usage };
  }

  const content = await readChatStream(response, onProgress, signal);
  return { content };
}

// ── ASR: Speech-to-Text ──────────────────────────────────

/**
 * 把网关/上游错误统一成用户能理解、可判断是否重试的文案。
 * 重要：代理返回的 nginx/Apache HTML 错误页不能原样塞给用户。
 */
function audioRequestFailure(
  status: number,
  text: string,
  contentType: string,
): TranscriptionError {
  const retryable =
    status === 408 || status === 425 || status === 429 ||
    status === 502 || status === 503 || status === 504;
  const fallback = (): string => {
    if (status === 413) return '录音文件超过 10MB 限制，请压缩或裁剪后重新上传。';
    if (status === 415) return '不支持的录音格式或文件内容异常，请重新导出后上传。';
    if (status === 401 || status === 403) return '登录状态已失效或无转写权限，请重新登录后重试。';
    if (status === 429) return '转写服务繁忙，请稍后重试。';
    if (status === 504) return '转写网关超时，请稍后重试；若反复出现请联系管理员。';
    if (status === 502 || status === 503) return '转写服务暂时不可用，请稍后重试；若反复出现请联系管理员。';
    if (status >= 500) return '转写服务暂时不可用，请稍后重试。';
    return `转写请求失败（${status}），请稍后重试。`;
  };

  const looksLikeHtml =
    /text\/html/i.test(contentType) ||
    /(?:<!doctype|<html|<title|service temporarily unavailable)/i.test(text.slice(0, 512));
  if (!looksLikeHtml) {
    try {
      const data = JSON.parse(text) as {
        error?: { message?: unknown };
        message?: unknown;
      };
      const message =
        typeof data?.error?.message === 'string'
          ? data.error.message
          : typeof data?.message === 'string'
            ? data.message
            : '';
      if (message.trim() && message.length <= 300 && !/<[a-z][\s>]/i.test(message)) {
        const retryHint =
          retryable && !/(重试|稍后)/.test(message) ? `${message}，请稍后重试` : message;
        return new TranscriptionError(retryHint, { status, retryable });
      }
    } catch {
      /* 不是 JSON，继续走状态码文案 */
    }
  }
  return new TranscriptionError(fallback(), { status, retryable });
}

/**
 * Upload an audio file through the server-side relay and get its transcription.
 * Endpoint: POST /api/ai/transcribe
 */
export async function transcribeAudio(
  audioFile: File,
  options: {
    model?: AsrModel;
    language?: string;
    responseFormat?: 'json' | 'text' | 'verbose_json';
    /** 用户取消/页面卸载时中止上传和等待 */
    signal?: AbortSignal;
    /** 覆盖整个请求（上传 + 等待上游 + 读取响应）的总超时 */
    timeoutMs?: number;
  } = {}
): Promise<TranscriptionResult> {
  const {
    language = 'zh',
    responseFormat = 'verbose_json',
    signal,
    timeoutMs = REQUEST_TIMEOUT_MS,
  } = options;

  const formData = new FormData();
  formData.append('file', audioFile);
  formData.append('response_format', responseFormat);
  if (language) {
    formData.append('language', language);
  }

  try {
    const { response, text } = await fetchTextWithinTimeout(
      `${API_BASE}/transcribe`,
      {
        method: 'POST',
        headers: {
          ...sessionHeaders(),
        },
        body: formData,
      },
      timeoutMs,
      signal,
    );

    if (!response.ok) {
      throw audioRequestFailure(
        response.status,
        text,
        response.headers.get('content-type') || '',
      );
    }

    let data: unknown;
    try {
      data = JSON.parse(text);
    } catch {
      throw new TranscriptionError('转写响应格式无效，请重试。', {
        status: response.status,
        retryable: true,
      });
    }
    if (
      !data ||
      typeof data !== 'object' ||
      typeof (data as { text?: unknown }).text !== 'string'
    ) {
      throw new TranscriptionError('转写响应缺少文字内容，请重试。', {
        status: response.status,
        retryable: true,
      });
    }
    return data as TranscriptionResult;
  } catch (err) {
    if (isCancelledError(err) || isTranscriptionError(err)) throw err;
    if (err instanceof Error && err.message.startsWith('请求超时')) {
      throw new TranscriptionError(err.message, { retryable: true });
    }
    throw new TranscriptionError('转写请求未能完成（网络中断），请检查网络后重试。', {
      retryable: true,
    });
  }
}

// ── Chat: Text Processing ─────────────────────────────────

/**
 * Chat completion with qwen3.8-27b model
 * Endpoint: POST /v1/chat/completions
 */
export async function chatCompletion(
  messages: ChatMessage[],
  options: {
    purpose?: 'knowledge_package' | 'weekly_report' | 'weekly_section';
    model?: string;
    temperature?: number;
    maxTokens?: number;
    stream?: boolean;
  } = {}
): Promise<ChatCompletionResult> {
  const {
    purpose = 'knowledge_package',
    temperature = 0.3,
    maxTokens = 8000,
    stream = false,
  } = options;

  const response = await fetchWithTimeout(`${API_BASE}/chat`, {
    method: 'POST',
    headers: {
      ...sessionHeaders(),
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({
      purpose,
      messages,
      temperature,
      max_tokens: maxTokens,
      stream,
    }),
  });

  if (!response.ok) {
    const errorText = await response.text().catch(() => 'Unknown error');
    let errorMsg = `Chat请求失败 (${response.status})`;
    try {
      const errJson = JSON.parse(errorText);
      errorMsg = errJson.error?.message || errJson.message || errorMsg;
    } catch {
      errorMsg = errorText || errorMsg;
    }
    throw new Error(errorMsg);
  }

  const data = await response.json();
  return {
    content: data.choices?.[0]?.message?.content || '',
    usage: data.usage,
  };
}

// ── Process Transcript with AI Prompt ─────────────────────

function buildMeetingContext(visitNumber?: number, visitPurpose?: string): string {
  const parts: string[] = [];
  if (visitNumber) {
    parts.push(`第${visitNumber}次拜访`);
  }
  if (visitPurpose?.trim()) {
    parts.push(visitPurpose.trim());
  }
  return parts.join(' - ') || '客户拜访录音';
}

export function buildProcessingPrompt(
  transcript: string,
  customerName: string,
  customerIndustry: string,
  participants: string,
  visitNumber?: number,
  visitPurpose?: string,
  _meetingContext?: string, // deprecated, kept for backward compat
): string {
  const meetingContext = buildMeetingContext(visitNumber, visitPurpose);

  return `你是一名资深AI FDE培训内容设计专家、客户成功顾问和企业AI解决方案架构师。你的任务是阅读客户会议录音转写稿，将分散、口语化、重复、带噪声的对话内容，提炼成一份可用于"AI FDE客户培训网页应用"的结构化客户知识包。

你的输出目标不是普通会议纪要，而是帮助"从未见过该客户的新FDE"在短时间内理解该客户，并知道如何拜访、如何讲解、如何回答问题、如何推进AI项目落地。

请严格遵守以下原则：

1. 只基于转写稿和补充资料输出，不要编造事实。
2. 对不确定信息要标注"推断"或"待确认"。
3. 重要结论必须附上证据，优先引用原文片段或时间戳。
4. 区分"客户明确说过的内容"和"你基于对话推断的内容"。
5. 保留客户原话中有价值的表达，用于话术、FAQ和客户心理分析。
6. 不要输出泛泛而谈的AI建议，必须贴合该客户的业务、组织、场景和对话上下文。
7. 如果转写稿存在错别字、口语化、省略、说话人混乱，请结合上下文合理纠偏，但不要改变原意。
8. 仅在 stakeholders[].speaker 中保留输入中明确提供的原始姓名或说话人标识，不自行打码、不拼接或猜测缺失姓名，也不为保留原名新增字段。customer_summary、one_minute_brief、角色说明、关注点、引文及其它正文中的姓名和其他个人信息、联系方式、商业机密继续脱敏。主档设置只控制客户展示页的姓名显示。
9. 输出要适合直接进入培训网页应用，结构清晰、模块化、可检索。
10. 所有建议都要面向FDE实际拜访和交付动作，而不是停留在概念层面。

输入信息如下：

【客户名称】
${customerName}

【客户行业】
${customerIndustry || '未知'}

【会议背景】
${meetingContext}

【拜访次数】
${visitNumber ? `第${visitNumber}次拜访` : '未指定'}

【拜访目的/补充说明】
${visitPurpose || '无补充说明'}

【参会角色】
${participants || '未知'}

【录音转写稿】
${transcript}

请按以下结构输出完整的客户知识包JSON。

【字段规范】以下每个字段的键名(key)必须严格一致，禁止自行发明其他键名。

# 15. 面向网页应用的结构化JSON（严格格式）

请输出以下严格格式的JSON。注意：键名(key)必须与示例完全一致。

{
  "customer_summary": "用300字以内说明这个客户是谁、主要业务是什么、为什么需要AI、当前最值得FDE关注的机会点是什么。",
  "one_minute_brief": "与客户摘要内容一致，300字速览。",
  "customer_profile": {
    "name": "客户正式名称（字符串）",
    "industry": "所属行业（字符串）",
    "ai_maturity": "AI成熟度：初探/试点/规模化/领先（字符串）",
    "core_business": ["核心业务1", "核心业务2"],
    "key_constraints": ["关键约束1", "关键约束2"],
    "size": "企业规模（字符串，如1000人）",
    "location": "总部/主要办公地点（字符串）",
    "regions": "覆盖区域（字符串）",
    "current_tools": ["现有工具1", "现有工具2"],
    "known_projects": ["已知项目1", "已知项目2"]
  },
  "stakeholders": [
    {
      "role": "职位/角色，如CTO（字符串）",
      "speaker": "说话人在录音中的标识（字符串）",
      "influence": "影响力：high/medium/low（字符串）",
      "attitude": "态度：积极推动/谨慎/观望（字符串）",
      "concerns": ["关注点1", "关注点2"],
      "evidence": { "quote": "原话引用", "conclusion": "你的解读" }
    }
  ],
  "business_pain_points": [
    {
      "pain": "痛点描述（字符串）",
      "impact": "业务影响（字符串）",
      "urgency": "紧急程度：high/medium/low（字符串）",
      "evidence": { "quote": "原话引用", "conclusion": "你的解读" }
    }
  ],
  "ai_opportunities": [
    {
      "scenario": "AI应用场景描述（字符串）",
      "type": "类型：explicit（明确需求）或 potential（潜在需求）（字符串）",
      "priority": "优先级：P0/P1/P2/P3（字符串）",
      "value": "预期价值（字符串）",
      "difficulty": "实施难度（字符串）",
      "risk": "风险说明（字符串）"
    }
  ],
  "priority_poc_scenarios": [
    {
      "name": "POC名称（字符串）",
      "goal": "POC目标（字符串）",
      "success_criteria": ["成功标准1", "成功标准2"],
      "steps": ["步骤1", "步骤2"],
      "key_points": ["关键讲解点1", "关键讲解点2"],
      "likely_questions": ["客户可能问的问题1", "问题2"]
    }
  ],
  "communication_strategy": {
    "core_message": "核心传达信息（字符串）",
    "main_line": "主推话术主线（字符串）",
    "key_points": ["关键要点1", "关键要点2"],
    "avoid_topics": ["避免话题1", "避免话题2"],
    "recommended_approach": "最佳实践/推荐方法（字符串）",
    "best_message": "最佳话术（字符串）"
  },
  "visit_playbook": {
    "opening_script": "开场话术（字符串）",
    "pre_meeting": {
      "background_to_read": ["需了解背景1"],
      "cases_to_prepare": ["需准备案例1"],
      "demos_to_prepare": ["需准备Demo1"],
      "questions_to_confirm": ["需确认问题1"],
      "materials_to_bring": ["需携带材料1"]
    },
    "post_meeting": {
      "action_24h": ["24小时内行动1"],
      "action_3d": ["3天内行动1"],
      "next_meeting_goal": "下次会议目标（字符串）",
      "needs_customer": ["需客户配合1"],
      "needs_internal": ["需内部准备1"]
    }
  },
  "talk_tracks": [
    {
      "scene": "使用场景（字符串）",
      "script": "话术全文（字符串）",
      "type": "类型：value_guidance/tech_explanation/risk_clarification/objection_handling/next_step（字符串）",
      "intent": "意图说明（字符串）",
      "risk": "风险提示（字符串）"
    }
  ],
  "faq": [
    {
      "question": "问题（字符串）",
      "answer": "回答（字符串）",
      "risk": "风险等级：low/medium/high（字符串）",
      "needs_internal_confirmation": false
    }
  ],
  "training_path": {
    "quick_start": ["快速入门主题1", "主题2"],
    "learning_goals": ["学习目标1", "目标2"],
    "deep_dive": ["深入学习主题1", "主题2"],
    "recommended_order": ["推荐顺序1", "顺序2"],
    "practice_scenarios": ["练习场景1", "场景2"]
  },
  "glossary": [
    { "term": "术语", "definition": "定义说明" }
  ],
  "risks": [
    {
      "risk": "风险描述（字符串）",
      "level": "等级：high/medium/low（字符串）",
      "category": "类别：技术/商务/组织/合规（字符串）",
      "mitigation": "缓解措施（字符串）"
    }
  ],
  "open_questions": [
    {
      "question": "待确认问题（字符串）",
      "why_it_matters": "为什么重要（字符串）",
      "evidence": "依据/线索（字符串）"
    }
  ],
  "meeting_context": "会议背景（字符串），必须与输入的【会议背景】完全一致，如：首次拜访、技术交流、方案汇报、续约谈判"
}

【严格遵守】
1. 键名必须与上面示例完全一致，禁止用 company_name、scale、main_business 等替代 name、size、core_business。
1a. meeting_context 必须输出，值必须与输入的【会议背景】一致。
2. JSON必须是合法JSON，不要在JSON里写Markdown。
3. 每个重要结论尽量带 evidence 字段。
4. evidence 字段包含 quote、speaker、timestamp；如果没有时间戳，则填写原文片段。
5. 对推断内容增加 confidence 字段，取值为 high / medium / low。
6. 所有内容使用中文输出。
7. 如果某项信息确实不存在，使用空字符串 "" 或空数组 []，不要用 null。

请直接输出JSON，不要输出其他格式的内容。JSON前后不要加任何说明文字。

【最高优先级】你的回复必须以 { 作为第一个字符直接开始输出JSON。禁止输出任何序言、说明、思考过程或“我将/我先把...”之类的话。除JSON本身外不得出现任何其他字符。`;
}

/**
 * Process transcript through AI to generate customer knowledge pack
 */
export async function processTranscript(
  transcript: string,
  metadata: {
    instruction?: string;
    workspace?: { projectName: string; onlyProject: boolean };
    customerName: string;
    customerIndustry: string;
    participants: string;
    visitNumber?: number;
    visitPurpose?: string;
    meetingContext?: string; // deprecated
    onProgress?: (accumulated: string) => void;
    signal?: AbortSignal;
  }
): Promise<string> {
  const prompt = buildProcessingPrompt(
    transcript,
    metadata.customerName,
    metadata.customerIndustry,
    metadata.participants,
    metadata.visitNumber,
    metadata.visitPurpose,
    metadata.meetingContext
  );

  const workspace = metadata.workspace;
  const projectPrompt = workspace ? [
    workspace.onlyProject ? "只返回项目建议 JSON，不生成客户字段。材料如下：" + transcript : prompt,
    "本轮项目：" + workspace.projectName,
    "在返回 JSON 根对象中增加 projectChanges 对象。只提取有原文证据的变化，缺失项省略。字段限 background 项目背景、objective 项目目标、scope 项目范围、acceptance 验收标准、currentSituation 当前进展。每项格式为 {\"value\":\"建议内容\",\"quote\":\"逐字摘录原文\"}，每项不超过500字。禁止编造。",
    '同时返回 projectItems 数组，仅列有明确原文依据的新增需求、任务、风险。每项为 {"kind":"requirement 或 task 或 risk","text":"不超过200字的内容","quote":"不超过500字的逐字原文"}。不要生成 ID，不确定则留空数组。',
  ].join("\n") : prompt;
  const result = await chatCompletionStream([
    {
      role: 'user',
      content: metadata.instruction ? projectPrompt + "\n本轮分析重点：" + metadata.instruction : projectPrompt,
    },
  ], {
    model: 'qwen3.8-27b',
    temperature: 0.3,
    maxTokens: 32768,
    onProgress: metadata.onProgress,
    signal: metadata.signal,
  });

  return result.content;
}

// ── Parse AI response to extract JSON ─────────────────────

export function extractJsonFromResponse(response: string): object | null {
  // Try to find JSON in the response
  // The AI might wrap JSON in markdown code blocks
  const jsonMatch = response.match(/```(?:json)?\s*([\s\S]*?)\s*```/);
  if (jsonMatch) {
    try {
      return JSON.parse(jsonMatch[1]);
    } catch {
      // Continue to try other methods
    }
  }

  // Try to find JSON between curly braces
  const braceMatch = response.match(/\{[\s\S]*\}/);
  if (braceMatch) {
    try {
      return JSON.parse(braceMatch[0]);
    } catch {
      // Continue
    }
  }

  // Try the entire response
  try {
    return JSON.parse(response.trim());
  } catch {
    return null;
  }
}

// ── Store processed customer ──────────────────────────────

const CUSTOMERS_STORAGE_KEY = 'ai_fde_customers';

export interface StoredCustomer {
  id: string;
  name: string;
  industry: string;
  summary: string;
  data: object;
  createdAt: string;
  source: 'upload' | 'builtin';
}

export function getStoredCustomers(): StoredCustomer[] {
  try {
    const raw = localStorage.getItem(CUSTOMERS_STORAGE_KEY);
    return raw ? JSON.parse(raw) : [];
  } catch {
    return [];
  }
}

export function saveStoredCustomer(customer: StoredCustomer): void {
  const customers = getStoredCustomers();
  const existingIndex = customers.findIndex(c => c.id === customer.id);
  if (existingIndex >= 0) {
    customers[existingIndex] = customer;
  } else {
    customers.push(customer);
  }
  localStorage.setItem(CUSTOMERS_STORAGE_KEY, JSON.stringify(customers));
}

export function deleteStoredCustomer(id: string): void {
  const customers = getStoredCustomers().filter(c => c.id !== id);
  localStorage.setItem(CUSTOMERS_STORAGE_KEY, JSON.stringify(customers));
}

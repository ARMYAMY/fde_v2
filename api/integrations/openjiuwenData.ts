/**
 * openJiuwen 中台「数据目录」接入层：知识库文件 + 记忆库条目。
 * 复用对话链路的 Keycloak 服务账号 token（300s 缓存、401 自动重取），
 * 只做接口调用，不做业务校验；所有内容都经服务层裁剪后才出域。
 *
 * 已实测口径（2026-11-20）：
 * - KB：GET /v1/0/agent-manager/knowledges/{kb}/files、GET .../files/{id}/content、
 *       POST .../files（multipart file）、DELETE .../files/{id}
 * - 记忆：GET /v2/0/agent-manager/memory-repositories、GET .../{repo}/memories、
 *         PUT .../{repo}/memories（仅更新已有条目）、POST .../memories/batch-delete
 * - 记忆新增只能靠绑定了记忆库的智能体在会话中自动萃取。
 */
import {
  fetchOpenJiuwenToken,
  invalidateCachedToken,
  OpenJiuwenError,
  type OpenJiuwenConfig,
} from "./openjiuwen";

const DEFAULT_TIMEOUT_MS = 20_000;

function sizeLimitText(maxBytes: number): string {
  if (maxBytes >= 1024 * 1024) return `${Math.floor(maxBytes / 1024 / 1024)}MB`;
  if (maxBytes >= 1024) return `${Math.floor(maxBytes / 1024)}KB`;
  return `${maxBytes}B`;
}

/** fetch 之外的兜底超时：AbortSignal 只管到响应头，正文卡住时这里兜住。 */
function withDeadline<T>(promise: Promise<T>, ms: number, onTimeout: () => Error): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<never>((_resolve, reject) => {
    timer = setTimeout(() => reject(onTimeout()), ms);
  });
  return Promise.race([promise, timeout]).finally(() => clearTimeout(timer)) as Promise<T>;
}

export type PlatformRequestOptions = {
  method?: "GET" | "POST" | "PUT" | "DELETE";
  /** 例如 v1/0/agent-manager/knowledges/{kb}/files */
  path: string;
  query?: Record<string, string | number | undefined>;
  body?: unknown;
  formData?: FormData;
  signal?: AbortSignal;
  timeoutMs?: number;
  label: string;
};

function normalizeGateway(value: string): string {
  return value.replace(/\/+$/, "");
}

function buildUrl(config: OpenJiuwenConfig, path: string, query?: PlatformRequestOptions["query"]): string {
  const url = new URL(`${normalizeGateway(config.gateway)}/${path.replace(/^\/+/, "")}`);
  for (const [key, value] of Object.entries(query ?? {})) {
    if (value === undefined || value === "") continue;
    url.searchParams.set(key, String(value));
  }
  return url.toString();
}

async function readJson(response: Response): Promise<unknown> {
  try {
    return await response.json();
  } catch {
    throw new OpenJiuwenError("openJiuwen 返回不是合法 JSON", "protocol");
  }
}

/**
 * 通用管理请求：Bearer + 401/403 换 token 重试一次；非 2xx 统一抛 OpenJiuwenError。
 * 不打印 URL 的 query（可能含 id，但不含 secret）。
 */
export async function platformRequest(
  config: OpenJiuwenConfig,
  options: PlatformRequestOptions
): Promise<Response> {
  const timeoutMs = options.timeoutMs ?? DEFAULT_TIMEOUT_MS;
  const request = async (token: string) => {
    const timeoutSignal = AbortSignal.timeout(timeoutMs);
    const signal = options.signal ? AbortSignal.any([options.signal, timeoutSignal]) : timeoutSignal;
    const headers: Record<string, string> = { Authorization: `Bearer ${token}`, Accept: "application/json" };
    let body: string | FormData | undefined;
    if (options.formData) body = options.formData;
    else if (options.body !== undefined) {
      headers["Content-Type"] = "application/json";
      body = JSON.stringify(options.body);
    }
    return withDeadline(
      fetch(buildUrl(config, options.path, options.query), {
        method: options.method ?? "GET",
        headers,
        body,
        redirect: "error",
        signal,
      }),
      timeoutMs,
      () => new OpenJiuwenError(`${options.label}连接失败或超时`, "network")
    ).catch(error => {
      if (error instanceof OpenJiuwenError) throw error;
      throw new OpenJiuwenError(`${options.label}连接失败或超时`, "network");
    });
  };

  let token = await fetchOpenJiuwenToken(config, options.signal);
  let response = await request(token);
  if ((response.status === 401 || response.status === 403) && !options.signal?.aborted) {
    void response.body?.cancel().catch(() => {});
    invalidateCachedToken(token);
    token = await fetchOpenJiuwenToken(config, options.signal).catch(() => {
      throw new OpenJiuwenError(`${options.label}鉴权失败`, "auth");
    });
    response = await request(token);
  }
  if (!response.ok) {
    const status = response.status;
    void response.body?.cancel().catch(() => {});
    if (status === 401 || status === 403) invalidateCachedToken(token);
    throw new OpenJiuwenError(`${options.label}失败 (HTTP ${status})`, status === 401 || status === 403 ? "auth" : "agent", status);
  }
  return response;
}

export type OpenJiuwenKnowledgeFile = {
  fileId: string;
  name: string;
  type: string;
  size: number | null;
  status: string;
  tags: string[];
  createdAtMs: number | null;
  updatedAtMs: number | null;
};

function textOf(value: unknown): string {
  return typeof value === "string" ? value : "";
}
function numberOrNull(value: unknown): number | null {
  return typeof value === "number" && Number.isFinite(value) ? value : null;
}

function normalizeFile(raw: Record<string, unknown>): OpenJiuwenKnowledgeFile {
  return {
    fileId: textOf(raw.file_id) || textOf(raw.fileId),
    name: textOf(raw.file_name) || textOf(raw.fileName),
    type: textOf(raw.file_type) || textOf(raw.fileType),
    size: numberOrNull(raw.file_size) ?? numberOrNull(raw.fileSize),
    status: textOf(raw.file_status) || textOf(raw.fileStatus) || "UNKNOWN",
    tags: Array.isArray(raw.file_tags) ? raw.file_tags.filter((tag): tag is string => typeof tag === "string") : [],
    createdAtMs: numberOrNull(raw.create_time) ?? numberOrNull(raw.createTime),
    updatedAtMs: numberOrNull(raw.update_time) ?? numberOrNull(raw.updateTime),
  };
}

/** 知识库文件列表（分页）。 */
export async function listKnowledgeFiles(
  config: OpenJiuwenConfig,
  input: { knowledgeId: string; workspaceId: string; offset?: number; limit?: number; signal?: AbortSignal }
): Promise<{ count: number; files: OpenJiuwenKnowledgeFile[] }> {
  const response = await platformRequest(config, {
    path: `v1/0/agent-manager/knowledges/${encodeURIComponent(input.knowledgeId)}/files`,
    query: { workspace_id: input.workspaceId, offset: input.offset ?? 0, limit: input.limit ?? 50 },
    signal: input.signal,
    label: "openJiuwen 知识库文件列表",
  });
  const json = await readJson(response);
  const record = (json ?? {}) as Record<string, unknown>;
  const list = Array.isArray(record.file_info_list) ? record.file_info_list : Array.isArray(record.files) ? record.files : [];
  const files = list.flatMap(item =>
    item && typeof item === "object" ? [normalizeFile(item as Record<string, unknown>)] : []
  );
  return { count: numberOrNull(record.count) ?? files.length, files };
}

/** 文件原始内容（二进制）；超过 maxBytes 直接中止读取，避免大文件拖垮进程。 */
export async function getKnowledgeFileContent(
  config: OpenJiuwenConfig,
  input: { knowledgeId: string; fileId: string; workspaceId: string; maxBytes?: number; signal?: AbortSignal }
): Promise<{ contentType: string; bytes: Buffer }> {
  const maxBytes = input.maxBytes ?? 25 * 1024 * 1024;
  const response = await platformRequest(config, {
    path: `v1/0/agent-manager/knowledges/${encodeURIComponent(input.knowledgeId)}/files/${encodeURIComponent(input.fileId)}/content`,
    query: { workspace_id: input.workspaceId },
    signal: input.signal,
    timeoutMs: 60_000,
    label: "openJiuwen 知识库文件读取",
  });
  const declaredLength = Number(response.headers.get("content-length") ?? "");
  if (Number.isFinite(declaredLength) && declaredLength > maxBytes) {
    void response.body?.cancel().catch(() => {});
    throw new OpenJiuwenError(`文件超过 ${sizeLimitText(maxBytes)} 读取上限`, "protocol", 413);
  }
  const contentType = response.headers.get("content-type") ?? "application/octet-stream";
  if (!response.body) {
    const bytes = Buffer.from(await response.arrayBuffer());
    if (bytes.length > maxBytes) throw new OpenJiuwenError(`文件超过 ${sizeLimitText(maxBytes)} 读取上限`, "protocol", 413);
    return { contentType, bytes };
  }
  const reader = response.body.getReader();
  const chunks: Buffer[] = [];
  let total = 0;
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      total += value.byteLength;
      if (total > maxBytes) {
        await reader.cancel().catch(() => {});
        throw new OpenJiuwenError(`文件超过 ${sizeLimitText(maxBytes)} 读取上限`, "protocol", 413);
      }
      chunks.push(Buffer.from(value));
    }
  } finally {
    reader.releaseLock();
  }
  return { contentType, bytes: Buffer.concat(chunks) };
}

/** 上传文档（multipart/form-data，字段名 file）。平台异步解析，返回 file_id 后需轮询列表看状态。 */
export async function uploadKnowledgeFile(
  config: OpenJiuwenConfig,
  input: { knowledgeId: string; workspaceId: string; filename: string; bytes: Buffer; mimeType: string; signal?: AbortSignal }
): Promise<{ fileId: string | null }> {
  const formData = new FormData();
  formData.append("file", new Blob([new Uint8Array(input.bytes)], { type: input.mimeType }), input.filename);
  const response = await platformRequest(config, {
    method: "POST",
    path: `v1/0/agent-manager/knowledges/${encodeURIComponent(input.knowledgeId)}/files`,
    query: { workspace_id: input.workspaceId },
    formData,
    signal: input.signal,
    timeoutMs: 60_000,
    label: "openJiuwen 知识库文件上传",
  });
  const json = await readJson(response);
  const record = (json ?? {}) as Record<string, unknown>;
  return { fileId: textOf(record.file_id) || textOf(record.fileId) || null };
}

/** 删除单个文件（实测可用；batch-delete 在本部署会 500，不要用）。 */
export async function deleteKnowledgeFile(
  config: OpenJiuwenConfig,
  input: { knowledgeId: string; fileId: string; workspaceId: string; signal?: AbortSignal }
): Promise<void> {
  await platformRequest(config, {
    method: "DELETE",
    path: `v1/0/agent-manager/knowledges/${encodeURIComponent(input.knowledgeId)}/files/${encodeURIComponent(input.fileId)}`,
    query: { workspace_id: input.workspaceId },
    signal: input.signal,
    label: "openJiuwen 知识库文件删除",
  });
}

export type OpenJiuwenKnowledgeBase = { kbId: string; name: string; description: string };

/** 工作空间知识库目录：平台 v2 列表接口可用（v1 GET /knowledges 为 405）。 */
export async function listKnowledgeBases(
  config: OpenJiuwenConfig,
  input: { workspaceId: string; signal?: AbortSignal }
): Promise<OpenJiuwenKnowledgeBase[]> {
  const response = await platformRequest(config, {
    path: "v2/0/agent-manager/knowledge-bases",
    query: { workspace_id: input.workspaceId },
    signal: input.signal,
    label: "openJiuwen 知识库目录",
  });
  const json = await readJson(response);
  const record = (json ?? {}) as Record<string, unknown>;
  const items = Array.isArray(record.items) ? record.items : [];
  return items.flatMap(item => {
    if (!item || typeof item !== "object") return [];
    const raw = item as Record<string, unknown>;
    const kbId = textOf(raw.knowledge_base_id) || textOf(raw.knowledgeBaseId) || textOf(raw.kb_id);
    if (!kbId) return [];
    return [{ kbId, name: textOf(raw.name) || textOf(raw.knowledge_base_name), description: textOf(raw.description) }];
  });
}

export type OpenJiuwenMemoryRepository = { repoId: string; name: string; description: string };

export async function listMemoryRepositories(
  config: OpenJiuwenConfig,
  input: { workspaceId: string; signal?: AbortSignal }
): Promise<OpenJiuwenMemoryRepository[]> {
  const response = await platformRequest(config, {
    path: "v2/0/agent-manager/memory-repositories",
    query: { workspace_id: input.workspaceId },
    signal: input.signal,
    label: "openJiuwen 记忆库列表",
  });
  const json = await readJson(response);
  const record = (json ?? {}) as Record<string, unknown>;
  const items = Array.isArray(record.items) ? record.items : [];
  return items.flatMap(item => {
    if (!item || typeof item !== "object") return [];
    const raw = item as Record<string, unknown>;
    const repoId = textOf(raw.memory_repo_id) || textOf(raw.memoryRepoId) || textOf(raw.repo_id);
    if (!repoId) return [];
    return [{ repoId, name: textOf(raw.name), description: textOf(raw.description) }];
  });
}

export type OpenJiuwenMemory = {
  memoryId: string;
  content: string;
  type: string;
  updatedAtMs: number | null;
};

function normalizeMemory(raw: Record<string, unknown>): OpenJiuwenMemory | null {
  const memoryId = textOf(raw.memory_id) || textOf(raw.memoryId) || textOf(raw.id);
  if (!memoryId) return null;
  return {
    memoryId,
    content: textOf(raw.content) || textOf(raw.text) || textOf(raw.memory),
    type: textOf(raw.memory_type) || textOf(raw.memoryType) || textOf(raw.type) || "unknown",
    updatedAtMs: numberOrNull(raw.update_time) ?? numberOrNull(raw.updatedAt) ?? numberOrNull(raw.updated_at_ms) ?? null,
  };
}

/** 记忆条目列表（分页）。 */
export async function listMemories(
  config: OpenJiuwenConfig,
  input: { repoId: string; workspaceId: string; pageNum?: number; pageSize?: number; memoryType?: string; signal?: AbortSignal }
): Promise<{ total: number; pageNum: number; pageSize: number; memories: OpenJiuwenMemory[] }> {
  const response = await platformRequest(config, {
    path: `v2/0/agent-manager/memory-repositories/${encodeURIComponent(input.repoId)}/memories`,
    query: {
      workspace_id: input.workspaceId,
      page_num: input.pageNum ?? 1,
      page_size: input.pageSize ?? 20,
      memory_type: input.memoryType,
    },
    signal: input.signal,
    label: "openJiuwen 记忆库查询",
  });
  const json = await readJson(response);
  const record = (json ?? {}) as Record<string, unknown>;
  const items = Array.isArray(record.items) ? record.items : [];
  const memories: OpenJiuwenMemory[] = [];
  for (const item of items) {
    if (!item || typeof item !== "object") continue;
    const memory = normalizeMemory(item as Record<string, unknown>);
    if (memory) memories.push(memory);
  }
  return {
    total: numberOrNull(record.total) ?? memories.length,
    pageNum: numberOrNull(record.page_num) ?? (input.pageNum ?? 1),
    pageSize: numberOrNull(record.page_size) ?? (input.pageSize ?? 20),
    memories,
  };
}

/**
 * 只读桥接：平台 v2 记忆列表按当前用户过滤，服务账号读不到 runtime 的 testUser 空间。
 * 桥接服务（openJiuwen 主机、Token 保护、只读）返回内部 LTM 列表；字段为 memories 数组。
 */
export async function listMemoriesViaBridge(input: {
  baseUrl: string;
  token: string;
  /** 多记忆库挂载时的来源；桥接按 repo 查询对应空间的条目。 */
  repoId?: string;
  pageNum?: number;
  pageSize?: number;
  memoryType?: string;
  signal?: AbortSignal;
}): Promise<{ total: number; pageNum: number; pageSize: number; memories: OpenJiuwenMemory[] }> {
  if (!input.baseUrl.trim() || !input.token.trim())
    throw new OpenJiuwenError("记忆桥接未配置", "config");
  let url: URL;
  try {
    url = new URL(input.baseUrl.trim());
  } catch {
    throw new OpenJiuwenError("记忆桥接地址不是合法 URL", "config");
  }
  url.pathname = `${url.pathname.replace(/\/+$/, "")}/memories`;
  url.search = "";
  url.hash = "";
  if (input.repoId) url.searchParams.set("repo", input.repoId);
  url.searchParams.set("page_num", String(input.pageNum ?? 1));
  url.searchParams.set("page_size", String(input.pageSize ?? 20));
  if (input.memoryType) url.searchParams.set("memory_type", input.memoryType);
  const timeout = AbortSignal.timeout(20_000);
  const signal = input.signal ? AbortSignal.any([input.signal, timeout]) : timeout;
  const response = await fetch(url, {
    headers: { "X-Bridge-Token": input.token, Accept: "application/json" },
    redirect: "error",
    signal,
  }).catch(() => {
    throw new OpenJiuwenError("记忆桥接连接失败或超时", "network");
  });
  if (!response.ok) {
    void response.body?.cancel().catch(() => {});
    throw new OpenJiuwenError(`记忆桥接失败 (HTTP ${response.status})`, response.status === 401 ? "auth" : "agent", response.status);
  }
  const json = (await response.json().catch(() => null)) as Record<string, unknown> | null;
  if (!json) throw new OpenJiuwenError("记忆桥接返回不是合法 JSON", "protocol");
  const items = Array.isArray(json.memories) ? json.memories : Array.isArray(json.items) ? json.items : [];
  const memories: OpenJiuwenMemory[] = [];
  for (const item of items) {
    if (!item || typeof item !== "object") continue;
    const raw = item as Record<string, unknown>;
    const memoryId = textOf(raw.memory_id) || textOf(raw.memoryId) || textOf(raw.id);
    if (!memoryId) continue;
    const updatedAt = textOf(raw.last_update_time) || textOf(raw.update_time);
    const parsedAt = updatedAt ? Date.parse(updatedAt.replace(" ", "T")) : Number.NaN;
    memories.push({
      memoryId,
      content: textOf(raw.content) || textOf(raw.memory),
      type: textOf(raw.type) || textOf(raw.memory_type) || "unknown",
      updatedAtMs: Number.isFinite(parsedAt) ? parsedAt : null,
    });
  }
  const total = numberOrNull(json.total) ?? memories.length;
  return {
    total,
    pageNum: numberOrNull(json.page_num) ?? (input.pageNum ?? 1),
    pageSize: numberOrNull(json.page_size) ?? (input.pageSize ?? 20),
    memories,
  };
}

/** 更新已有记忆（纯 PUT，memory_id 必填；新增不在这里做）。 */export async function updateMemory(
  config: OpenJiuwenConfig,
  input: { repoId: string; workspaceId: string; memoryId: string; content: string; type?: string; signal?: AbortSignal }
): Promise<void> {
  if (!input.memoryId.trim()) throw new OpenJiuwenError("记忆条目缺少 memory_id，无法更新", "protocol");
  await platformRequest(config, {
    method: "PUT",
    path: `v2/0/agent-manager/memory-repositories/${encodeURIComponent(input.repoId)}/memories`,
    query: { workspace_id: input.workspaceId },
    body: { memories: [{ memory_id: input.memoryId, content: input.content, type: input.type ?? "fact" }] },
    signal: input.signal,
    label: "openJiuwen 记忆更新",
  });
}

/** 批量删除记忆（测试数据清理与纠错删除用）。 */
export async function deleteMemories(
  config: OpenJiuwenConfig,
  input: { repoId: string; workspaceId: string; memoryIds: string[]; signal?: AbortSignal }
): Promise<void> {
  if (!input.memoryIds.length) return;
  await platformRequest(config, {
    method: "POST",
    path: `v2/0/agent-manager/memory-repositories/${encodeURIComponent(input.repoId)}/memories/batch-delete`,
    query: { workspace_id: input.workspaceId },
    body: { memory_ids: input.memoryIds },
    signal: input.signal,
    label: "openJiuwen 记忆删除",
  });
}

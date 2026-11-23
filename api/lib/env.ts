import "dotenv/config";

/**
 * Node 24 的 fetch 在 NODE_USE_ENV_PROXY=1 时会走 HTTP_PROXY；
 * 内网 openJiuwen（172.16.1.17 / 隧道网桥 172.30.0.1）必须直连，
 * 否则请求会被本机代理拦截成 502。这里在应用启动早期把内网主机
 * 追加进 NO_PROXY（dotenv 已先执行，undici 全局 dispatcher 尚未创建）。
 */
const DIRECT_HOSTS = ["172.16.1.17", "172.30.0.1"];
{
  const current = process.env.NO_PROXY ?? process.env.no_proxy ?? "";
  const merged = Array.from(new Set([...current.split(","), ...DIRECT_HOSTS].map(item => item.trim()).filter(Boolean))).join(",");
  process.env.NO_PROXY = merged;
  process.env.no_proxy = merged;
}

const MIN_APP_SECRET_BYTES = 32;
const FORBIDDEN_APP_SECRETS = new Set([
  "fde-training-secret",
  "fde-training-secret-2026",
]);

function envVar(name: string, defaultValue = ""): string {
  return process.env[name] ?? defaultValue;
}

export const env = {
  appId: envVar("APP_ID"),
  isProduction: process.env.NODE_ENV === "production",
  databaseUrl: envVar("DATABASE_URL"),
  visitAiAnalysisEnabled: resolveVisitAiAnalysisEnabled(
    process.env.VISIT_AI_ANALYSIS_ENABLED,
    process.env.NODE_ENV === "production"
  ),
  featureProjectSpace: resolveFeatureFlag(
    process.env.FEATURE_PROJECT_SPACE,
    process.env.NODE_ENV === "production"
  ),
  featureProjectMemoryWrite: resolveFeatureFlag(
    process.env.FEATURE_PROJECT_MEMORY_WRITE,
    process.env.NODE_ENV === "production"
  ),
  featureProjectMemoryWorker: resolveFeatureFlag(
    process.env.FEATURE_PROJECT_MEMORY_WORKER,
    process.env.NODE_ENV === "production"
  ),
  featureProjectMemorySearch: resolveFeatureFlag(
    process.env.FEATURE_PROJECT_MEMORY_SEARCH,
    process.env.NODE_ENV === "production"
  ),
  featureProjectDocumentParse: resolveFeatureFlag(
    process.env.FEATURE_PROJECT_DOCUMENT_PARSE,
    process.env.NODE_ENV === "production"
  ),
  featureProjectMemoryAi: resolveFeatureFlag(
    process.env.FEATURE_PROJECT_MEMORY_AI,
    process.env.NODE_ENV === "production"
  ),
  featureProjectAiOrganizer: resolveFeatureFlag(
    process.env.FEATURE_PROJECT_AI_ORGANIZER,
    process.env.NODE_ENV === "production"
  ),
  projectMemoryAiAudience:
    process.env.PROJECT_MEMORY_AI_AUDIENCE === "owners"
      ? ("owners" as const)
      : ("admin" as const),
  featureProjectTimelineDigest: resolveFeatureFlag(
    process.env.FEATURE_PROJECT_TIMELINE_DIGEST,
    process.env.NODE_ENV === "production"
  ),
  featureProjectPlan: resolveFeatureFlag(
    process.env.FEATURE_PROJECT_PLAN,
    process.env.NODE_ENV === "production"
  ),
  featureProjectUiV2: resolveFeatureFlag(
    process.env.FEATURE_PROJECT_UI_V2,
    process.env.NODE_ENV === "production"
  ),
  featureProjectDelivery: resolveFeatureFlag(
    process.env.FEATURE_PROJECT_DELIVERY,
    process.env.NODE_ENV === "production"
  ),
  featureProjectGithubSync: resolveFeatureFlag(
    process.env.FEATURE_PROJECT_GITHUB_SYNC,
    process.env.NODE_ENV === "production"
  ),
  featureOpenjiuwenAgent: resolveFeatureFlag(
    process.env.FEATURE_OPENJIUWEN_AGENT,
    process.env.NODE_ENV === "production"
  ),
  githubReadToken: envVar("GITHUB_READ_TOKEN"),
  githubApiBaseUrl: envVar("GITHUB_API_BASE_URL", "https://api.github.com"),
  githubApiVersion: envVar("GITHUB_API_VERSION", "2026-03-10"),
  featureLegacyAssignment: resolveFeatureFlag(
    process.env.FEATURE_LEGACY_ASSIGNMENT,
    process.env.NODE_ENV === "production"
  ),
  /** 自建知识库（形态 A）：读取召回 + 主动问答入口。默认开发开、生产关（需显式开启）。 */
  featureOpenjiuwenKb: resolveFeatureFlag(
    process.env.FEATURE_OPENJIUWEN_KB,
    process.env.NODE_ENV === "production"
  ),
  /** 写入沉淀 worker（会消耗商汤向量额度）：生产需显式开启。 */
  featureOpenjiuwenKbSync: resolveFeatureFlag(
    process.env.FEATURE_OPENJIUWEN_KB_SYNC,
    process.env.NODE_ENV === "production"
  ),
  /** 中台知识库/记忆库数据目录（读写均走 openJiuwen 管理接口）：生产需显式开启。 */
  featureOpenjiuwenData: resolveFeatureFlag(
    process.env.FEATURE_OPENJIUWEN_DATA,
    process.env.NODE_ENV === "production"
  ),
  /** 只读记忆桥接（平台记忆按用户隔离时，用于读取 testUser 空间）；未配置则走公开接口。 */
  openjiuwenMemoryBridgeUrl: envVar("OPENJIUWEN_MEMORY_BRIDGE_URL"),
  openjiuwenMemoryBridgeToken: envVar("OPENJIUWEN_MEMORY_BRIDGE_TOKEN"),
  /** 状态变更自动写回中台记忆库：生产需显式开启，避免误沉淀。 */
  featureOpenjiuwenMemoryAuto: resolveFeatureFlag(
    process.env.FEATURE_OPENJIUWEN_MEMORY_AUTO,
    process.env.NODE_ENV === "production"
  ),
  projectFileRoot: envVar("PROJECT_FILE_ROOT"),
};

export function resolveFeatureFlag(
  value: string | undefined,
  isProduction: boolean
) {
  if (value === "true") return true;
  if (value === "false") return false;
  return !isProduction;
}

export function resolveVisitAiAnalysisEnabled(
  value: string | undefined,
  isProduction: boolean
) {
  if (value === "true") return true;
  if (value === "false") return false;
  return !isProduction;
}

export function validateAppSecret(value: string | undefined): string {
  const secret = (value || process.env.JWT_SECRET || process.env.APP_SECRET)?.trim() ?? "";
  if (!secret) {
    throw new Error("APP_SECRET or JWT_SECRET is required");
  }
  if (Buffer.byteLength(secret, "utf8") < MIN_APP_SECRET_BYTES) {
    throw new Error(
      `APP_SECRET must be at least ${MIN_APP_SECRET_BYTES} bytes`
    );
  }
  if (
    FORBIDDEN_APP_SECRETS.has(secret) ||
    secret.startsWith("fde-training-secret-")
  ) {
    throw new Error("APP_SECRET uses a forbidden historical default");
  }
  return secret;
}

let appSecretBytes: Uint8Array | null = null;

export function getAppSecretBytes(): Uint8Array {
  if (!appSecretBytes) {
    appSecretBytes = new TextEncoder().encode(
      validateAppSecret(process.env.APP_SECRET || process.env.JWT_SECRET)
    );
  }
  return appSecretBytes;
}

export function assertRuntimeEnv(): void {
  getAppSecretBytes();
}

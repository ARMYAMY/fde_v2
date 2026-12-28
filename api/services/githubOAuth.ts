import { config as loadDotenv } from "dotenv";
import { createHash, randomBytes, timingSafeEqual } from "node:crypto";
import { getSqliteClient } from "../queries/connection";
import { issueAccessToken, verifyAccessToken } from "./authToken";
import { migrateGithubOAuthSchema } from "./githubOAuthSchema";

export interface GithubOAuthConfig {
  clientId: string;
  clientSecret: string;
  redirectUri: string;
}

export interface GithubUserProfile {
  id: number | string;
  login: string;
  name: string | null;
  avatar_url: string | null;
  email: string | null;
}

export interface LocalAuthUser {
  id: number;
  github_id: string | null;
  username: string;
  display_name?: string | null;
  real_name?: string | null;
  source?: string;
  avatar_url: string | null;
  email: string | null;
  status: string;
  role: string;
}

export class GithubOAuthError extends Error {
  constructor(
    public readonly code: string,
    message: string,
    public readonly statusCode: number = 400
  ) {
    super(message);
    this.name = "GithubOAuthError";
  }
}

export function getGithubOAuthConfig(): GithubOAuthConfig {
  if (!process.env.GITHUB_CLIENT_SECRET || !process.env.GITHUB_CLIENT_ID) {
    loadDotenv();
  }
  return {
    clientId: process.env.GITHUB_CLIENT_ID || "",
    clientSecret: process.env.GITHUB_CLIENT_SECRET || "",
    redirectUri:
      process.env.GITHUB_REDIRECT_URI ||
      "http://localhost:3000/auth/github/callback",
  };
}

// ── 服务端 state 校验（单飞消费 + 10 分钟过期）────────────────────────
// state 由前端生成后先经 /api/auth/github/config 侧的登记接口换取 HMAC；
// 修复前：服务端只判非空，任意 state 都放行（CSRF 可绕过）。
// 现在由服务端签发 state（含随机 nonce + HMAC），回调时校验并单次消费。
const STATE_TTL_MS = 10 * 60_000;

interface PendingState {
  signature: string;
  codeVerifier: string;
  createdAt: number;
}

function stateHmacKey(): Uint8Array {
  const secret = process.env.APP_SECRET || "";
  return createHash("sha256").update(`oauth-state:${secret}`).digest();
}

/** 登录发起时由服务端签发 state（随机 nonce + HMAC）并生成 PKCE verifier。 */
export function beginGithubOAuthState(now = Date.now()): { state: string; codeChallenge: string } {
  const nonce = randomBytes(16).toString("hex");
  const codeVerifier = randomBytes(32).toString("base64url");
  const payload = `${nonce}.${now}`;
  const signature = createHash("sha256").update(payload).update(stateHmacKey()).digest("hex").slice(0, 32);
  const state = `${payload}.${signature}`;
  const codeChallenge = createHash("sha256").update(codeVerifier).digest("base64url");
  pendingStates.set(state, { signature, codeVerifier, createdAt: now });
  // 控制 map 规模：清掉过期项
  for (const [key, value] of pendingStates) {
    if (now - value.createdAt > STATE_TTL_MS * 2) pendingStates.delete(key);
  }
  return { state, codeChallenge };
}

/** 回调时校验 state（存在 + 未过期 + 签名匹配），成功即消费（不可重放），返回 PKCE verifier。 */
export function consumeGithubOAuthState(state: string, now = Date.now()): { codeVerifier: string } | null {
  const pending = pendingStates.get(state);
  if (!pending) return null;
  pendingStates.delete(state);
  if (now - pending.createdAt > STATE_TTL_MS) return null;
  // 重新计算签名并常量时间比较
  const payload = state.slice(0, state.lastIndexOf("."));
  const expected = createHash("sha256").update(payload).update(stateHmacKey()).digest("hex").slice(0, 32);
  const a = Buffer.from(expected, "utf8");
  const b = Buffer.from(pending.signature, "utf8");
  if (a.length !== b.length || !timingSafeEqual(a, b)) return null;
  return { codeVerifier: pending.codeVerifier };
}

const pendingStates = new Map<string, PendingState>();

/**
 * 携带 client_id, client_secret, code, redirect_uri 请求 GitHub 换取 access_token。
 */
export async function exchangeGithubCode(
  code: string,
  customRedirectUri?: string,
  codeVerifier?: string
): Promise<string> {
  const config = getGithubOAuthConfig();
  const redirectUri = customRedirectUri || config.redirectUri;

  if (!config.clientId || !config.clientSecret) {
    throw new GithubOAuthError(
      "missing_config",
      "GITHUB_CLIENT_ID 或 GITHUB_CLIENT_SECRET 未配置",
      500
    );
  }

  let res: Response;
  try {
    res = await fetch("https://github.com/login/oauth/access_token", {
      method: "POST",
      headers: {
        Accept: "application/json",
        "Content-Type": "application/json",
        "User-Agent": "FDE-OAuth-Client",
      },
      body: JSON.stringify({
        client_id: config.clientId,
        client_secret: config.clientSecret,
        code,
        redirect_uri: redirectUri,
        ...(codeVerifier ? { code_verifier: codeVerifier } : {}),
      }),
      signal: AbortSignal.timeout(10_000),
    });
  } catch (err: unknown) {
    if ((err as Error)?.name === "TimeoutError" || (err as Error)?.name === "AbortError") {
      throw new GithubOAuthError("timeout", "连接 GitHub 超时，请稍后重试", 504);
    }
    throw new GithubOAuthError("network_error", "请求 GitHub 授权服务器失败", 502);
  }

  if (!res.ok) {
    throw new GithubOAuthError(
      "github_http_error",
      `GitHub Token 换取响应失败 (${res.status})`,
      res.status >= 500 ? 502 : 400
    );
  }

  const data = (await res.json()) as {
    access_token?: string;
    error?: string;
    error_description?: string;
  };

  if (data.error) {
    if (data.error === "bad_verification_code") {
      throw new GithubOAuthError(
        "bad_verification_code",
        "授权已失效，请重新登录",
        401
      );
    }
    if (data.error === "redirect_uri_mismatch") {
      console.error(
        `[GitHub OAuth] redirect_uri_mismatch: configured redirect_uri="${redirectUri}"`
      );
      throw new GithubOAuthError(
        "redirect_uri_mismatch",
        "登录配置异常，请联系管理员",
        500
      );
    }
    throw new GithubOAuthError(
      data.error,
      data.error_description || "换取 GitHub 授权令牌失败",
      400
    );
  }

  if (!data.access_token) {
    throw new GithubOAuthError(
      "missing_token",
      "GitHub 未返回 access_token",
      502
    );
  }

  return data.access_token;
}

/**
 * 获取 GitHub 用户信息及主要邮箱（若隐藏公开邮箱则调用 /user/emails 兜底）。
 */
export async function fetchGithubUserProfile(
  accessToken: string
): Promise<GithubUserProfile> {
  let userRes: Response;
  try {
    userRes = await fetch("https://api.github.com/user", {
      headers: {
        Authorization: `Bearer ${accessToken}`,
        Accept: "application/vnd.github+json",
        "User-Agent": "FDE-OAuth-Client",
      },
      signal: AbortSignal.timeout(10_000),
    });
  } catch (err: unknown) {
    if ((err as Error)?.name === "TimeoutError" || (err as Error)?.name === "AbortError") {
      throw new GithubOAuthError("timeout", "连接 GitHub 超时，请稍后重试", 504);
    }
    throw new GithubOAuthError("network_error", "拉取 GitHub 用户信息失败", 502);
  }

  if (!userRes.ok) {
    throw new GithubOAuthError(
      "user_fetch_failed",
      `获取 GitHub 用户信息失败 (${userRes.status})`,
      userRes.status >= 500 ? 502 : 401
    );
  }

  const userData = (await userRes.json()) as {
    id: number;
    login: string;
    name?: string | null;
    avatar_url?: string | null;
    email?: string | null;
  };

  let email = userData.email || null;

  // 兜底逻辑：若公开邮箱为空，调用 /user/emails 拉取 verified + primary 邮箱
  if (!email) {
    try {
      const emailRes = await fetch("https://api.github.com/user/emails", {
        headers: {
          Authorization: `Bearer ${accessToken}`,
          Accept: "application/vnd.github+json",
          "User-Agent": "FDE-OAuth-Client",
        },
        signal: AbortSignal.timeout(10_000),
      });

      if (emailRes.ok) {
        const emails = (await emailRes.json()) as Array<{
          email: string;
          primary: boolean;
          verified: boolean;
        }>;
        if (Array.isArray(emails)) {
          const primaryVerified = emails.find(e => e.primary && e.verified);
          const verified = emails.find(e => e.verified);
          email = primaryVerified?.email || verified?.email || emails[0]?.email || null;
        }
      }
    } catch {
      // 邮箱拉取失败不阻断核心登录流程
    }
  }

  return {
    id: userData.id,
    login: userData.login,
    name: userData.name || null,
    avatar_url: userData.avatar_url || null,
    email,
  };
}

/**
 * 依据 GitHub 不可变 ID 查询或创建本地用户。
 *
 * 安全口径（2026-11-23 修复）：
 * - 不再按用户名自动绑定已有本地账号（原逻辑允许同名 GitHub 账号接管 admin）。
 *   绑定必须由管理员在用户管理里显式操作，或用户本人在登录后验证后绑定。
 * - 新建的 GitHub 用户一律 `pending`，等待管理员审批（与本地注册同一口径）。
 */
export function findOrCreateGithubUser(profile: GithubUserProfile): LocalAuthUser {
  const db = getSqliteClient();

  const githubIdStr = String(profile.id);
  // Drizzle SQLite integer(..., { mode: "timestamp" }) 使用秒级时间戳 (Unix seconds)
  const now = Math.floor(Date.now() / 1000);

  return db.transaction(() => {
    // Keep any legacy source normalization inside the same rollback boundary.
    migrateGithubOAuthSchema(db);
    // 1. 先按不可变 github_id 查询
    const byGithubId = db
      .prepare(
        "SELECT id, github_id, username, display_name, real_name, email, avatar_url, token_version, must_change_password, status, role FROM users WHERE github_id = ?"
      )
      .get(githubIdStr) as
      | {
          id: number;
          github_id: string | null;
          username: string;
          display_name: string | null;
          real_name: string | null;
          email: string | null;
          avatar_url: string | null;
          token_version: number;
          must_change_password: number;
          status: string;
          role: string;
        }
      | undefined;

    if (byGithubId) {
      if (byGithubId.status === "pending")
        throw new GithubOAuthError("account_pending", "GitHub 账号已登记，等待管理员审批后即可登录", 403);
      if (byGithubId.status !== "approved" || byGithubId.must_change_password)
        throw new GithubOAuthError("account_restricted", "请先通过工作台本地登录完成改密，或联系管理员", 403);
      // 二次登录：更新最新资料，不产生重复记录
      db.prepare(
        "UPDATE users SET username = ?, display_name = COALESCE(?, display_name), real_name = COALESCE(real_name, ?), email = COALESCE(?, email), avatar_url = COALESCE(?, avatar_url), source = 'github', updated_at = ? WHERE id = ?"
      ).run(
        profile.login,
        profile.name || profile.login,
        profile.name || null,
        profile.email,
        profile.avatar_url,
        now,
        byGithubId.id
      );

      return {
        id: byGithubId.id,
        github_id: githubIdStr,
        username: profile.login,
        display_name: profile.name || profile.login,
        real_name: byGithubId.real_name || profile.name,
        source: "github",
        avatar_url: profile.avatar_url || byGithubId.avatar_url,
        email: profile.email || byGithubId.email,
        status: byGithubId.status,
        role: byGithubId.role,
      };
    }

    // 2.（已移除）同名自动绑定：任何同名且未绑定 github_id 的本地账号都不再被自动接管。
    //    用户名冲突时直接走第 3 步，用后缀区分。

    const byUsername = db
      .prepare(
        "SELECT id FROM users WHERE username = ?"
      )
      .get(profile.login) as { id: number } | undefined;

    // 3. 首次登录：创建新用户（一律 pending，等待管理员审批）
    // 如果 username 已被其他账号占用，则添加后缀避免 UNIQUE 约束冲突
    let targetUsername = profile.login;
    if (byUsername) {
      targetUsername = `${profile.login}_${githubIdStr.slice(-4)}`;
    }

    const insertResult = db
      .prepare(`
        INSERT INTO users (
          username,
          password_hash,
          display_name,
          real_name,
          role,
          status,
          token_version,
          github_id,
          email,
          avatar_url,
          source,
          created_at,
          updated_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      `)
      .run(
        targetUsername,
        "oauth:github",
        profile.name || profile.login,
        profile.name || null,
        "user",
        "pending", // 第三方注册同样走管理员审批，不自动激活
        0,
        githubIdStr,
        profile.email,
        profile.avatar_url,
        "github",
        now,
        now
      );

    const newUserId = Number(insertResult.lastInsertRowid);
    return {
      id: newUserId,
      github_id: githubIdStr,
      username: targetUsername,
      display_name: profile.name || profile.login,
      real_name: profile.name || null,
      source: "github",
      avatar_url: profile.avatar_url,
      email: profile.email,
      status: "pending",
      role: "user",
    };
  }).immediate();
}

/**
 * 执行完整的 GitHub 授权码模式登录逻辑并签发本地 JWT。
 * state 由服务端签发与消费（见 beginGithubOAuthState/consumeGithubOAuthState）。
 */
export async function authenticateWithGithubCode(
  code: string,
  state: string,
  customRedirectUri?: string
): Promise<{ token: string; user: LocalAuthUser }> {
  if (!code || typeof code !== "string" || !code.trim()) {
    throw new GithubOAuthError("missing_code", "缺少授权码 (code)", 400);
  }
  if (!state || typeof state !== "string" || !state.trim()) {
    throw new GithubOAuthError("missing_state", "缺少防伪标识 (state)", 400);
  }
  const pending = consumeGithubOAuthState(state);
  if (!pending) {
    throw new GithubOAuthError(
      "invalid_state",
      "登录会话已失效或校验失败，请重新发起登录",
      401
    );
  }

  const accessToken = await exchangeGithubCode(code, customRedirectUri, pending.codeVerifier);
  const profile = await fetchGithubUserProfile(accessToken);
  const user = findOrCreateGithubUser(profile);

  if (user.status !== "approved") {
    throw new GithubOAuthError(
      "account_pending",
      "GitHub 账号已登记，等待管理员审批后即可登录",
      403
    );
  }

  // 获取该用户的 tokenVersion 用于签发与校验
  const db = getSqliteClient();
  const row = db
    .prepare("SELECT token_version, must_change_password, status FROM users WHERE id = ?")
    .get(user.id) as { token_version: number; must_change_password: number; status: string } | undefined;
  if (!row || row.status !== "approved" || row.must_change_password)
    throw new GithubOAuthError("account_restricted", "请先通过工作台本地登录完成改密，或联系管理员", 403);
  const tokenVersion = row.token_version;

  const token = await issueAccessToken(user.id, tokenVersion);

  return {
    token,
    user,
  };
}

/**
 * 校验 Token 并返回对应的用户资料。
 */
export async function getAuthenticatedUser(token: string): Promise<LocalAuthUser | null> {
  const verified = await verifyAccessToken(token);
  if (!verified) return null;

  const db = getSqliteClient();
  migrateGithubOAuthSchema(db);

  const row = db
    .prepare(
      "SELECT id, github_id, username, email, avatar_url, token_version, status, role FROM users WHERE id = ?"
    )
    .get(verified.userId) as
    | {
        id: number;
        github_id: string | null;
        username: string;
        email: string | null;
        avatar_url: string | null;
        token_version: number;
        status: string;
        role: string;
      }
    | undefined;

  if (!row || row.status !== "approved" || row.token_version !== verified.tokenVersion) {
    return null;
  }

  return {
    id: row.id,
    github_id: row.github_id,
    username: row.username,
    avatar_url: row.avatar_url,
    email: row.email,
    status: row.status,
    role: row.role,
  };
}

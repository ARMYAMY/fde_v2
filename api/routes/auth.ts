import { Hono } from "hono";
import {
  authenticateWithGithubCode,
  beginGithubOAuthState,
  getAuthenticatedUser,
  getGithubOAuthConfig,
  GithubOAuthError,
} from "../services/githubOAuth";

export const authRoutes = new Hono();

/**
 * 获取 GitHub 授权前端所需公开配置（严禁暴露 clientSecret）。
 */
authRoutes.get("/github/config", c => {
  const config = getGithubOAuthConfig();
  return c.json({
    clientId: config.clientId,
    redirectUri: config.redirectUri,
  });
});

/**
 * 登录发起入口：服务端签发 state（HMAC + 单次消费），前端只透传，不再自造 state。
 */
authRoutes.get("/github/begin", c => {
  const config = getGithubOAuthConfig();
  if (!config.clientId) {
    return c.json({ error: "missing_config", message: "GITHUB_CLIENT_ID 未配置" }, 500);
  }
  const { state, codeChallenge } = beginGithubOAuthState();
  const authorizeUrl =
    `https://github.com/login/oauth/authorize?client_id=${encodeURIComponent(config.clientId)}` +
    `&redirect_uri=${encodeURIComponent(config.redirectUri)}` +
    `&scope=${encodeURIComponent("read:user user:email")}` +
    `&state=${encodeURIComponent(state)}` +
    `&code_challenge=${encodeURIComponent(codeChallenge)}` +
    `&code_challenge_method=S256`;
  return c.json({ state, authorizeUrl });
});

/**
 * 核心登录接口：校验 state（服务端签发+单次消费）、换取 GitHub Token、查建用户、签发本地登录态。
 */
authRoutes.post("/github/callback", async c => {
  let body: { code?: unknown; state?: unknown };
  try {
    body = (await c.req.json()) as { code?: unknown; state?: unknown };
  } catch {
    return c.json({ error: "Invalid JSON body" }, 400);
  }

  const code = typeof body?.code === "string" ? body.code.trim() : "";
  const state = typeof body?.state === "string" ? body.state.trim() : "";

  if (!code || !state) {
    return c.json({ error: "缺少 code 或 state 参数" }, 400);
  }

  try {
    const result = await authenticateWithGithubCode(code, state);

    // 写入 Cookie 兜底跨请求读取
    c.header(
      "Set-Cookie",
      `ai_fde_token=${encodeURIComponent(result.token)}; Path=/; SameSite=Lax; Max-Age=604800`
    );

    return c.json({
      token: result.token,
      user: {
        id: result.user.id,
        github_id: result.user.github_id,
        username: result.user.username,
        avatar_url: result.user.avatar_url,
        email: result.user.email,
        role: result.user.role,
        status: result.user.status,
      },
    });
  } catch (err: unknown) {
    if (err instanceof GithubOAuthError) {
      return c.json(
        {
          error: err.code,
          message: err.message,
        },
        err.statusCode as 400 | 401 | 403 | 404 | 500 | 502 | 504
      );
    }
    const message = (err as Error)?.message || "未知错误";
    return c.json({ error: "internal_error", message }, 500);
  }
});

/**
 * 校验当前登录态并返回用户信息。
 * 支持 Header: Authorization: Bearer <token> 或 Cookie: ai_fde_token
 */
authRoutes.get("/me", async c => {
  let token = "";

  const authHeader = c.req.header("Authorization") || "";
  const bearerMatch = authHeader.match(/^Bearer\s+(.+)$/i);
  if (bearerMatch) {
    token = bearerMatch[1];
  } else {
    const cookieHeader = c.req.header("Cookie") || "";
    const cookieMatch = cookieHeader.match(/(?:^|;\s*)ai_fde_token=([^;]+)/);
    if (cookieMatch) {
      token = decodeURIComponent(cookieMatch[1]);
    }
  }

  if (!token) {
    return c.json({ error: "Unauthorized", message: "未提供认证令牌" }, 401);
  }

  const user = await getAuthenticatedUser(token);
  if (!user) {
    return c.json({ error: "Unauthorized", message: "认证已过期或无效" }, 401);
  }

  return c.json({
    id: user.id,
    github_id: user.github_id,
    username: user.username,
    avatar_url: user.avatar_url,
    email: user.email,
    role: user.role,
    status: user.status,
  });
});

/**
 * 清除本地登录态 / Cookie。
 */
authRoutes.post("/logout", c => {
  c.header(
    "Set-Cookie",
    "ai_fde_token=; Path=/; Expires=Thu, 01 Jan 1970 00:00:00 GMT; SameSite=Lax"
  );
  return c.json({ success: true });
});

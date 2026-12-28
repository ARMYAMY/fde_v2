/* eslint-disable @typescript-eslint/no-explicit-any -- 测试断言未类型的 JSON 响应 */
import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import Database from "better-sqlite3";
import { createApp } from "../app";
import { migrateGithubOAuthSchema } from "../services/githubOAuthSchema";
import { issueAccessToken } from "../services/authToken";
import { beginGithubOAuthState, consumeGithubOAuthState, findOrCreateGithubUser } from "../services/githubOAuth";

// Mock connection to use in-memory SQLite for testing
const { testDb } = vi.hoisted(() => {
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const Database = require("better-sqlite3");
  const memDb = new Database(":memory:");
  return { testDb: memDb };
});

vi.mock("../queries/connection", () => {
  return {
    getSqliteClient: () => testDb,
    getDb: () => null,
  };
});

function initTestSchema(db: Database.Database) {
  db.exec(`
    CREATE TABLE IF NOT EXISTS users (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      username TEXT NOT NULL UNIQUE,
      password_hash TEXT NOT NULL,
      display_name TEXT,
      role TEXT NOT NULL DEFAULT 'user',
      status TEXT NOT NULL DEFAULT 'pending',
      must_change_password INTEGER NOT NULL DEFAULT 0,
      token_version INTEGER NOT NULL DEFAULT 0,
      created_at INTEGER
    );
  `);
  migrateGithubOAuthSchema(db);
}

function mockGithubLogin(githubId: number, login: string, name: string | null = null, email: string | null = "user@github.com") {
  vi.spyOn(globalThis, "fetch")
    .mockResolvedValueOnce(
      new Response(
        JSON.stringify({ access_token: `gho_mock_${githubId}` }),
        { status: 200, headers: { "Content-Type": "application/json" } }
      )
    )
    .mockResolvedValueOnce(
      new Response(
        JSON.stringify({
          id: githubId,
          login,
          name,
          avatar_url: `https://avatars.githubusercontent.com/u/${githubId}`,
          email,
        }),
        { status: 200, headers: { "Content-Type": "application/json" } }
      )
    );
}

describe("GitHub OAuth 2.0 Auth API（安全口径 2026-11-23）", () => {
  const originalEnv = { ...process.env };
  let app: ReturnType<typeof createApp>;

  beforeEach(() => {
    process.env.APP_SECRET = "test-secret-at-least-32-bytes-long-1234567890";
    process.env.GITHUB_CLIENT_ID = "test_client_id_123";
    process.env.GITHUB_CLIENT_SECRET = "test_client_secret_xyz";
    process.env.GITHUB_REDIRECT_URI = "http://localhost:3000/auth/github/callback";

    testDb.exec("DROP TABLE IF EXISTS users; DROP TABLE IF EXISTS schema_migrations;");
    initTestSchema(testDb);
    app = createApp();
  });

  afterEach(() => {
    process.env = { ...originalEnv };
    vi.restoreAllMocks();
  });

  describe("GET /api/auth/github/config", () => {
    it("returns public clientId and redirectUri without leaking clientSecret", async () => {
      const res = await app.request("/api/auth/github/config");
      expect(res.status).toBe(200);
      const json = (await res.json()) as any;
      expect(json).toEqual({
        clientId: "test_client_id_123",
        redirectUri: "http://localhost:3000/auth/github/callback",
      });
      expect(json).not.toHaveProperty("clientSecret");
    });
  });

  describe("GET /api/auth/github/begin（服务端签发 state）", () => {
    it("返回带 HMAC 签名的 state 与完整授权 URL", async () => {
      const res = await app.request("/api/auth/github/begin");
      expect(res.status).toBe(200);
      const json = (await res.json()) as any;
      expect(json.state).toMatch(/^[0-9a-f]+\.\d+\.[0-9a-f]{32}$/);
      expect(json.authorizeUrl).toContain("https://github.com/login/oauth/authorize");
      expect(json.authorizeUrl).toContain(`state=${encodeURIComponent(json.state)}`);
      expect(json.authorizeUrl).toContain("code_challenge=");
      expect(json.authorizeUrl).toContain("code_challenge_method=S256");
    });
  });

  describe("state 校验与单次消费", () => {
    it("签发的 state 可校验一次并返回 PKCE verifier，随后失效（防重放）", () => {
      const { state, codeChallenge } = beginGithubOAuthState();
      const first = consumeGithubOAuthState(state);
      expect(first?.codeVerifier).toBeTruthy();
      expect(codeChallenge).toBeTruthy();
      expect(consumeGithubOAuthState(state)).toBeNull();
    });

    it("过期的 state 拒绝（超过 10 分钟）", () => {
      const { state } = beginGithubOAuthState(1000);
      expect(consumeGithubOAuthState(state, 1000 + 11 * 60_000)).toBeNull();
    });

    it("伪造/未登记的 state 拒绝", () => {
      expect(consumeGithubOAuthState("totally.fake.state")).toBeNull();
    });

    it("篡改签名的 state 拒绝", () => {
      const { state } = beginGithubOAuthState();
      const tampered = state.slice(0, -1) + (state.endsWith("a") ? "b" : "a");
      expect(consumeGithubOAuthState(tampered)).toBeNull();
    });
  });

  describe("POST /api/auth/github/callback", () => {
    it.each(["approved", "disabled", "pending", "rejected"])("GitHub 拒绝回调后保留本地资料和登录名 %s", async status => {
      testDb.prepare("INSERT INTO users (username,password_hash,role,status,github_id,must_change_password) VALUES (?,?,?,?,?,?)")
        .run("linked", "fixture", "user", status, "334455", status === "approved" ? 1 : 0);
      const accounts = testDb.prepare("SELECT * FROM users ORDER BY id");
      const before = accounts.all();
      const { state } = beginGithubOAuthState();
      mockGithubLogin(334455, "renamed", "Changed", "changed@example.invalid");
      const response = await app.request("/api/auth/github/callback", {
        method: "POST", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ code: "fixture", state }),
      });
      expect(response.status).toBe(403);
      expect(await response.json()).not.toHaveProperty("token");
      expect(accounts.all()).toEqual(before);
    });
    it("未登记的 state 直接 401（CSRF 防护）", async () => {
      const res = await app.request("/api/auth/github/callback", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ code: "any_code", state: "forged_state" }),
      });
      expect(res.status).toBe(401);
      const json = (await res.json()) as any;
      expect(json.error).toBe("invalid_state");
    });

    it("同一 state 只能消费一次（重放拒绝）", async () => {
      const { state } = beginGithubOAuthState();
      mockGithubLogin(123456, "replay_user");
      const first = await app.request("/api/auth/github/callback", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ code: "code_once", state }),
      });
      expect(first.status).toBe(403); // pending 用户也先完成 exchange
      const second = await app.request("/api/auth/github/callback", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ code: "code_once", state }),
      });
      expect(second.status).toBe(401);
      const json = (await second.json()) as any;
      expect(json.error).toBe("invalid_state");
    });

    it("换取 GitHub token 时携带 PKCE code_verifier", async () => {
      const { state } = beginGithubOAuthState();
      const captured: { body?: Record<string, unknown> } = {};
      vi.spyOn(globalThis, "fetch").mockImplementation(async (url, init) => {
        if (String(url).includes("access_token")) {
          captured.body = JSON.parse(String(init?.body ?? "{}")) as Record<string, unknown>;
          return new Response(JSON.stringify({ access_token: "gho_pkce" }), { status: 200, headers: { "Content-Type": "application/json" } });
        }
        return new Response(JSON.stringify({ id: 5150, login: "pkce_user", name: null, avatar_url: null, email: null }), { status: 200, headers: { "Content-Type": "application/json" } });
      });
      const res = await app.request("/api/auth/github/callback", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ code: "pkce_code", state }),
      });
      expect(res.status).toBe(403);
      expect(captured.body?.code_verifier).toEqual(expect.any(String));
      expect((captured.body?.code_verifier as string).length).toBeGreaterThan(20);
    });

    it("新 GitHub 账号一律 pending，登录返回 403 且提示审批", async () => {
      const { state } = beginGithubOAuthState();
      mockGithubLogin(998877, "octocat", "The Octocat");
      const res = await app.request("/api/auth/github/callback", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ code: "mock_code", state }),
      });
      expect(res.status).toBe(403);
      const json = (await res.json()) as any;
      expect(json.error).toBe("account_pending");
      expect(json.message).toContain("等待管理员审批");

      const userInDb = testDb.prepare("SELECT * FROM users WHERE github_id = '998877'").get() as any;
      expect(userInDb).toBeTruthy();
      expect(userInDb.status).toBe("pending");
      expect(userInDb.password_hash).toBe("oauth:github");
    });

    it("已绑定的 approved 老用户可正常登录，响应包含 role", async () => {
      testDb.prepare(`
        INSERT INTO users (id, username, password_hash, display_name, role, status, token_version, github_id, email, avatar_url, created_at, updated_at)
        VALUES (7, 'gh_dev', 'oauth:github', 'GH Dev', 'user', 'approved', 0, '998877', 'dev@github.com', NULL, 1000, 1000)
      `).run();
      const { state } = beginGithubOAuthState();
      mockGithubLogin(998877, "gh_dev", "GH Dev");
      const res = await app.request("/api/auth/github/callback", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ code: "mock_code", state }),
      });
      expect(res.status).toBe(200);
      const json = (await res.json()) as any;
      expect(json.token).toBeTruthy();
      expect(json.user.github_id).toBe("998877");
      expect(json.user.role).toBe("user");
      expect(json.user.status).toBe("approved");
    });

    it("同名本地账号（含 admin）不再被自动绑定/接管", async () => {
      testDb.prepare(`
        INSERT INTO users (id, username, password_hash, display_name, role, status, token_version, github_id, email, avatar_url, created_at, updated_at)
        VALUES (88, 'admin', 'hashed_pass', 'Admin', 'admin', 'approved', 0, NULL, 'admin@local.net', NULL, 1000, 1000)
      `).run();

      const { state } = beginGithubOAuthState();
      mockGithubLogin(771122, "admin", "Admin GitHub", "admin@github.com");
      const res = await app.request("/api/auth/github/callback", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ code: "mock_code", state }),
      });
      // 新账号是 pending → 403；本地 admin (id=88) 的 github_id 必须保持 NULL
      expect(res.status).toBe(403);
      const adminRow = testDb.prepare("SELECT * FROM users WHERE id = 88").get() as any;
      expect(adminRow.github_id).toBeNull();
      expect(adminRow.password_hash).toBe("hashed_pass");

      // 新建的同名账号使用后缀区分
      const newRow = testDb.prepare("SELECT * FROM users WHERE github_id = '771122'").get() as any;
      expect(newRow.username).toBe("admin_1122");
      expect(newRow.role).toBe("user");
      expect(newRow.status).toBe("pending");
    });

    it("服务层：findOrCreateGithubUser 不自动绑定，新用户 pending", () => {
      testDb.prepare(`
        INSERT INTO users (id, username, password_hash, role, status, token_version, github_id, created_at, updated_at)
        VALUES (5, 'victim', 'local_hash', 'admin', 'approved', 0, NULL, 1000, 1000)
      `).run();
      const user = findOrCreateGithubUser({ id: "123", login: "victim", name: null, avatar_url: null, email: null });
      expect(user.id).not.toBe(5);
      expect(user.status).toBe("pending");
      const victim = testDb.prepare("SELECT github_id FROM users WHERE id = 5").get() as any;
      expect(victim.github_id).toBeNull();
    });

    it("用户名冲突时用 github_id 后缀区分", async () => {
      testDb.prepare(`
        INSERT INTO users (id, username, password_hash, role, status, token_version, github_id, created_at, updated_at)
        VALUES (1, 'alice', 'oauth:github', 'user', 'approved', 0, '111', 1000, 1000)
      `).run();
      const { state } = beginGithubOAuthState();
      mockGithubLogin(222, "alice", "Alice 2");
      const res = await app.request("/api/auth/github/callback", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ code: "mock_code", state }),
      });
      expect(res.status).toBe(403);
      const newRow = testDb.prepare("SELECT * FROM users WHERE github_id = '222'").get() as any;
      expect(newRow.username).toBe("alice_222");
    });
  });

  describe("GET /api/auth/me & POST /api/auth/logout", () => {
    it("returns 401 when no token is provided", async () => {
      const res = await app.request("/api/auth/me");
      expect(res.status).toBe(401);
    });

    it("returns user profile (含 role) with valid Bearer token", async () => {
      testDb.prepare(`
        INSERT INTO users (id, username, password_hash, display_name, role, status, token_version, github_id, email, avatar_url, created_at, updated_at)
        VALUES (101, 'github_tester', 'oauth:github', 'Github Tester', 'user', 'approved', 0, '12345', 'tester@example.com', 'https://avatar.url', 1000, 1000)
      `).run();

      const token = await issueAccessToken(101, 0);

      const res = await app.request("/api/auth/me", {
        headers: { Authorization: `Bearer ${token}` },
      });

      expect(res.status).toBe(200);
      const json = (await res.json()) as any;
      expect(json.id).toBe(101);
      expect(json.github_id).toBe("12345");
      expect(json.username).toBe("github_tester");
      expect(json.role).toBe("user");
    });

    it("clears cookie on logout", async () => {
      const res = await app.request("/api/auth/logout", { method: "POST" });
      expect(res.status).toBe(200);
      const json = (await res.json()) as any;
      expect(json.success).toBe(true);
      expect(res.headers.get("Set-Cookie")).toContain("ai_fde_token=;");
    });
  });

  describe("GET /auth/github/callback (Browser Forwarding)", () => {
    it("returns HTML redirecting to hash route with search params preserved", async () => {
      const res = await app.request("/auth/github/callback?code=abc1234&state=xyz9876");
      expect(res.status).toBe(200);
      const html = await res.text();
      expect(html).toContain("window.location.replace('/#/auth/github/callback' + window.location.search)");
    });
  });
});

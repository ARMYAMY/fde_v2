import {
  beforeAll,
  afterAll,
  beforeEach,
  afterEach,
  describe,
  it,
  expect,
  vi,
} from "vitest";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import fs from "node:fs";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { build } from "esbuild";
import { serve } from "@hono/node-server";
import { createTRPCProxyClient, httpBatchLink } from "@trpc/client";
import superjson from "superjson";
import {
  generateSQLiteDrizzleJson,
  generateSQLiteMigration,
} from "drizzle-kit/api";
import { eq } from "drizzle-orm";
import * as schema from "@db/schema";
import { fixtureFetch } from "../support/setup";
import { createApp } from "../../api/app";
import type { AppRouter } from "../../api/router";
import { getDb, getSqliteClient } from "../../api/queries/connection";
import { hashPasswordSync } from "../../api/services/passwords";
import { issueAccessToken } from "../../api/services/authToken";
import {
  aiServiceStatus,
  resolveAiConfig,
} from "../../api/services/aiServiceConfig";
import { acquireAiSlot } from "../../api/services/aiResources";
import { chatText } from "../../api/lib/llm";
import { env } from "../../api/lib/env";
import { enqueueBackgroundJob } from "../../api/services/backgroundJobs";
import { processJobBatch } from "../../api/services/workspaceWorker";
import {
  chatCompletionStream,
  transcribeAudio,
  CancelledError,
  TranscriptionError,
} from "../../src/lib/senseaudio";

// Own on-disk fixture; no production DB, mocked JWT/context, or external traffic.
vi.hoisted(() => {
  process.env.DATABASE_PATH = `${process.env.FDE_TEST_ROOT}/ai-service.sqlite`;
});
const db = getDb(),
  sqlite = getSqliteClient(),
  app = createApp();
const secret = "test-only-shared-provider-key",
  master = Buffer.alloc(32, 7).toString("base64");
const password = "test-only-member-password-123";
let provider: Server,
  backend: ReturnType<typeof serve>,
  providerUrl: string,
  backendUrl: string;
let mode = "ok",
  audioMode = "ok",
  ended = false,
  cancelled = false,
  sequence = 0,
  lastAudioContentLength = 0;
let requests: { path: string; auth: string; body: string }[] = [];
const NGINX_503_PAGE = `<html>
<head><title>503 Service Temporarily Unavailable</title></head>
<body><center><h1>503 Service Temporarily Unavailable</h1></center><hr><center>nginx</center></body>
</html>`;
const pause = (ms: number) => new Promise(r => setTimeout(r, ms));
function api(token?: string) {
  return createTRPCProxyClient<AppRouter>({
    links: [
      httpBatchLink({
        url: `${backendUrl}/api/trpc`,
        transformer: superjson,
        headers: token ? { Authorization: `Bearer ${token}` } : {},
        fetch: fixtureFetch,
      }),
    ],
  });
}
async function account(role = "user", status = "approved") {
  const id = ++sequence;
  db.insert(schema.users)
    .values({
      id,
      username: `fixture-ai-${id}`,
      status,
      role,
      passwordHash: hashPasswordSync(password),
    })
    .run();
  return {
    id,
    token: await issueAccessToken(id, 0),
    username: `fixture-ai-${id}`,
  };
}
function wavBytes(size = 60) {
  const b = new Uint8Array(size);
  b.set(new TextEncoder().encode("RIFF"));
  b.set(new TextEncoder().encode("WAVE"), 8);
  return b;
}
function wav() {
  return new File([wavBytes()], "fixture.wav", { type: "audio/wav" });
}
function largeWav() {
  // 9.5MB 合成文件：验证接近 10MB 上限的录音仍能走完上传/转写链路。
  return new File([wavBytes(Math.floor(9.5 * 1024 * 1024))], "fixture-large.wav", {
    type: "audio/wav",
  });
}
async function uploadAudio(file: File, token: string) {
  const form = new FormData();
  form.append("file", file);
  form.append("language", "zh");
  form.append("response_format", "verbose_json");
  return fixtureFetch(`${backendUrl}/api/ai/transcribe`, {
    method: "POST",
    headers: { Authorization: `Bearer ${token}` },
    body: form,
  });
}
function clientStorage(token: string) {
  const values = new Map([["ai_fde_token", token]]);
  vi.stubGlobal("localStorage", {
    getItem: (key: string) => values.get(key) ?? null,
    setItem: (key: string, value: string) => values.set(key, value),
    removeItem: (key: string) => values.delete(key),
  });
}
async function post(token: string, body: Record<string, unknown>) {
  const response = await fixtureFetch(`${backendUrl}/api/ai/chat`, {
    method: "POST",
    headers: {
      Authorization: `Bearer ${token}`,
      "Content-Type": "application/json",
    },
    body: JSON.stringify({
      purpose: "knowledge_package",
      messages: [{ role: "user", content: "Synthetic project notes" }],
      stream: false,
      ...body,
    }),
  });
  await response.clone().arrayBuffer();
  return response;
}
beforeAll(async () => {
  for (const sql of await generateSQLiteMigration(
    await generateSQLiteDrizzleJson({}),
    await generateSQLiteDrizzleJson(schema)
  ))
    sqlite.exec(sql);
  provider = createServer(async (req, res) => {
    let body = "";
    for await (const chunk of req) body += chunk;
    requests.push({
      path: req.url!,
      auth: req.headers.authorization || "",
      body,
    });
    const audio = req.url!.includes("audio"),
      current = audio ? audioMode : mode;
    if (audio) lastAudioContentLength = Number(req.headers["content-length"] || 0);
    if (current === "unavailable") {
      res.writeHead(503, { "Content-Type": "text/html" });
      res.end(NGINX_503_PAGE);
      return;
    }
    if (current === "forbidden") {
      res.writeHead(403);
      res.end(`Never leak ${secret} synthetic private diagnostics`);
      return;
    }
    if (current === "malformed") {
      res.end("private invalid provider body");
      return;
    }
    if (current === "hang") {
      res.on("close", () => {
        cancelled = true;
      });
      return;
    }
    if (current === "body_hang") {
      res.writeHead(200, { "Content-Type": "application/json" });
      res.flushHeaders();
      res.on("close", () => {
        cancelled = true;
      });
      return;
    }
    if (
      current === "stream" ||
      current === "partial" ||
      current === "stream_error" ||
      current === "length"
    ) {
      res.writeHead(200, { "Content-Type": "text/event-stream" });
      res.on("close", () => {
        if (!res.writableEnded) cancelled = true;
      });
      const bytes = Buffer.from(
        `data: ${JSON.stringify({ choices: [{ delta: { content: "合成资料" } }] })}\n\n`
      );
      res.write(bytes.subarray(0, bytes.length - 5));
      await pause(30);
      if (res.destroyed) return;
      res.write(bytes.subarray(bytes.length - 5));
      await pause(150);
      if (res.destroyed) return;
      if (current === "stream_error")
        res.write(
          `data: ${JSON.stringify({ error: { message: secret } })}\n\n`
        );
      else if (current === "length")
        res.write('data: {"choices":[{"finish_reason":"length"}]}\n\n');
      else if (current !== "partial") res.write("data: [DONE]\n\n");
      ended = true;
      res.end();
      return;
    }
    res.setHeader("Content-Type", "application/json");
    if (current === "slow") await pause(40);
    res.end(
      JSON.stringify(
        audio
          ? {
              text: "合成转写",
              duration: 1,
              audio_info: { duration: 1, format: "wav" },
            }
          : {
              choices: [
                {
                  message: { content: '{"fixture":true}' },
                  finish_reason: "stop",
                },
              ],
              usage: {
                prompt_tokens: 3,
                completion_tokens: 2,
                total_tokens: 5,
              },
            }
      )
    );
  });
  await new Promise<void>(r => provider.listen(0, "127.0.0.1", r));
  providerUrl = `http://127.0.0.1:${(provider.address() as AddressInfo).port}`;
  backend = serve({ fetch: app.fetch, hostname: "127.0.0.1", port: 0 });
  await new Promise<void>(r =>
    backend.listening ? r() : backend.once("listening", r)
  );
  backendUrl = `http://127.0.0.1:${(backend.address() as AddressInfo).port}`;
});
beforeEach(() => {
  sqlite.exec("SAVEPOINT ai_http");
  requests = [];
  mode = "ok";
  audioMode = "ok";
  ended = false;
  cancelled = false;
  lastAudioContentLength = 0;
  vi.stubEnv("LLM_API_KEY", secret);
  vi.stubEnv("LLM_MOCK", "0");
  vi.stubEnv("LLM_BASE_URL", providerUrl);
  vi.stubEnv("AI_CONFIG_ENCRYPTION_KEY", master);
  vi.stubGlobal("fetch", (input: RequestInfo | URL, init?: RequestInit) => {
    const url = new URL(String(input), backendUrl);
    if (![providerUrl, backendUrl].includes(url.origin))
      throw Error("Unknown fixture server");
    // 浏览器同源请求会自动带 HttpOnly Cookie；Node 测试夹具按登录态补上，
    // 才能覆盖 senseaudio 里真正不发送自定义头的直连调用。
    const token = (globalThis as {
      localStorage?: { getItem(key: string): string | null };
    }).localStorage?.getItem("ai_fde_token");
    if (token && url.origin === backendUrl) {
      const headers = new Headers(init?.headers);
      if (!headers.has("cookie"))
        headers.set("cookie", `ai_fde_token=${encodeURIComponent(token)}`);
      return fixtureFetch(url, { ...init, headers });
    }
    return fixtureFetch(url, init);
  });
});
afterEach(async () => {
  await pause(5);
  sqlite.exec("ROLLBACK TO ai_http; RELEASE ai_http");
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
});
afterAll(async () => {
  (backend as Server).closeAllConnections();
  provider.closeAllConnections();
  await Promise.all([
    new Promise<void>(r => backend.close(() => r())),
    new Promise<void>(r => provider.close(() => r())),
  ]);
  sqlite.close();
});

describe("#41 authenticated shared configuration and real TCP relay", () => {
  it("permits maintained models only on existing connections, retaining admin-only controls", async () => {
    const admin = api((await account("admin")).token);
    const maintainer = await account("maintainer");
    const client = api(maintainer.token);
    const first = await admin.aiSettings.endpointsSave.mutate({
      expectedVersion: 0, endpoints: [{ label: "fixture", enabled: true, model: "test",
        apiKey: secret, baseUrl: providerUrl }],
    });
    const view = await client.aiSettings.get.query();
    expect(JSON.stringify(view)).not.toContain(secret);
    const endpoint = { id: first.endpoints[0]!.id!, label: "fixture", enabled: true,
      model: "other", baseUrl: providerUrl };
    const expectedVersion = first.version;
    const calls = requests.length;
    for (const patch of [{ baseUrl: providerUrl + "/other" }, { apiKey: "test-only" }, { id: undefined }]) {
      const data = { ...endpoint, ...patch };
      await expect(client.aiSettings.endpointTest.mutate({ expectedVersion, endpoint: data }))
        .rejects.toMatchObject({ data: { code: "FORBIDDEN" } });
      await expect(client.aiSettings.endpointsSave.mutate({ expectedVersion, endpoints: [data] }))
        .rejects.toMatchObject({ data: { code: "FORBIDDEN" } });
    }
    await expect(client.aiSettings.disable.mutate({ expectedVersion })).rejects.toThrow();
    await expect(client.aiSettings.openjiuwenStatus.query()).rejects.toThrow();
    await expect(client.userAdmin.list.query()).rejects.toThrow();
    await expect(api((await account("unknown")).token).aiSettings.get.query()).rejects.toThrow();
    expect(requests.length).toBe(calls);
    await client.aiSettings.endpointsSave.mutate({ expectedVersion, endpoints: [endpoint] });
    expect((await admin.aiSettings.get.query()).endpoints[0]?.model).toBe("other");
    await admin.userAdmin.setRole.mutate({ id: maintainer.id, role: "user" });
    await expect(client.aiSettings.get.query()).rejects.toThrow();
  });
  it("rejects unauthenticated and non-admin configuration calls before any model call", async () => {
    const member = await account();
    for (const client of [api(), api(member.token)]) {
      await expect(client.aiSettings.get.query()).rejects.toThrow();
      await expect(
        client.aiSettings.test.mutate({ expectedVersion: 0 })
      ).rejects.toThrow();
      await expect(
        client.aiSettings.save.mutate({ apiKey: secret, expectedVersion: 0 })
      ).rejects.toThrow();
      await expect(
        client.aiSettings.disable.mutate({ expectedVersion: 0 })
      ).rejects.toThrow();
    }
    expect((await post("invalid-token", {})).status).toBe(401);
    expect(requests).toHaveLength(0);
  });
  it("allows a fresh member with no browser provider key to generate, transcribe and save a pack", async () => {
    const member = await account();
    const login = await api().auth.login.mutate({
      username: member.username,
      password,
    });
    clientStorage(login.token);
    expect(await api(login.token).aiSettings.status.query()).toEqual({
      state: "configured",
      version: 0,
    });
    expect(
      await chatCompletionStream([{ role: "user", content: "Synthetic notes" }])
    ).toMatchObject({ content: '{"fixture":true}' });
    expect(await transcribeAudio(wav())).toMatchObject({ text: "合成转写" });
    const saved = await api(login.token).customer.createFromPack.mutate({
      slug: "ai-fixture-pack",
      name: "合成客户",
      data: { customer_summary: "合成资料" },
      transcriptText: "合成资料",
    });
    expect(saved).toMatchObject({ success: true });
    expect(requests.every(r => r.auth === `Bearer ${secret}`)).toBe(true);
    expect(localStorage.getItem("senseaudio_api_key")).toBeNull();
  });
  it("encrypts the saved key, never returns it, and keeps text when ASR has no permission", async () => {
    const admin = await account("admin");
    audioMode = "forbidden";
    const result = await api(admin.token).aiSettings.save.mutate({
      apiKey: "test-only-new-shared-key",
      expectedVersion: 0,
    });
    expect(result).toMatchObject({
      state: "configured",
      version: 1,
      checks: { text: { state: "passed" }, audio: { state: "unavailable" } },
    });
    expect(JSON.stringify(result)).not.toContain("test-only-new-shared-key");
    expect(
      JSON.stringify(db.select().from(schema.aiServiceConfigs).all())
    ).not.toContain("test-only-new-shared-key");
    expect(resolveAiConfig().apiKey).toBe("test-only-new-shared-key");
    expect(
      JSON.stringify(db.select().from(schema.auditLogs).all())
    ).not.toContain("test-only-new-shared-key");
    await api(admin.token).aiSettings.save.mutate({
      apiKey: "",
      expectedVersion: 1,
    });
    expect(resolveAiConfig().apiKey).toBe("test-only-new-shared-key");
    // 未提交开关时的默认值仍然是开启，兼容旧前端与旧配置。
    expect(result).toMatchObject({ thinkingEnabled: true });
  });
  it("persists the deep-thinking switch and forwards it to chat completions", async () => {
    const admin = await account("admin");
    const saved = await api(admin.token).aiSettings.save.mutate({
      apiKey: secret,
      thinkingEnabled: false,
      expectedVersion: 0,
    });
    expect(saved).toMatchObject({ thinkingEnabled: false });
    expect(resolveAiConfig().thinkingEnabled).toBe(false);
    expect(db.select().from(schema.aiServiceConfigs).all()[0]?.thinkingEnabled).toBe(false);
    // 检测与保存都按开关真实下发；首个请求是文本探针。
    expect(JSON.parse(requests[0].body)).toMatchObject({
      thinking: { type: "disabled" },
      max_tokens: 32,
    });

    const member = await account();
    await post(member.token, {});
    expect(JSON.parse(requests.at(-1)!.body)).toMatchObject({
      thinking: { type: "disabled" },
    });

    // 省略该字段继续沿用已保存值，而不是悄悄恢复默认。
    const kept = await api(admin.token).aiSettings.save.mutate({
      apiKey: "",
      expectedVersion: 1,
    });
    expect(kept).toMatchObject({ thinkingEnabled: false });
    const enabled = await api(admin.token).aiSettings.save.mutate({
      apiKey: "",
      thinkingEnabled: true,
      expectedVersion: 2,
    });
    expect(enabled).toMatchObject({ thinkingEnabled: true });
    expect(resolveAiConfig().thinkingEnabled).toBe(true);
  });
  it("keeps text configuration when only the ASR probe times out, recording unknown", async () => {
    const admin = await account("admin");
    audioMode = "hang";
    vi.stubEnv("AI_PROBE_TIMEOUT_MS", "80");
    expect(
      await api(admin.token).aiSettings.save.mutate({
        apiKey: secret,
        expectedVersion: 0,
      })
    ).toMatchObject({
      state: "configured",
      checks: { audio: { state: "unknown" } },
    });
  });
  it("preserves the previous record when text fails, times out, or returns malformed JSON", async () => {
    const admin = await account("admin");
    await api(admin.token).aiSettings.save.mutate({
      apiKey: secret,
      expectedVersion: 0,
    });
    for (const failure of ["forbidden", "hang", "malformed"]) {
      mode = failure;
      vi.stubEnv("AI_PROBE_TIMEOUT_MS", "60");
      await expect(
        api(admin.token).aiSettings.save.mutate({
          apiKey: "test-only-invalid-new-key",
          expectedVersion: 1,
        })
      ).rejects.toThrow("原配置已保留");
      expect(resolveAiConfig()).toMatchObject({ apiKey: secret, version: 1 });
    }
  });
  it("does not silently use environment fallback on disable, corruption, or DB errors", async () => {
    const admin = await account("admin");
    await api(admin.token).aiSettings.save.mutate({
      apiKey: secret,
      expectedVersion: 0,
    });
    db.update(schema.aiServiceConfigs).set({ authTag: "damaged" }).run();
    expect(aiServiceStatus().state).toBe("error");
    expect(() => resolveAiConfig()).toThrow("未回退");
    await api(admin.token).aiSettings.disable.mutate({ expectedVersion: 1 });
    expect((await post((await account()).token, {})).status).toBe(503);
    expect(aiServiceStatus().state).toBe("disabled");
    sqlite.exec(
      "ALTER TABLE ai_service_configs RENAME TO fixture_hidden_configs"
    );
    expect(aiServiceStatus().state).toBe("error");
    expect(() => resolveAiConfig()).toThrow("配置读取异常");
  });
  it("allows repair with a replacement key and rejects stale administrator versions", async () => {
    const admin = await account("admin");
    await api(admin.token).aiSettings.save.mutate({
      apiKey: secret,
      expectedVersion: 0,
    });
    db.update(schema.aiServiceConfigs).set({ authTag: "damaged" }).run();
    await api(admin.token).aiSettings.save.mutate({
      apiKey: "test-only-repaired-key",
      expectedVersion: 1,
    });
    await expect(
      api(admin.token).aiSettings.save.mutate({
        apiKey: secret,
        expectedVersion: 1,
      })
    ).rejects.toMatchObject({ data: { code: "CONFLICT" } });
    expect(resolveAiConfig().apiKey).toBe("test-only-repaired-key");
  });
  it("atomically accepts only one of two concurrent first configurations", async () => {
    const a = await account("admin"),
      b = await account("admin");
    mode = "slow";
    const outcomes = await Promise.allSettled([
      api(a.token).aiSettings.save.mutate({
        apiKey: secret,
        expectedVersion: 0,
      }),
      api(b.token).aiSettings.save.mutate({
        apiKey: "test-only-other-admin-key",
        expectedVersion: 0,
      }),
    ]);
    expect(outcomes.filter(v => v.status === "fulfilled")).toHaveLength(1);
    const rejected = outcomes.find(
      v => v.status === "rejected"
    ) as PromiseRejectedResult;
    expect(rejected.reason).toMatchObject({ data: { code: "CONFLICT" } });
    expect(db.select().from(schema.auditLogs).all()).toHaveLength(1);
    expect(resolveAiConfig().version).toBe(1);
  });
  it("tests a draft without changing the active configuration", async () => {
    const admin = await account("admin");
    expect(
      await api(admin.token).aiSettings.test.mutate({
        apiKey: "test-only-draft-key",
        expectedVersion: 0,
      })
    ).toMatchObject({ text: { state: "passed" } });
    expect(db.select().from(schema.aiServiceConfigs).all()).toHaveLength(0);
    expect(resolveAiConfig().apiKey).toBe(secret);
  });
  it("restores encrypted configuration in a fresh process only with its matching master key", async () => {
    const admin = await account("admin");
    await api(admin.token).aiSettings.save.mutate({
      apiKey: secret,
      expectedVersion: 0,
    });
    const root = path.join(process.env.FDE_TEST_ROOT!, "ai-config-restore");
    fs.mkdirSync(root);
    const filename = path.join(root, "restored.sqlite"),
      entry = path.join(root, "read.mjs");
    fs.writeFileSync(filename, sqlite.serialize());
    await build({
      stdin: {
        contents:
          'import {resolveAiConfig} from "./api/services/aiServiceConfig"; const c=resolveAiConfig(); console.log(JSON.stringify({version:c.version,hasKey:!!c.apiKey}));',
        resolveDir: process.cwd(),
      },
      outfile: entry,
      platform: "node",
      format: "esm",
      bundle: true,
      packages: "external",
      logLevel: "silent",
    });
    const env = {
      PATH: process.env.PATH,
      SystemRoot: process.env.SystemRoot,
      DATABASE_PATH: filename,
      AI_CONFIG_ENCRYPTION_KEY: master,
    };
    const restored = spawnSync(process.execPath, [entry], {
      env,
      encoding: "utf8",
      timeout: 10_000,
    });
    expect(restored.status, restored.stderr).toBe(0);
    expect(JSON.parse(restored.stdout)).toEqual({ version: 1, hasKey: true });
    const missing = spawnSync(process.execPath, [entry], {
      env: {
        ...env,
        AI_CONFIG_ENCRYPTION_KEY: "",
        LLM_API_KEY: "test-only-old-environment-key",
      },
      encoding: "utf8",
      timeout: 10_000,
    });
    expect(missing.status).not.toBe(0);
    expect(missing.stderr).toContain("未回退");
    expect(missing.stdout + missing.stderr).not.toContain(secret);
  });
  it("rolls back both config and version when the audit insert fails", async () => {
    const admin = await account("admin");
    sqlite.exec(
      "CREATE TRIGGER fixture_audit_failure BEFORE INSERT ON audit_logs BEGIN SELECT RAISE(ABORT,'fixture failure'); END"
    );
    await expect(
      api(admin.token).aiSettings.save.mutate({
        apiKey: secret,
        expectedVersion: 0,
      })
    ).rejects.toThrow("请刷新核对当前状态");
    expect(db.select().from(schema.aiServiceConfigs).all()).toHaveLength(0);
  });
  it("never reports disable success or writes an audit when the conditional write did not apply", async () => {
    const admin = await account("admin");
    await api(admin.token).aiSettings.save.mutate({
      apiKey: secret,
      expectedVersion: 0,
    });
    sqlite.exec(
      "CREATE TRIGGER fixture_skip_disable BEFORE UPDATE OF enabled ON ai_service_configs WHEN NEW.enabled=0 BEGIN SELECT RAISE(IGNORE); END"
    );
    await expect(
      api(admin.token).aiSettings.disable.mutate({ expectedVersion: 1 })
    ).rejects.toMatchObject({ data: { code: "CONFLICT" } });
    expect(aiServiceStatus()).toEqual({ state: "configured", version: 1 });
    expect(db.select().from(schema.auditLogs).all()).toHaveLength(1);
  });
  it("delivers incremental UTF-8 before completion and forwards cancellation upstream", async () => {
    const member = await account();
    clientStorage(member.token);
    mode = "stream";
    const abort = new AbortController();
    let progress!: () => void;
    const first = new Promise<void>(r => {
      progress = r;
    });
    const result = chatCompletionStream(
      [{ role: "user", content: "Synthetic" }],
      {
        signal: abort.signal,
        onProgress: text => {
          expect(text).toBe("合成资料");
          progress();
        },
      }
    ).catch(e => e);
    await first;
    expect(ended).toBe(false);
    abort.abort();
    expect(await result).toBeInstanceOf(CancelledError);
    for (let i = 0; i < 30 && !cancelled; i++) await pause(10);
    expect(cancelled).toBe(true);
    mode = "ok";
    expect((await post(member.token, {})).status).toBe(200);
  });
  it.each(["partial", "stream_error", "length"])(
    "never accepts %s streams as a successful partial pack",
    async failure => {
      const member = await account();
      clientStorage(member.token);
      mode = failure;
      const error = await chatCompletionStream([
        { role: "user", content: "Synthetic" },
      ]).catch(e => e);
      expect(error).toBeInstanceOf(Error);
      expect(String(error)).not.toContain(secret);
    }
  );
  it("completes a valid stream and preserves full-report and section output budgets", async () => {
    const member = await account();
    clientStorage(member.token);
    mode = "stream";
    expect(
      await chatCompletionStream([{ role: "user", content: "Synthetic" }], {
        purpose: "weekly_report",
        maxTokens: 32768,
      })
    ).toMatchObject({ content: "合成资料" });
    expect(JSON.parse(requests[0].body)).toMatchObject({ max_tokens: 32768 });
    expect(
      (
        await post(member.token, {
          purpose: "weekly_section",
          max_tokens: 32768,
        })
      ).status
    ).toBe(400);
    expect(
      (
        await post(member.token, {
          purpose: "weekly_section",
          max_tokens: 8192,
        })
      ).status
    ).toBe(200);
  });
  it("rejects unknown purpose, client credentials, disabled users and oversized/invalid audio before upstream", async () => {
    const member = await account();
    for (const extra of [
      { purpose: "project_organize" },
      { apiKey: "client-key" },
      { baseUrl: "http://invalid" },
      { max_tokens: 32769 },
    ])
      expect((await post(member.token, extra)).status).toBe(400);
    const form = new FormData();
    form.append(
      "file",
      new File([new Uint8Array(10 * 1024 * 1024 + 1)], "large.wav")
    );
    expect(
      (
        await fixtureFetch(`${backendUrl}/api/ai/transcribe`, {
          method: "POST",
          headers: { Authorization: `Bearer ${member.token}` },
          body: form,
        })
      ).status
    ).toBe(413);
    db.update(schema.users)
      .set({ status: "disabled" })
      .where(eq(schema.users.id, member.id))
      .run();
    expect((await post(member.token, {})).status).toBe(401);
    expect(requests).toHaveLength(0);
  });
  it("accepts a near-10MB recording through the browser-style cookie relay", async () => {
    const member = await account();
    clientStorage(member.token);
    const result = await transcribeAudio(largeWav());
    expect(result).toMatchObject({ text: "合成转写" });
    expect(lastAudioContentLength).toBeGreaterThan(9 * 1024 * 1024);
    expect(requests.at(-1)?.auth).toBe(`Bearer ${secret}`);
  }, 30_000);
  it("distinguishes oversized (413), unsupported format (415) and invalid content (415) before upstream", async () => {
    const member = await account();
    const tooLarge = await uploadAudio(
      new File([wavBytes(10 * 1024 * 1024 + 128 * 1024)], "large.wav"),
      member.token
    );
    expect(tooLarge.status).toBe(413);
    expect(await tooLarge.json()).toMatchObject({
      error: { message: expect.stringContaining("10MB") },
    });
    const wrongExtension = await uploadAudio(
      new File([new Uint8Array(1024)], "notes.txt"),
      member.token
    );
    expect(wrongExtension.status).toBe(415);
    const wrongSignature = await uploadAudio(
      new File([new Uint8Array(1024)], "fake.wav"),
      member.token
    );
    expect(wrongSignature.status).toBe(415);
    const empty = await uploadAudio(new File([], "empty.wav"), member.token);
    expect(empty.status).toBe(415);
    expect(requests).toHaveLength(0);
  });
  it("returns JSON 503 with a retry hint when the model gateway is unavailable, then recovers", async () => {
    const member = await account();
    clientStorage(member.token);
    audioMode = "unavailable";
    const response = await uploadAudio(wav(), member.token);
    expect(response.status).toBe(503);
    expect(response.headers.get("content-type") || "").toContain(
      "application/json"
    );
    expect(response.headers.get("retry-after")).toBe("30");
    const payload = (await response.json()) as {
      error?: { message?: string };
    };
    expect(payload.error?.message).toMatch(/503/);
    expect(JSON.stringify(payload)).not.toMatch(/nginx|<html|Service Temporarily/i);
    // 浏览器直连客户端拿到的是可读错误，而不是一整页 nginx HTML。
    const clientError = await transcribeAudio(wav()).catch(error => error);
    expect(clientError).toBeInstanceOf(TranscriptionError);
    expect(clientError).toMatchObject({ status: 503, retryable: true });
    expect(clientError.message).toMatch(/稍后重试/);
    audioMode = "ok";
    expect((await uploadAudio(wav(), member.token)).status).toBe(200);
  });
  it("does not surface a raw intermediary HTML 503 page to the user", async () => {
    const originalFetch = globalThis.fetch;
    vi.stubGlobal(
      "fetch",
      vi.fn(
        async () =>
          new Response(NGINX_503_PAGE, {
            status: 503,
            headers: { "Content-Type": "text/html" },
          })
      )
    );
    const error = await transcribeAudio(wav()).catch(reason => reason);
    expect(error).toBeInstanceOf(TranscriptionError);
    expect(error).toMatchObject({ status: 503, retryable: true });
    expect(error.message).toContain("转写服务暂时不可用");
    expect(error.message).toContain("稍后重试");
    expect(error.message).not.toMatch(/nginx|<html|Service Temporarily/i);
    vi.stubGlobal("fetch", originalFetch);
  });
  it("times out a stalled upstream with a retryable 503 and releases capacity", async () => {
    const member = await account();
    vi.stubEnv("AI_AUDIO_TOTAL_TIMEOUT_MS", "80");
    audioMode = "hang";
    const timedOut = await uploadAudio(wav(), member.token);
    expect(timedOut.status).toBe(503);
    expect(await timedOut.json()).toMatchObject({
      error: { message: expect.stringContaining("超时") },
    });
    audioMode = "ok";
    expect((await uploadAudio(wav(), member.token)).status).toBe(200);
  });
  it("keeps other HTTP requests responsive while a transcription is pending", async () => {
    const member = await account();
    clientStorage(member.token);
    audioMode = "hang";
    const controller = new AbortController();
    const pending = transcribeAudio(wav(), { signal: controller.signal }).catch(
      reason => reason
    );
    await pause(40);
    const started = Date.now();
    expect(await api(member.token).aiSettings.status.query()).toMatchObject({
      state: "configured",
    });
    expect(Date.now() - started).toBeLessThan(1000);
    controller.abort();
    expect(await pending).toBeInstanceOf(CancelledError);
  });
  it("cancels an in-flight transcription and frees the shared slot", async () => {
    const member = await account();
    clientStorage(member.token);
    audioMode = "hang";
    const controller = new AbortController();
    const pending = transcribeAudio(wav(), { signal: controller.signal });
    await pause(30);
    controller.abort();
    const error = await pending.catch(reason => reason);
    expect(error).toBeInstanceOf(CancelledError);
    for (let i = 0; i < 50 && !cancelled; i++) await pause(10);
    expect(cancelled).toBe(true);
    audioMode = "ok";
    let response: Response | undefined;
    for (let i = 0; i < 20; i++) {
      response = await uploadAudio(wav(), member.token);
      if (response.status === 200) break;
      await pause(50);
    }
    expect(response?.status).toBe(200);
  });
  it("bounds same-user concurrency and frequency without leaking a slot on failure", async () => {
    const member = await account();
    const release = acquireAiSlot(member.id);
    expect((await post(member.token, {})).status).toBe(429);
    expect(requests).toHaveLength(0);
    release();
    vi.stubEnv("AI_USER_REQUESTS_PER_MINUTE", "3");
    mode = "forbidden";
    expect((await post(member.token, {})).status).toBeGreaterThanOrEqual(400);
    mode = "ok";
    expect((await post(member.token, {})).status).toBe(200);
    expect((await post(member.token, {})).status).toBe(429);
  });
  it("uses the persisted key for existing server-side text callers too", async () => {
    const admin = await account("admin");
    await api(admin.token).aiSettings.save.mutate({
      apiKey: "test-only-server-shared",
      expectedVersion: 0,
    });
    expect(await chatText([{ role: "user", content: "Synthetic facts" }])).toBe(
      '{"fixture":true}'
    );
    expect(requests.at(-1)?.auth).toBe("Bearer test-only-server-shared");
  });
  it("lets an in-flight stream finish while disable blocks every later upstream request", async () => {
    const member = await account(),
      admin = await account("admin");
    clientStorage(member.token);
    mode = "stream";
    let first!: () => void;
    const started = new Promise<void>(r => {
      first = r;
    });
    const running = chatCompletionStream(
      [{ role: "user", content: "Synthetic" }],
      { onProgress: first }
    );
    await started;
    await api(admin.token).aiSettings.disable.mutate({ expectedVersion: 0 });
    expect((await post(member.token, {})).status).toBe(503);
    expect(await running).toMatchObject({ content: "合成资料" });
    expect(requests).toHaveLength(1);
    mode = "ok";
    await api(admin.token).aiSettings.save.mutate({
      apiKey: "test-only-rotated-key",
      expectedVersion: 1,
    });
    expect((await post(member.token, {})).status).toBe(200);
    expect(requests.at(-1)?.auth).toBe("Bearer test-only-rotated-key");
  });
  it("pauses queued AI work without consuming attempts while non-AI work still executes", async () => {
    const admin = await account("admin");
    await api(admin.token).aiSettings.disable.mutate({ expectedVersion: 0 });
    await enqueueBackgroundJob({
      jobType: "project_summary_generate",
      businessKey: "fixture-paused",
      payload: {},
      createdBy: admin.id,
    });
    await enqueueBackgroundJob({
      jobType: "document_parse",
      businessKey: "fixture-file",
      payload: {},
      createdBy: admin.id,
    });
    const ai = vi.fn(async () => null),
      parse = vi.fn(async () => null);
    await processJobBatch({
      project_summary_generate: ai,
      document_parse: parse,
    });
    expect(ai).not.toHaveBeenCalled();
    expect(parse).toHaveBeenCalledTimes(1);
    expect(
      db
        .select()
        .from(schema.backgroundJobs)
        .where(eq(schema.backgroundJobs.businessKey, "fixture-paused"))
        .get()
    ).toMatchObject({ status: "pending", attempts: 0 });
    await api(admin.token).aiSettings.save.mutate({
      apiKey: secret,
      expectedVersion: 1,
    });
    await processJobBatch({ project_summary_generate: ai });
    expect(ai).toHaveBeenCalledTimes(1);
  });
  it("covers response-body timeout and releases the shared global slots", async () => {
    const member = await account();
    vi.stubEnv("AI_CHAT_TOTAL_TIMEOUT_MS", "70");
    mode = "body_hang";
    expect((await post(member.token, {})).status).toBe(503);
    const releaseA = acquireAiSlot(),
      releaseB = acquireAiSlot();
    try {
      expect((await post(member.token, {})).status).toBe(429);
    } finally {
      releaseA();
      releaseB();
    }
    mode = "ok";
    expect((await post(member.token, {})).status).toBe(200);
  });
  it("blocks a first-password-change session at the relay, just like protected business APIs", async () => {
    const member = await account();
    db.update(schema.users)
      .set({ mustChangePassword: true })
      .where(eq(schema.users.id, member.id))
      .run();
    const limited = await api().auth.login.mutate({
      username: member.username,
      password,
    });
    expect(limited.user.passwordChangeOnly).toBe(true);
    expect((await post(limited.token, {})).status).toBe(401);
    expect(requests).toHaveLength(0);
  });
  it("returns an immediate project configuration error without enqueueing work or bypassing project permissions", async () => {
    const admin = await account("admin"),
      owner = await account(),
      outsider = await account();
    const group = db
      .insert(schema.customerGroups)
      .values({ name: "合成受限客户", normalizedName: "ai-restricted-fixture" })
      .returning()
      .get();
    const project = db
      .insert(schema.projects)
      .values({
        code: "AI-FIXTURE",
        name: "合成受限项目",
        customerGroupId: group.id,
        ownerUserId: owner.id,
        accessLevel: "restricted",
      })
      .returning()
      .get();
    db.insert(schema.projectMembers)
      .values({
        projectId: project.id,
        userId: owner.id,
        role: "owner",
        createdBy: admin.id,
      })
      .run();
    const flags = {
      featureProjectMemoryAi: env.featureProjectMemoryAi,
      projectMemoryAiAudience: env.projectMemoryAiAudience,
    };
    Object.assign(env, {
      featureProjectMemoryAi: true,
      projectMemoryAiAudience: "owners",
    });
    try {
      await api(admin.token).aiSettings.disable.mutate({ expectedVersion: 0 });
      await expect(
        api(owner.token).projectMemory.regenerateSummary.mutate({
          projectId: project.id,
        })
      ).rejects.toThrow("AI服务暂不可用");
      await expect(
        api(outsider.token).projectMemory.regenerateSummary.mutate({
          projectId: project.id,
        })
      ).rejects.toThrow("无权访问");
      expect(db.select().from(schema.backgroundJobs).all()).toHaveLength(0);
      expect(requests).toHaveLength(0);
    } finally {
      Object.assign(env, flags);
    }
  });
});

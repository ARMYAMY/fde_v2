import fs from "node:fs";
import path from "node:path";
import { createHash } from "node:crypto";
import { createServer, type Server } from "node:http";

type ReviewManifest = {
  runId: string;
  purpose: string;
  workspace: string;
  runRoot: string;
  evidenceRoot: string;
  databasePath: string;
  publicRoot: string;
  accounts: Array<{ id: number; username: string; displayName: string; role: string; password: string }>;
};
const manifestFlag = process.argv.indexOf("--manifest");
if (manifestFlag < 0 || !process.argv[manifestFlag + 1]) throw new Error("Pass --manifest for this isolated review run");
const manifestPath = path.resolve(process.argv[manifestFlag + 1]);
const manifest = JSON.parse(fs.readFileSync(manifestPath, "utf8")) as ReviewManifest;
const expectedRoot = path.join(manifest.workspace, ".local", "test-runs", manifest.runId);
if (!/^[a-f0-9-]{36}$/.test(manifest.runId) || manifest.purpose !== "quote-review-synthetic-only"
  || manifest.runRoot !== expectedRoot || manifestPath !== path.join(expectedRoot, "review.json")
  || manifest.databasePath !== path.join(expectedRoot, "fixture.sqlite")
  || manifest.evidenceRoot !== path.join(manifest.workspace, "tmp", `quote-review-${manifest.runId}`)) {
  throw new Error("Refusing paths outside this review's new UUID directories");
}
for (let current = manifest.runRoot; ; current = path.dirname(current)) {
  if (!fs.existsSync(current) || fs.lstatSync(current).isSymbolicLink()) throw new Error("Refusing missing or redirected fixture directories");
  if (current === path.dirname(current)) break;
}
if (process.env.NODE_ENV !== "test" || process.env.DATABASE_PATH !== manifest.databasePath
  || process.env.DOTENV_CONFIG_PATH !== "/dev/null" || process.env.LLM_MOCK !== "0"
  || process.env.LLM_API_KEY !== "test-only-quote-review-provider"
  || process.env.FEATURE_PROJECT_MEMORY_WORKER !== "false" || process.env.FEATURE_PROJECT_GITHUB_SYNC !== "false") {
  throw new Error("The review server requires its explicit isolated environment");
}
const seedOnly = process.argv.includes("--seed-only");
const seedMarker = path.join(manifest.runRoot, "seed.json");
if (seedOnly) {
  const newDatabase = fs.openSync(manifest.databasePath, "wx");
  fs.closeSync(newDatabase);
} else if (!fs.existsSync(seedMarker) || !fs.existsSync(manifest.databasePath)) {
  throw new Error("Prepare a new synthetic database before starting the review");
}
if (fs.lstatSync(manifest.databasePath).isSymbolicLink() || fs.lstatSync(manifest.databasePath).nlink !== 1) {
  throw new Error("Refusing a linked fixture database");
}

const [{ getDb, getSqliteClient }, schema, { hashPasswordSync }, kit, quoteContract] = await Promise.all([
  import("../api/queries/connection"), import("../db/schema"), import("../api/services/passwords"),
  import("drizzle-kit/api"), import("../contracts/quote"),
]);
const sqlite = getSqliteClient();
const db = getDb();
if (seedOnly) {
  if (sqlite.prepare("SELECT name FROM sqlite_master WHERE type='table'").all().length) throw new Error("Fixture database must start empty");
  const empty = await kit.generateSQLiteDrizzleJson({});
  const target = await kit.generateSQLiteDrizzleJson(schema);
  const statements = await kit.generateSQLiteMigration(empty, target);
  for (const statement of statements) sqlite.exec(statement);
  for (const account of manifest.accounts) {
    db.insert(schema.users).values({
      id: account.id, username: account.username, displayName: account.displayName,
      role: account.role, status: "approved", mustChangePassword: false, passwordHash: hashPasswordSync(account.password),
    }).run();
  }
  db.insert(schema.customerGroups).values({ id: 1, name: "虚构星河科技", normalizedName: `quote-review-${manifest.runId}` }).run();
  const rules = quoteContract.defaultPriceBookRules();
  rules.projectSettings.marginFloorPercent = 35;
  rules.laborRoles.push({ key: "unknown_cost", name: "待补成本顾问", description: "合成测试角色，内部成本有意留空", dailyRate: 3000 });
  db.insert(schema.quotePriceBooks).values({
    id: 1, name: "虚构验收价目表", version: 1, status: "active", currency: "CNY", rulesJson: rules,
    contentHash: createHash("sha256").update(quoteContract.stableStringify(rules)).digest("hex"),
    note: "仅用于隔离 GUI 验收的合成目录", createdBy: 1, activatedAt: new Date(),
  }).run();
  const integrity = sqlite.pragma("integrity_check", { simple: true });
  if (integrity !== "ok") throw new Error("Fixture database integrity check failed");
  const tables = sqlite.prepare("SELECT count(*) AS count FROM sqlite_master WHERE type='table'").get();
  fs.writeFileSync(seedMarker, JSON.stringify({
    runId: manifest.runId, source: "drizzle-kit/api + db/schema.ts", generatedAt: new Date().toISOString(),
    tables, accounts: manifest.accounts.map(({ id, username, role }) => ({ id, username, role })),
    initialQuoteCount: 0, initialExperienceCount: 0, priceBook: "虚构验收价目表 v1", integrity,
  }, null, 2), { flag: "wx" });
  sqlite.close();
  console.log(JSON.stringify({ phase: "prepared", runId: manifest.runId, seedMarker }));
  process.exit(0);
}

const providerEvents = path.join(manifest.evidenceRoot, "provider-events.jsonl");
function providerEvent(event: Record<string, unknown>) {
  fs.appendFileSync(providerEvents, `${JSON.stringify({ at: new Date().toISOString(), ...event })}\n`);
}
function modelReply(messages: Array<{ role?: string; content?: string }>): { scenario: string; content: unknown } {
  const dataMessages = messages.filter(message => message.role === "user").flatMap(message => {
    try { return [JSON.parse(message.content ?? "") as Record<string, unknown>]; } catch { return []; }
  });
  const data = dataMessages.find(message => typeof message.requirement === "string" || typeof message.instruction === "string" || typeof message.kind === "string" || Array.isArray(message.plans));
  if (data && typeof data.requirement === "string" && typeof data.catalog === "object" && data.catalog !== null) {
    const catalog = data.catalog as { roles?: Array<{ id: string }> };
    if (!catalog.roles?.some(role => role.id === "developer")) throw new Error("Synthetic proposal requires the actual fixture catalog's developer role");
    const scope = [
      { kind: "custom", name: "知识库权限控制", note: "交付知识库角色与文档权限配置，按单一组织估算。", days: 3, evidence: "权限控制" },
      { kind: "custom", name: "知识库文档导入", note: "交付标准文档导入与索引，按既有格式估算。", days: 5, evidence: "文档导入" },
      { kind: "custom", name: "企业微信对接", note: "交付企业微信认证与知识问答入口。", days: 3, evidence: "企业微信对接" },
      { kind: "custom", name: "私有化部署与交接", note: "交付客户环境部署与运行说明，假设基础环境已就绪。", days: 2, evidence: "私有化部署" },
      { kind: "training", name: "知识库使用培训", note: "交付一次操作培训及培训材料，含备课。", days: 1, evidence: "一次培训" },
    ];
    const supported = scope.every(item => (data.requirement as string).includes(item.evidence));
    return { scenario: "builder-proposal", content: {
      title: "虚构星河企业知识库项目报价", summary: "合成需求涵盖权限控制、文档导入、企业微信集成、私有化部署与一次培训。",
      items: supported ? scope.map(item => ({
        ...item, roleId: "developer", headcount: 0, months: 0, hardwareAmount: null, evidence: [item.evidence],
      })) : [],
      assumptions: ["本地合成 provider 给出固定测试工作量，用于验证真实计价与交互链路。", "客户已提供单一组织和可用的私有化运行环境。"],
      questions: supported ? ["请确认文档数量、既有权限规则与企业微信接口权限。"] : ["本地合成验收样例需要完整的知识库功能范围。"],
    } };
  }
  if (data && typeof data.instruction === "string" && Array.isArray(data.items)) {
    const instruction = data.instruction;
    const items = data.items as Array<{ id: string; name: string }>;
    const discount = instruction.match(/打\s*(\d+(?:\.\d+)?)\s*折/);
    if (discount) {
      const fold = Number(discount[1]);
      if (fold >= 0 && fold <= 10) return { scenario: "copilot-discount", content: { actions: [{ op: "set_discount", value: fold * 10 }], reply: "已整理整单折扣提案。", warnings: [] } };
    }
    const days = instruction.match(/(\d+(?:\.\d+)?)\s*人天/);
    const ordinal = instruction.match(/第\s*([一二三四五六七八九十]|\d+)\s*(?:项|条|个)/);
    const ordinalValue = ordinal ? (/^\d+$/.test(ordinal[1]) ? Number(ordinal[1]) : "一二三四五六七八九十".indexOf(ordinal[1]) + 1) : 0;
    const target = ordinalValue ? items[ordinalValue - 1] : items.find(item => instruction.includes(item.name)) ?? (items.length === 1 ? items[0] : undefined);
    if (days && target) return { scenario: "copilot-days", content: { actions: [{ op: "set_item_days", itemId: target.id, days: Number(days[1]) }], reply: "已整理指定条目的人天提案。", warnings: [] } };
    return { scenario: "copilot-clarify", content: { actions: [], reply: "本地合成 provider 支持明确条目人天或整单打折指令，请补充目标值。", warnings: [] } };
  }
  if (data && typeof data.kind === "string" && "draft" in data) {
    return { scenario: "copy-rewrite", content: { suggestion: typeof data.draft === "string" && data.draft.trim() ? data.draft : "企业知识库项目报价", cautions: ["本地合成 provider 保留原有文案，仅验证传输与预览。"] } };
  }
  if (data && Array.isArray(data.plans)) return { scenario: "optimize-narrative", content: { note: "请根据实际交付范围核对工作量、成本与折扣方案。" } };
  if (messages.some(message => message.content === "Reply OK")) return { scenario: "probe", content: "OK" };
  throw new Error("No synthetic response is defined for this prompt; business output must not be fabricated");
}

const provider = createServer(async (request, response) => {
  let scenario = "unrecognized";
  try {
    if (request.method !== "POST" || request.url !== "/v1/chat/completions") {
      response.writeHead(404).end(); return;
    }
    if (request.headers.authorization !== "Bearer test-only-quote-review-provider") {
      response.writeHead(401).end(); return;
    }
    const chunks: Buffer[] = []; let length = 0;
    for await (const chunk of request) {
      const bytes = Buffer.from(chunk); length += bytes.length;
      if (length > 2_000_000) throw new Error("Synthetic provider body exceeds fixture limit");
      chunks.push(bytes);
    }
    const body = JSON.parse(Buffer.concat(chunks).toString("utf8")) as { messages?: Array<{ role?: string; content?: string }> };
    const reply = modelReply(body.messages ?? []); scenario = reply.scenario;
    providerEvent({ event: "model-proposal", scenario });
    response.setHeader("Content-Type", "application/json");
    response.end(JSON.stringify({
      id: `synthetic-${manifest.runId}`, object: "chat.completion", model: "quote-review-synthetic",
      choices: [{ index: 0, message: { role: "assistant", content: typeof reply.content === "string" ? reply.content : JSON.stringify(reply.content) }, finish_reason: "stop" }],
      usage: { prompt_tokens: 1, completion_tokens: 1, total_tokens: 2 },
    }));
  } catch (error) {
    providerEvent({ event: "provider-rejected", scenario, message: error instanceof Error ? error.message : "unknown" });
    if (!response.headersSent) response.writeHead(400, { "Content-Type": "application/json" });
    response.end(JSON.stringify({ error: { message: "Synthetic provider does not support this prompt" } }));
  }
});
await new Promise<void>(resolve => provider.listen(0, "127.0.0.1", resolve));
const providerAddress = provider.address();
if (!providerAddress || typeof providerAddress === "string") throw new Error("Synthetic provider did not bind a loopback port");
process.env.LLM_BASE_URL = `http://127.0.0.1:${providerAddress.port}`;
process.env.LLM_MODEL = "quote-review-synthetic";
if (!fs.existsSync(path.join(manifest.publicRoot, "index.html"))) throw new Error("Build the current frontend into this run's public directory first");

const [{ createApp }, { serve }, { serveStaticFiles }] = await Promise.all([
  import("../api/app"), import("@hono/node-server"), import("../api/lib/vite"),
]);
const app = createApp();
serveStaticFiles(app, manifest.publicRoot);
const server = serve({ fetch: app.fetch, hostname: "127.0.0.1", port: 0 });
await new Promise<void>(resolve => server.listening ? resolve() : server.once("listening", resolve));
const address = server.address();
if (!address || typeof address === "string") throw new Error("Review app did not bind a loopback port");
const ready = { runId: manifest.runId, pid: process.pid, baseUrl: `http://127.0.0.1:${address.port}`, providerUrl: process.env.LLM_BASE_URL, startedAt: new Date().toISOString() };
fs.writeFileSync(path.join(manifest.runRoot, "api.ready.json"), JSON.stringify(ready, null, 2));
console.log(JSON.stringify({ phase: "ready", ...ready, noWorkers: true, syntheticProviderOnly: true }));
let stopping = false;
function shutdown() {
  if (stopping) return; stopping = true;
  const close = (target: Server) => new Promise<void>(resolve => {
    target.closeAllConnections(); target.close(() => resolve());
  });
  void Promise.all([close(server), close(provider)]).finally(() => {
    sqlite.close();
    fs.writeFileSync(path.join(manifest.runRoot, "api.stopped.json"), JSON.stringify({ runId: manifest.runId, pid: process.pid, stoppedAt: new Date().toISOString() }));
    process.exit(0);
  });
  setTimeout(() => process.exit(1), 3000).unref();
}
process.once("SIGTERM", shutdown);
process.once("SIGINT", shutdown);

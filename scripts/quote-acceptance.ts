/** 使用生产 HTTP 应用与数据库副本验收报价；不会向正式库写入测试账号或报价。 */
import "dotenv/config";
import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { once } from "node:events";
import Database from "better-sqlite3";
import { serve } from "@hono/node-server";
import superjson from "superjson";

const outputPath = process.argv[2];
if (!outputPath) throw new Error("请指定验收结果 JSON 路径");
const repo = process.cwd();
const temporaryRoot = await mkdtemp(path.join(os.tmpdir(), "fde-quote-acceptance-"));
const source = new Database(process.env.DATABASE_PATH || path.join(repo, "fde_training.db"), { readonly: true });
await source.backup(path.join(temporaryRoot, "acceptance.db"));
source.close();
process.env.DATABASE_PATH = path.join(temporaryRoot, "acceptance.db");
process.env.LLM_MOCK = "0";
const report: Record<string, unknown> = { checkedAt: new Date().toISOString(), database: "isolated backup", runtime: process.version, browser: "unavailable: mcp__node_repl__js not exposed" };
let server: ReturnType<typeof serve> | undefined;
let db: Database.Database | undefined;
try {
  const [{ createApp }, { serveStaticFiles }, { getSqliteClient }, { hashPasswordSync }, builder, quoteExports, { QuoteBreakdownView }, React, ReactDOM] = await Promise.all([
    import("../api/app"), import("../api/lib/vite"), import("../api/queries/connection"),
    import("../api/services/passwords"), import("../contracts/builder"), import("../contracts/quoteExport"),
    import("../src/components/quote/QuoteBreakdownView"), import("react"), import("react-dom/server"),
  ]);
  db = getSqliteClient();
  const username = `quote-acceptance-${randomBytes(8).toString("hex")}`;
  const password = randomBytes(24).toString("base64url");
  db.prepare("INSERT INTO users (username, password_hash, display_name, role, status, must_change_password) VALUES (?, ?, ?, 'admin', 'approved', 0)")
    .run(username, hashPasswordSync(password), "隔离报价验收");
  const app = createApp();
  serveStaticFiles(app, path.join(repo, "dist/public"));
  server = serve({ fetch: app.fetch, port: 0, hostname: "127.0.0.1" });
  await once(server, "listening");
  const address = server.address();
  assert(address && typeof address !== "string");
  const origin = `http://127.0.0.1:${address.port}`;
  let token = "";
  async function rpc<T = unknown>(name: string, input?: unknown, mutation = false): Promise<T> {
    const serialized = JSON.stringify(superjson.serialize(input));
    const response = await fetch(`${origin}/api/trpc/${name}${mutation ? "" : `?input=${encodeURIComponent(serialized)}`}`, {
      method: mutation ? "POST" : "GET", headers: { "content-type": "application/json", ...(token ? { authorization: `Bearer ${token}` } : {}) },
      ...(mutation ? { body: serialized } : {}),
    });
    const payload = await response.json() as { result?: { data: ReturnType<typeof superjson.serialize> }; error?: { json?: { message?: string } } };
    if (!response.ok || !payload.result) throw new Error(`${name}: HTTP ${response.status}: ${payload.error?.json?.message ?? "请求未完成"}`);
    return superjson.deserialize(payload.result.data) as T;
  }
  const entry = await fetch(`${origin}/quotes/builder`, { redirect: "manual", headers: { accept: "text/html" } });
  assert.equal(entry.status, 302);
  assert.equal(entry.headers.get("location"), "/#/quotes/builder");
  const page = await fetch(`${origin}/`, { headers: { accept: "text/html" } });
  assert.equal(page.status, 200);
  assert.match(await page.text(), /id="root"/);
  report.routing = { directLinkStatus: entry.status, destination: entry.headers.get("location"), appDocument: page.status };
  const login = await rpc<{ token: string }>("auth.login", { username, password }, true);
  token = login.token;
  assert(token.length > 0);
  report.authentication = "normal login passed";
  const book = await rpc<{ id: number; rulesJson: import("../contracts/quote").PriceBookRules }>("quote.catalogs.active");
  assert(book.rulesJson.laborRoles.length > 0, "当前价目表未配置角色");
  const roles = book.rulesJson.laborRoles.map(role => ({ id: role.key, name: role.name, costPerDay: role.costDailyRate ?? 0, pricePerDay: role.dailyRate }));
  const makeItem = (overrides: Partial<import("../contracts/builder").BuilderItem>): import("../contracts/builder").BuilderItem => ({
    id: "service", kind: "custom", name: "验收部署模块", note: "交付推理服务", roleId: roles[0].id,
    taxCategory: "service", days: 10, factor: 1.2, headcount: 0, months: 0, extraCost: 200, discountPct: null, ...overrides,
  });
  const items = [makeItem({}), makeItem({ id: "training", kind: "training", name: "验收内训", days: 2, factor: 1.5 }),
    makeItem({ id: "onsite", kind: "outsourcing", name: "验收驻场", days: 0, headcount: 1, months: 1 }),
    makeItem({ id: "hardware", kind: "hardware", name: "验收硬件代采", days: 0, extraCost: 10000, taxCategory: "hardware" })];
  const policy = { ...builder.DEFAULT_TAX_CONFIG, serviceTaxPct: book.rulesJson.tax.rate * 100, marginFloorPct: book.rulesJson.projectSettings.marginFloorPercent };
  const summary = builder.computeBuilderQuote(items, roles, 95, policy);
  const config = builder.builderItemsToProjectConfig(items, 95, policy);
  const preview = await rpc<{ breakdown: import("../contracts/quote").QuoteBreakdown }>("quote.preview", { config, priceBookId: book.id });
  assert.equal(preview.breakdown.totals.totalCents, Math.round(summary.grandTotal * 100), "Builder 与服务端试算金额必须相同");
  const created = await rpc<{ quote: { id: number } }>("quote.create", { title: "隔离验收报价", customerName: "内部验收虚拟客户", config, priceBookId: book.id }, true);
  const detail = await rpc<{ quote: { id: number }; currentRevision: { revisionNo: number; breakdownJson: import("../contracts/quote").QuoteBreakdown; inputJson: import("../contracts/quote").QuoteConfig }; revisions: unknown[] }>("quote.get", { quoteId: created.quote.id });
  assert.equal(detail.currentRevision.breakdownJson.totals.totalCents, preview.breakdown.totals.totalCents);
  const breakdown = detail.currentRevision.breakdownJson;
  const valueHtml = ReactDOM.renderToStaticMarkup(React.createElement(QuoteBreakdownView, { breakdown, presentationMode: "value_pack", customerView: true, alwaysShowExplanations: true }));
  const dayHtml = ReactDOM.renderToStaticMarkup(React.createElement(QuoteBreakdownView, { breakdown, presentationMode: "man_day", customerView: true }));
  assert(valueHtml.includes("验收部署模块"));
  assert(!valueHtml.includes("人天"));
  assert(dayHtml.includes("人天"));
  assert(valueHtml.includes("print:block") && dayHtml.includes("print:block"));
  const valueRows = quoteExports.clientQuoteLines(breakdown, "value_pack");
  const dayRows = quoteExports.clientQuoteLines(breakdown, "man_day");
  const rowSum = (rows: typeof valueRows) => rows.filter(row => !row.informational).reduce((sum, row) => sum + row.amountCents, 0);
  assert.equal(rowSum(valueRows), rowSum(dayRows));
  const clientCsv = quoteExports.buildClientCsv(breakdown, "value_pack");
  const internalCsv = quoteExports.buildInternalCsv(breakdown);
  assert(!/人天|内部成本|毛利/.test(clientCsv));
  assert(internalCsv.includes("内部成本"));
  assert(quoteExports.buildQuoteSummary("验收报价", "测试客户", "Q-TEST", breakdown, "value_pack").includes("验收部署模块"));
  const revisedItems = items.map(item => item.id === "service" ? { ...item, days: 11 } : item);
  const revisedConfig = builder.builderItemsToProjectConfig(revisedItems, 95, policy);
  await rpc("quote.revise", { quoteId: created.quote.id, expectedRevisionNo: detail.currentRevision.revisionNo, config: revisedConfig, priceBookId: book.id, changeNote: "隔离验收增加1人天" }, true);
  const revised = await rpc<typeof detail>("quote.get", { quoteId: created.quote.id });
  assert.equal(revised.revisions.length, 2);
  assert.notEqual(revised.currentRevision.breakdownJson.totals.totalCents, breakdown.totals.totalCents);
  report.quoteFlow = { created: true, previewSavedParity: true, revisions: revised.revisions.length, taxCents: breakdown.totals.taxCents, totalCents: breakdown.totals.totalCents, mixedItemCount: items.length };
  report.presentation = { modes: ["value_pack", "man_day"], amountConserved: true, printableMarkup: true, clientCsv: true, internalCsv: true, summary: true, guiInteraction: "not verified" };
  const status = await rpc<{ state: string }>("aiSettings.status");
  report.aiStatus = status;
  try {
    const parsed = await rpc<import("../contracts/estimateRequirement").EstimateRequirementResult>("quote.parseRequirement", {
      requirement: "某国有银行需在物理机房离线部署Qwen3，使用昇腾910B，需对接行内3个审批系统，包含数据清洗微调、高可用压测和运维交接培训，要求4周上线。",
    }, true);
    assert.equal(parsed.env, "offline");
    assert.equal(parsed.hw, "npu");
    assert.equal(parsed.integrations, 3);
    assert.equal(parsed.targetWeeks, 4);
    report.requirementParsing = { result: "real provider passed", requestAttempted: true, parsed };
  } catch (error) {
    report.requirementParsing = { result: "blocked", requestAttempted: true, state: status.state, error: error instanceof Error ? error.message : "未知异常", configurationChanged: false };
  }
  report.unverified = ["browser clicks/downloads and visual print layout", ...(status.state === "configured" ? [] : ["real model response: provider is not configured"])];
} catch (error) {
  report.failure = error instanceof Error ? error.message : "未知异常";
  process.exitCode = 1;
} finally {
  if (server) await new Promise<void>((resolve, reject) => server!.close(error => error ? reject(error) : resolve()));
  db?.close();
  await rm(temporaryRoot, { recursive: true, force: true });
  await mkdir(path.dirname(path.resolve(outputPath)), { recursive: true });
  await writeFile(outputPath, JSON.stringify(report, null, 2));
  console.log(JSON.stringify(report, null, 2));
}

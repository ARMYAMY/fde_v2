/** 用数据库副本和正式构建验收：不修改线上账号、配置或报价。 */
import "dotenv/config";
import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { spawn, type ChildProcess } from "node:child_process";
import { once } from "node:events";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { createServer } from "node:net";
import os from "node:os";
import path from "node:path";
import Database from "better-sqlite3";
import { createTRPCProxyClient, httpBatchLink } from "@trpc/client";
import superjson from "superjson";
import type { AppRouter } from "../api/router";
import { hashPasswordSync } from "../api/services/passwords";
import { builderItemsToProjectConfig, computeBuilderQuote, DEFAULT_TAX_CONFIG } from "../contracts/builder";

const reportPath = process.argv[2];
if (!reportPath) throw new Error("请指定验收报告路径");
const repo = process.cwd();
const temporaryRoot = await mkdtemp(path.join(os.tmpdir(), "fde-builder-acceptance-"));
const isolatedDb = path.join(temporaryRoot, "acceptance.db");
const source = new Database(process.env.DATABASE_PATH || path.join(repo, "fde_training.db"), { readonly: true });
try { await source.backup(isolatedDb); } finally { source.close(); }
const fixture = new Database(isolatedDb);
const username = `quote-flow-${randomBytes(8).toString("hex")}`;
const password = randomBytes(24).toString("base64url");
fixture.prepare("INSERT INTO users (username,password_hash,display_name,role,status,must_change_password) VALUES (?,?,?,'admin','approved',0)")
  .run(username, hashPasswordSync(password), "隔离流程验收");
fixture.close();
const portFinder = createServer();
portFinder.listen(0, "127.0.0.1");
await once(portFinder, "listening");
const address = portFinder.address();
assert(address && typeof address !== "string");
const port = address.port;
await new Promise<void>((resolve, reject) => portFinder.close(error => error ? reject(error) : resolve()));
let child: ChildProcess | undefined;
let ready = false;
let processOutput = "";
const report: Record<string, unknown> = { at: new Date().toISOString(), runtime: process.version, database: "isolated backup", executable: "dist/boot.js", guiScreenshots: "skipped as requested" };
try {
  child = spawn(process.execPath, [path.join(repo, "dist/boot.js")], {
    cwd: repo,
    env: { ...process.env, NODE_ENV: "production", PORT: String(port), FDE_BIND_HOST: "127.0.0.1", DATABASE_PATH: isolatedDb, LLM_MOCK: "0", VISIT_AI_ANALYSIS_ENABLED: "false", FEATURE_PROJECT_MEMORY_WORKER: "false" },
    stdio: ["ignore", "pipe", "pipe"],
  });
  const collect = (chunk: Buffer) => { processOutput = (processOutput + chunk.toString()).slice(-16000); };
  child.stdout?.on("data", collect); child.stderr?.on("data", collect);
  await new Promise<void>((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error("隔离服务启动超时")), 15000);
    const onData = () => { if (processOutput.includes("Server running on")) { clearTimeout(timer); ready = true; resolve(); } };
    child!.stdout?.on("data", onData);
    child!.once("error", error => { clearTimeout(timer); reject(error); });
    child!.once("exit", code => { if (!ready) { clearTimeout(timer); reject(new Error(`隔离服务启动失败：${code}`)); } });
  });
  const url = `http://127.0.0.1:${port}/api/trpc`;
  const client = (token?: string) => createTRPCProxyClient<AppRouter>({ links: [httpBatchLink({ url, transformer: superjson, headers: token ? { authorization: `Bearer ${token}` } : {} })] });
  const login = await client().auth.login.mutate({ username, password });
  const api = client(login.token);
  report.authentication = "normal login passed";
  const book = await api.quote.catalogs.active.query();
  const roles = book.rulesJson.laborRoles.map(role => ({ id: role.key, name: role.name, costPerDay: role.costDailyRate, pricePerDay: role.dailyRate }));
  const taxConfig = { ...DEFAULT_TAX_CONFIG, serviceTaxPct: book.rulesJson.tax.rate * 100, marginFloorPct: book.rulesJson.projectSettings.marginFloorPercent };
  const markdown = "# 企业知识库建设需求\n客户需要一个内部知识库问答系统，导入现有 PDF 和 Word 文档，支持检索引用来源、权限控制，并接入企业微信。系统部署在客户已有服务器上，不采购硬件，需要测试验收、交付部署文档，并给业务人员做一次操作培训。请依据这些功能估算实际工作量，目前没有现成的人天数据。";
  const material = await api.quote.recognizeRequirement.mutate({ fileName: "知识库需求.md", dataBase64: Buffer.from(markdown).toString("base64") });
  assert.equal(material.parserType, "text"); assert.equal(material.text, markdown);
  report.document = { type: "markdown", chars: material.text.length };
  console.log("已通过正式构建读取 Markdown；开始调用真实模型估算。");
  const estimate = await api.quote.estimateBuilderWithAi.mutate({ requirement: material.text, priceBookId: book.id });
  report.receivedEstimate = estimate.items.map(item => ({ name: item.name, kind: item.kind, days: item.days }));
  console.log(JSON.stringify({ estimate: report.receivedEstimate }));
  assert.equal(estimate.priceBookId, book.id); assert.equal(estimate.priceBookHash, book.contentHash);
  assert(estimate.items.length >= 2, "应按范围拆出多项实际工作");
  assert(estimate.items.some(item => item.kind === "training"), "培训范围应保留为培训类型");
  assert(estimate.items.every(item => item.kind !== "hardware"), "客户明确不采购硬件");
  assert(estimate.items.every(item => roles.some(role => role.id === item.roleId)));
  assert(estimate.items.every(item => item.days > 0 && item.factor === 1 && item.discountPct === null));
  report.ai = { provider: "configured real model", priceBookId: estimate.priceBookId, priceBookVersion: estimate.priceBookVersion, itemCount: estimate.items.length, kinds: [...new Set(estimate.items.map(item => item.kind))], effortDays: estimate.items.reduce((sum, item) => sum + item.days, 0), questions: estimate.questions.length, groundedEvidence: estimate.evidence.length };
  console.log(`真实 AI 已估算 ${estimate.items.length} 项工作；核对修改、试算与保存。`);
  const edited = estimate.items.map((item, index) => index === 0 ? { ...item, days: item.days + 2, note: `${item.note}\n人工复核增加 2 人天。`.slice(0, 400) } : item);
  const summary = computeBuilderQuote(edited, roles, 100, taxConfig);
  const config = builderItemsToProjectConfig(edited, 100, taxConfig);
  const preview = await api.quote.preview.query({ config, priceBookId: book.id });
  assert.equal(preview.breakdown.totals.totalCents, summary.totals.totalCents);
  const created = await api.quote.create.mutate({ title: "隔离验收：知识库报价", customerName: "虚构流程测试客户", config, priceBookId: book.id });
  const saved = await api.quote.get.query({ quoteId: created.quote.id });
  assert.equal(saved.currentRevision.breakdownJson.totals.totalCents, summary.totals.totalCents);
  assert.deepEqual(saved.currentRevision.inputJson.mixedItems, edited);
  report.saved = { clientPreviewAndSavedMatch: true, editedDaysPreserved: true, mixedKindsPreserved: true, totalCents: summary.totals.totalCents };
  const screenshotPath = path.join(repo, "tmp/price-book-v1-screenshot.png");
  const image = await readFile(screenshotPath);
  const vision = await api.quote.recognizeRequirement.mutate({ fileName: "中文截图.png", dataBase64: image.toString("base64") });
  assert.equal(vision.parserType, "image_vision"); assert(vision.text.length > 100); assert.match(vision.text, /价\s*目\s*表/u);
  report.imageVision = { imageBytes: image.length, recognizedCharacters: vision.text.length, parserType: vision.parserType };
  assert.equal(child.exitCode, null, "图片识别后正式构建进程必须继续运行");
  assert.equal((await api.ping.query()).ok, true);
  report.serviceSurvivedOcr = true;
  report.passed = true;
  await writeFile(reportPath, JSON.stringify(report, null, 2));
  console.log(JSON.stringify(report, null, 2));
} catch (error) {
  report.passed = false;
  report.failure = error instanceof Error ? error.message : "验收失败";
  await writeFile(reportPath, JSON.stringify(report, null, 2));
  throw error;
} finally {
  if (child && child.exitCode === null) {
    const exited = once(child, "exit"); child.kill("SIGTERM"); await exited;
  }
  await rm(temporaryRoot, { recursive: true, force: true });
}

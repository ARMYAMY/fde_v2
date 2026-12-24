import fs from "node:fs";
import path from "node:path";
import { createServer } from "node:http";
import { assertTestEnvironment } from "./environment";
import { ownerPreviewFixture, reviewCommitmentFixture, seedCommitmentFixture } from "./customerCommitmentFixtures";

const safe = assertTestEnvironment(process.env, process.cwd());
process.env.VISIT_AI_ANALYSIS_ENABLED = "true";
process.env.LLM_MOCK = "0";
process.env.AI_USER_REQUESTS_PER_MINUTE = "64";
let calls = 0;
const modelFailures = new Map<string, { blocked: boolean; failedCalls: number }>();
const output = {
  customerSnapshot: "合成资料的本次整理结果", newNeeds: [], attitudeChanges: [], commitments: { byCustomer: [], byUs: [] },
  riskSignals: [], stageSuggestion: "需求分析",
  dimensions: { 需求明确度: "→", 技术验证: "→", 商务推进: "→", 决策人支持: "→", 风险水平: "→", 下一步明确度: "→" },
  progress: [], stalled: [], nextFocus: [], overallTrend: "持平",
};
const historyVersions = [
  { marker: "material-history-v1", customerSnapshot: "第一版固定分析", needQuote: "客户希望报告保留订单编号。", commitmentQuote: "客户承诺周五提供验收清单。" },
  { marker: "material-history-v2", customerSnapshot: "第二版固定分析", needQuote: "客户希望报告增加签收时间。", commitmentQuote: "客户承诺周一提供设备清单。" },
];
const provider = createServer(async (req, res) => {
  let input = "";
  for await (const chunk of req) input += chunk.toString();
  calls++;
  res.setHeader("Content-Type", "application/json");
  const failure = [...modelFailures].find(([marker]) => input.includes(marker))?.[1];
  if (failure?.blocked) {
    failure.failedCalls++;
    res.statusCode = 503;
    res.end(JSON.stringify({ error: { message: "Synthetic material provider unavailable" } }));
    return;
  }
  const history = historyVersions.find(version => input.includes(version.marker));
  const commitmentFixture = [seedCommitmentFixture, reviewCommitmentFixture].find(fixture => input.includes(fixture.marker));
  const ownerPreview = input.includes(ownerPreviewFixture.marker);
  const result = ownerPreview ? {
    ...output,
    customerSnapshot: "承诺方与日期的独立字段预览",
    commitments: {
      byUs: [{ content: ownerPreviewFixture.content, dueDate: ownerPreviewFixture.dueDate,
        evidence: { quote: ownerPreviewFixture.quote }, existingItemId: Number(/preview-target-(\d+)/u.exec(input)?.[1]),
        suggestedRole: "technical", suggestedPriority: "normal", suggestionReason: "合成承诺方变更候选" }],
      byCustomer: [{ content: ownerPreviewFixture.addition, dueDate: "2026-12-30",
        evidence: { quote: ownerPreviewFixture.additionQuote }, existingItemId: null,
        suggestedRole: "technical", suggestedPriority: "normal", suggestionReason: "合成独立新增候选" }],
    },
  } : commitmentFixture ? {
    ...output,
    customerSnapshot: commitmentFixture.customerSnapshot,
    commitments: { byUs: [], byCustomer: commitmentFixture.commitments.map(item => ({
      content: item.content, dueDate: item.dueDate, evidence: { quote: item.quote },
      suggestedRole: "technical", suggestedPriority: "normal", suggestionReason: "合成承诺比对候选", existingItemId: null,
    })) },
  } : history ? {
    ...output,
    customerSnapshot: history.customerSnapshot,
    newNeeds: [{ content: history.needQuote, evidence: { quote: history.needQuote } }],
    commitments: { byUs: [], byCustomer: [{
      content: history.commitmentQuote, evidence: { quote: history.commitmentQuote }, dueDate: null,
      suggestedRole: "technical", suggestedPriority: "normal", suggestionReason: "合成历史分析候选", existingItemId: null,
    }] },
  } : output;
  res.end(JSON.stringify({ choices: [{ message: { content: JSON.stringify(result) }, finish_reason: "stop" }] }));
});
await new Promise<void>(resolve => provider.listen(0, "127.0.0.1", resolve));
const address = provider.address();
if (!address || typeof address === "string") throw Error("Fixture provider unavailable");
process.env.LLM_BASE_URL = `http://127.0.0.1:${address.port}`;
process.env.LLM_API_KEY = "test-only-material-provider";
process.env.AI_CONFIG_ENCRYPTION_KEY = Buffer.alloc(32, 13).toString("base64");

// Initialize with the real reviewed release SQL, not hand-built material tables.
const { initializeDatabase, readBootstrapBundle } = await import("../../db/bootstrap/initialize");
initializeDatabase({ databasePath: process.env.DATABASE_PATH!, bundle: readBootstrapBundle(path.resolve("db/bootstrap")),
  adminUsername: "fixture-admin", adminPassword: "fixture-browser-password-123" });
const [{ createApp }, { serve }, { serveStaticFiles }, { getDb, getSqliteClient }, schema, { hashPasswordSync }] = await Promise.all([
  import("../../api/app"), import("@hono/node-server"), import("../../api/lib/vite"), import("../../api/queries/connection"),
  import("@db/schema"), import("../../api/services/passwords"),
]);
const db = getDb(), sqlite = getSqliteClient();
sqlite.exec("UPDATE users SET must_change_password=0 WHERE username='fixture-admin'");
const passwordHash = hashPasswordSync("fixture-browser-password-123");
for (const [id, username] of [[2, "fixture-owner"], [3, "fixture-member"], [4, "fixture-viewer"]] as const)
  db.insert(schema.users).values({ id, username, displayName: username, role: "user", status: "approved", passwordHash }).run();
db.insert(schema.customerGroups).values({ id: 1, name: "合成材料客户", normalizedName: "material-fixture" }).run();
const publicRoot = "/scratch/browser-public";
if (!fs.existsSync(path.join(publicRoot, "index.html")) || fs.existsSync(path.join(publicRoot, "prototype.html"))) throw Error("Formal frontend build required");
const app = createApp();
// Read-only fixture counter; not imported by production app or packaged runtime.
app.get("/__test__/material-model-calls", c => c.json({ calls }));
app.post("/__test__/material-model-failure", async c => {
  const { marker, blocked } = await c.req.json<{ marker: string; blocked: boolean }>();
  const failure = modelFailures.get(marker) ?? { blocked, failedCalls: 0 };
  failure.blocked = blocked;
  modelFailures.set(marker, failure);
  return c.json(failure);
});
app.delete("/__test__/material-model-failure/:marker", c => {
  modelFailures.delete(c.req.param("marker"));
  return c.json({ cleared: true });
});
serveStaticFiles(app, publicRoot);
const server = serve({ fetch: app.fetch, hostname: "127.0.0.1", port: 4197 });
console.log(`Material browser fixture ready: ${path.basename(safe.root)}; real bootstrap/API/queue/SQLite, local provider only`);
process.once("SIGTERM", () => {
  provider.closeAllConnections(); provider.close();
  server.close(() => { sqlite.close(); process.exit(0); });
});

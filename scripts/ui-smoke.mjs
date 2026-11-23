#!/usr/bin/env node
/**
 * fde_v2 真实客户端冒烟（解决“脚本 200 就当成功、手机端没验”的返工）。
 *
 * 用法：
 *   FDE_DEV_PASSWORD='...' node scripts/ui-smoke.mjs --routes=/quotes,/contracts,/ai-middle [--base=http://127.0.0.1:3000]
 *
 * 对每条路由在桌面 1440×900 与手机 390×844 各跑一次：
 * - 登录态注入（tRPC 登录，避免真正点表单）
 * - 收集 console error / pageerror
 * - 检查 document 横向溢出
 * - 截图与 JSON/MD 报告写入 ../ui-smoke/<timestamp>/
 * 任一错误或溢出 → 退出码 1。
 */
import { chromium } from "@playwright/test";
import fs from "node:fs";
import path from "node:path";

const args = process.argv.slice(2);
const opts = new Map();
for (const arg of args) {
  if (!arg.startsWith("--")) continue;
  const body = arg.slice(2);
  // 只按第一个 = 切分，保留 route 里的 query（如 /ai-middle?tab=settings）。
  const eq = body.indexOf("=");
  const key = eq === -1 ? body : body.slice(0, eq);
  const value = eq === -1 ? true : body.slice(eq + 1);
  opts.set(key, value);
}

const base = String(opts.get("base") ?? "http://127.0.0.1:3000").replace(/\/$/, "");
const routes = String(opts.get("routes") ?? "/quotes,/contracts,/ai-middle")
  .split(",").map(route => route.trim()).filter(Boolean);
const username = String(opts.get("user") ?? process.env.FDE_DEV_USER ?? "devlocal");
const password = String(opts.get("password") ?? process.env.FDE_DEV_PASSWORD ?? "");
if (!password) {
  console.error("缺少测试账号密码：设置环境变量 FDE_DEV_PASSWORD（本地 devlocal 的密码）");
  process.exit(2);
}

const outDir = path.resolve(process.cwd(), "..", "ui-smoke", new Date().toISOString().replace(/[:.]/g, "-"));
fs.mkdirSync(outDir, { recursive: true });

const login = await fetch(`${base}/api/trpc/auth.login`, {
  method: "POST",
  headers: { "content-type": "application/json" },
  body: JSON.stringify({ json: { username, password } }),
}).then(response => response.json()).catch(() => null);
const token = login?.result?.data?.json?.token;
const user = login?.result?.data?.json?.user;
if (!token || !user) {
  console.error(`登录失败：${JSON.stringify(login).slice(0, 300)}`);
  process.exit(2);
}

const viewports = [
  { name: "desktop", width: 1440, height: 900 },
  { name: "mobile", width: 390, height: 844 },
];
const browser = await chromium.launch();
const failures = [];
const results = [];

for (const route of routes) {
  for (const viewport of viewports) {
    const context = await browser.newContext({ viewport: { width: viewport.width, height: viewport.height }, deviceScaleFactor: 1 });
    // 登录态走 HttpOnly Cookie（前端不再读 localStorage token）；用户快照仍写 localStorage 供首屏。
    const baseUrl = new URL(base);
    await context.addCookies([{
      name: "ai_fde_token",
      value: token,
      domain: baseUrl.hostname,
      path: "/",
      httpOnly: true,
      sameSite: "Lax",
    }]);
    await context.addInitScript(user => {
      localStorage.setItem("ai_fde_user", user);
    }, JSON.stringify(user));
    const page = await context.newPage();
    const consoleErrors = [];
    const pageErrors = [];
    page.on("console", message => { if (message.type() === "error") consoleErrors.push(message.text().slice(0, 200)); });
    page.on("pageerror", error => pageErrors.push(error.message.slice(0, 200)));
    const started = Date.now();
    try {
      await page.goto(`${base}/#${route}`, { waitUntil: "networkidle", timeout: 60000 });
      await page.waitForTimeout(1200);
      const overflow = await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
      const shot = `${route.replace(/[/?=&]/g, "_") || "root"}-${viewport.name}.png`;
      await page.screenshot({ path: path.join(outDir, shot), fullPage: true });
      results.push({ route, viewport: viewport.name, overflow, consoleErrors, pageErrors, ms: Date.now() - started, shot });
      const bad = overflow > 0 || consoleErrors.length > 0 || pageErrors.length > 0;
      if (bad) failures.push({ route, viewport: viewport.name, overflow, consoleErrors, pageErrors });
    } catch (error) {
      failures.push({ route, viewport: viewport.name, error: String(error).slice(0, 300) });
    } finally {
      await context.close();
    }
  }
}

await browser.close();
const reportPath = path.join(outDir, "REPORT.md");
fs.writeFileSync(reportPath, [
  "# UI 冒烟报告",
  "",
  `- 时间：${new Date().toISOString()}`,
  `- 入口：${base}`,
  `- 路由：${routes.join(", ")}`,
  `- 结果：${failures.length ? "FAIL" : "PASS"}`,
  "",
  "| 路由 | 视口 | 横向溢出 | console error | pageerror | 耗时 |",
  "|---|---|---|---|---|---|",
  ...results.map(item => `| ${item.route} | ${item.viewport} | ${item.overflow} | ${item.consoleErrors.length} | ${item.pageErrors.length} | ${item.ms}ms |`),
  "",
  failures.length ? "## 失败明细\n\n```json\n" + JSON.stringify(failures, null, 2) + "\n```" : "## 失败明细\n\n无",
].join("\n"));
console.log(`UI 冒烟：${failures.length ? "FAIL" : "PASS"} → ${reportPath}`);
if (failures.length) console.log(JSON.stringify(failures, null, 2));
process.exit(failures.length ? 1 : 0);

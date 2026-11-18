/** 层② 读取召回真实浏览器验证（本地 dev 3100，不提交） */
import { chromium } from "@playwright/test";

const BASE = "http://localhost:3100";
const OUT = "D:/agent/fde_v2/openjiuwen-kb-planA-20261118/evidence/local-dev-verify";
const results = [];

async function main() {
  const browser = await chromium.launch();
  const context = await browser.newContext({ viewport: { width: 1440, height: 1000 }, locale: "zh-CN" });
  const page = await context.newPage();
  const consoleErrors = [];
  const networkFailures = [];
  const apiCalls = [];
  page.on("console", m => { if (m.type() === "error") consoleErrors.push(m.text().slice(0, 160)); });
  page.on("pageerror", e => consoleErrors.push(`pageerror: ${e.message.slice(0, 160)}`));
  page.on("response", r => {
    const url = r.url();
    if (r.status() >= 400 && url.includes("/api/")) networkFailures.push(`${r.status()} ${url.slice(0, 120)}`);
    if (url.includes("/api/trpc/openjiuwenKb")) apiCalls.push(`${r.status()} ${url.split("?")[0].split("/").pop()}`);
  });

  // login
  await page.goto(`${BASE}/#/login`, { waitUntil: "domcontentloaded" });
  await page.getByPlaceholder("输入用户名").fill("devlocal");
  await page.getByPlaceholder("输入密码").fill("SmokeTest-Pass-2026");
  await page.locator("button[type=submit]").click();
  await page.waitForFunction(() => !!localStorage.getItem("ai_fde_token"), undefined, { timeout: 20_000 });
  results.push("login ok");

  // 报价详情页（sent 报价 12）→ 层②被动召回
  await page.goto(`${BASE}/#/quotes/12`, { waitUntil: "domcontentloaded" });
  const panel = page.getByText("历史报价参考").first();
  try { await panel.waitFor({ timeout: 60_000 }); results.push("quote12: KB panel visible"); }
  catch { results.push("quote12: KB panel NOT visible"); }
  await page.waitForTimeout(4000); // 等召回请求完成
  const bodyText = (await page.locator("body").innerText()).replace(/\s+/g, " ");
  results.push(`recall: 客户历史=${bodyText.includes("该客户的历史")} 或 历史报价=${bodyText.includes("历史报价")} | 相近配置=${bodyText.includes("相近") || bodyText.includes("类似")}`);
  await panel.scrollIntoViewIfNeeded().catch(() => {});
  await page.screenshot({ path: `${OUT}/l2-01-quote12-recall.png` });
  results.push(`quote12 recall apiCalls: ${apiCalls.join(", ")}`);

  // 问一问（层②主动问答）
  const qaInput = page.getByLabel("向知识库提问").first();
  const qaVisible = await qaInput.isVisible().catch(() => false);
  results.push(`qa input visible=${qaVisible}`);
  if (qaVisible) {
    await qaInput.fill("类似项目一般报多少？");
    await page.locator("button", { hasText: "提问" }).last().click().catch(() => {});
    try {
      await page.waitForSelector("text=[1]", { timeout: 120_000 }).catch(() => {});
      await page.waitForTimeout(8000);
    } catch {}
    const qaText = (await page.locator("body").innerText()).replace(/\s+/g, " ");
    results.push(`qa answer: 引用=${qaText.includes("[1]") || qaText.includes("引用")} 答案出现=${/类似|项目|报价/.test(qaText)}`);
    await page.screenshot({ path: `${OUT}/l2-02-qa-answer.png` });
  }

  // 合同页召回
  await page.goto(`${BASE}/#/contracts`, { waitUntil: "domcontentloaded" });
  await page.waitForTimeout(2000);
  const contractText = (await page.locator("body").innerText()).replace(/\s+/g, " ");
  results.push(`contract list: ${contractText.slice(0, 80)}`);
  await page.screenshot({ path: `${OUT}/l2-03-contract-list.png` });

  results.push(`consoleErrors=${consoleErrors.length} ${consoleErrors.slice(0, 3).join(" | ")}`);
  results.push(`networkFailures=${networkFailures.length} ${networkFailures.slice(0, 3).join(" | ")}`);
  await browser.close();
}

main().then(() => { for (const l of results) console.log("[l2]", l); process.exit(0); })
  .catch(e => { for (const l of results) console.log("[l2]", l); console.error("[l2] failed:", e?.message?.slice(0, 300)); process.exit(1); });

/** 层③ AI 动作真实浏览器验证（审查/试算 UI 触发 + 起草卡片），本地 dev 3100。 */
import { chromium } from "@playwright/test";
import fs from "node:fs";

const BASE = "http://localhost:3100";
const OUT = "D:/agent/fde_v2/openjiuwen-kb-planA-20261118/evidence/local-dev-verify";
const results = [];
const log = line => { results.push(line); console.log("[l3]", line); };

async function main() {
  const browser = await chromium.launch();
  const context = await browser.newContext({ viewport: { width: 1440, height: 1000 }, locale: "zh-CN" });
  const page = await context.newPage();
  const consoleErrors = [];
  const networkFailures = [];
  const kbCalls = [];
  page.on("console", m => { if (m.type() === "error") consoleErrors.push(m.text().slice(0, 160)); });
  page.on("pageerror", e => consoleErrors.push(`pageerror: ${e.message.slice(0, 160)}`));
  page.on("response", r => {
    const url = r.url();
    if (r.status() >= 400 && url.includes("/api/")) networkFailures.push(`${r.status()} ${url.slice(0, 120)}`);
    if (url.includes("openjiuwenKb")) kbCalls.push(`${r.status()} ${url.split("?")[0].split("/").pop()}`);
  });

  await page.goto(`${BASE}/#/login`, { waitUntil: "domcontentloaded" });
  await page.getByPlaceholder("输入用户名").fill("devlocal");
  await page.getByPlaceholder("输入密码").fill("SmokeTest-Pass-2026");
  await page.locator("button[type=submit]").click();
  await page.waitForFunction(() => !!localStorage.getItem("ai_fde_token"), undefined, { timeout: 20_000 });
  log("login ok");

  // 1) AI 审查（报价详情页 quote 12）
  await page.goto(`${BASE}/#/quotes/12`, { waitUntil: "domcontentloaded" });
  const card = page.getByText("AI 起草 / 审查 / 试算").first();
  await card.waitFor({ timeout: 60_000 });
  await card.scrollIntoViewIfNeeded();
  log("actions panel visible");

  // 触发审查
  await page.locator("button", { hasText: "审查" }).last().click();
  log("review clicked");
  try { await page.waitForSelector("p.whitespace-pre-wrap", { timeout: 150_000 }); } catch {}
  await page.waitForTimeout(2000);
  await card.scrollIntoViewIfNeeded();
  await page.screenshot({ path: `${OUT}/l3-01-review-result.png` });
  const reviewText = (await page.locator("body").innerText()).replace(/\s+/g, " ");
  log(`review: 规则结论=${reviewText.includes("规则检查")} | 参考历史=${reviewText.includes("参考的历史报价")} | 阻断警告=${reviewText.includes("阻断")} | AI归纳降级=${reviewText.includes("AI 归纳暂不可用")} | 规则+AI=${reviewText.includes("规则 + AI")}`);
  fs.writeFileSync(`${OUT}/l3-review-page-text.txt`, reviewText.slice(Math.max(0, reviewText.indexOf("AI 起草") - 50), reviewText.indexOf("AI 起草") + 2500), "utf-8");

  // 2) AI 试算（同一面板试算 tab）
  await page.waitForTimeout(3000);
  const tabs = page.locator('[role=tablist][aria-label="AI 动作"] [role=tab]');
  const tabLabels = [];
  for (let i = 0; i < await tabs.count(); i++) tabLabels.push(await tabs.nth(i).innerText());
  log(`tabs: ${tabLabels.join(" | ")}`);
  // 试算说明 tab = index 2
  await tabs.nth(2).click().catch(() => {});
  // click 试算说明 tab triggers runEstimate via run handler? The tab button itself runs estimate
  await page.waitForTimeout(1500);
  // if estimate not auto-run, look for a run button in the estimate tab
  const estimateRunBtn = page.locator("button", { hasText: "试算" }).last();
  if (await estimateRunBtn.isVisible().catch(() => false)) {
    await estimateRunBtn.click().catch(() => {});
    log("estimate run button clicked");
  }
  try { await page.waitForSelector("text=含税总价", { timeout: 150_000 }); } catch {}
  await page.waitForTimeout(2000);
  await card.scrollIntoViewIfNeeded();
  await page.screenshot({ path: `${OUT}/l3-02-estimate-result.png` });
  const estText = (await page.locator("body").innerText()).replace(/\s+/g, " ");
  log(`estimate: 含税总价=${estText.includes("含税总价")} | 金额档=${estText.includes("金额档")} | 税率=${estText.includes("税率")} | 确定性=${estText.includes("确定性")} | ¥402,588=${estText.includes("402,588") || estText.includes("402,588.00")} | 30–60万=${estText.includes("30–60 万")}`);
  fs.writeFileSync(`${OUT}/l3-estimate-page-text.txt`, estText.slice(Math.max(0, estText.indexOf("AI 起草") - 50), estText.indexOf("AI 起草") + 2500), "utf-8");

  // 3) AI 起草（新建报价页）
  await page.goto(`${BASE}/#/quotes/builder`, { waitUntil: "domcontentloaded" });
  const draftSection = page.getByText("知识库起草参考").first();
  let draftVisible = false;
  try { await draftSection.waitFor({ timeout: 60_000 }); draftVisible = true; } catch {}
  log(`draft section visible=${draftVisible}`);
  if (draftVisible) {
    await draftSection.scrollIntoViewIfNeeded();
    const ta = page.locator("textarea").first();
    await ta.fill("客户需要一个智能客服平台，含对话流程定制、知识库对接和一次操作培训。");
    await page.waitForTimeout(600);
    const draftBtn = page.locator("button", { hasText: "参考历史起草" });
    if (await draftBtn.count() > 0) {
      await draftBtn.last().click().catch(() => {});
      log("draft button clicked");
      try { await page.waitForSelector("text=参考了哪几单", { timeout: 150_000 }); } catch {}
    }
    await page.waitForTimeout(2000);
    await draftSection.scrollIntoViewIfNeeded();
    await page.screenshot({ path: `${OUT}/l3-03-draft-result.png` });
    const draftText = (await page.locator("body").innerText()).replace(/\s+/g, " ");
    log(`draft: 建议条目=${draftText.includes("建议条目")} | 参考了哪几单=${draftText.includes("参考了哪几单")} | 待确认问题=${draftText.includes("待确认") || draftText.includes("问题")} | 空库提示=${draftText.includes("知识库还没有")}`);
    fs.writeFileSync(`${OUT}/l3-draft-page-text.txt`, draftText.slice(Math.max(0, draftText.indexOf("知识库起草参考") - 50), draftText.indexOf("知识库起草参考") + 2500), "utf-8");
  }

  log(`kbCalls: ${kbCalls.join(", ")}`);
  log(`consoleErrors=${consoleErrors.length} ${consoleErrors.slice(0, 3).join(" | ")}`);
  log(`networkFailures=${networkFailures.length} ${networkFailures.slice(0, 3).join(" | ")}`);
  await browser.close();
}

main().then(() => { fs.writeFileSync(`${OUT}/l3-ui-results.json`, JSON.stringify(results, null, 2), "utf-8"); process.exit(0); })
  .catch(e => { fs.writeFileSync(`${OUT}/l3-ui-results.json`, JSON.stringify(results, null, 2), "utf-8"); for (const l of results) console.log("[l3]", l); console.error("[l3] failed:", e?.message?.slice(0, 300)); process.exit(1); });

import { chromium } from "@playwright/test";
const BASE = "http://localhost:3100";
const OUT = "D:/agent/fde_v2/openjiuwen-kb-planA-20261118/evidence/local-dev-verify";
const browser = await chromium.launch();
const page = await (await browser.newContext({ viewport: { width: 1440, height: 1000 }, locale: "zh-CN" })).newPage();
const errors = [], netFail = [], bodies = [];
page.on("console", m => { if (m.type() === "error") errors.push(m.text().slice(0, 120)); });
page.on("response", async r => {
  const u = r.url();
  if (u.includes("openjiuwenKb.review")) {
    netFail.push(`${r.status()} ${u.split("?")[0]}`);
    try { bodies.push((await r.text()).slice(0, 400)); } catch {}
  }
});
await page.goto(`${BASE}/#/login`, { waitUntil: "domcontentloaded" });
await page.getByPlaceholder("输入用户名").fill("devlocal");
await page.getByPlaceholder("输入密码").fill("SmokeTest-Pass-2026");
await page.locator("button[type=submit]").click();
await page.waitForFunction(() => !!localStorage.getItem("ai_fde_token"), undefined, { timeout: 20_000 });
await page.goto(`${BASE}/#/quotes/12`, { waitUntil: "domcontentloaded" });
const card = page.getByText("AI 起草 / 审查 / 试算").first();
await card.waitFor({ timeout: 60_000 });
await card.scrollIntoViewIfNeeded();
await page.locator("button", { hasText: "审查" }).last().click();
try { await page.waitForSelector("p.whitespace-pre-wrap", { timeout: 150_000 }); console.log("[r] got whitespace-pre-wrap (summary rendered)"); } catch { console.log("[r] no summary text"); }
await page.waitForTimeout(3000);
await card.scrollIntoViewIfNeeded();
await page.screenshot({ path: `${OUT}/l3-01-review-result.png` });
const t = (await page.locator("body").innerText()).replace(/\s+/g, " ");
console.log("[r] review section:", t.slice(t.indexOf("AI 起草 / 审查 / 试算"), t.indexOf("AI 起草 / 审查 / 试算") + 700));
console.log("[r] netFail:", netFail.join(" | "));
console.log("[r] bodies:", bodies.map(b => b.slice(0, 250)).join(" || "));
console.log("[r] consoleErrors:", errors.length, errors.slice(0, 2).join(" | "));
await browser.close();

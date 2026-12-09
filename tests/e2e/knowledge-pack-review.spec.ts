import { expect, test } from "@playwright/test";
import { loginProjectUser, projectApi } from "../support/projectBrowser";

// Only the model boundary is synthetic; login, createFromPack and read-back use the real isolated server/SQLite.
for (const width of [1440, 390]) {
  test(`knowledge pack edits survive refresh and save through real APIs at ${width}px`, async ({ page }, testInfo) => {
    await page.setViewportSize({ width, height: 900 });
    await loginProjectUser(page);
    await page.route(/\/api\/trpc\/[^?]*aiSettings\.status/, async route => {
      const upstream = await route.fetch();
      const procedures = new URL(route.request().url()).pathname.split("/").at(-1)!.split(",");
      const data = await upstream.json();
      const configured = { result: { data: { json: { state: "configured", version: 1 } } } };
      if (Array.isArray(data)) data[procedures.indexOf("aiSettings.status")] = configured;
      else expect(procedures).toEqual(["aiSettings.status"]);
      await route.fulfill({ response: upstream, json: Array.isArray(data) ? data : configured });
    });
    const pack = {
      customer_summary: "模型边界的虚构摘要", one_minute_brief: "虚构速览",
      customer_profile: { name: "虚构企业", industry: "制造业", regions: ["演示区域"] },
      risks: [{ risk: "仅用于测试", level: "high", evidence: { quote: "虚构原文依据" } }],
      faq: [{ question: "是否确认？", answer: "待确认", risk: "low", needs_internal_confirmation: true }],
      unknown: { count: 2, empty: null },
    };
    let modelCalls = 0, saveCalls = 0;
    await page.route("**/api/ai/**", async route => {
      expect(new URL(route.request().url()).pathname).toBe("/api/ai/chat");
      expect(route.request().postDataJSON().purpose).toBe("knowledge_package");
      modelCalls++;
      await route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify({ choices: [{ message: { content: JSON.stringify(pack) } }] }) });
    });
    // The first save fails before execution. Retrying must retain edits; this is not a lost-response idempotency test.
    await page.route(/\/api\/trpc\/[^?]*customer\.createFromPack/, async route => {
      saveCalls++;
      if (saveCalls === 1) await route.fulfill({ status: 503, contentType: "application/json", body: JSON.stringify({ error: "isolated pre-execution failure" }) });
      else { await new Promise(resolve => setTimeout(resolve, 200)); await route.continue(); }
    });
    await page.goto("/#/process-recording");
    await page.getByRole("button", { name: /上传转写文字/ }).click();
    const name = `虚构核对-${width}-${Date.now()}`;
    await page.getByPlaceholder(/^输入新客户名称/).fill(name);
    await page.locator("select").filter({ has: page.locator('option[value="制造业"]') }).selectOption("制造业");
    await page.getByRole("textbox", { name: "拜访原文" }).fill("虚构拜访资料：讨论工厂知识沉淀，真实需求仍需人工核对。");
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(width);
    await page.getByRole("button", { name: "使用 AI 生成客户知识包", exact: true }).click();
    await expect(page.getByRole("heading", { name: "核对本次知识包" })).toBeVisible();
    await page.getByRole("textbox", { name: "客户摘要", exact: true }).fill("已人工核对的摘要");
    await page.getByRole("tab", { name: "客户画像与联系人" }).click();
    await page.getByRole("textbox", { name: "客户画像 / 名称", exact: true }).fill("核对后的企业名称");
    await page.getByRole("tab", { name: "风险与待确认" }).click();
    await page.getByRole("combobox", { name: "风险 / 第 1 项 / 风险等级" }).selectOption("medium");
    await expect(page.getByRole("tabpanel", { name: "风险与待确认" }).getByText(/虚构原文依据/)).toBeVisible();
    await expect(page.getByRole("textbox", { name: /来源依据/ })).toHaveCount(0);
    await page.getByRole("tab", { name: "沟通与行动" }).click();
    await page.getByRole("checkbox", { name: "常见问答 / 第 1 项 / 需要内部确认" }).uncheck();
    await page.reload();
    await expect(page.getByRole("textbox", { name: "客户摘要", exact: true })).toHaveValue("已人工核对的摘要");
    expect(modelCalls).toBe(1);
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(width);
    await testInfo.attach(`knowledge-review-${width}`, { body: await page.screenshot({ type: "jpeg", quality: 25 }), contentType: "image/jpeg" });
    await page.getByRole("button", { name: "保存到客户知识库" }).click();
    await expect(page.getByText(/保存到数据库失败/)).toBeVisible();
    await expect(page.getByRole("textbox", { name: "客户摘要", exact: true })).toHaveValue("已人工核对的摘要");
    const save = page.getByRole("button", { name: "保存到客户知识库" });
    // Two clicks in the same DOM turn exercise the in-flight guard without Playwright waiting for a re-enabled button.
    await save.evaluate(button => { (button as HTMLButtonElement).click(); (button as HTMLButtonElement).click(); });
    await expect(page.getByRole("status").filter({ hasText: "客户知识包已保存" })).toBeVisible();
    await expect(page.getByText(/保存到数据库失败/)).toHaveCount(0);
    expect(saveCalls).toBe(2);
    const visits = await projectApi(page).customer.listByName.query({ name });
    expect(visits).toHaveLength(1);
    const saved = await projectApi(page).customer.getBySlug.query({ slug: visits[0].slug });
    expect(saved?.summary).toBe("已人工核对的摘要");
    expect(saved?.data).toEqual({ ...pack, customer_summary: "已人工核对的摘要",
      customer_profile: { ...pack.customer_profile, name: "核对后的企业名称" },
      risks: [{ ...pack.risks[0], level: "medium" }],
      faq: [{ ...pack.faq[0], needs_internal_confirmation: false }],
    });
    expect(await page.evaluate(() => localStorage.getItem("fde_generate_state"))).toBeNull();
  });
}

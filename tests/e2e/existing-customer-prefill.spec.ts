import { expect, test } from "@playwright/test";
import { loginProjectUser, projectApi } from "../support/projectBrowser";

// Customer fixtures, directory reads and knowledge-pack writes use the real isolated API/SQLite.
// Only AI availability and the model response are controlled at their existing boundaries.
for (const width of [1440, 1024, 390, 375]) {
  test(`existing customer fields stay isolated and editable at ${width}px`, async ({ page }, testInfo) => {
    const errors: string[] = [];
    page.on("pageerror", error => errors.push(error.message));
    page.on("console", message => { if (message.type() === "error") errors.push(message.text()); });
    await page.setViewportSize({ width, height: width === 1440 ? 900 : 844 });
    await loginProjectUser(page, "fixture-admin");
    const api = projectApi(page);
    const prefix = `虚构回填-${width}-${Date.now()}`;
    const a = await api.customerGroup.createMaster.mutate({ name: `${prefix}-有行业`, industry: "制造业" });
    const b = await api.customerGroup.createMaster.mutate({ name: `${prefix}-无行业` });
    const c = await api.customerGroup.createMaster.mutate({ name: `${prefix}-历史行业` });
    const historicIndustry = "虚构历史专用行业";
    const historicSlug = `fixture-prefill-history-${c.id}`;
    await api.customer.createFromPack.mutate({
      name: `${prefix}-历史行业`, customerGroupId: c.id, slug: historicSlug,
      industry: historicIndustry, visitNumber: 9, visitPurpose: "上一次历史拜访目的",
      visitAt: 1_700_000_000, data: { participants: ["历史参与人"] },
    });
    await page.route(/\/api\/trpc\/[^?]*aiSettings\.status/, async route => {
      const upstream = await route.fetch();
      const procedures = new URL(route.request().url()).pathname.split("/").at(-1)!.split(",");
      const data = await upstream.json();
      const configured = { result: { data: { json: { state: "configured", version: 1 } } } };
      if (Array.isArray(data)) data[procedures.indexOf("aiSettings.status")] = configured;
      else expect(procedures).toEqual(["aiSettings.status"]);
      await route.fulfill({ response: upstream, json: Array.isArray(data) ? data : configured });
    });
    const pack = { customer_summary: "虚构本次知识包摘要" };
    const first = "虚构第一份转写：讨论工厂质检。\n保留  两个空格、𠮷字与标点。";
    const removed = "虚构错选材料：这段正文不能进入生成或保存。";
    const second = "虚构第二份转写：确认售后知识沉淀。\n本段应位于第一份之后。";
    const merged = `${first}\n\n${second}`;
    let modelCalls = 0;
    await page.route("**/api/ai/**", async route => {
      expect(new URL(route.request().url()).pathname).toBe("/api/ai/chat");
      const request = route.request().postDataJSON();
      expect(request.purpose).toBe("knowledge_package");
      expect(JSON.stringify(request.messages)).toContain("教育");
      expect(JSON.stringify(request.messages)).toContain("本次手填参与人");
      expect(JSON.stringify(request.messages)).not.toContain("历史参与人");
      const messages = request.messages as { role: string; content: string }[];
      expect(messages).toHaveLength(1);
      const transcript = messages[0].content.split("【录音转写稿】\n")[1]?.split("\n\n请按以下结构输出")[0];
      expect(transcript).toBe(merged);
      expect(messages[0].content).not.toContain(removed);
      modelCalls++;
      await route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify({
        choices: [{ message: { content: JSON.stringify(pack) } }],
      }) });
    });
    await page.goto("/#/process-recording");
    // API fixture preparation bypasses the directory UI's cache invalidation.
    await page.reload();
    const customer = page.getByRole("combobox", { name: /^客户名称/ });
    const industry = page.getByRole("combobox", { name: /^客户行业/ });
    const purpose = page.getByPlaceholder("例如：技术交流、首次破冰、Demo演示...");
    const participants = page.getByPlaceholder("例如：客户CTO、我方FDE");
    const visitAt = page.locator('input[type="datetime-local"]');
    const visitNumber = page.locator("select").filter({ has: page.locator('option[value="9"]').filter({ hasText: /^第 9 次拜访$/ }) });

    await customer.selectOption(String(a.id));
    await expect(industry).toHaveValue("制造业");
    await customer.selectOption(String(b.id));
    await expect(industry).toHaveValue("");
    await customer.selectOption(String(c.id));
    await expect(industry).toHaveValue(historicIndustry);
    await expect(industry.locator("option:checked")).toHaveText(historicIndustry);
    await expect(purpose).toHaveValue("");
    await expect(participants).toHaveValue("");
    await expect(visitAt).toHaveValue("");
    await expect(visitNumber).toHaveValue("1");
    await purpose.fill("本次手填拜访目的");
    await participants.fill("本次手填参与人");
    await visitAt.fill("2025-04-03T10:20");
    await visitNumber.selectOption("2");
    await customer.selectOption("__new__");
    await expect(page.getByRole("textbox", { name: "新客户名称", exact: true })).toHaveValue("");
    await expect(industry).toHaveValue("");
    await expect(purpose).toHaveValue("本次手填拜访目的");
    await expect(participants).toHaveValue("本次手填参与人");
    await expect(visitAt).toHaveValue("2025-04-03T10:20");
    await expect(visitNumber).toHaveValue("2");

    await customer.selectOption(String(a.id));
    await expect(industry).toHaveValue("制造业");
    await industry.selectOption("金融业");
    let releaseDirectory!: () => void;
    const heldDirectory = new Promise<void>(resolve => { releaseDirectory = resolve; });
    let directoryStarted!: () => void;
    const directoryRequest = new Promise<void>(resolve => { directoryStarted = resolve; });
    await page.route(/\/api\/trpc\/[^?]*customerGroup\.directory/, async route => {
      directoryStarted();
      await heldDirectory;
      // Continue through the availability adapter when both queries share one tRPC batch.
      await route.fallback();
    }, { times: 1 });
    try {
      await page.reload();
      await directoryRequest;
      await expect(industry).toHaveValue("金融业");
      await industry.selectOption("教育");
    } finally {
      releaseDirectory();
    }
    await expect(customer.locator(`option[value="${b.id}"]`)).toBeAttached();
    await expect(customer).toHaveValue(String(a.id));
    await expect(industry).toHaveValue("教育");
    await expect(purpose).toHaveValue("本次手填拜访目的");
    await expect(participants).toHaveValue("本次手填参与人");
    await expect(visitAt).toHaveValue("2025-04-03T10:20");
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(width);
    const fields = page.getByRole("heading", { name: "客户与本次拜访", exact: true }).locator("..");
    await testInfo.attach(`existing-customer-prefill-${width}`, {
      body: await fields.screenshot({ type: "jpeg", quality: 50 }), contentType: "image/jpeg",
    });

    await page.getByRole("button", { name: /上传转写文字/ }).click();
    const input = page.locator('input[type="file"]');
    const text = page.getByRole("textbox", { name: "拜访原文", exact: true });
    const list = page.getByRole("list", { name: "已选文字文件" });
    const file = (name: string, content: string) => ({ name, mimeType: "text/plain", buffer: Buffer.from(content) });
    await expect(input).toHaveAttribute("multiple", "");
    await input.setInputFiles([file("第一份.txt", first), file("待移除.md", removed)]);
    await expect(text).toHaveValue(`${first}\n\n${removed}`);
    await input.setInputFiles(file("第二份.md", second));
    await expect(text).toHaveValue(`${first}\n\n${removed}\n\n${second}`);
    await page.getByRole("button", { name: "移除 待移除.md", exact: true }).click();
    await expect(text).toHaveValue(merged);
    await page.reload();
    await expect(customer).toHaveValue(String(a.id));
    await expect(industry).toHaveValue("教育");
    await expect(purpose).toHaveValue("本次手填拜访目的");
    await expect(participants).toHaveValue("本次手填参与人");
    await expect(visitAt).toHaveValue("2025-04-03T10:20");
    await expect(visitNumber).toHaveValue("2");
    await expect(text).toHaveValue(merged);
    await expect(list.getByRole("listitem")).toHaveCount(2);
    expect(await list.getByRole("button", { name: /^移除 / }).evaluateAll(buttons =>
      buttons.map(button => button.getAttribute("aria-label")))).toEqual(["移除 第一份.txt", "移除 第二份.md"]);
    expect(modelCalls).toBe(0);
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(width);
    await testInfo.attach(`existing-customer-multiple-transcripts-${width}`, {
      body: await list.screenshot({ type: "jpeg", quality: 50 }), contentType: "image/jpeg",
    });
    await page.getByRole("button", { name: "使用 AI 生成客户知识包", exact: true }).click();
    await expect(page.getByRole("heading", { name: "核对本次知识包", exact: true })).toBeVisible();
    await page.getByRole("button", { name: "保存到客户知识库", exact: true }).click();
    await expect(page.getByRole("status").filter({ hasText: "客户知识包已保存" })).toBeVisible();
    expect(modelCalls).toBe(1);
    const visits = await api.customer.listByName.query({ name: `${prefix}-有行业` });
    expect(visits).toHaveLength(1);
    const saved = await api.customer.getBySlug.query({ slug: visits[0].slug });
    expect(saved).toMatchObject({ customerGroupId: a.id, name: `${prefix}-有行业`, industry: "教育",
      visitNumber: 2, visitPurpose: "本次手填拜访目的", summary: pack.customer_summary });
    expect(await api.visitAnalysis.transcript.query({ customerId: visits[0].id }))
      .toMatchObject({ found: true, content: merged });
    expect(saved?.visitAt?.getTime()).toBe(await page.evaluate(() => new Date("2025-04-03T10:20").getTime()));
    expect(await api.customerGroup.getMaster.query({ groupId: a.id })).toMatchObject({ industry: "制造业" });
    expect(await api.customer.getBySlug.query({ slug: historicSlug })).toMatchObject({
      customerGroupId: c.id, industry: historicIndustry, visitNumber: 9, visitPurpose: "上一次历史拜访目的",
    });
    await page.reload();
    expect(await api.customer.getBySlug.query({ slug: visits[0].slug })).toMatchObject({ customerGroupId: a.id, industry: "教育" });
    expect(errors).toEqual([]);
  });
}

test("a restricted directory entry can prefill public customer fields without visit details", async ({ browser, page }, testInfo) => {
  await loginProjectUser(page, "fixture-admin");
  const api = projectApi(page);
  const name = `虚构受限回填-${Date.now()}`;
  const master = await api.customerGroup.createMaster.mutate({ name, industry: "制造业" });
  await api.customer.createFromPack.mutate({
    name, customerGroupId: master.id, slug: `fixture-restricted-prefill-${master.id}`,
    industry: "制造业", summary: "受限拜访摘要", visitNumber: 1, data: {},
  });
  const context = await browser.newContext({ viewport: { width: 375, height: 844 } });
  try {
    const separate = await context.newPage();
    const errors: string[] = [];
    separate.on("pageerror", error => errors.push(error.message));
    separate.on("console", message => { if (message.type() === "error") errors.push(message.text()); });
    await loginProjectUser(separate, "fixture-viewer");
    const directory = await projectApi(separate).customerGroup.directory.query();
    expect(directory.find(group => group.id === master.id)).toEqual({ id: master.id, name, industry: "制造业" });
    await separate.goto("/#/process-recording");
    const customer = separate.getByRole("combobox", { name: /^客户名称/ });
    const industry = separate.getByRole("combobox", { name: /^客户行业/ });
    await expect(customer.locator(`option[value="${master.id}"]`)).toHaveText(name);
    await customer.selectOption(String(master.id));
    await expect(industry).toHaveValue("制造业");
    await industry.selectOption("教育");
    await separate.reload();
    await expect(customer).toHaveValue(String(master.id));
    await expect(industry).toHaveValue("教育");
    await expect(customer.locator(`option[value="${master.id}"]`)).toHaveText(name);
    await expect(separate.getByText("受限拜访摘要", { exact: true })).toHaveCount(0);
    expect(await separate.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(375);
    const fields = separate.getByRole("heading", { name: "客户与本次拜访", exact: true }).locator("..");
    await testInfo.attach("restricted-customer-prefill-375", {
      body: await fields.screenshot({ type: "jpeg", quality: 50 }), contentType: "image/jpeg",
    });
    expect(errors).toEqual([]);
  } finally {
    await context.close();
  }
});

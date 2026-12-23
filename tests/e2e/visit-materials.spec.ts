import { expect, test } from "@playwright/test";
import { loginProjectUser, projectApi } from "../support/projectBrowser";

test("retries one registration after draft quota exhaustion, a lost response and reload", async ({ page }) => {
  await loginProjectUser(page);
  await page.goto("/#/process-recording");
  await page.getByRole("button", { name: /上传转写文字/ }).click();
  const name = `虚构存储配额客户-${Date.now()}`;
  const original = "虚构纪要：本次提交在响应丢失后仍应只有一条拜访。";
  await page.getByPlaceholder(/^输入新客户名称/).fill(name);
  const text = page.getByRole("textbox", { name: "拜访原文" });
  const save = page.getByRole("button", { name: "先保存资料" });
  await text.fill(original);

  await page.evaluate(() => {
    const put = Storage.prototype.setItem;
    Storage.prototype.setItem = function (key, value) {
      if (this === localStorage && key.startsWith("fde_generate_state:") &&
          (!sessionStorage.getItem("allowCompactDraft") || JSON.parse(value).textInput)) {
        throw new DOMException("Synthetic quota", "QuotaExceededError");
      }
      put.call(this, key, value);
    };
  });
  await save.click();
  await expect(page.getByRole("alert")).toContainText("无法保存本次登记的重试信息");
  await expect(text).toHaveValue(original);
  expect(await projectApi(page).customer.listByName.query({ name })).toEqual([]);

  await page.evaluate(() => sessionStorage.setItem("allowCompactDraft", "1"));
  await page.route("**/api/trpc/customer.saveVisitMaterials*", async route => {
    const response = await route.fetch();
    expect(response.ok()).toBe(true);
    await route.abort();
  }, { times: 1 });
  await save.click();
  await expect(page.getByRole("alert")).toContainText("如需刷新");
  const [saved] = await projectApi(page).customer.listByName.query({ name });
  expect(saved).toBeDefined();
  await page.reload();
  await expect(page.getByRole("alert")).toContainText("请重新粘贴原文");
  await expect(text).toHaveValue("");
  await text.fill(original);
  await save.click();
  await expect(page.getByRole("link", { name: "查看沟通记录" })).toBeVisible();
  const visits = await projectApi(page).customer.listByName.query({ name });
  expect(visits.map(visit => visit.id)).toEqual([saved.id]);
  expect(await projectApi(page).customer.getVisitMaterials.query({ visitId: saved.id }))
    .toMatchObject({ version: 1, content: original });
});

for (const { width, upload } of [{ width: 1440, upload: false }, { width: 390, upload: true }]) {
  test(`registers visit materials and reads them in another browser at ${width}px`, async ({ page, browser, baseURL }) => {
    await page.setViewportSize({ width, height: 900 });
    await loginProjectUser(page);
    await page.route(/\/api\/trpc\/[^?]*aiSettings\.status/, async route => {
      const upstream = await route.fetch();
      const procedures = new URL(route.request().url()).pathname.split("/").at(-1)!.split(",");
      const data = await upstream.json();
      const unavailable = { result: { data: { json: { state: "unconfigured", version: 0 } } } };
      if (Array.isArray(data)) data[procedures.indexOf("aiSettings.status")] = unavailable;
      else expect(procedures).toEqual(["aiSettings.status"]);
      await route.fulfill({ response: upstream, json: Array.isArray(data) ? data : unavailable });
    });
    await page.route("**/api/ai/**", route => route.abort());
    await page.goto("/#/process-recording");
    await page.getByRole("button", { name: /上传转写文字/ }).click();
    const name = `虚构拜访 #${width}-${Date.now()}`;
    const original = "脱敏拜访纪要：客户希望核对资料版本。";
    await page.getByPlaceholder(/^输入新客户名称/).fill(name);
    await page.getByPlaceholder("例如：技术交流、首次破冰、Demo演示...").fill("技术交流");
    await page.getByPlaceholder("例如：客户CTO、我方FDE").fill("客户甲、FDE 乙");
    const save = page.getByRole("button", { name: "先保存资料" });
    const text = page.getByRole("textbox", { name: "拜访原文" });
    if (upload) {
      await text.fill("这段旧输入不能在文件读取失败后被登记。");
      const files = page.locator('input[type="file"]');
      await files.setInputFiles({ name: "坏文件.docx", mimeType: "application/octet-stream", buffer: Buffer.from("not a docx") });
      await expect(page.getByRole("alert")).toContainText("文件无法读取");
      await save.click();
      await expect(text).toHaveValue("这段旧输入不能在文件读取失败后被登记。");
      expect(await projectApi(page).customer.listByName.query({ name })).toEqual([]);
      await files.setInputFiles({ name: "拜访纪要.txt", mimeType: "text/plain", buffer: Buffer.from(original) });
      await page.locator('input[type="datetime-local"]').fill("2025-04-03T14:00");
      await expect(text).toHaveValue(original);
    } else {
      await text.fill(original);
    }
    await expect(page.getByText("AI服务暂不可用，请联系管理员", { exact: true })).toBeVisible();
    await expect(page.getByRole("button", { name: "使用 AI 生成客户知识包" })).toBeDisabled();
    if (!upload) {
      await page.route("**/api/trpc/customer.saveVisitMaterials*", async route => {
        const response = await route.fetch();
        expect(response.ok()).toBe(true);
        await route.abort();
      }, { times: 1 });
      await save.click();
      await expect(page.getByRole("alert")).toBeVisible();
      await page.reload();
      await expect(text).toHaveValue(original);
    }
    await save.click();
    const record = page.getByRole("link", { name: "查看沟通记录" });
    await expect(record).toBeVisible();
    const visits = await projectApi(page).customer.listByName.query({ name });
    expect(visits).toHaveLength(1);
    expect(visits[0].visitAt === null).toBe(!upload);
    await record.click();
    await expect(page.getByRole("button", { name: /已保存，待整理/, pressed: true })).toBeVisible();
    await page.close();

    const second = await browser.newContext({ baseURL, viewport: { width, height: 900 } });
    try {
      const otherPage = await second.newPage();
      await loginProjectUser(otherPage);
      await otherPage.goto("/#/customers");
      await otherPage.getByRole("link", { name: new RegExp(name) }).click();
      await expect(otherPage.getByRole("button", { name: /已保存，待整理/ })).toBeVisible();
      await expect(otherPage.getByText("客户甲、FDE 乙", { exact: true })).toBeVisible();
      await expect(otherPage.getByText(/第 1 版/)).toHaveText(upload ? "第 1 版 · 拜访纪要.txt" : "第 1 版");
      await expect(otherPage.locator("dl > div").filter({ hasText: "拜访时间" }).locator("dd"))
        .toHaveText(upload ? /2025.*4.*3/ : "—");
      await expect(otherPage.locator("dl > div").filter({ hasText: "拜访目的" }).locator("dd")).toHaveText("技术交流");
      await otherPage.getByText("查看原文", { exact: true }).click();
      await expect(otherPage.getByText(original, { exact: true })).toBeVisible();
    } finally {
      await second.close();
    }
  });
}


test("adds first pending materials to a cached standalone master without losing its identity or industry", async ({ page }, testInfo) => {
  await loginProjectUser(page, "fixture-admin");
  const name = `虚构主档首笔材料-${Date.now()}`;
  const master = await projectApi(page).customerGroup.createMaster.mutate({ name, industry: "虚构保留行业" });
  await page.goto("/#/customers");
  // API seeding bypasses the creation dialog invalidation; discard login directory cache before warming this master.
  await page.reload();
  await page.getByRole("link", { name: new RegExp(name) }).click();
  await expect(page.getByText("暂无拜访记录", { exact: true })).toBeVisible();
  await page.getByRole("navigation", { name: "主导航" }).getByRole("button", { name: "知识包生成", exact: true }).click();
  await page.getByRole("button", { name: /上传转写文字/ }).click();
  // A fresh shard can assign an ID that is also a visit number.
  const customer = page.getByRole("combobox", { name: /^客户名称/ });
  await expect(customer.locator(`option[value="${master.id}"]`)).toHaveText(name);
  await customer.selectOption(String(master.id));
  await expect(customer).toHaveValue(String(master.id));
  await page.getByRole("textbox", { name: "拜访原文" }).fill("虚构主档第一次资料，应保留原行业及身份。");
  await page.getByRole("button", { name: "先保存资料" }).click();
  await page.getByRole("link", { name: "查看沟通记录" }).click();
  await expect(page.getByRole("button", { name: /已保存，待整理/, pressed: true })).toBeVisible();
  await expect(page.getByText("虚构保留行业", { exact: true }).first()).toBeVisible();
  const current = await projectApi(page).customerGroup.getMaster.query({ groupId: master.id });
  expect(current).toMatchObject({ id: master.id, name, industry: "虚构保留行业", visits: [expect.objectContaining({ visitAt: null })] });
  await testInfo.attach("standalone-master-materials", { body: await page.screenshot({ type: "jpeg", quality: 50 }), contentType: "image/jpeg" });
  await page.goto("/#/customers");
  await expect(page.getByRole("link", { name: new RegExp(name) })).toContainText("1 次拜访");
});

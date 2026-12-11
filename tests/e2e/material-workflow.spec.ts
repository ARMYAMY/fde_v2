import { expect, test } from "@playwright/test";
import { loginProjectUser, projectApi } from "../support/projectBrowser";
import { materialReviewPath } from "../../src/components/knowledge-pack/materialContext";

for (const width of [1440, 1024, 390, 375]) test(`same-visit batches traverse real queue and review at ${width}px`, async ({ page, browser }, info) => {
  const errors: string[] = [];
  page.on("pageerror", error => errors.push(error.message));
  await page.setViewportSize({ width, height: width < 500 ? 844 : 900 });
  await loginProjectUser(page);
  const api = projectApi(page);
  const name = `合成闭环客户-${width}`;
  const saved = await api.customer.saveVisitMaterials.mutate({ submissionId: crypto.randomUUID(), newCustomerName: name,
    content: "第一批原文，必须保持原版。", participants: "合成参与人", visitPurpose: "验证同拜访资料" });
  const visit = { customerGroupId: saved.customerGroupId, visitId: saved.visitId };
  const first = (await api.visitAnalysis.listMaterialBatches.query(visit)).batches[0].versions[0];
  const back = `/customers/${encodeURIComponent(name)}?${new URLSearchParams({ groupId: String(saved.customerGroupId), view: "visits", visit: saved.slug })}`;
  const models = async () => (await (await page.request.get("/__test__/material-model-calls")).json()).calls as number;
  const before = await models();
  await page.goto(`/#${materialReviewPath({ ...visit, batchId: first.batchId, version: first.version }, back)}`);
  await expect(page.getByRole("region", { name: "登记版本 1 原文" })).toHaveText("第一批原文，必须保持原版。");
  await page.reload();
  await expect(page.getByRole("button", { name: "整理并预览", exact: true })).toBeVisible();
  expect(await models()).toBe(before);
  await page.getByRole("link", { name: "返回原客户拜访", exact: true }).click();
  expect(await models()).toBe(before);
  // The user-facing #78 entry writes a real second batch, without another visit.
  await page.goto(`/#/process-recording?${new URLSearchParams({ customerGroupId: String(saved.customerGroupId), visitId: String(saved.visitId), action: "append", returnTo: back })}`);
  // Hold the real file-read boundary so participant editing overlaps its await.
  await page.evaluate(() => {
    File.prototype.text = function () {
      return new Promise<string>(resolve => {
        (window as unknown as { releaseMaterialRead: () => void }).releaseMaterialRead = () => resolve("第二批独立资料，不能覆盖第一批。");
      });
    };
  });
  await page.getByLabel("补录文字资料文件").setInputFiles({ name: "second.txt", mimeType: "text/plain", buffer: Buffer.from("synthetic deferred file") });
  await expect(page.getByText("正在读取文字资料…", { exact: true })).toBeVisible();
  await page.getByRole("textbox", { name: "参与人", exact: true }).fill("读取期间补填的参与人");
  await page.evaluate(() => (window as unknown as { releaseMaterialRead: () => void }).releaseMaterialRead());
  await expect(page.getByRole("textbox", { name: "补录资料正文", exact: true })).toHaveValue("第二批独立资料，不能覆盖第一批。");
  await page.reload();
  await expect(page.getByRole("textbox", { name: "参与人", exact: true })).toHaveValue("读取期间补填的参与人");
  await expect(page.getByRole("textbox", { name: "补录资料正文", exact: true })).toHaveValue("第二批独立资料，不能覆盖第一批。");
  await expect(page.getByText("来源文件：second.txt", { exact: false })).toBeVisible();
  await page.getByRole("button", { name: "保存为新批次", exact: true }).click();
  await expect(page.getByRole("region", { name: "登记版本 2 原文" })).toHaveText("第二批独立资料，不能覆盖第一批。");
  await expect(page.getByText("参与人：读取期间补填的参与人", { exact: true })).toBeVisible();
  expect(await api.customer.listByName.query({ name })).toHaveLength(1);
  expect(await models()).toBe(before);
  const secondPath = page.url();
  // Same record restores in a new browser context with no local draft.
  const other = await browser.newContext({ baseURL: new URL(page.url()).origin, viewport: { width, height: 900 } });
  try {
    const next = await other.newPage();
    await loginProjectUser(next);
    await next.goto(secondPath);
    await expect(next.getByRole("region", { name: "登记版本 2 原文" })).toHaveText("第二批独立资料，不能覆盖第一批。");
    await next.goto(`/#${materialReviewPath({ ...visit, batchId: first.batchId, version: first.version }, back)}`);
    await expect(next.getByRole("region", { name: "登记版本 1 原文" })).toHaveText("第一批原文，必须保持原版。");
  } finally { await other.close(); }
  // Lose only the browser response after the real API committed/enqueued.
  let submits = 0;
  const payloads: (string | null)[] = [];
  await page.route(/\/api\/trpc\/visitAnalysis\.organizeMaterialBatch(?:\?|$)/, async route => {
    submits++; payloads.push(route.request().postData());
    const response = await route.fetch();
    if (submits === 1) await route.abort("failed"); else await route.fulfill({ response });
  });
  await page.getByRole("button", { name: "整理并预览", exact: true }).click();
  await expect(page.getByRole("alert")).toBeVisible();
  await page.getByRole("button", { name: "整理并预览", exact: true }).click();
  await expect(page.getByRole("heading", { name: "本次整理结果核对", exact: true })).toBeVisible();
  expect(payloads).toHaveLength(2);
  expect(payloads[0]).toBe(payloads[1]);
  expect(await models()).toBeGreaterThan(before);
  const snapshot = page.getByRole("tabpanel", { name: "本次摘要", exact: true });
  await expect(snapshot.getByRole("textbox", { name: "客户现状摘要", exact: true })).toBeVisible();
  await snapshot.getByRole("textbox", { name: "客户现状摘要", exact: true }).fill("人工核对：保存到原拜访。");
  await page.getByRole("button", { name: "确认并保存到原拜访", exact: true }).click();
  await expect(page.getByRole("status")).toContainText("已保存到原拜访");
  await page.reload();
  await expect(page.getByRole("textbox", { name: "客户现状摘要", exact: true })).toHaveValue("人工核对：保存到原拜访。");
  const beforeReview = await models();
  // Two real authorized sessions: a stale draft must recover without storage cleanup.
  const reviewerContext = await browser.newContext({ baseURL: new URL(page.url()).origin });
  try {
    const reviewer = await reviewerContext.newPage();
    await loginProjectUser(reviewer, "fixture-admin");
    await reviewer.goto(page.url());
    await page.getByRole("textbox", { name: "客户现状摘要", exact: true }).fill("A尚未保存的草稿");
    await reviewer.getByRole("textbox", { name: "客户现状摘要", exact: true }).fill("B已保存的修改");
    await reviewer.getByRole("button", { name: "确认并保存到原拜访", exact: true }).click();
    await expect(reviewer.getByRole("status")).toContainText("已保存到原拜访");
    await page.getByRole("button", { name: "确认并保存到原拜访", exact: true }).click();
    await expect(page.getByRole("alert").filter({ hasText: "核对结果已由其他操作修改" })).toBeVisible();
    await page.reload();
    await expect(page.getByRole("textbox", { name: "客户现状摘要", exact: true })).toHaveValue("A尚未保存的草稿");
    await page.getByRole("button", { name: "读取最新结果进行核对", exact: true }).click();
    const latest = page.getByRole("region", { name: "最新服务端核对结果", exact: true });
    await expect(latest.getByRole("textbox", { name: "客户现状摘要", exact: true })).toHaveValue("B已保存的修改");
    await expect(latest.getByRole("textbox", { name: "客户现状摘要", exact: true })).toBeDisabled();
    const draft = page.getByRole("region", { name: "本地核对草稿", exact: true });
    await expect(draft.getByRole("textbox", { name: "客户现状摘要", exact: true })).toHaveValue("A尚未保存的草稿");
    await draft.getByRole("textbox", { name: "客户现状摘要", exact: true }).fill("已明确合并A和B的核对结果");
    await page.getByRole("button", { name: "已核对并合并，使用当前草稿", exact: true }).click();
    await page.reload();
    await expect(page.getByRole("textbox", { name: "客户现状摘要", exact: true })).toHaveValue("已明确合并A和B的核对结果");
    await page.getByRole("button", { name: "确认并保存到原拜访", exact: true }).click();
    await expect(page.getByRole("status")).toContainText("已保存到原拜访");
    await reviewer.reload();
    await expect(reviewer.getByRole("textbox", { name: "客户现状摘要", exact: true })).toHaveValue("已明确合并A和B的核对结果");
  } finally { await reviewerContext.close(); }
  expect(await models()).toBe(beforeReview);
  expect(await api.customer.listByName.query({ name })).toHaveLength(1);
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
  expect(errors).toEqual([]);
  await info.attach(`same-visit-review-${width}`, { body: await page.screenshot({ type: "jpeg", quality: 50 }), contentType: "image/jpeg" });
});

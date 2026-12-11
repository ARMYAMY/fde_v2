import { test, expect } from "@playwright/test";
import { randomUUID } from "node:crypto";
import { loginProjectUser, projectApi } from "../support/projectBrowser";

for (const width of [1440, 390]) test(`risk closure and reopening synchronize counts and second account at ${width}px`, async ({ page, browser }, info) => {
  await page.setViewportSize({ width, height: width === 390 ? 844 : 900 });
  const errors: string[] = [];
  page.on("pageerror", e => errors.push(e.message));
  await loginProjectUser(page);
  const api = projectApi(page);
  const { id: projectId } = await api.project.create.mutate({ customerGroupId: 1, ownerUserId: 2, name: `状态应对 ${width}`, businessType: "project" });
  await api.project.addMember.mutate({ projectId, userId: 3, role: "developer", expectedProjectVersion: (await api.project.get.query({ projectId })).project.version });
  const risk = await api.projectRisk.create.mutate({ projectId, expectedProjectVersion: (await api.project.get.query({ projectId })).project.version, description: "合成风险", likelihood: "high", ownerUserId: 3 });
  // Direct HTTP rejects whitespace independently of the editor.
  await expect(api.projectRisk.changeStatus.mutate({ riskId: risk.id, expectedVersion: risk.version, status: "closed", note: " \t " })).rejects.toMatchObject({ data: { code: "BAD_REQUEST" } });
  page.on("console", message => { if (message.type() === "error") errors.push(message.text()); });
  await page.goto(`/#/projects/${projectId}?tab=risks`);
  const card = page.getByRole("article", { name: "风险卡片 合成风险" });
  await expect(page.getByRole("heading", { name: /项目风险 未关闭 1/ })).toBeVisible();
  await card.getByRole("button", { name: `风险应对 ${risk.code}`, exact: true }).click();
  await card.getByRole("textbox", { name: `风险应对 ${risk.code}` }).fill("已安排应对负责人和检查");
  // Moving inside this editor must not autosave the measure before choosing status.
  const selector = card.getByRole("combobox", { name: `风险状态 ${risk.code}` });
  await selector.focus();
  await selector.selectOption("closed");
  await expect(card.getByRole("status")).toHaveText("已保存");
  await expect(page.getByRole("heading", { name: /项目风险 未关闭 0 · 已关闭 1/ })).toBeVisible();
  expect((await api.project.getOverview.query({ projectId })).counts.openRisks).toBe(0);
  const closed = (await api.projectRisk.list.query({ projectId }))[0];
  expect(closed).toMatchObject({ description: risk.description, likelihood: "high", ownerUserId: 3, status: "closed", mitigation: "已安排应对负责人和检查" });
  await page.reload();
  await expect(card).toContainText("已安排应对负责人和检查");
  const second = await browser.newContext({ baseURL: new URL(page.url()).origin });
  try {
    const member = await second.newPage();
    member.on("pageerror", e => errors.push(e.message));
    member.on("console", message => { if (message.type() === "error") errors.push(message.text()); });
    await loginProjectUser(member, "fixture-member");
    const memberApi = projectApi(member);
    await member.goto(`/#/projects/${projectId}?tab=risks`);
    const memberCard = member.getByRole("article", { name: "风险卡片 合成风险" });
    await expect(memberCard.getByRole("button", { name: `编辑风险状态 ${risk.code}` })).toHaveCount(0);
    await memberCard.getByRole("button", { name: `风险应对 ${risk.code}`, exact: true }).click();
    await memberCard.getByRole("textbox", { name: `风险应对 ${risk.code}` }).fill("成员独立完善应对");
    await memberCard.getByRole("textbox", { name: `风险应对 ${risk.code}` }).press("Enter");
    await expect(memberCard.getByRole("status")).toHaveText("已保存");
    expect((await memberApi.projectRisk.list.query({ projectId }))[0]).toMatchObject({ status: "closed", mitigation: "成员独立完善应对", likelihood: "high" });
    await page.reload();
    await card.getByRole("button", { name: `编辑风险状态 ${risk.code}` }).click();
    await card.getByRole("combobox", { name: `风险状态 ${risk.code}` }).selectOption("mitigating");
    await expect(page.getByRole("heading", { name: /项目风险 未关闭 1 · 已关闭 0/ })).toBeVisible();
    expect((await api.project.getOverview.query({ projectId })).counts.openRisks).toBe(1);
    await member.reload();
    await expect(memberCard).toContainText("跟进中");
    expect(await memberApi.projectRisk.list.query({ projectId })).toEqual(await api.projectRisk.list.query({ projectId }));
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
    expect(errors).toEqual([]);
    await info.attach(`风险状态-${width}`, { body: await page.screenshot({ animations: "disabled" }), contentType: "image/png" });
  } finally { await second.close(); }
});

test("risk drafts survive excess length, failed transport, conflicts and later writes after lost response", async ({ page }) => {
  await loginProjectUser(page);
  const api = projectApi(page);
  const { id: projectId } = await api.project.create.mutate({ customerGroupId: 1, ownerUserId: 2, name: "风险失败保稿", businessType: "project" });
  const risk = await api.projectRisk.create.mutate({ projectId, expectedProjectVersion: (await api.project.get.query({ projectId })).project.version, description: "保稿样例", ownerUserId: 2 });
  await page.goto(`/#/projects/${projectId}?tab=risks`);
  const card = page.getByRole("article", { name: "风险卡片 保稿样例" });
  const field = card.getByRole("textbox", { name: `风险应对 ${risk.code}` });
  await card.getByRole("button", { name: `风险应对 ${risk.code}`, exact: true }).click();
  const long = "字".repeat(5001);
  await field.fill(long); await field.press("Enter");
  await expect(card.getByRole("alert")).toContainText("最多 5000 字");
  await expect(field).toHaveValue(long);
  await field.fill("完整失败草稿");
  await page.route(/\/api\/trpc\/projectRisk\.update(?:\?|$)/, route => route.abort("failed"));
  await card.getByRole("button", { name: "保存应对及状态" }).click();
  await expect(card.getByRole("alert")).toContainText("结果待确认");
  await expect(field).toHaveValue("完整失败草稿");
  await page.unroute(/\/api\/trpc\/projectRisk\.update(?:\?|$)/);
  await api.projectRisk.update.mutate({ riskId: risk.id, expectedVersion: risk.version, mitigation: "其他操作先保存", operationId: randomUUID() });
  await card.getByRole("button", { name: "核对原提交" }).click();
  await expect(card.getByRole("button", { name: "重新核对" })).toBeVisible();
  await expect(field).toHaveValue("完整失败草稿");
  await card.getByRole("button", { name: "重新核对" }).click();
  await expect(card).toContainText("其他操作先保存");
  await card.getByRole("button", { name: "取消", exact: true }).click();
  await card.getByRole("button", { name: `编辑风险状态 ${risk.code}` }).click();
  let calls = 0;
  const requests: (string | null)[] = [];
  await page.route(/\/api\/trpc\/projectRisk\.changeStatus(?:\?|$)/, async route => {
    requests.push(route.request().postData());
    const response = await route.fetch();
    if (++calls === 1) await route.abort("failed"); else await route.fulfill({ response });
  });
  await card.getByRole("combobox", { name: `风险状态 ${risk.code}` }).selectOption("closed");
  // Pending is rendered while the request is in flight; wait for its lost response to finish.
  await expect(card.getByRole("button", { name: "核对原提交" })).toBeEnabled();
  const committed = (await api.projectRisk.list.query({ projectId }))[0];
  expect(committed.status).toBe("closed");
  await api.projectRisk.update.mutate({ riskId: risk.id, expectedVersion: committed.version, mitigation: "丢响应后的其他修改", operationId: randomUUID() });
  await card.getByRole("button", { name: "核对原提交" }).click();
  await expect(card.getByRole("alert")).toContainText("原提交已确认，之后已有其他修改");
  await expect(field).toHaveValue("其他操作先保存");
  expect(requests).toHaveLength(2); expect(requests[0]).toBe(requests[1]);
  expect((await api.projectRisk.list.query({ projectId }))[0].mitigation).toBe("丢响应后的其他修改");
});


test("filling measures before selecting closure does not partially save on status failure", async ({ page }) => {
  await loginProjectUser(page);
  const api = projectApi(page);
  const { id: projectId } = await api.project.create.mutate({ customerGroupId: 1, ownerUserId: 2, name: "组合提交失败", businessType: "project" });
  const risk = await api.projectRisk.create.mutate({ projectId, expectedProjectVersion: (await api.project.get.query({ projectId })).project.version, description: "原子编辑", ownerUserId: 2 });
  await page.goto(`/#/projects/${projectId}?tab=risks`);
  const card = page.getByRole("article", { name: "风险卡片 原子编辑" });
  let independentUpdates = 0;
  await page.route(/\/api\/trpc\/projectRisk\.update(?:\?|$)/, async route => { independentUpdates++; await route.continue(); });
  await page.route(/\/api\/trpc\/projectRisk\.changeStatus(?:\?|$)/, route => route.abort("failed"));
  await card.getByRole("button", { name: `风险应对 ${risk.code}`, exact: true }).click();
  const field = card.getByRole("textbox", { name: `风险应对 ${risk.code}` });
  await field.fill("尚未落库的完整应对草稿");
  const selector = card.getByRole("combobox", { name: `风险状态 ${risk.code}` });
  await selector.focus();
  await selector.selectOption("closed");
  await expect(card.getByRole("alert")).toContainText("结果待确认");
  await expect(field).toHaveValue("尚未落库的完整应对草稿");
  expect(independentUpdates).toBe(0);
  expect((await api.projectRisk.list.query({ projectId }))[0]).toMatchObject({ status: "open", mitigation: null, version: risk.version });
});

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
  await expect(card).not.toContainText(/上次核对|已保存|未保存草稿|\/5000 字/);
  await expect(card.getByRole("img", { name: "草稿未保存" })).toBeVisible();
  await info.attach(`risk-measure-editor-${width}`, {
    body: await card.screenshot({ animations: "disabled" }), contentType: "image/png",
  });
  // Moving inside this editor must not autosave the measure before choosing status.
  const selector = card.getByRole("combobox", { name: `风险状态 ${risk.code}` });
  await selector.focus();
  await selector.selectOption("closed");
  await expect(card.getByRole("status")).toHaveText("已保存");
  await expect(card.getByRole("img", { name: "草稿未保存" })).toHaveCount(0);
  await expect(page.getByRole("heading", { name: /项目风险 未关闭 0 · 已关闭 1/ })).toBeVisible();
  expect((await api.project.getOverview.query({ projectId })).counts.openRisks).toBe(0);
  const closed = (await api.projectRisk.list.query({ projectId }))[0];
  expect(closed).toMatchObject({ description: risk.description, likelihood: "high", ownerUserId: 3, status: "closed", mitigation: "已安排应对负责人和检查" });
  await card.getByRole("button", { name: `风险应对 ${risk.code}`, exact: true }).click();
  const measure = card.getByRole("textbox", { name: `风险应对 ${risk.code}` });
  await expect(measure).toBeFocused();
  await measure.fill("已安排应对负责人和检查，周五复核");
  await page.getByRole("heading", { name: /项目风险 未关闭 0/ }).click();
  await expect(card.getByRole("button", { name: `风险应对 ${risk.code}` })).toHaveText("已安排应对负责人和检查，周五复核");
  await page.reload();
  await expect(card).toContainText("已安排应对负责人和检查");
  await expect(card).toContainText("周五复核");
  const second = await browser.newContext({ baseURL: new URL(page.url()).origin });
  try {
    const member = await second.newPage();
    member.on("pageerror", e => errors.push(e.message));
    member.on("console", message => { if (message.type() === "error") errors.push(message.text()); });
    await loginProjectUser(member, "fixture-member");
    const memberApi = projectApi(member);
    await member.goto(`/#/projects/${projectId}?tab=risks`);
    const memberCard = member.getByRole("article", { name: "风险卡片 合成风险" });
    await expect(memberCard).toContainText("已安排应对负责人和检查，周五复核");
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
  await field.fill("字".repeat(4999));
  await expect(card).toContainText("4999/5000 字");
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

test("outside clicks finish only the active mitigation and reach the next risk control", async ({ page }) => {
  await loginProjectUser(page);
  const api = projectApi(page);
  const { id: projectId } = await api.project.create.mutate({
    customerGroupId: 1, ownerUserId: 2, name: "应对点击切换", businessType: "project",
  });
  const create = async (description: string) => api.projectRisk.create.mutate({
    projectId, description, ownerUserId: 2, mitigation: "原措施",
    expectedProjectVersion: (await api.project.get.query({ projectId })).project.version,
  });
  const first = await create("前一条风险");
  const second = await create("后一条风险");
  await page.goto(`/#/projects/${projectId}?tab=risks`);
  const heading = page.getByRole("heading", { name: /项目风险 未关闭 2/ });
  const row = page.getByRole("article", { name: "风险卡片 前一条风险" });
  const open = row.getByRole("button", { name: "风险应对 " + first.code });
  const field = row.getByRole("textbox", { name: "风险应对 " + first.code });
  const next = page.getByRole("button", { name: "风险应对 " + second.code });
  const nextField = page.getByRole("textbox", { name: "风险应对 " + second.code });
  let updates = 0, statuses = 0, assignments = 0;
  page.on("request", request => {
    const url = request.url();
    if (url.includes("projectRisk.update")) updates++;
    if (url.includes("projectRisk.changeStatus")) statuses++;
    if (url.includes("projectRisk.assignPeople")) assignments++;
  });

  await open.click();
  await expect(field).toBeFocused();
  await heading.click();
  await expect(open).toHaveText("原措施");
  await open.click();
  await field.fill("取消本次修改");
  await row.getByRole("button", { name: "取消", exact: true }).click();
  await expect(open).toHaveText("原措施");
  expect(updates).toBe(0);

  await open.click();
  await field.fill("第一行");
  await field.press("Shift+Enter");
  await field.pressSequentially("second");
  await expect(field).toHaveValue("第一行\nsecond");
  await row.getByRole("img", { name: "草稿未保存" }).click();
  await expect(field).toBeVisible();
  expect(updates).toBe(0);
  // The draft marker took focus away without moving it to a focusable control.
  await heading.click();
  await expect(open).toHaveText("第一行 second");
  expect(updates).toBe(1);

  await open.click();
  await next.click();
  await expect(nextField).toBeFocused();
  await expect(open).toBeVisible();
  await nextField.fill("新措施");
  let release!: () => void;
  const hold = new Promise<void>(resolve => { release = resolve; });
  await page.route(/\/api\/trpc\/projectRisk\.update(?:\?|$)/, async route => {
    await hold;
    await route.continue();
  }, { times: 1 });
  try {
    await open.click();
    await expect(field).toBeFocused();
    await expect(nextField).not.toBeEditable();
    await heading.dblclick();
    await expect(open).toBeVisible();
    expect(updates).toBe(2);
  } finally { release(); }
  await expect(next).toHaveText("新措施");

  await open.click();
  await field.fill("切换成员时保存");
  await row.getByRole("button", { name: "编辑风险成员 " + first.code }).click();
  const people = row.getByRole("group", { name: "选择风险成员" });
  await expect(people).toBeVisible();
  await expect(open).toHaveText("切换成员时保存");
  await people.getByRole("combobox").selectOption("");
  await heading.click();
  expect(assignments).toBe(0);
  expect(updates).toBe(3);
  expect(statuses).toBe(0);
  const rows = await api.projectRisk.list.query({ projectId });
  expect(rows.find(r => r.id === first.id)).toMatchObject({
    ownerUserId: 2, status: "open", mitigation: "切换成员时保存", version: first.version + 2,
  });
  expect(rows.find(r => r.id === second.id)).toMatchObject({
    status: "open", mitigation: "新措施", version: second.version + 1,
  });
});

test("risk tab waits for one mitigation save before unmount, even with the mouse held down", async ({ page }) => {
  await loginProjectUser(page);
  const api = projectApi(page);
  const project = await api.project.create.mutate({
    customerGroupId: 1, ownerUserId: 2, name: "切页应对保存", businessType: "project",
  });
  const projectId = project.id;
  const risk = await api.projectRisk.create.mutate({
    projectId, description: "切页保护", mitigation: "原值", ownerUserId: 2,
    expectedProjectVersion: (await api.project.get.query({ projectId })).project.version,
  });
  await page.goto("/#/projects/" + projectId + "?tab=risks");
  const overview = page.getByRole("tab", { name: "项目概览", exact: true });
  const requirements = page.getByRole("tab", { name: "需求", exact: true });
  const risks = page.getByRole("tab", { name: /^风险/ });
  const row = page.getByRole("article", { name: "风险卡片 切页保护" });
  const open = row.getByRole("button", { name: "风险应对 " + risk.code });
  const field = row.getByRole("textbox", { name: "风险应对 " + risk.code });
  const updates: (string | null)[] = [];
  let statuses = 0;
  page.on("request", request => {
    if (request.url().includes("projectRisk.update")) updates.push(request.postData());
    if (request.url().includes("projectRisk.changeStatus")) statuses++;
  });

  await open.click();
  await field.fill("取消草稿");
  await row.getByRole("combobox").focus();
  await row.getByRole("img", { name: "草稿未保存" }).click();
  await row.getByRole("button", { name: "取消", exact: true }).click();
  await expect(open).toHaveText("原值");
  expect(updates).toHaveLength(0);

  const updateRoute = /\/api\/trpc\/projectRisk\.update(?:\?|$)/;
  let release!: () => void;
  const gate = new Promise<void>(resolve => { release = resolve; });
  await page.route(updateRoute, async route => {
    await gate;
    await route.continue();
  }, { times: 1 });
  await open.click();
  await field.fill("按住页签保存");
  await overview.hover();
  await page.mouse.down();
  try {
    await expect.poll(() => updates.length).toBe(1);
    await expect(risks).toHaveAttribute("aria-selected", "true");
    await expect(field).toHaveValue("按住页签保存");
    release();
    // The destination becomes active before mouseup/click, only after the mutation resolves.
    await expect(overview).toHaveAttribute("aria-selected", "true");
  } finally { release(); await page.mouse.up(); }
  await risks.click();
  await expect(open).toHaveText("按住页签保存");
  await page.reload();
  await expect(open).toHaveText("按住页签保存");
  const saved = (await api.projectRisk.list.query({ projectId }))[0];
  expect(saved).toMatchObject({ status: "open", mitigation: "按住页签保存", version: risk.version + 1 });
  expect(updates).toHaveLength(1);

  // The failed transport leaves the request available for explicit receipt verification.
  await page.route(updateRoute, route => route.abort("failed"), { times: 1 });
  await open.click();
  await field.fill("切换失败仍可恢复");
  await requirements.hover();
  await page.mouse.down();
  try {
    await expect(row.getByRole("alert")).toContainText("结果待确认");
    await expect(risks).toHaveAttribute("aria-selected", "true");
  } finally { await page.mouse.up(); }
  await overview.click();
  await expect(field).toHaveValue("切换失败仍可恢复");
  expect(updates).toHaveLength(2);
  await row.getByRole("button", { name: "核对原提交" }).click();
  await expect(open).toHaveText("切换失败仍可恢复");
  expect(updates).toHaveLength(3);
  expect(updates[2]).toBe(updates[1]);

  await open.click();
  await field.fill("冲突草稿");
  const current = (await api.projectRisk.list.query({ projectId }))[0];
  await api.projectRisk.update.mutate({ riskId: risk.id, expectedVersion: current.version,
    mitigation: "他人先保存", operationId: randomUUID() });
  await overview.hover();
  await page.mouse.down();
  try {
    await expect(row.getByRole("button", { name: "重新核对" })).toBeVisible();
  } finally { await page.mouse.up(); }
  await expect(field).toHaveValue("冲突草稿");
  await row.getByRole("button", { name: "重新核对" }).click();
  await expect(row).toContainText("他人先保存");
  await requirements.click();
  await expect(risks).toHaveAttribute("aria-selected", "true");
  await expect(field).toHaveValue("冲突草稿");
  await row.getByRole("button", { name: "取消", exact: true }).click();
  await requirements.click();
  await expect(requirements).toHaveAttribute("aria-selected", "true");
  expect(updates).toHaveLength(4);
  expect(statuses).toBe(0);
  expect((await api.projectRisk.list.query({ projectId }))[0]).toMatchObject({
    status: "open", mitigation: "他人先保存",
  });
});

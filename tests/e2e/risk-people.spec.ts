import { expect, test } from "@playwright/test";
import { loginProjectUser, projectApi } from "../support/projectBrowser";

for (const width of [1440, 1024, 390, 375]) {
  test(`risk personnel persist across accounts at ${width}px`, async ({ page, browser }, info) => {
    await page.setViewportSize({ width, height: width < 700 ? 844 : 900 });
    await loginProjectUser(page);
    const api = projectApi(page);
    const project = await api.project.create.mutate({ name: `风险人员 ${width}`, customerGroupId: 1,
      ownerUserId: 2, businessType: "project" });
    const projectId = project.id;
    const version = async () => (await api.project.get.query({ projectId })).project.version;
    await api.project.addMember.mutate({ projectId, userId: 3, role: "developer", expectedProjectVersion: await version() });
    const risk = await api.projectRisk.create.mutate({ projectId, expectedProjectVersion: await version(),
      description: `风险人员 ${width}`, ownerUserId: 2, mitigation: "保留应对", likelihood: "high" });
    const member = (await api.project.get.query({ projectId })).members.find(person => person.userId === 3)!;
    const name = member.displayName || member.username;
    await page.evaluate(({ projectId, riskId }) => {
      localStorage.setItem(`fde:project-ui:v1:2:${projectId}:riskExtras`, JSON.stringify({ [riskId]: { collaborators: [3] } }));
    }, { projectId, riskId: risk.id });
    const errors: string[] = [];
    page.on("pageerror", error => errors.push(error.message));
    page.on("console", message => { if (message.type() === "error") errors.push(message.text()); });
    const url = `/#/projects/${projectId}?tab=risks`;
    await page.goto(url);
    const row = page.getByRole("article", { name: "风险卡片 " + risk.description });
    const trigger = row.getByRole("button", { name: "编辑风险成员 " + risk.code });
    const panel = row.getByRole("group", { name: "选择风险成员" });
    const blank = page.locator(".fr-panel");
    await trigger.click();
    await expect(panel).toBeVisible();
    await blank.click({ position: { x: 10, y: 10 } });
    await expect(trigger).toHaveAttribute("aria-expanded", "false");
    await expect(trigger).not.toContainText("有待保存选择");
    await expect(trigger.locator('[aria-label="草稿未保存"]')).toHaveCount(0);
    await trigger.click();
    const checkbox = row.getByRole("checkbox", { name: "风险协作人 " + name, exact: true });
    await expect(checkbox).not.toBeChecked();
    await expect(row).toContainText("尚未同步");
    await info.attach(`risk-people-before-${width}`, { body: await page.screenshot({ animations: "disabled", type: "jpeg", quality: 50 }), contentType: "image/jpeg" });
    await checkbox.check();
    await expect(panel).toBeVisible();
    await expect(trigger).not.toContainText("有待保存选择");
    await blank.click({ position: { x: 10, y: 10 } });
    await expect(panel).toHaveCount(0);
    await expect(trigger.locator('[aria-label="草稿未保存"]')).toBeVisible();
    await trigger.click();
    await expect(checkbox).toBeChecked();
    await row.getByRole("button", { name: "保存人员", exact: true }).click();
    await expect(row.getByRole("group", { name: "选择风险成员" })).toHaveCount(0);
    await expect(trigger.locator('[aria-label="草稿未保存"]')).toHaveCount(0);
    await expect(row).toContainText(name);
    await page.reload();
    await expect(row).toContainText(name);
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
    expect(errors).toEqual([]);
    await info.attach(`risk-people-after-${width}`, { body: await page.screenshot({ animations: "disabled", type: "jpeg", quality: 50 }), contentType: "image/jpeg" });
    const context = await browser.newContext({ baseURL: new URL(page.url()).origin, viewport: { width, height: 844 } });
    try {
      const second = await context.newPage();
      await loginProjectUser(second, "fixture-member");
      await second.goto(url);
      const secondRow = second.getByRole("article", { name: "风险卡片 " + risk.description });
      await expect(secondRow).toContainText(name);
      await expect(secondRow.getByRole("button", { name: "编辑风险成员 " + risk.code })).toBeDisabled();
    } finally { await context.close(); }
    const saved = (await api.projectRisk.list.query({ projectId }))[0];
    expect(saved).toMatchObject({ mitigation: "保留应对", likelihood: "high", description: risk.description });
  });
}

test("risk personnel switch cards without writing and isolate drafts by project and account", async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await loginProjectUser(page);
  const api = projectApi(page);
  const createProject = (name: string) => api.project.create.mutate({
    name, customerGroupId: 1, ownerUserId: 2, businessType: "project",
  });
  const { id: projectId } = await createProject("人员草稿切换");
  const version = async () => (await api.project.get.query({ projectId })).project.version;
  await api.project.addMember.mutate({ projectId, userId: 3, role: "developer", expectedProjectVersion: await version() });
  const createRisk = async (description: string) => api.projectRisk.create.mutate({
    projectId, expectedProjectVersion: await version(), description, ownerUserId: 2,
  });
  const first = await createRisk("第一张卡片");
  const second = await createRisk("第二张卡片");
  const other = await createProject("独立草稿项目");
  await api.projectRisk.create.mutate({ projectId: other.id, description: "其他项目卡片", ownerUserId: 2,
    expectedProjectVersion: (await api.project.get.query({ projectId: other.id })).project.version });
  const before = await api.projectRisk.people.query({ projectId });
  let writes = 0;
  page.on("request", request => {
    if (request.url().includes("projectRisk.assignPeople")) writes++;
  });
  const url = `/#/projects/${projectId}?tab=risks`;
  await page.goto(url);
  const card = (code: string) => {
    const trigger = page.getByRole("button", { name: "编辑风险成员 " + code, exact: true });
    const row = page.getByRole("article").filter({ has: trigger });
    return {
      trigger, row,
      panel: row.getByRole("group", { name: "选择风险成员" }),
      owner: row.getByRole("combobox", { name: "风险主负责人 " + code }),
      collaborator: row.getByRole("checkbox", { name: /^风险协作人/ }).first(),
    };
  };
  const a = card(first.code);
  const b = card(second.code);
  await b.trigger.click();
  await b.owner.selectOption("3");
  await expect(b.panel).toBeVisible();
  await b.collaborator.check();
  await expect(b.panel).toBeVisible();
  // Switch upwards so the open popover does not cover the target.
  await a.trigger.click();
  await expect(b.panel).toHaveCount(0);
  await expect(a.owner).toHaveValue("2");
  await expect(a.collaborator).not.toBeChecked();
  await a.collaborator.check();
  await a.row.getByRole("button", { name: "风险内容 " + first.code }).click();
  await expect(a.panel).toHaveCount(0);
  const description = a.row.getByRole("textbox", { name: "风险内容 " + first.code });
  await expect(description).toBeFocused();
  await description.press("Enter");
  await expect(description).toHaveCount(0);
  await b.trigger.click();
  await expect(b.owner).toHaveValue("3");
  await expect(b.collaborator).toBeChecked();
  await a.row.click({ position: { x: 10, y: 10 } });
  await expect(b.panel).toHaveCount(0);
  await b.trigger.click();
  await b.panel.getByRole("button", { name: "取消选择" }).click();
  await expect(b.trigger.locator('[aria-label="草稿未保存"]')).toHaveCount(0);
  await b.trigger.click();
  await expect(b.owner).toHaveValue("2");
  await expect(b.collaborator).not.toBeChecked();
  await a.trigger.focus();
  await expect(b.panel).toHaveCount(0);
  await a.trigger.press("Enter");
  await expect(a.collaborator).toBeChecked();
  await expect(a.owner).toHaveValue("2");
  expect(await api.projectRisk.people.query({ projectId })).toEqual(before);
  expect(writes).toBe(0);

  await page.goto(`/#/projects/${other.id}?tab=risks`);
  const otherRow = page.getByRole("article", { name: "风险卡片 其他项目卡片" });
  await expect(otherRow.getByRole("button", { name: /^编辑风险成员/ })).toBeEnabled();
  await expect(otherRow.locator('[aria-label="草稿未保存"]')).toHaveCount(0);
  await expect(otherRow.getByRole("group", { name: "选择风险成员" })).toHaveCount(0);
  await page.goto(url);
  await a.trigger.click();
  await expect(a.collaborator).not.toBeChecked();
  await a.collaborator.check();
  const logout = page.waitForResponse(response => response.url().includes("auth.logout"));
  await page.getByRole("button", { name: "退出登录", exact: true }).click();
  await (await logout).finished();
  await expect(page).toHaveURL(/#\/login$/);
  await loginProjectUser(page, "fixture-member");
  await page.goto(url);
  await expect(a.trigger).toContainText("主负责人");
  await expect(a.trigger).toBeDisabled();
  await expect(a.trigger.locator('[aria-label="草稿未保存"]')).toHaveCount(0);
  await expect(a.panel).toHaveCount(0);
  expect(await api.projectRisk.people.query({ projectId })).toEqual(before);
  expect(writes).toBe(0);
});

test("risk personnel retain drafts after conflicts and failed writes and recover lost responses", async ({ page }) => {
  await loginProjectUser(page);
  const api = projectApi(page);
  const { id: projectId } = await api.project.create.mutate({ name: "风险人员恢复", customerGroupId: 1, ownerUserId: 2, businessType: "project" });
  const version = async () => (await api.project.get.query({ projectId })).project.version;
  await api.project.addMember.mutate({ projectId, userId: 3, role: "developer", expectedProjectVersion: await version() });
  const risk = await api.projectRisk.create.mutate({ projectId, expectedProjectVersion: await version(), description: "风险人员恢复", ownerUserId: 2 });
  await page.goto(`/#/projects/${projectId}?tab=risks`);
  const row = page.getByRole("article");
  const editor = row.getByRole("button", { name: "编辑风险成员 " + risk.code });
  await editor.click();
  const checkbox = row.getByRole("checkbox").first();
  await checkbox.check();
  await api.projectRisk.update.mutate({ riskId: risk.id, expectedVersion: 0, description: "他人修改的描述" });
  await row.getByRole("button", { name: "保存人员", exact: true }).click();
  await expect(row).toContainText("选择已保留");
  await page.locator(".fr-panel").click({ position: { x: 10, y: 10 } });
  await expect(editor).toHaveAttribute("aria-expanded", "false");
  await editor.click();
  await expect(row).toContainText("选择已保留");
  await expect(checkbox).toBeChecked();
  await row.getByRole("button", { name: "已核对，保留选择重试" }).click();
  // Request never reaches the server: preserve the pending selection and read back old roster.
  await page.route("**/api/trpc/projectRisk.assignPeople*", route => route.abort("failed"));
  await page.route(/\/api\/trpc\/[^?]*projectRisk\.people/, route => route.abort("failed"));
  await row.getByRole("button", { name: "保存人员", exact: true }).click();
  await expect(row.getByRole("button", { name: "重新核对", exact: true })).toBeVisible();
  await page.getByRole("heading", { name: /^项目风险/ }).click();
  await expect(editor).toHaveAttribute("aria-expanded", "false");
  await editor.click();
  await expect(checkbox).toBeChecked();
  await page.unroute(/\/api\/trpc\/[^?]*projectRisk\.people/);
  await row.getByRole("button", { name: "重新核对", exact: true }).click();
  await expect(row.getByRole("button", { name: "已核对，保留选择重试" })).toBeVisible();
  await expect(checkbox).toBeChecked();
  await page.unroute("**/api/trpc/projectRisk.assignPeople*");
  await row.getByRole("button", { name: "已核对，保留选择重试" }).click();
  // The real server commits, then only the response is lost. Readback must close the draft.
  await page.route("**/api/trpc/projectRisk.assignPeople*", async route => { await route.fetch(); await route.abort("failed"); });
  await row.getByRole("button", { name: "保存人员", exact: true }).click();
  await expect(row.getByRole("group", { name: "选择风险成员" })).toHaveCount(0);
  const people = (await api.projectRisk.people.query({ projectId })).risks[0];
  expect(people.collaborators.map(p => p.userId)).toEqual([3]);
  expect(people.version).toBe(2);
  expect((await api.projectRisk.list.query({ projectId }))[0].description).toBe("他人修改的描述");
  await page.unroute("**/api/trpc/projectRisk.assignPeople*");
  await editor.click();
  await checkbox.uncheck();
  // Matching current state must not disguise an explicit permission rejection as success.
  await api.projectRisk.assignPeople.mutate({ riskId: risk.id, expectedVersion: 2, ownerUserId: 2, collaboratorIds: [] });
  await page.route("**/api/trpc/projectRisk.assignPeople*", route => route.fulfill({ status: 403,
    contentType: "application/json", body: JSON.stringify([{ error: { json: { message: "无权限", code: -32003,
      data: { code: "FORBIDDEN", httpStatus: 403, path: "projectRisk.assignPeople" } } } }]) }));
  await row.getByRole("button", { name: "保存人员", exact: true }).click();
  await expect(row.getByRole("alert")).toContainText("无权限");
  await expect(checkbox).not.toBeChecked();
  await expect(row.getByRole("group", { name: "选择风险成员" })).toBeVisible();
});

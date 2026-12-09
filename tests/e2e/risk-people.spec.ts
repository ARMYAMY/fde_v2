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
    await row.getByRole("button", { name: "编辑风险成员 " + risk.code }).click();
    const checkbox = row.getByRole("checkbox", { name: "风险协作人 " + name, exact: true });
    await expect(checkbox).not.toBeChecked();
    await expect(row).toContainText("尚未同步");
    await info.attach(`risk-people-before-${width}`, { body: await page.screenshot({ animations: "disabled", type: "jpeg", quality: 50 }), contentType: "image/jpeg" });
    await checkbox.check();
    await row.getByRole("button", { name: "保存人员", exact: true }).click();
    await expect(row.getByRole("group", { name: "选择风险成员" })).toHaveCount(0);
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
  await expect(checkbox).toBeChecked();
  await row.getByRole("button", { name: "已核对，保留选择重试" }).click();
  // Request never reaches the server: preserve the pending selection and read back old roster.
  await page.route("**/api/trpc/projectRisk.assignPeople*", route => route.abort("failed"));
  await page.route(/\/api\/trpc\/[^?]*projectRisk\.people/, route => route.abort("failed"));
  await row.getByRole("button", { name: "保存人员", exact: true }).click();
  await expect(row.getByRole("button", { name: "重新核对", exact: true })).toBeVisible();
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

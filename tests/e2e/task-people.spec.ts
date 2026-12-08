import { expect, test } from "@playwright/test";
import { loginProjectUser, projectApi } from "../support/projectBrowser";

for (const viewport of [{ width: 1440, height: 900 }, { width: 390, height: 844 }]) {
  test(`task people save together across browsers at ${viewport.width}px`, async ({ page, browser }, info) => {
    await page.setViewportSize(viewport);
    await loginProjectUser(page);
    const api = projectApi(page);
    const project = await api.project.create.mutate({ name: "人员分工验收 " + viewport.width,
      customerGroupId: 1, ownerUserId: 2, businessType: "project" });
    const projectId = project.id;
    const version = async () => (await api.project.get.query({ projectId })).project.version;
    await api.project.addMember.mutate({ projectId, userId: 3, role: "developer", expectedProjectVersion: await version() });
    const req = await api.requirement.create.mutate({ projectId, title: "分工需求", expectedProjectVersion: await version() });
    await api.requirement.confirm.mutate({ requirementId: req.id, expectedVersion: req.version,
      expectedProjectVersion: await version(), confirmationNote: "合成人员验收" });
    await api.projectPlan.createTasks.mutate({ projectId, expectedProjectVersion: await version(),
      tasks: [{ title: "分工任务", requirementIds: [req.id], ownerUserId: 2 }] });
    const task = (await api.projectPlan.list.query({ projectId })).unassignedTasks[0];
    const members = (await api.project.get.query({ projectId })).members;
    const member = members.find(person => person.userId === 3)!;
    const memberName = member.displayName || member.username;
    // Historical browser-only collaborators must never override shared task data.
    await page.evaluate(({ projectId, taskId }) => {
      localStorage.setItem(`fde:project-ui:v1:2:${projectId}:planning`, JSON.stringify({
        collaborators: { [taskId]: [3] },
        stages: {}, hiddenRequirements: [], hiddenTasks: [], order: "desc",
      }));
    }, { projectId, taskId: task.id });
    const errors: string[] = [];
    page.on("pageerror", error => errors.push(error.message));
    page.on("console", message => { if (message.type() === "error") errors.push(message.text()); });
    const url = `/#/projects/${projectId}?tab=requirements`;
    await page.goto(url);
    const requirement = page.locator("article[id^='fusion-req-']").filter({ hasText: "分工需求" });
    // The existing requirement header expands its task list.
    await requirement.getByRole("button", { name: /展开需求/ }).click();
    const row = page.locator(`[data-task-id="${task.id}"]`);
    await row.getByRole("button", { name: "编辑成员：分工任务" }).click();
    await expect(row.getByRole("checkbox", { name: memberName, exact: true })).not.toBeChecked();
    await row.getByRole("checkbox", { name: memberName, exact: true }).check();
    await row.getByRole("button", { name: "编辑成员：分工任务" }).click();
    await expect(row.getByRole("group", { name: "选择任务成员" })).toHaveCount(0);
    await expect(row).toContainText(memberName);
    await expect(page.getByText("已保存", { exact: true }).last()).toBeVisible();
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
    expect(errors).toEqual([]);
    await info.attach("task-people-" + viewport.width, {
      body: await page.screenshot({ type: "jpeg", quality: 55, animations: "disabled" }), contentType: "image/jpeg",
    });
    await page.reload();
    const context = await browser.newContext({ baseURL: new URL(page.url()).origin, viewport });
    try {
      const second = await context.newPage();
      await loginProjectUser(second, "fixture-member");
      await second.goto(url);
      const persisted = (await projectApi(second).projectPlan.list.query({ projectId })).unassignedTasks[0];
      expect(persisted.collaborators.map(person => person.userId)).toEqual([3]);
      await second.locator("article[id^='fusion-req-']").filter({ hasText: "分工需求" })
        .getByRole("button", { name: /展开需求/ }).click();
      await expect(second.locator(`[data-task-id="${task.id}"]`)).toContainText(memberName);
      await second.goto(`/#/projects/${projectId}?tab=overview`);
      await expect(second.getByText("正在协作：分工任务").first()).toBeVisible();
    } finally { await context.close(); }
    await api.project.removeMember.mutate({ projectId, memberId: member.id, expectedProjectVersion: await version() });
    await page.goto(url);
    await page.reload();
    await requirement.getByRole("button", { name: /展开需求/ }).click();
    await row.getByRole("button", { name: "编辑成员：分工任务" }).click();
    await row.getByRole("checkbox", { name: memberName + "（已离开项目，可移除）", exact: true }).uncheck();
    await row.getByRole("button", { name: "编辑成员：分工任务" }).click();
    await expect(row.getByRole("group", { name: "选择任务成员" })).toHaveCount(0);
    expect((await api.projectPlan.list.query({ projectId })).unassignedTasks[0].collaborators).toEqual([]);
  });
}

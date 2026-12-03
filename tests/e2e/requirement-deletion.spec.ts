import { expect, test } from "@playwright/test";
import { loginProjectUser, projectApi } from "../support/projectBrowser";

for (const viewport of [
  { width: 1440, height: 900 },
  { width: 390, height: 844 },
]) {
  test(`two members see a reconfirmed deletion across requirements and planning at ${viewport.width}px`, async ({
    page,
    browser,
  }, testInfo) => {
    test.setTimeout(90_000);
    await page.setViewportSize(viewport);
    await loginProjectUser(page);
    const owner = projectApi(page);
    const project = await owner.project.create.mutate({
      customerGroupId: 1,
      ownerUserId: 2,
      name: "撤回需求验收 " + viewport.width,
      businessType: "project",
    });
    const projectId = project.id;
    const version = async () =>
      (await owner.project.get.query({ projectId })).project.version;
    await owner.project.addMember.mutate({
      projectId,
      userId: 3,
      role: "developer",
      expectedProjectVersion: await version(),
    });
    const createRequirement = async (title: string) => {
      const req = await owner.requirement.create.mutate({
        projectId,
        title,
        priority: "medium",
        expectedProjectVersion: await version(),
      });
      await owner.requirement.confirm.mutate({
        requirementId: req.id,
        expectedVersion: req.version,
        expectedProjectVersion: await version(),
        confirmationNote: "合成验收需求",
      });
      return req;
    };
    const req = await createRequirement("整理上线交接材料"),
      keep = await createRequirement("保留的需求");
    const today = new Date().toISOString().slice(0, 10);
    const task = (title: string, id: number) => ({
      title,
      priority: "medium" as const,
      requirementIds: [id],
      plannedStartDate: today,
      plannedEndDate: today,
    });
    await owner.projectPlan.createTasks.mutate({
      projectId,
      expectedProjectVersion: await version(),
      tasks: [
        task("A1-待撤任务", req.id),
        task("A2", req.id),
        task("A3", req.id),
        task("B-保留任务", keep.id),
      ],
    });
    const second = await browser.newContext({
      baseURL: new URL(page.url()).origin,
      viewport,
    });
    try {
      const member = await second.newPage();
      await loginProjectUser(member, "fixture-member");
      const errors: string[] = [];
      for (const p of [page, member]) {
        p.on("pageerror", e => errors.push(e.message));
        p.on("console", msg => {
          if (msg.type() === "error") errors.push(msg.text());
        });
      }
      const detail = `/#/projects/${projectId}`;
      await member.goto(detail + "?tab=requirements");
      const gantt = member.locator(".p17-gantt-labels");
      await expect(
        gantt.getByRole("button", { name: req.title, exact: true })
      ).toBeVisible();
      await expect(
        member.getByRole("button", { name: "删除需求 " + req.title })
      ).toHaveCount(0);
      await member.goto(detail + "?tab=plan");
      const timelineTask = member
        .getByRole("button", { name: /：A1-待撤任务$/ })
        .first();
      await expect(timelineTask).toBeVisible();
      await member.getByRole("button", { name: "切换到项目日历" }).click();
      await expect(timelineTask).toBeVisible();
      await page.goto(detail + "?tab=requirements");
      const remove = page.getByRole("button", {
        name: "删除需求 " + req.title,
      });
      const dialog = page.getByRole("dialog", { name: "删除需求" });
      await remove.click();
      await expect(dialog).toContainText("3 项任务");
      await dialog.getByRole("button", { name: "取消" }).click();
      await expect(remove).toBeVisible();
      await remove.click();
      await expect(dialog).toContainText("3 项任务");
      await projectApi(member).projectPlan.createTasks.mutate({
        projectId,
        expectedProjectVersion: await version(),
        tasks: [task("A4", req.id)],
      });
      await dialog.getByRole("button", { name: "确认删除" }).click();
      await expect(dialog).toContainText("4 项任务");
      await expect(dialog.getByRole("alert")).toContainText("重新确认");
      expect(
        await page.evaluate(
          () => document.documentElement.scrollWidth <= window.innerWidth
        )
      ).toBe(true);
      await testInfo.attach("重新确认删除范围-" + viewport.width, {
        body: await dialog.screenshot({ animations: "disabled", type: "jpeg", quality: 70 }),
        contentType: "image/jpeg",
      });
      await dialog.getByRole("button", { name: "确认删除" }).click();
      await expect(remove).toHaveCount(0);
      await member.reload();
      await expect(
        member.getByRole("heading", { name: "项目时间线" })
      ).toBeVisible();
      await expect(
        member.getByRole("button", { name: /：B-保留任务$/ }).first()
      ).toBeVisible();
      await expect(timelineTask).toHaveCount(0);
      await member.getByRole("button", { name: "切换到项目日历" }).click();
      await expect(
        member.getByRole("button", { name: /：B-保留任务$/ }).first()
      ).toBeVisible();
      await expect(timelineTask).toHaveCount(0);
      await member.goto(detail + "?tab=requirements");
      await expect(
        gantt.getByRole("button", { name: keep.title, exact: true })
      ).toBeVisible();
      await expect(
        gantt.getByRole("button", { name: req.title, exact: true })
      ).toHaveCount(0);
      await expect(member.locator("#fusion-req-" + req.id)).toHaveCount(0);
      expect(errors).toEqual([]);
    } finally {
      await second.close();
    }
  });
}

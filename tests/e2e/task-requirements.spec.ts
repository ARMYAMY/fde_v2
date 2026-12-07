import { expect, test } from "@playwright/test";
import { loginProjectUser, projectApi } from "../support/projectBrowser";

for (const viewport of [
  { width: 1440, height: 900 },
  { width: 390, height: 844 },
]) {
  test(`create and move task ownership across accounts at ${viewport.width}px`, async ({
    page,
    browser,
  }, info) => {
    test.setTimeout(90_000);
    await page.setViewportSize(viewport);
    await loginProjectUser(page);
    const api = projectApi(page);
    const { id: projectId } = await api.project.create.mutate({
      customerGroupId: 1,
      ownerUserId: 2,
      name: `任务归属验收 ${viewport.width}`,
      businessType: "project",
    });
    const version = async () =>
      (await api.project.get.query({ projectId })).project.version;
    await api.project.addMember.mutate({
      projectId,
      userId: 3,
      role: "developer",
      expectedProjectVersion: await version(),
    });
    async function requirement(title: string) {
      const req = await api.requirement.create.mutate({
        projectId,
        title,
        priority: "medium",
        expectedProjectVersion: await version(),
      });
      await api.requirement.confirm.mutate({
        requirementId: req.id,
        expectedVersion: req.version,
        expectedProjectVersion: await version(),
        confirmationNote: "合成验收",
      });
      return req;
    }
    const a = await requirement("归属 A"),
      b = await requirement("归属 B");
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
        p.on("console", message => {
          if (message.type() === "error") errors.push(message.text());
        });
      }
      const url = `/#/projects/${projectId}?tab=requirements`;
      await page.goto(url);
      await page
        .getByRole("button", { name: "展开需求 " + a.title, exact: true })
        .click();
      const cardA = page.locator("#fusion-req-" + a.id),
        cardB = page.locator("#fusion-req-" + b.id);
      await cardA
        .getByRole("button", { name: "新增任务", exact: true })
        .click();
      await expect(cardA).toContainText("1项任务");
      await member.goto(url);
      await member
        .getByRole("button", { name: "展开需求 " + a.title, exact: true })
        .click();
      await expect(member.locator("#fusion-req-" + a.id)).toContainText(
        "新任务"
      );
      const initialPlan = await api.projectPlan.list.query({ projectId });
      const task = [
        ...initialPlan.unassignedTasks,
        ...initialPlan.phases.flatMap(phase => phase.tasks),
      ][0];
      const today = new Date().toISOString().slice(0, 10);
      await api.projectPlan.updateItem.mutate({
        itemId: task.id,
        expectedVersion: task.version,
        expectedProjectVersion: await version(),
        notes: "应保留的备注",
        plannedStartDate: today,
        plannedEndDate: today,
      });
      await page.reload();
      await page
        .getByRole("button", { name: "展开需求 " + a.title, exact: true })
        .click();
      await cardA
        .getByRole("button", { name: "调整所属需求：新任务", exact: true })
        .click();
      const selector = cardA.getByRole("combobox", {
        name: "所属需求：新任务",
        exact: true,
      });
      await expect(selector).toBeEnabled();
      await selector.selectOption(String(b.id));
      await info.attach("归属单选-" + viewport.width, {
        body: await cardA.screenshot({ type: "jpeg", quality: 70 }),
        contentType: "image/jpeg",
      });
      await cardA
        .getByRole("button", { name: "保存归属", exact: true })
        .click();
      await expect(cardA).toContainText("0项任务");
      await page
        .getByRole("button", { name: "展开需求 " + b.title, exact: true })
        .click();
      await expect(cardB).toContainText("1项任务");
      await expect(cardB).toContainText("应保留的备注");
      await member.reload();
      await member
        .getByRole("button", { name: "展开需求 " + b.title, exact: true })
        .click();
      await expect(member.locator("#fusion-req-" + b.id)).toContainText(
        "新任务"
      );
      const preview = await api.requirement.previewDelete.query({
        projectId,
        requirementId: a.id,
      });
      expect(preview.taskCount).toBe(0);
      await api.requirement.deleteWithTasks.mutate({
        projectId,
        requirementId: a.id,
        confirmation: preview.confirmation,
      });
      await member.goto(`/#/projects/${projectId}?tab=plan`);
      await expect(
        member.getByRole("button", { name: /：新任务$/ }).first()
      ).toBeVisible();
      const finalPlan = await api.projectPlan.list.query({ projectId });
      const remaining = [
        ...finalPlan.unassignedTasks,
        ...finalPlan.phases.flatMap(phase => phase.tasks),
      ];
      expect(remaining).toHaveLength(1);
      expect(remaining[0]).toMatchObject({
        id: task.id,
        notes: "应保留的备注",
        plannedStartDate: today,
        plannedEndDate: today,
        requirements: [{ id: b.id }],
      });
      for (const width of [viewport.width, 1024, 375]) {
        await page.setViewportSize({ width, height: viewport.height });
        expect(
          await page.evaluate(
            () => document.documentElement.scrollWidth <= window.innerWidth
          )
        ).toBe(true);
      }
      expect(errors).toEqual([]);
    } finally {
      await second.close();
    }
  });
}

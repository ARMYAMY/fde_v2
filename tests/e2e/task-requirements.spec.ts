import { expect, test, type Locator, type Page } from "@playwright/test";
import { loginProjectUser, projectApi } from "../support/projectBrowser";

async function expectOrdinaryCards(card: Locator) {
  await expect(card.locator("[data-task-id]")).toHaveCount(1);
  await expect(card.getByRole("button", { name: /^调整所属需求/ })).toHaveCount(0);
  await expect(card.locator("[data-task-requirement]")).toHaveCount(0);
}

// A stale list can still contain two links after an administrator has fixed
// them. Only vary that first list read. The editor must inspect the real
// snapshot and all saves, conflicts, receipts and retries use the real API.
async function openHistoricalEditor(
  page: Page,
  from: { id: number; title: string },
  to: { id: number; title: string }
) {
  const card = page.locator("#fusion-req-" + from.id);
  await expectOrdinaryCards(card);
  await page.route("**/api/trpc/*projectPlan.list*", async route => {
    const response = await route.fetch();
    const results = await response.json();
    const paths = new URL(route.request().url()).pathname.split("/").pop()!.split(",");
    const plan = results[paths.indexOf("projectPlan.list")].result.data.json;
    const task = plan.unassignedTasks[0] ?? plan.phases.find(
      (phase: { tasks: unknown[] }) => phase.tasks.length
    ).tasks[0];
    task.requirements.push({ ...task.requirements[0], id: to.id, title: to.title });
    await route.fulfill({ response, json: results });
  }, { times: 1 });
  await page.reload();
  await page.getByRole("button", { name: "展开需求 " + from.title, exact: true }).click();
  await card.getByRole("button", { name: "调整所属需求：新任务", exact: true }).click();
}

async function withoutRandomUuid(page: Page) {
  await page.addInitScript(() => {
    Object.defineProperty(globalThis.crypto, "randomUUID", {
      configurable: true,
      value: undefined,
    });
  });
}

test("without randomUUID, lost create and move responses reuse requests and stale moves need reconfirmation", async ({
  page,
}) => {
  test.setTimeout(60_000);
  await withoutRandomUuid(page);
  await loginProjectUser(page);
  expect(
    await page.evaluate(() => [
      typeof crypto.randomUUID,
      typeof crypto.getRandomValues,
    ])
  ).toEqual(["undefined", "function"]);
  const api = projectApi(page);
  const { id: projectId } = await api.project.create.mutate({
    customerGroupId: 1,
    ownerUserId: 2,
    name: "归属重试与冲突",
    businessType: "project",
  });
  const version = async () =>
    (await api.project.get.query({ projectId })).project.version;
  async function requirement(title: string) {
    const r = await api.requirement.create.mutate({
      projectId,
      title,
      priority: "medium",
      expectedProjectVersion: await version(),
    });
    await api.requirement.confirm.mutate({
      requirementId: r.id,
      expectedVersion: r.version,
      expectedProjectVersion: await version(),
      confirmationNote: "合成验收",
    });
    return r;
  }
  const a = await requirement("重试 A"),
    b = await requirement("重试 B");
  await page.goto(`/#/projects/${projectId}?tab=requirements`);
  await page
    .getByRole("button", { name: "展开需求 " + a.title, exact: true })
    .click();
  const card = page.locator("#fusion-req-" + a.id);
  const requests: (string | null)[] = [];
  await page.route("**/api/trpc/projectPlan.createTasks*", async route => {
    requests.push(route.request().postData());
    const response = await route.fetch();
    if (requests.length === 1)
      await route.abort("failed"); // committed, response lost
    else await route.fulfill({ response });
  });
  await card.getByRole("button", { name: "新增任务", exact: true }).click();
  await card.getByRole("button", { name: "重试新增任务", exact: true }).click();
  await expect(
    card.getByRole("button", { name: "新增任务", exact: true })
  ).toBeVisible();
  expect(requests).toHaveLength(2);
  expect(requests[0]).toBe(requests[1]);
  await expect(card).toContainText("1项任务");
  await page.unroute("**/api/trpc/projectPlan.createTasks*");
  await openHistoricalEditor(page, a, b);
  const select = card.getByRole("combobox", {
    name: "所属需求：新任务",
    exact: true,
  });
  await expect(select).toBeEnabled();
  await select.selectOption(String(b.id));
  const plan = await api.projectPlan.list.query({ projectId });
  const task = [
    ...plan.unassignedTasks,
    ...plan.phases.flatMap(p => p.tasks),
  ][0];
  await api.projectPlan.updateItem.mutate({
    itemId: task.id,
    expectedVersion: task.version,
    expectedProjectVersion: await version(),
    notes: "他人已保存",
  });
  await card.getByRole("button", { name: "保存归属", exact: true }).click();
  await expect(card.getByRole("alert")).toContainText(/更新|修改/);
  await expect(select).toHaveValue(String(b.id));
  expect(
    (await api.projectPlan.taskRequirementState.query({ taskId: task.id }))
      .requirementId
  ).toBe(a.id);
  await card.getByRole("button", { name: "重新核对", exact: true }).click();
  await expect(select).toBeEnabled();
  await select.selectOption(String(b.id));
  const beforeMove = await version();
  const moves: (string | null)[] = [];
  await page.route("**/api/trpc/projectPlan.linkRequirement*", async route => {
    moves.push(route.request().postData());
    const response = await route.fetch();
    if (moves.length === 1) await route.abort("failed");
    else await route.fulfill({ response });
  });
  await card.getByRole("button", { name: "保存归属", exact: true }).click();
  await card.getByRole("button", { name: "重试原提交", exact: true }).click();
  await expect(card).toContainText("0项任务");
  expect(moves).toHaveLength(2);
  expect(moves[0]).toBe(moves[1]);
  expect(await version()).toBe(beforeMove + 1);
  expect(
    (await api.projectPlan.taskRequirementState.query({ taskId: task.id }))
      .requirementId
  ).toBe(b.id);
  const history = await api.projectPlan.eventHistory.query({ itemId: task.id });
  expect(
    history.filter(row => row.event.eventType === "requirement_changed")
  ).toHaveLength(1);
});

test("without randomUUID, draft confirmation replays once and an ID failure releases the move lock", async ({
  page,
}) => {
  test.setTimeout(60_000);
  await withoutRandomUuid(page);
  await loginProjectUser(page);
  const api = projectApi(page);
  const { id: projectId } = await api.project.create.mutate({
    customerGroupId: 1,
    ownerUserId: 2,
    name: "草稿与提交锁兼容验收",
    businessType: "project",
  });
  const version = async () =>
    (await api.project.get.query({ projectId })).project.version;
  const draft = await api.requirement.create.mutate({
    projectId,
    title: "待确认需求",
    priority: "medium",
    expectedProjectVersion: await version(),
  });
  const target = await api.requirement.create.mutate({
    projectId,
    title: "改挂目标",
    priority: "medium",
    expectedProjectVersion: await version(),
  });
  await api.requirement.confirm.mutate({
    requirementId: target.id,
    expectedVersion: target.version,
    expectedProjectVersion: await version(),
    confirmationNote: "合成验收",
  });
  await page.goto(`/#/projects/${projectId}?tab=requirements`);
  await page
    .getByRole("button", { name: "展开需求 " + draft.title, exact: true })
    .click();
  const card = page.locator("#fusion-req-" + draft.id);
  await card.getByRole("button", { name: "新增任务", exact: true }).click();
  await card.getByPlaceholder("需求确认说明").fill("合成确认说明");
  const requests: (string | null)[] = [];
  await page.route(
    "**/api/trpc/requirement.confirmAndCreateTask*",
    async route => {
      requests.push(route.request().postData());
      const response = await route.fetch();
      if (requests.length === 1) await route.abort("failed");
      else await route.fulfill({ response });
    }
  );
  const beforeConfirm = await version();
  await card
    .getByRole("button", { name: "确认并新增任务", exact: true })
    .click();
  await card.getByRole("button", { name: "重试新增任务", exact: true }).click();
  await expect(
    card.getByRole("button", { name: "新增任务", exact: true })
  ).toBeVisible();
  expect(requests).toHaveLength(2);
  expect(requests[0]).toBe(requests[1]);
  expect(await version()).toBe(beforeConfirm + 1);
  await expect(card).toContainText("1项任务");
  const plan = await api.projectPlan.list.query({ projectId });
  const tasks = [...plan.unassignedTasks, ...plan.phases.flatMap(p => p.tasks)];
  expect(tasks).toHaveLength(1);
  expect(tasks[0].requirements.map(r => r.id)).toEqual([draft.id]);
  await openHistoricalEditor(page, draft, target);
  const select = card.getByRole("combobox", {
    name: "所属需求：新任务",
    exact: true,
  });
  await expect(select).toBeEnabled();
  await select.selectOption(String(target.id));
  // Fail ID construction once, then restore the native random source. The UI
  // must report the error, release its lock and allow the same selection again.
  await page.evaluate(() => {
    const original = crypto.getRandomValues;
    Object.defineProperty(crypto, "getRandomValues", {
      configurable: true,
      value: () => {
        Object.defineProperty(crypto, "getRandomValues", {
          configurable: true,
          value: original,
        });
        throw new Error("synthetic ID construction failure");
      },
    });
  });
  const beforeMove = await version();
  await card.getByRole("button", { name: "保存归属", exact: true }).click();
  await expect(card.getByRole("alert")).toContainText(
    "synthetic ID construction failure"
  );
  await expect(
    card.getByRole("button", { name: "保存归属", exact: true })
  ).toBeEnabled();
  await expect(select).toBeEnabled();
  await expect(select).toHaveValue(String(target.id));
  expect(await version()).toBe(beforeMove);
  await card.getByRole("button", { name: "保存归属", exact: true }).click();
  await expect(card).toContainText("0项任务");
  expect(
    (await api.projectPlan.taskRequirementState.query({ taskId: tasks[0].id }))
      .requirementId
  ).toBe(target.id);
});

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
      await expectOrdinaryCards(cardA);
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
      expect(task.requirements.map(r => r.id)).toEqual([a.id]);
      await expectOrdinaryCards(member.locator("#fusion-req-" + a.id));
      const today = new Date().toISOString().slice(0, 10);
      await api.projectPlan.assignTask.mutate({
        taskId: task.id,
        ownerUserId: 3,
        collaboratorIds: [2],
        expectedVersion: task.version,
        expectedProjectVersion: await version(),
      });
      const assignedPlan = await api.projectPlan.list.query({ projectId });
      const assigned = [
        ...assignedPlan.unassignedTasks,
        ...assignedPlan.phases.flatMap(phase => phase.tasks),
      ].find(item => item.id === task.id)!;
      await api.projectPlan.updateItem.mutate({
        itemId: task.id,
        expectedVersion: assigned.version,
        expectedProjectVersion: await version(),
        notes: "应保留的备注",
        plannedStartDate: today,
        plannedEndDate: today,
      });
      await page.reload();
      await page
        .getByRole("button", { name: "展开需求 " + a.title, exact: true })
        .click();
      await expectOrdinaryCards(cardA);
      await info.attach("需求下的普通任务-" + viewport.width, {
        body: await cardA.screenshot({ type: "jpeg", quality: 70 }),
        contentType: "image/jpeg",
      });
      const state = await api.projectPlan.taskRequirementState.query({ taskId: task.id });
      expect(state.requirementId).toBe(a.id);
      await api.projectPlan.linkRequirement.mutate({
        taskId: task.id,
        previousRequirementId: a.id,
        requirementId: b.id,
        expectedVersion: state.taskVersion,
        expectedProjectVersion: await version(),
      });
      await page.reload();
      await page.getByRole("button", { name: "展开需求 " + a.title, exact: true }).click();
      await expect(cardA).toContainText("0项任务");
      await page
        .getByRole("button", { name: "展开需求 " + b.title, exact: true })
        .click();
      await expect(cardB).toContainText("1项任务");
      await expectOrdinaryCards(cardB);
      await expect(cardB).toContainText("应保留的备注");
      await member.reload();
      await member
        .getByRole("button", { name: "展开需求 " + b.title, exact: true })
        .click();
      await expect(member.locator("#fusion-req-" + b.id)).toContainText(
        "新任务"
      );
      const memberPlan = await projectApi(member).projectPlan.list.query({ projectId });
      const moved = [
        ...memberPlan.unassignedTasks,
        ...memberPlan.phases.flatMap(phase => phase.tasks),
      ].find(item => item.id === task.id)!;
      expect(moved).toMatchObject({
        ownerUserId: 3,
        plannedStartDate: today,
        plannedEndDate: today,
        requirements: [{ id: b.id }],
      });
      expect(moved.collaborators.map(person => person.userId)).toEqual([2]);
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

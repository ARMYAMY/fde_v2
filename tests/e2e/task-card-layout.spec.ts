import { expect, test, type Locator, type Page } from "@playwright/test";
import { loginProjectUser, projectApi } from "../support/projectBrowser";

async function setup(page: Page, name: string) {
  await page.emulateMedia({ reducedMotion: "reduce" });
  await loginProjectUser(page);
  const api = projectApi(page);
  const { id: projectId } = await api.project.create.mutate({
    name,
    customerGroupId: 1,
    ownerUserId: 2,
    businessType: "project",
  });
  const version = async () =>
    (await api.project.get.query({ projectId })).project.version;
  for (const userId of [3, 4]) {
    await api.project.addMember.mutate({
      projectId, userId, role: "developer", expectedProjectVersion: await version(),
    });
  }
  const req = await api.requirement.create.mutate({
    projectId, title: "排版检查", priority: "medium", expectedProjectVersion: await version(),
  });
  await api.requirement.confirm.mutate({
    requirementId: req.id, confirmationNote: "合成验收",
    expectedVersion: req.version, expectedProjectVersion: await version(),
  });
  return { api, projectId, version, req };
}

async function taskMetrics(row: Locator) {
  return row.evaluate(element => {
    const fields = [
      ".p15-inline-title, .p15-inline-title-input",
      ".p15-members-value > span",
      ".p2-status, .p15-status-select",
      ".p15-dates-value > span",
      ".p24-text-value, .p24-text-input",
    ].map(selector => element.querySelector<HTMLElement>(selector)!);
    const fonts = fields.map(field => {
      const style = getComputedStyle(field);
      return [style.fontFamily, style.fontSize, style.lineHeight, style.fontWeight];
    });
    const [title, members] = fields.map(field => field.getBoundingClientRect());
    return {
      fonts,
      gap: (members.left - title.right) / parseFloat(fonts[0][1]),
      stacked: members.top >= title.bottom,
      titleLines: title.height / parseFloat(fonts[0][2]),
      left: fields.map(field => Math.round(field.getBoundingClientRect().left)),
      roleSize: parseFloat(getComputedStyle(element.querySelector("small")!).fontSize),
      fits: fields.every(field => field.scrollWidth <= field.clientWidth + 1),
    };
  });
}

test("ordinary task rows fit their content and historical repairs remain reachable", async ({
  page,
}, info) => {
  const errors: string[] = [];
  page.on("pageerror", error => errors.push(error.message));
  page.on("console", message => { if (message.type() === "error") errors.push(message.text()); });
  const { api, projectId, version, req } = await setup(page, "任务卡片排版验收");
  const title = "长名称换行与多人协作".repeat(6);
  const notes = "第一行备注\n第二行备注\n" + "long-note".repeat(8);
  const [short, long] = await api.projectPlan.createTasks.mutate({
    projectId,
    expectedProjectVersion: await version(),
    tasks: [
      { title: "短任务", requirementIds: [req.id], ownerUserId: 2 },
      { title, requirementIds: [req.id], ownerUserId: 2, notes,
        plannedStartDate: "2028-01-01", plannedEndDate: "2028-01-02" },
    ],
  });
  await api.projectPlan.assignTask.mutate({
    taskId: long.id, ownerUserId: 2, collaboratorIds: [3, 4],
    expectedVersion: long.version, expectedProjectVersion: await version(),
  });
  const url = `/#/projects/${projectId}?tab=requirements&requirement=${req.id}`;
  await page.goto(url);
  const card = page.locator("#fusion-req-" + req.id);
  const rows = card.locator("[data-task-id]");
  await expect(rows).toHaveCount(2);
  await expect(rows.last()).toContainText(title);
  await expect(rows.last()).toContainText(notes);
  await expect(rows.last()).toContainText("fixture-member");
  await expect(rows.last()).toContainText("fixture-viewer");
  for (const width of [1440, 1024, 820, 390, 375]) {
    await page.setViewportSize({ width, height: width > 760 ? 900 : 844 });
    await expect(card.locator("[data-task-requirement]")).toHaveCount(0);
    const row = rows.last();
    const metrics = await taskMetrics(row);
    for (const font of metrics.fonts) expect(font).toEqual(metrics.fonts[0]);
    expect(metrics.roleSize).toBeLessThan(parseFloat(metrics.fonts[0][1]));
    expect(metrics.titleLines).toBeGreaterThan(2);
    expect(metrics.fits).toBe(true);
    const layout = await rows.evaluateAll(elements => elements.map(row => {
      const bounds = row.getBoundingClientRect();
      const cells = [...row.querySelectorAll<HTMLElement>(":scope > [data-label]")];
      return {
        height: bounds.height,
        columns: cells.map(cell => Math.round(cell.getBoundingClientRect().left)),
        fits: cells.every(cell => cell.scrollWidth <= cell.clientWidth + 1 &&
          cell.scrollHeight <= cell.clientHeight + 1),
        bottomGap: bounds.bottom - Math.max(...cells.map(cell => cell.getBoundingClientRect().bottom)),
      };
    }));
    expect(layout[0].columns).toHaveLength(5);
    expect(layout[0].columns).toEqual(layout[1].columns);
    expect(layout[1].height).toBeGreaterThan(layout[0].height);
    for (const row of layout) {
      expect(row.fits).toBe(true);
      expect(row.bottomGap).toBeGreaterThanOrEqual(0);
      expect(row.bottomGap).toBeLessThan(20);
    }
    const hasHeader = await card.locator(".p15-task-head").isVisible();
    if (width >= 1024) expect(hasHeader).toBe(true);
    if (width <= 760) expect(hasHeader).toBe(false);
    if (hasHeader) {
      expect(metrics.gap).toBeCloseTo(3, 1);
      expect(new Set(layout[0].columns).size).toBe(5);
      const headings = await card.locator(".p15-task-head > span").evaluateAll(
        labels => labels.map(label => label.getBoundingClientRect().left)
      );
      expect(headings).toHaveLength(5);
      headings.forEach((left, i) =>
        expect(Math.abs(left - layout[0].columns[i])).toBeLessThan(3)
      );
    } else {
      expect(metrics.stacked).toBe(true);
    }
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
    await info.attach("任务卡片-" + width, {
      body: await card.screenshot({ type: "jpeg", quality: 70, animations: "disabled" }),
      contentType: "image/jpeg",
    });
    await row.locator(".p15-inline-title").click();
    const input = row.getByRole("textbox", { name: "任务名称" });
    await expect(input).toHaveValue(title);
    const editing = await taskMetrics(row);
    expect(editing.fonts).toEqual(metrics.fonts);
    expect(editing.left).toEqual(metrics.left);
    expect(editing.fits).toBe(true);
    expect(await input.evaluate(el => el.scrollHeight <= el.clientHeight + 1)).toBe(true);
    expect(Math.abs(editing.titleLines - metrics.titleLines)).toBeLessThan(0.1);
    if (hasHeader) expect(editing.gap).toBeCloseTo(3, 1);
    else expect(editing.stacked).toBe(true);
    await info.attach("任务名称编辑-" + width, {
      body: await row.screenshot({ type: "jpeg", quality: 85, animations: "disabled" }),
      contentType: "image/jpeg",
    });
    await input.press("Escape");
    await expect(input).toHaveCount(0);
    if (width === 820) {
      // Exercise a constrained list independently of the shell's sidebar breakpoint.
      const list = card.locator(".p15-task-list");
      await list.evaluate(el => { el.style.maxWidth = "520px"; });
      try {
        await expect(card.locator(".p15-task-head")).toBeHidden();
        const constrained = await taskMetrics(row);
        expect(constrained.stacked).toBe(true);
        expect(constrained.fits).toBe(true);
      } finally {
        await list.evaluate(el => { el.style.removeProperty("max-width"); });
      }
    }
    if (width === 1440 || width === 390) {
      await row.locator(".p32-task-note .p24-text-value").click();
      const noteInput = row.getByRole("textbox", { name: "任务备注" });
      await expect(noteInput).toHaveValue(notes);
      const noteEditing = await taskMetrics(row);
      expect(noteEditing.fonts).toEqual(metrics.fonts);
      expect(noteEditing.left).toEqual(metrics.left);
      await noteInput.press("Escape");
      await row.getByRole("button", { name: /^编辑状态：/ }).click();
      const status = row.getByRole("combobox", { name: "任务状态" });
      await expect(status).toHaveCSS("font-size", metrics.fonts[2][1]);
      await status.press("Escape");
      await expect(status).toHaveCount(0);
    }
  }
  expect(errors).toEqual([]);

  // The write API prohibits creating malformed links. Model the historical
  // reads only, leaving the synthetic database unchanged.
  const before = await version();
  await page.route("**/api/trpc/*projectPlan.list*", async route => {
    const response = await route.fetch();
    const results = await response.json();
    const paths = new URL(route.request().url()).pathname.split("/").pop()!.split(",");
    const plan = results[paths.indexOf("projectPlan.list")].result.data.json;
    plan.unassignedTasks.find((t: { id: number }) => t.id === short.id).requirements = [];
    await route.fulfill({ response, json: results });
  });
  await page.route("**/api/trpc/*projectPlan.taskRequirementState*", async route => {
    const response = await route.fetch();
    const results = await response.json();
    const paths = new URL(route.request().url()).pathname.split("/").pop()!.split(",");
    paths.forEach((path, i) => {
      if (path === "projectPlan.taskRequirementState") {
        Object.assign(results[i].result.data.json, { valid: false, requirementId: null, linkCount: 2 });
      }
    });
    await route.fulfill({ response, json: results });
  });
  await page.reload();
  await expect(page.getByRole("heading", { name: "待核对归属的历史任务" })).toBeVisible();
  await expect(page.locator(`[data-task-id="${short.id}"] [data-task-requirement]`)).toBeVisible();
  const mixed = card.locator(`[data-task-id="${long.id}"]`);
  await mixed.scrollIntoViewIfNeeded();
  await mixed.getByRole("button", { name: /^调整所属需求/ }).click();
  await expect(mixed.getByLabel("归属处理原因")).toBeVisible();
  await mixed.getByRole("button", { name: "收起", exact: true }).click();
  expect(await version()).toBe(before);
});

test("only managers see historical repairs and lookups stay viewport bounded", async ({
  page, browser,
}) => {
  const { api, projectId, version, req } = await setup(page, "归属修复权限验收");
  const other = await api.requirement.create.mutate({
    projectId, title: "另一条需求", priority: "medium", expectedProjectVersion: await version(),
  });
  const tasks = await api.projectPlan.createTasks.mutate({
    projectId, expectedProjectVersion: await version(),
    tasks: Array.from({ length: 20 }, (_, i) => ({
      title: "权限验收任务 " + (i + 1), requirementIds: [req.id], ownerUserId: 2,
    })),
  });
  const before = await version();
  const url = `/#/projects/${projectId}?tab=requirements&requirement=${req.id}`;

  async function checkCards(view: Page, username: string) {
    const canManage = username !== "fixture-member";
    await view.setViewportSize({ width: 1440, height: 600 });
    await view.emulateMedia({ reducedMotion: "reduce" });
    const { abilities } = await projectApi(view).project.get.query({ projectId });
    expect(abilities).toMatchObject({ canEdit: true, canManage });

    // Vary only the historical list projection, never the role or permissions.
    await view.route("**/api/trpc/*projectPlan.list*", async route => {
      const response = await route.fetch();
      const results = await response.json();
      const paths = new URL(route.request().url()).pathname.split("/").pop()!.split(",");
      const plan = results[paths.indexOf("projectPlan.list")].result.data.json;
      const [missing, multiple, rejected] = plan.unassignedTasks;
      missing.requirements = [];
      multiple.requirements.push({ ...multiple.requirements[0], id: other.id, title: other.title });
      rejected.requirements[0].status = "rejected";
      await route.fulfill({ response, json: results });
    });

    // Count individual procedures, including those sharing a batched request.
    let lookups = 0;
    view.on("request", request => {
      const procedures = new URL(request.url()).pathname.split("/").pop()!.split(",");
      lookups += procedures.filter(name => name === "projectPlan.taskRequirementState").length;
    });
    await view.goto(url);
    const rows = view.locator("[data-task-id]");
    await expect(rows).toHaveCount(tasks.length);
    await expect(view.getByRole("heading", { name: "待核对归属的历史任务" })).toBeVisible();
    const row = (index: number) => view.locator(`[data-task-id="${tasks[index].id}"]`);
    await row(3).scrollIntoViewIfNeeded();
    if (canManage) await expect.poll(() => lookups).toBeGreaterThan(0);
    for (const index of [0, 1, 2, 3]) {
      const expected = canManage && index < 3 ? 1 : 0;
      await expect(row(index).locator("[data-task-requirement]")).toHaveCount(expected);
      await expect(row(index).getByRole("button", { name: /^调整所属需求/ })).toHaveCount(expected);
    }
    if (!canManage) {
      await row(0).scrollIntoViewIfNeeded();
      await expect(rows.locator("[data-task-requirement]")).toHaveCount(0);
      expect(await rows.evaluateAll(cards =>
        cards.every(card => getComputedStyle(card).gridTemplateRows.split(" ").length === 1)
      )).toBe(true);
    }
    await view.evaluate(() => new Promise<void>(resolve =>
      requestAnimationFrame(() => requestAnimationFrame(() => resolve()))
    ));
    console.log("TASK_REPAIR_LOOKUPS", username, tasks.length, lookups);
    if (canManage) expect(lookups).toBeLessThan(tasks.length - 3);
    else expect(lookups).toBe(0);
  }

  await checkCards(page, "fixture-owner");
  for (const username of ["fixture-member", "fixture-admin"]) {
    const view = await browser.newPage({ baseURL: new URL(page.url()).origin });
    try {
      await loginProjectUser(view, username);
      await checkCards(view, username);
    } finally {
      await view.close();
    }
  }
  expect(await version()).toBe(before);
});

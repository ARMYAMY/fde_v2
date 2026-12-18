import { test, expect, type Page } from "@playwright/test";
import { loginProjectUser, projectApi } from "../support/projectBrowser";

test.afterEach(async ({ page: _page }, info) => {
  if (info.status !== info.expectedStatus)
    console.error(
      "TASK_TITLE_FAILURE",
      info.title,
      JSON.stringify(info.errors)
    );
});

async function fixture(page: Page) {
  await loginProjectUser(page);
  const api = projectApi(page);
  const { id: projectId } = await api.project.create.mutate({
    name: "同名任务验收",
    customerGroupId: 1,
    ownerUserId: 2,
    businessType: "project",
  });
  const version = async () =>
    (await api.project.get.query({ projectId })).project.version;
  async function requirement(title: string) {
    const req = await api.requirement.create.mutate({
      projectId,
      title,
      expectedProjectVersion: await version(),
    });
    expect(req.status).toBe("confirmed");
    return req;
  }
  const a = await requirement("需求 A"),
    b = await requirement("需求 B");
  async function add(title: string, requirementId = a.id) {
    const consent = await api.projectPlan.checkTaskTitle.query({
      projectId,
      title,
    });
    return (
      await api.projectPlan.createTasks.mutate({
        projectId,
        expectedProjectVersion: await version(),
        tasks: [
          {
            title,
            requirementIds: [requirementId],
            duplicateTitleConfirmation: consent.confirmation,
          },
        ],
      })
    )[0];
  }
  const existing = await add("复核材料"),
    target = await add("原任务", b.id);
  return { api, projectId, version, a, b, add, existing, target };
}
async function open(page: Page, f: Awaited<ReturnType<typeof fixture>>) {
  await page.goto(`/#/projects/${f.projectId}?tab=requirements`);
  await page
    .getByRole("button", { name: "展开需求 " + f.b.title, exact: true })
    .click();
  const row = page.locator(`[data-task-id="${f.target.id}"]`);
  await row
    .getByRole("button", { name: "编辑任务：原任务", exact: true })
    .click();
  return {
    row,
    input: row.getByRole("textbox", { name: "任务名称", exact: true }),
  };
}
test("duplicate task consent and cancellation across four widths, then confirm and refresh", async ({
  page,
}, info) => {
  const widths = [1440, 1024, 390, 375];
  await page.setViewportSize({ width: widths[0], height: 900 });
  const f = await fixture(page);
  const errors: string[] = [];
  page.on("pageerror", error => errors.push(error.message));
  const { row, input } = await open(page, f);
  await input.fill("　复核材料 ");
  const before = await f.version();
  const consent = row.getByRole("group", { name: "同名任务确认" });
  // Reuse the same isolated project/session rather than repeating login and setup
  // four times. Every width still exercises the editable draft and cancellation.
  for (const width of widths) {
    await page.setViewportSize({ width, height: 900 });
    await input.press("Enter");
    await expect(consent).toContainText(f.existing.code);
    await expect(consent).toContainText(f.a.code + " " + f.a.title);
    expect(
      await page.evaluate(
        () => document.documentElement.scrollWidth <= window.innerWidth
      )
    ).toBe(true);
    if (width === 1440 || width === 375) {
      const image = await consent.screenshot({
        type: "jpeg",
        quality: 30,
        animations: "disabled",
      });
      console.log("TASK_TITLE_IMAGE_BYTES", "before", width, image.length);
      await info.attach("before-" + width, {
        body: image,
        contentType: "image/jpeg",
      });
    }
    await consent
      .getByRole("button", { name: "继续修改", exact: true })
      .click();
    await expect(input).toHaveValue("　复核材料 ");
    await expect(input).toBeEditable();
    expect(await f.version()).toBe(before);
    expect(
      (
        await f.api.projectPlan.list.query({ projectId: f.projectId })
      ).unassignedTasks.find(t => t.id === f.target.id)!.title
    ).toBe("原任务");
  }
  await input.press("Enter");
  await expect(consent).toBeVisible();
  await consent.getByRole("button", { name: "仍然保存", exact: true }).click();
  for (const width of widths) {
    await page.setViewportSize({ width, height: 900 });
    await expect(
      row.getByRole("button", { name: "编辑任务：复核材料", exact: true })
    ).toBeVisible();
    expect(
      await page.evaluate(
        () => document.documentElement.scrollWidth <= window.innerWidth
      )
    ).toBe(true);
    if (width === 1440 || width === 375) {
      const image = await row.screenshot({
        type: "jpeg",
        quality: 30,
        animations: "disabled",
      });
      console.log("TASK_TITLE_IMAGE_BYTES", "after", width, image.length);
      await info.attach("after-" + width, {
        body: image,
        contentType: "image/jpeg",
      });
    }
  }
  expect(errors).toEqual([]);
  await page.reload();
  await page
    .getByRole("button", { name: "展开需求 " + f.b.title, exact: true })
    .click();
  await expect(page.locator(`[data-task-id="${f.target.id}"]`)).toContainText(
    "复核材料"
  );
  expect(
    await f.api.requirement.duplicateTitleCodes.query({
      projectId: f.projectId,
      title: f.a.title,
      excludeRequirementId: f.b.id,
    })
  ).toEqual([f.a.code]);
});

test("a second account adds a duplicate after confirmation lookup; failed saves retain the draft", async ({
  page,
  browser,
}) => {
  test.setTimeout(60_000);
  const f = await fixture(page);
  await f.api.project.addMember.mutate({
    projectId: f.projectId,
    userId: 3,
    role: "developer",
    expectedProjectVersion: await f.version(),
  });
  const memberPage = await browser.newPage({
    baseURL: new URL(page.url()).origin,
  });
  try {
    await loginProjectUser(memberPage, "fixture-member");
    const { row, input } = await open(memberPage, f);
    await input.fill("复核材料");
    await input.press("Enter");
    const consent = row.getByRole("group", { name: "同名任务确认" });
    await expect(consent).toBeVisible();
    const concurrent = await f.add("复核材料");
    await consent
      .getByRole("button", { name: "仍然保存", exact: true })
      .click();
    await expect(
      memberPage
        .getByRole("alert")
        .filter({ hasText: /更新|变化/ })
        .first()
    ).toBeVisible();
    await expect(input).toHaveValue("复核材料");
    await expect(input).toBeEditable();
    await row.getByRole("button", { name: "核对后继续编辑" }).click();
    await expect(input).toHaveValue("复核材料");
    await input.press("Enter");
    await expect(consent).toContainText(concurrent.code);
    await consent
      .getByRole("button", { name: "继续修改", exact: true })
      .click();
    await input.fill("独立新名称");
    let failedRequests = 0;
    await memberPage.route(
      "**/api/trpc/projectPlan.updateItem*",
      async route => {
        failedRequests++;
        await route.abort("failed");
      },
      { times: 1 }
    );
    await input.press("Enter");
    await expect(
      memberPage.getByRole("alert").filter({ hasText: "操作未完成" }).first()
    ).toBeVisible();
    await expect.poll(() => failedRequests).toBe(1);
    await expect(input).toHaveValue("独立新名称");
    await expect(input).toBeEditable();
    await input.press("Enter");
    await expect(
      row.getByRole("button", { name: "编辑任务：独立新名称", exact: true })
    ).toBeVisible();
  } finally {
    await memberPage.close();
  }
});

for (const entry of ["automatic", "manual"] as const) {
  test(`a background rename never overwrites another member's title during ${entry} editing`, async ({
    page, browser,
  }) => {
    await page.clock.install();
    const f = await fixture(page);
    const { projectId } = f;
    await f.api.project.addMember.mutate({
      projectId, userId: 3, role: "developer", expectedProjectVersion: await f.version(),
    });
    const otherPage = await browser.newPage({ baseURL: new URL(page.url()).origin });
    try {
      await loginProjectUser(otherPage, "fixture-member");
      const other = projectApi(otherPage);
      await page.goto(`/#/projects/${projectId}?tab=requirements`);
      const card = page.locator("#fusion-req-" + f.b.id);
      await card.getByRole("button", { name: "展开需求 " + f.b.title, exact: true }).click();
      const writes: unknown[] = [];
      let checks = 0;
      page.on("request", request => {
        if (request.url().includes("projectPlan.checkTaskTitle")) checks++;
        if (request.url().includes("projectPlan.updateItem"))
          writes.push(request.postDataJSON()["0"].json);
      });

      for (const changed of [false, true]) {
        if (entry === "automatic")
          await card.getByRole("button", { name: "新增任务", exact: true }).click();
        const row = card.locator("article[data-task-id]").last();
        if (entry === "manual")
          await row.getByRole("button", { name: /^编辑任务：/ }).click();
        const input = row.getByRole("textbox", { name: "任务名称", exact: true });
        await expect(input).toBeFocused();
        const itemId = Number(await row.getAttribute("data-task-id"));
        const readTask = async () => {
          const plan = await other.projectPlan.list.query({ projectId });
          return [...plan.unassignedTasks, ...plan.phases.flatMap(p => p.tasks)]
            .find(task => task.id === itemId)!;
        };
        const initial = await readTask();
        const version = await f.version();
        const mine = "我正在编辑的名称";
        const theirs = changed ? "同事再次改名" : "同事第一次改名";
        if (changed) await input.fill(mine);
        await other.projectPlan.updateItem.mutate({
          itemId, title: theirs, expectedVersion: initial.version, expectedProjectVersion: version,
        });

        // Expire the project cache and reconnect without remounting the editor.
        // Both queries use the real API. A sibling button exposes the refreshed title.
        await page.clock.fastForward(31_000);
        const detail = page.waitForResponse(response =>
          new URL(response.url()).pathname.split("/").pop()?.split(",").includes("project.get") === true
        );
        await page.evaluate(() => {
          window.dispatchEvent(new Event("offline"));
          window.dispatchEvent(new Event("online"));
        });
        expect((await detail).ok()).toBe(true);
        await expect(row.getByRole("button", { name: "编辑计划时间：" + theirs })).toBeVisible();
        await expect(input).toBeFocused();
        await expect(input).toHaveValue(changed ? mine : initial.title);
        await input.blur();

        if (!changed) {
          await expect(row.getByRole("button", { name: "编辑任务：" + theirs })).toBeVisible();
          expect(checks).toBe(0);
          expect(writes).toHaveLength(0);
        } else {
          await expect(row.getByRole("alert")).toContainText(theirs);
          await expect(input).toHaveValue(mine);
          await expect(input).toBeEditable();
          expect(writes).toEqual([expect.objectContaining({
            itemId, title: mine, expectedVersion: initial.version, expectedProjectVersion: version,
          })]);
        }
        expect(await readTask()).toMatchObject({ title: theirs, version: initial.version + 1 });
        expect(await f.version()).toBe(version + 1);
        if (changed) {
          await row.getByRole("button", { name: "核对后继续编辑" }).click();
          await expect(input).toHaveValue(mine);
          expect(writes).toHaveLength(1);
          await input.press("Enter");
          await expect(row.getByRole("button", { name: "编辑任务：" + mine })).toBeVisible();
          expect(await readTask()).toMatchObject({ title: mine, version: initial.version + 2 });
        }
      }
    } finally {
      await otherPage.close();
    }
  });
}

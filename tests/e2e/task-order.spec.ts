import { expect, test, type Locator, type Page, type Route } from "@playwright/test";
import { fixturePassword, loginProjectUser, projectApi } from "../support/projectBrowser";

async function setup(page: Page) {
  await page.emulateMedia({ reducedMotion: "reduce" });
  await page.setViewportSize({ width: 1440, height: 1050 });
  await loginProjectUser(page);
  const api = projectApi(page);
  const { id: projectId } = await api.project.create.mutate({ customerGroupId: 1,
    ownerUserId: 2, name: "任务顺序验收", businessType: "project" });
  const version = async () => (await api.project.get.query({ projectId })).project.version;
  await api.project.addMember.mutate({ projectId, userId: 4, role: "observer", expectedProjectVersion: await version() });
  const req = async (title: string) => (await api.requirement.create.mutate({
    projectId, title, priority: "medium", expectedProjectVersion: await version(),
  })).id;
  const id = await req("排序需求"), other = await req("独立需求");
  async function add(names: string[], requirementId = id) {
    return (await api.projectPlan.createTasks.mutate({
      projectId, expectedProjectVersion: await version(),
      tasks: names.map(name => ({ title: "任务" + name, priority: "medium" as const, requirementIds: [requirementId] })),
    })).map(row => row.id);
  }
  const ids = await add(["A", "B", "C", "D"]);
  const others = await add(["X", "Y"], other);
  const url = `/#/projects/${projectId}?tab=requirements&requirement=${id}`;
  const order = async (requirementId = id) => (await api.projectPlan.list.query({ projectId })).taskOrders[requirementId];
  const saved = async (expected: number[]) => expect.poll(async () => (await order()).taskIds).toEqual(expected);
  await page.goto(url);
  const card = page.locator("#fusion-req-" + id);
  const rows = card.locator(".p15-task-card");
  await expect(rows).toHaveCount(4);
  return { api, projectId, id, other, ids, others, url, rows, card, add, order, saved };
}

async function drag(page: Page, rows: Locator, from: number, to: number, mode: "move" | "escape" | "blocked" = "move") {
  await rows.first().locator("..").evaluate(el => el.scrollIntoView({ block: "center", behavior: "instant" }));
  const a = (await rows.nth(from).boundingBox())!, b = (await rows.nth(to).boundingBox())!;
  await page.mouse.move(a.x + 35, a.y + 5);
  await page.mouse.down();
  await page.mouse.move(b.x + 35, b.y + (to > from ? b.height - 5 : 5), { steps: 5 });
  const line = page.locator(".p15-task-card[data-insert]");
  if (mode === "blocked") await expect(line).toHaveCount(0);
  else await expect(line).toHaveCount(1);
  if (mode === "escape") await page.keyboard.press("Escape");
  await page.mouse.up();
  await expect(line).toHaveCount(0);
}

const titles = (rows: Locator) => rows.locator(".p15-inline-title");
const names = (letters: string) => [...letters].map(letter => "任务" + letter);
const endpoint = "**/api/trpc/*projectPlan.reorderTasks*";

test("requirement-only order persists across sort modes, new sessions, append and delete", async ({ page, browser }) => {
  const f = await setup(page);
  const [a, b, c, d] = f.ids;
  const metrics = () => f.rows.first().evaluate(row => {
    const style = getComputedStyle(row);
    return [style.fontSize, style.lineHeight, style.padding, style.borderRadius, style.gridTemplateColumns, style.height];
  });
  const before = await metrics();
  await drag(page, f.rows, 3, 0);
  await expect(titles(f.rows)).toHaveText(names("DABC"));
  await f.saved([d, a, b, c]);
  await drag(page, f.rows, 1, 3);
  await f.saved([d, b, c, a]);
  await expect(titles(f.rows)).toHaveText(names("DBCA"));
  expect(await metrics()).toEqual(before);
  for (const mode of ["asc", "desc", "stage"]) {
    await page.locator(".merge-sort-select").selectOption(mode);
    await expect(titles(f.rows)).toHaveText(names("DBCA"));
  }
  const [e] = await f.add(["E"]);
  await page.reload();
  await expect(titles(f.rows)).toHaveText(names("DBCAE"));
  await f.card.getByRole("button", { name: "删除任务 任务B", exact: true }).click();
  await page.getByRole("button", { name: "确认删除", exact: true }).click();
  await expect(titles(f.rows)).toHaveText(names("DCAE"));
  await f.saved([d, c, a, e]);
  expect((await f.order(f.other)).taskIds).toEqual(f.others);
  for (const username of ["fixture-owner", "fixture-viewer"]) {
    const context = await browser.newContext({ baseURL: new URL(page.url()).origin, viewport: { width: 1440, height: 1050 } });
    try {
      const member = await context.newPage();
      await member.emulateMedia({ reducedMotion: "reduce" });
      await loginProjectUser(member, username);
      await member.goto(f.url);
      const rows = member.locator("#fusion-req-" + f.id + " .p15-task-card");
      await expect(titles(rows)).toHaveText(names("DCAE"));
      if (username === "fixture-viewer") {
        await drag(member, rows, 0, 3, "blocked");
        await expect(titles(rows)).toHaveText(names("DCAE"));
      }
    } finally { await context.close(); }
  }
});

test("no writes on escape, no-op, cross-requirement drops and interactive fields", async ({ page }) => {
  const f = await setup(page);
  let writes = 0;
  page.on("request", request => { if (request.url().includes("projectPlan.reorderTasks")) writes++; });
  await drag(page, f.rows, 0, 2, "escape");
  await page.getByRole("button", { name: "展开需求 独立需求", exact: true }).click();
  const other = page.locator("#fusion-req-" + f.other + " .p15-task-card").first();
  await other.scrollIntoViewIfNeeded();
  const start = (await f.rows.first().boundingBox())!;
  const finish = (await other.boundingBox())!;
  for (const [x, y] of [[start.x + 37, start.y + 6], [start.x + 80, start.y + 6], [finish.x + 20, finish.y + 4]]) {
    await page.mouse.move(start.x + 35, start.y + 5);
    await page.mouse.down();
    await page.mouse.move(x, y, { steps: 3 });
    await page.mouse.up();
  }
  const fields = f.rows.first().locator("button.fp-cell-button, button.p15-card-remove");
  expect(await fields.count()).toBeGreaterThanOrEqual(6);
  for (const button of await fields.all()) {
    const box = (await button.boundingBox())!;
    await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
    await page.mouse.down();
    await page.mouse.move(start.x + 35, start.y + start.height + 20, { steps: 3 });
    await expect(page.locator("[data-dragging]")).toHaveCount(0);
    await page.mouse.up();
  }
  await titles(f.rows).first().click();
  await expect(f.card.getByLabel("任务名称", { exact: true })).toBeFocused();
  await page.keyboard.press("Escape");
  await expect(titles(f.rows)).toHaveText(names("ABCD"));
  expect(writes).toBe(0);
});

test("serializes rapid drops and retries the same operation after a lost success", async ({ page }) => {
  const f = await setup(page);
  const [a, b, c, d] = f.ids;
  let release!: () => void;
  const hold = new Promise<void>(resolve => { release = resolve; });
  const requests: string[] = [];
  await page.route(endpoint, async route => {
    requests.push(route.request().postData()!);
    if (requests.length === 1) {
      await route.fetch();
      await hold;
      await route.abort("failed");
    } else await route.continue();
  });
  await drag(page, f.rows, 3, 0);
  await expect(titles(f.rows)).toHaveText(names("DABC"));
  await f.saved([d, a, b, c]);
  await drag(page, f.rows, 1, 3);
  await expect(titles(f.rows)).toHaveText(names("DBCA"));
  await drag(page, f.rows, 3, 2);
  await expect(titles(f.rows)).toHaveText(names("DBAC"));
  expect(requests).toHaveLength(1);
  release();
  await f.saved([d, b, a, c]);
  expect(requests).toHaveLength(3);
  expect(requests[1]).toEqual(requests[0]);
  await page.reload();
  await expect(titles(f.rows)).toHaveText(names("DBAC"));
});

test("rereads concurrent changes and restores the saved order on transport timeout", async ({ page }) => {
  const f = await setup(page);
  const [a, b, c, d] = f.ids;
  await f.api.projectPlan.reorderTasks.mutate({ projectId: f.projectId, requirementId: f.id, taskIds: [c, b, a, d],
    expectedActorId: 2, expectedVersion: (await f.order()).version, operationId: crypto.randomUUID() });
  await drag(page, f.rows, 3, 0);
  await expect(page.getByText("任务排序未确认，正在重新读取").first()).toBeVisible();
  await expect(titles(f.rows)).toHaveText(names("CBAD"));
  let posts = 0;
  await page.route(endpoint, async route => { posts++; await route.abort("timedout"); });
  await drag(page, f.rows, 0, 2);
  await expect.poll(() => posts).toBe(2);
  await expect(titles(f.rows)).toHaveText(names("CBAD"));
  await f.saved([c, b, a, d]);
});

async function delayReceipt(page: Page, lost = false) {
  let release!: () => void;
  const hold = new Promise<void>(resolve => { release = resolve; });
  await page.route(endpoint, async route => {
    const response = await route.fetch();
    await hold;
    if (lost) await route.abort("failed");
    else await route.fulfill({ response });
  }, { times: 1 });
  return release;
}

test("S1 date editing and creation wait for the committed order and refreshed project version", async ({ page }) => {
  const f = await setup(page);
  const [a, b, c, d] = f.ids;
  const edit = f.card.getByRole("button", { name: "编辑计划时间：任务D" });
  const add = f.card.getByRole("button", { name: "新增任务", exact: true });
  const first = await delayReceipt(page);
  await drag(page, f.rows, 3, 0);
  await f.saved([d, a, b, c]);
  await expect(edit).toBeDisabled();
  await expect(add).toBeDisabled();
  const openDate = edit.click();
  first();
  await openDate;
  await f.card.getByLabel("计划开始日期").fill("2028-03-10");
  await f.card.getByLabel("计划结束日期").fill("2028-03-12");
  await edit.click();
  await expect(edit).toContainText("2028-03-12");
  await expect(add).toBeEnabled();

  const second = await delayReceipt(page);
  await drag(page, f.rows, 1, 3);
  await f.saved([d, b, c, a]);
  await expect(add).toBeDisabled();
  const create = add.click();
  second();
  await create;
  await expect(f.rows).toHaveCount(5);
  await expect(f.card.getByLabel("任务名称", { exact: true })).toBeFocused();
  await page.keyboard.press("Escape");
  await page.reload();
  await expect(titles(f.rows)).toHaveText([...names("DBCA"), "新任务"]);
  await expect(edit).toContainText("2028-03-10");
  await expect(edit).toContainText("2028-03-12");
});

test("S2 a failed second write, retry and list read keep the first acknowledgement", async ({ page }) => {
  const f = await setup(page);
  const [a, b, c, d] = f.ids;
  const release = await delayReceipt(page);
  await drag(page, f.rows, 3, 0);
  await f.saved([d, a, b, c]);
  await drag(page, f.rows, 1, 3);
  await expect(titles(f.rows)).toHaveText(names("DBCA"));
  let failed = 0;
  await page.route(endpoint, async route => { failed++; await route.abort("timedout"); }, { times: 2 });
  await page.route("**/api/trpc/*projectPlan.list*", route => route.abort("failed"), { times: 1 });
  release();
  await expect(page.getByText("无法读取最新任务顺序，请刷新核对").first()).toBeVisible();
  expect(failed).toBe(2);
  await expect(titles(f.rows)).toHaveText(names("DABC"));
  await f.saved([d, a, b, c]);
  await drag(page, f.rows, 1, 3);
  await f.saved([d, b, c, a]);
  await page.reload();
  await expect(titles(f.rows)).toHaveText(names("DBCA"));
});

for (const { lost, cookieOnly } of [
  { lost: false, cookieOnly: false }, { lost: true, cookieOnly: false },
  { lost: false, cookieOnly: true }, { lost: true, cookieOnly: true },
]) {
  test("S3 switching editors in another tab cancels " + (lost ? "retry" : "queued drop") +
    (cookieOnly ? " before storage sync" : " on project reload"), async ({ page }) => {
    const f = await setup(page);
    const [a, b, c, d] = f.ids;
    const projectId = f.projectId;
    const version = async () => (await f.api.project.get.query({ projectId })).project.version;
    await f.api.project.addMember.mutate({ projectId, userId: 3, role: "developer", expectedProjectVersion: await version() });
    const other = await page.context().newPage();
    await other.goto(f.url);
    const logout = other.getByRole("button", { name: "退出登录", exact: true });
    await expect(logout).toBeVisible();
    await page.bringToFront();
    let posts = 0;
    page.on("request", r => { if (r.url().includes("projectPlan.reorderTasks")) posts++; });
    const release = await delayReceipt(page, lost);
    await drag(page, f.rows, 3, 0);
    await f.saved([d, a, b, c]);
    const confirmed = await version();
    await drag(page, f.rows, 1, 3);
    await expect(titles(f.rows)).toHaveText(names("DBCA"));
    if (cookieOnly) {
      // The new HttpOnly cookie is already shared, but the login UI has not published its snapshot yet.
      await projectApi(other).auth.login.mutate({ username: "fixture-member", password: fixturePassword });
      await expect(titles(f.rows)).toHaveText(names("DBCA"));
    } else {
      const out = other.waitForResponse(response => response.url().includes("auth.logout"));
      await logout.click();
      await (await out).finished();
      await expect(other).toHaveURL(/#\/login$/);
      // useProjectSessionSync reloads the original document on logout, including its toasts.
      await expect(page.getByPlaceholder("请输入登录用户名")).toBeEditable();
      await loginProjectUser(other, "fixture-member");
    }
    expect((await f.api.auth.me.query()).user?.id).toBe(3);
    release();
    if (cookieOnly) {
      await expect(page.getByText("登录账号已变化，已停止排序，请刷新核对").first()).toBeVisible();
      await expect(titles(f.rows)).toHaveText(names("ABCD"));
    } else {
      await other.goto(f.url);
      await expect(titles(other.locator("#fusion-req-" + f.id + " .p15-task-card"))).toHaveText(names("DABC"));
    }
    expect(posts).toBe(1);
    expect(await version()).toBe(confirmed);
    await f.saved([d, a, b, c]);
  });
}

test("S4 a lost receipt cannot carry a queued drop across a last-task relink", async ({ page }) => {
  const f = await setup(page);
  const [a, b, c, d] = f.ids;
  const projectId = f.projectId;
  let posts = 0;
  page.on("request", r => { if (r.url().includes("projectPlan.reorderTasks")) posts++; });
  const release = await delayReceipt(page, true);
  await drag(page, f.rows, 3, 0);
  await f.saved([d, a, b, c]);
  await drag(page, f.rows, 3, 0);
  await expect(titles(f.rows)).toHaveText(names("CDAB"));
  for (const [from, to] of [[f.id, f.other], [f.other, f.id]]) {
    const task = (await f.api.projectPlan.list.query({ projectId })).unassignedTasks.find(t => t.id === c)!;
    await f.api.projectPlan.linkRequirement.mutate({ taskId: c, requirementId: to, previousRequirementId: from,
      operationId: crypto.randomUUID(), expectedVersion: task.version,
      expectedProjectVersion: (await f.api.project.get.query({ projectId })).project.version });
  }
  const current = await f.order();
  expect(current.taskIds).toEqual([d, a, b, c]);
  release();
  await expect(page.getByText("任务排序未确认，正在重新读取").first()).toBeVisible();
  await expect(titles(f.rows)).toHaveText(names("DABC"));
  expect(posts).toBe(2);
  expect(await f.order()).toEqual(current);
});

test("S5 drag from the bottom to first place below the sticky header, never onto it", async ({ page }) => {
  const f = await setup(page);
  const ids = [...f.ids, ...await f.add([..."EFGHIJKLMNOP"])];
  await page.setViewportSize({ width: 1440, height: 720 });
  await page.reload();
  await expect(f.rows).toHaveCount(ids.length);
  let writes = 0;
  page.on("request", r => { if (r.url().includes("projectPlan.reorderTasks")) writes++; });
  const bottom = f.rows.last();
  const bar = page.locator("header.sticky").first();
  async function lift() {
    await bottom.evaluate(el => el.scrollIntoView({ block: "center", behavior: "instant" }));
    const box = (await bottom.boundingBox())!;
    const header = (await bar.boundingBox())!;
    expect((await f.rows.first().boundingBox())!.y).toBeLessThan(0);
    await page.mouse.move(box.x + 35, box.y + 5);
    await page.mouse.down();
    return { x: box.x + 35, y: header.y + header.height };
  }
  const cancel = await lift();
  await page.mouse.move(cancel.x, cancel.y / 2, { steps: 4 });
  await page.mouse.up();
  expect(writes).toBe(0);
  expect((await f.order()).taskIds).toEqual(ids);
  const start = await lift();
  await page.mouse.move(start.x, start.y + 12, { steps: 5 });
  await expect(f.rows.first()).toHaveAttribute("data-insert", "before", { timeout: 10000 });
  await page.mouse.up();
  await f.saved([ids[ids.length - 1], ...ids.slice(0, -1)]);
  expect(writes).toBe(1);
  await page.reload();
  await expect(titles(f.rows)).toHaveText(names("PABCDEFGHIJKLMNO"));
});

const projectRead = (url: URL) =>
  decodeURIComponent(url.pathname).split("/").pop()?.split(",").includes("project.get") === true;

async function failProjectVersion(route: Route) {
  const response = await route.fetch();
  const results = await response.json();
  const paths = decodeURIComponent(new URL(route.request().url()).pathname).split("/").pop()!.split(",");
  results[paths.indexOf("project.get")] = { error: { json: { message: "合成版本读取失败", code: -32603,
    data: { code: "INTERNAL_SERVER_ERROR", httpStatus: 503, path: "project.get" } } } };
  await route.fulfill({ response, json: results });
}

test("S1-R retry the project version in place before editing dates or adding a task", async ({ page }) => {
  const f = await setup(page);
  const [a, b, c, d] = f.ids;
  const edit = f.card.getByRole("button", { name: "编辑计划时间：任务D" });
  const add = f.card.getByRole("button", { name: "新增任务", exact: true });
  const retry = page.getByRole("button", { name: "重试读取项目版本" });
  async function recover() {
    await expect(retry).toBeEnabled();
    await expect(edit).toBeDisabled();
    await expect(add).toBeDisabled();
    await retry.click();
    await expect(retry).toHaveCount(0);
    await expect(edit).toBeEnabled();
    await expect(add).toBeEnabled();
  }

  const release = await delayReceipt(page);
  await drag(page, f.rows, 3, 0);
  await f.saved([d, a, b, c]);
  await page.route(projectRead, route => route.abort("failed"), { times: 1 });
  release();
  await recover();
  await edit.click();
  await f.card.getByLabel("计划开始日期").fill("2028-04-11");
  await f.card.getByLabel("计划结束日期").fill("2028-04-13");
  await edit.click();
  await expect(edit).toContainText("2028-04-13");
  await expect(add).toBeEnabled();

  // Only the project version fails this time. A successful list read cannot unlock editing.
  await page.route(projectRead, failProjectVersion, { times: 1 });
  await drag(page, f.rows, 1, 3);
  await f.saved([d, b, c, a]);
  await recover();
  await add.click();
  await expect(f.rows).toHaveCount(5);
  const title = f.card.getByLabel("任务名称", { exact: true });
  await expect(title).toBeFocused();
  await title.fill("任务E");
  await title.press("Enter");
  await expect(titles(f.rows)).toHaveText(names("DBCAE"));
  await page.reload();
  await expect(titles(f.rows)).toHaveText(names("DBCAE"));
  await expect(edit).toContainText("2028-04-11");
  await expect(edit).toContainText("2028-04-13");
});

test("S2-R a late list from the first queue cannot undo the next acknowledged drop", async ({ page }) => {
  const f = await setup(page);
  const [a, b, c, d] = f.ids;
  const list = "**/api/trpc/*projectPlan.list*";
  let releaseList!: () => void, failWrites!: () => void;
  const holdList = new Promise<void>(resolve => { releaseList = resolve; });
  const holdWrites = new Promise<void>(resolve => { failWrites = resolve; });
  let captured: number[] = [], reads = 0, failures = 0;
  await page.route(list, async route => {
    if (++reads > 1) return route.abort("failed");
    const response = await route.fetch();
    const paths = decodeURIComponent(new URL(route.request().url()).pathname).split("/").pop()!.split(",");
    const plan = (await response.json())[paths.indexOf("projectPlan.list")].result.data.json;
    captured = plan.taskOrders[f.id].taskIds;
    await holdList;
    await route.fulfill({ response });
  }, { times: 2 });
  try {
    await drag(page, f.rows, 3, 0);
    await expect.poll(() => captured).toEqual([d, a, b, c]);
    const confirmSecond = await delayReceipt(page);
    await drag(page, f.rows, 1, 3);
    await f.saved([d, b, c, a]);
    await drag(page, f.rows, 3, 2);
    await expect(titles(f.rows)).toHaveText(names("DBAC"));
    await page.route(endpoint, async route => {
      failures++;
      await holdWrites;
      await route.abort("timedout");
    }, { times: 2 });
    confirmSecond();
    // The third mutation is dispatched only after the second acknowledgement reaches the cache.
    await expect.poll(() => failures).toBe(1);
    const late = page.waitForResponse(list);
    releaseList();
    await (await late).finished();
    await expect(titles(f.rows)).toHaveText(names("DBAC"));
    failWrites();
    await expect.poll(() => failures).toBe(2);
    await expect.poll(() => reads).toBe(2);
    await expect(page.getByText("无法读取最新任务顺序，请刷新核对").first()).toBeVisible();
    await expect(titles(f.rows)).toHaveText(names("DBCA"));
    await f.saved([d, b, c, a]);
    await page.reload();
    await expect(titles(f.rows)).toHaveText(names("DBCA"));
  } finally {
    releaseList();
    failWrites();
  }
});

test("S2-R a delayed acknowledgement preserves a newer server list already read on focus", async ({ page }) => {
  const f = await setup(page);
  const [a, b, c, d] = f.ids;
  const release = await delayReceipt(page);
  await drag(page, f.rows, 3, 0);
  await f.saved([d, a, b, c]);
  const [e] = await f.add(["E"]);
  await f.api.projectPlan.reorderTasks.mutate({
    projectId: f.projectId, requirementId: f.id, taskIds: [c, b, a, d, e],
    expectedActorId: 2, expectedVersion: (await f.order()).version, operationId: crypto.randomUUID(),
  });
  // Trigger the normal foreground read. The fifth row proves the old preview is no longer used.
  await page.evaluate(() => window.dispatchEvent(new Event("visibilitychange")));
  await expect(titles(f.rows)).toHaveText(names("CBADE"));
  await page.route("**/api/trpc/*projectPlan.list*", route => route.abort("failed"), { times: 1 });
  release();
  await expect(page.getByText("无法读取最新任务顺序，请刷新核对").first()).toBeVisible();
  await expect(titles(f.rows)).toHaveText(names("CBADE"));
  await f.saved([c, b, a, d, e]);
});

async function returnFromPlan(page: Page, card: Locator) {
  await page.getByRole("tab", { name: "项目计划", exact: true }).click();
  await expect(page.getByRole("heading", { name: "项目时间线", exact: true })).toBeVisible();
  await expect(card).toHaveCount(0);
  await page.getByRole("tab", { name: "需求", exact: true }).click();
  await card.getByRole("button", { name: "展开需求 排序需求", exact: true }).click();
}

test("S1 keep failed version protection across tabs until retry, then save dates and a task", async ({ page }) => {
  const f = await setup(page);
  const [a, b, c, d] = f.ids;
  const edit = f.card.getByRole("button", { name: "编辑计划时间：任务D" });
  const add = f.card.getByRole("button", { name: "新增任务", exact: true });
  const retry = page.getByRole("button", { name: "重试读取项目版本" });
  await page.route(projectRead, failProjectVersion);
  await drag(page, f.rows, 3, 0);
  await f.saved([d, a, b, c]);
  await expect(retry).toBeEnabled();

  await returnFromPlan(page, f.card);
  await expect(titles(f.rows)).toHaveText(names("DABC"));
  await expect(retry).toBeEnabled();
  await expect(edit).toBeDisabled();
  await expect(add).toBeDisabled();
  // A second failed read in the new instance must not clear the guard either.
  const denied = page.waitForResponse(response => projectRead(new URL(response.url())));
  await retry.click();
  await (await denied).finished();
  await expect(retry).toBeEnabled();
  await expect(edit).toBeDisabled();
  await expect(add).toBeDisabled();

  await page.unroute(projectRead, failProjectVersion);
  await retry.click();
  await expect(retry).toHaveCount(0);
  await edit.click();
  await f.card.getByLabel("计划开始日期").fill("2028-05-09");
  await f.card.getByLabel("计划结束日期").fill("2028-05-11");
  await edit.click();
  await expect(edit).toContainText("2028-05-11");
  await add.click();
  const title = f.card.getByLabel("任务名称", { exact: true });
  await expect(title).toBeFocused();
  await title.fill("任务E");
  await title.press("Enter");
  await expect(titles(f.rows)).toHaveText(names("DABCE"));

  await page.reload();
  await f.card.getByRole("button", { name: "展开需求 排序需求", exact: true }).click();
  await expect(titles(f.rows)).toHaveText(names("DABCE"));
  await expect(edit).toContainText("2028-05-09");
  await expect(edit).toContainText("2028-05-11");
});

test("S1 the original order receipt releases the remounted requirements editor only after readback", async ({ page }) => {
  const f = await setup(page);
  const [a, b, c, d] = f.ids;
  const edit = f.card.getByRole("button", { name: "编辑计划时间：任务D" });
  const add = f.card.getByRole("button", { name: "新增任务", exact: true });
  const release = await delayReceipt(page);
  try {
    await drag(page, f.rows, 3, 0);
    await f.saved([d, a, b, c]);
    await returnFromPlan(page, f.card);
    await expect(titles(f.rows)).toHaveText(names("DABC"));
    await expect(edit).toBeDisabled();
    await expect(add).toBeDisabled();
  } finally {
    release();
  }
  await expect(edit).toBeEnabled();
  await expect(add).toBeEnabled();
  await add.click();
  await expect(f.rows).toHaveCount(5);
  await expect(f.card.getByLabel("任务名称", { exact: true })).toBeFocused();
  expect((await f.order()).taskIds.slice(0, 4)).toEqual([d, a, b, c]);
});

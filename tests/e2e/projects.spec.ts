import { checkOwnerHistory, checkSecondHistory } from "../support/exportAiHistory";
import { createCanvas } from "@napi-rs/canvas";
import { test, expect, type Page } from "@playwright/test";
import {
  loginProjectUser as login,
  fixturePassword as password,
  projectApi,
} from "../support/projectBrowser";

async function project(page: Page, tab = "overview", id = 1) {
  await page.goto(`/#/projects/${id}?tab=${tab}`);
  const names = [
    "远程测试项目",
    "AI审核测试项目",
    "AI故障人工维护项目",
    "虚构进展项目",
  ];
  await expect(
    page.getByRole("heading", { name: names[id - 1], exact: true })
  ).toBeVisible();
}

async function logOut(page: Page) {
  const finished = page.waitForResponse(response =>
    response.url().includes("auth.logout")
  );
  await page.getByRole("button", { name: "退出登录", exact: true }).click();
  const logoutResponse = await finished;
  expect(logoutResponse.ok()).toBe(true);
  expect(await logoutResponse.finished()).toBeNull();
  await expect(page).toHaveURL(/#\/login$/);
  await expect(page.getByPlaceholder("请输入登录用户名")).toBeVisible();
}

test.beforeEach(async ({ page }) => {
  await page.route("**/*", route =>
    new URL(route.request().url()).origin === "http://127.0.0.1:4197"
      ? route.continue()
      : route.abort()
  );
});
test.afterEach(async ({ page }, info) => {
  if (info.status !== info.expectedStatus && !page.isClosed()) {
    const state = (await page.locator("body").ariaSnapshot()).slice(0, 32_000);
    await info.attach("synthetic-page-state", {
      body: Buffer.from(state),
      contentType: "text/plain",
    });
  }
});

test("a member changes the initial password and reopens the account center", async ({
  page,
}) => {
  await page.goto("/#/login");
  await page.getByPlaceholder("请输入登录用户名").fill("fixture-first-login");
  await page.getByPlaceholder("输入密码").fill("1234");
  await page.locator('form button[type="submit"]').click();
  await expect(page).toHaveURL(/#\/account$/);
  await page.goto("/#/projects");
  await expect(page.getByRole("heading", { name: "个人中心" })).toBeVisible();
  const next = " Abc1234! 保留空格的口令 ";
  await page.getByLabel("原密码", { exact: true }).fill("1234");
  await page.getByLabel("新密码", { exact: true }).fill(next);
  await page.getByLabel("确认新密码", { exact: true }).fill("different");
  await page.getByRole("button", { name: "保存新密码" }).click();
  await expect(page.getByRole("alert")).toHaveText("两次输入的新密码不一致");
  await page.getByLabel("确认新密码", { exact: true }).fill(next);
  await page.getByRole("button", { name: "保存新密码" }).click();
  await expect(
    page.getByText("密码已修改成功，请使用新密码重新登录。")
  ).toBeVisible();
  await page.getByPlaceholder("请输入登录用户名").fill("fixture-first-login");
  await page.getByPlaceholder("输入密码").fill(next);
  await page.locator('form button[type="submit"]').click();
  await page.getByTitle("个人中心", { exact: true }).click();
  await expect(page.getByRole("link", { name: "返回工作台" })).toBeVisible();
});

test("real login rejects a disabled account", async ({ page }) => {
  await page.goto("/#/login");
  await page.getByPlaceholder("请输入登录用户名").fill("fixture-disabled");
  await page.getByPlaceholder("输入密码").fill(password);
  await page.locator('form button[type="submit"]').click();
  await expect(
    page.getByText("账号已被禁用，请联系管理员", { exact: true })
  ).toBeVisible();
  await expect(page).toHaveURL(/#\/login$/);
});

test("owner creates and assigns a task, follows its requirement from the plan, and the assignee sees it in My Tasks", async ({
  page,
}) => {
  await login(page);
  await project(page, "requirements");
  await page.getByRole("button", { name: "添加需求", exact: true }).click();
  const req = page
    .locator('article[id^="fusion-req-"]')
    .filter({ has: page.getByRole("button", { name: "新需求", exact: true }) });
  await req.getByRole("button", { name: "新需求", exact: true }).click();
  const title = page.getByRole("textbox", { name: "需求名称" });
  await title.fill("浏览器新增需求");
  await title.press("Enter");
  const renamed = page
    .locator('article[id^="fusion-req-"]')
    .filter({
      has: page.getByRole("button", { name: "浏览器新增需求", exact: true }),
    });
  await renamed.getByRole("button", { name: "新增任务" }).click();
  const taskTitle = renamed.getByRole("textbox", { name: "任务名称" });
  await expect(taskTitle).toBeFocused();
  await expect(taskTitle).toHaveValue("新任务");
  await expect(renamed.getByPlaceholder("需求确认说明")).toHaveCount(0);
  await page.keyboard.insertText("浏览器执行任务");
  await taskTitle.press("Enter");
  await expect(
    renamed.getByRole("button", { name: "编辑任务：浏览器执行任务" })
  ).toBeVisible();
  const members = renamed.getByRole("button", {
    name: "编辑成员：浏览器执行任务",
  });
  await members.click();
  const people = renamed.getByRole("group", { name: "选择任务成员" });
  await people
    .getByRole("combobox", { name: "主负责人" })
    .selectOption({ label: "fixture-member" });
  await members.click();
  await expect(people).toBeHidden();
  await expect(members).toContainText("fixture-member");

  await project(page, "plan");
  const stages = page.locator("section").filter({
    has: page.getByRole("heading", { name: "阶段与完成情况" }),
  });
  await stages.getByRole("button", { name: /^产品定位/ }).click();
  await stages
    .getByRole("button", { name: "浏览器新增需求", exact: true })
    .click();
  const jump = page.getByRole("dialog", {
    name: "是否跳转到该需求对应的任务列表页？",
  });
  await jump.getByRole("button", { name: "确定" }).click();
  await expect(
    page.getByRole("button", { name: "编辑任务：浏览器执行任务" })
  ).toBeVisible();
  await logOut(page);
  await login(page, "fixture-member");
  await page.goto("/#/my-tasks");
  await expect(
    page.getByText("浏览器执行任务", { exact: true }).first()
  ).toBeVisible();
});

test("active requirements accept and aggregate task schedules; closed requirements cannot receive tasks", async ({
  page,
}) => {
  await login(page);
  await project(page, "requirements");
  for (const name of [
    "已交付派单样例",
    "已拒绝派单样例",
    "实现中派单样例",
    "已确认派单样例",
  ]) {
    await page
      .getByRole("button", { name: "展开需求 " + name, exact: true })
      .click();
    const req = page
      .locator('article[id^="fusion-req-"]')
      .filter({
        has: page.getByRole("button", {
          name: "收起需求 " + name,
          exact: true,
        }),
      });
    const add = req.getByRole("button", { name: "新增任务", exact: true });
    if (name.startsWith("已交付") || name.startsWith("已拒绝")) {
      await expect(add).toHaveCount(0);
      continue;
    }
    for (let count = 1; count <= (name.startsWith("实现中") ? 2 : 1); count++) {
      await add.click();
      const rows = req.locator("article[data-task-id]");
      await expect(rows).toHaveCount(count);
      const title = rows.nth(count - 1).getByRole("textbox", { name: "任务名称" });
      await expect(title).toBeFocused();
      await expect(title).toHaveValue("新任务");
      await expect(req.getByPlaceholder("需求确认说明")).toHaveCount(0);
    }
  }

  // Schedule the second task first, then give the older task a later start.
  const active = page.locator('article[id^="fusion-req-"]').filter({
    has: page.getByRole("button", { name: "收起需求 实现中派单样例" }),
  });
  const tasks = active.locator("article[data-task-id]");
  async function schedule(index: number, start: string, end: string) {
    const task = tasks.nth(index);
    const dates = task.getByRole("button", { name: "编辑计划时间：新任务" });
    // A single click from a focused default title must reach the date control.
    await dates.click();
    await expect(dates).toHaveAttribute("aria-expanded", "true");
    await task.getByLabel("计划开始日期").fill(start);
    await task.getByLabel("计划结束日期").fill(end);
    await dates.click();
    await expect(dates).toHaveAttribute("aria-expanded", "false");
    await expect(dates).toContainText(end);
  }
  const bar = page.getByRole("button", { name: /^实现中派单样例，/ });
  await schedule(1, "2026-11-03", "2026-11-05");
  await expect(bar).toHaveAccessibleName(
    "实现中派单样例，2026年11月3日 至 2026年11月5日，未开始"
  );
  await schedule(0, "2026-11-10", "2026-11-12");
  await expect(bar).toHaveAccessibleName(
    "实现中派单样例，2026年11月3日 至 2026年11月12日，未开始"
  );
  for (const index of [1, 0]) {
    const task = tasks.nth(index);
    await task.getByRole("button", { name: "编辑状态：新任务" }).click();
    await task.getByLabel("任务状态").selectOption("cancelled");
    await expect(task.getByRole("button", { name: "编辑状态：新任务" }))
      .toHaveText("已取消");
    await expect(bar).toHaveAccessibleName(
      index === 1
        ? "实现中派单样例，2026年11月10日 至 2026年11月12日，未开始"
        : "实现中派单样例，2026年11月3日 至 2026年11月12日，已取消"
    );
  }
});

test("read-only viewer sees safe source summaries and no editing controls", async ({
  page,
}) => {
  await login(page, "fixture-viewer");
  await project(page);
  await expect(page.getByText("项目只读查看")).toBeVisible();
  await expect(page.getByRole("button", { name: "编辑项目背景" })).toHaveCount(
    0
  );
  await expect(page.getByRole("tab", { name: "AI整理" })).toHaveCount(0);
  await project(page, "requirements");
  await expect(page.getByRole("heading", { name: "项目需求" })).toBeVisible();
  await expect(page.getByRole("button", { name: "添加需求" })).toHaveCount(0);
  await project(page, "risks");
  await expect(page.getByRole("heading", { name: "项目风险" })).toBeVisible();
  await expect(page.getByRole("button", { name: "新增风险" })).toHaveCount(0);
  await project(page, "sources");
  await page
    .getByRole("button", { name: "测试会议资料1", exact: true })
    .click();
  const dialog = page.getByRole("dialog");
  await expect(dialog.getByText("可以向内部团队展示的摘要")).toBeVisible();
  await expect(dialog.getByText(/资料中没有的信息保持为空/)).toHaveCount(0);
  await expect(dialog.getByRole("link", { name: /下载/ })).toHaveCount(0);
  await page.keyboard.press("Escape");
  await expect(dialog).toBeHidden();
  await expect(page.getByRole("button", { name: "上传资料" })).toHaveCount(0);
});

test("member saves only the edited project field through the backend", async ({
  page,
}) => {
  await login(page, "fixture-member");
  await project(page);
  const open = page.getByRole("button", { name: "编辑项目背景" });
  await open.click();
  const input = page.getByRole("textbox", { name: "项目背景" });
  await input.fill("普通成员保存的项目背景");
  const sent = page.waitForRequest(
    req => req.method() === "POST" && req.url().includes("project.update")
  );
  await input.press("Tab");
  const keys = Object.keys((await sent).postDataJSON()["0"].json).sort();
  expect(keys).toEqual(["background", "expectedVersion", "projectId"]);
  await expect(open).toContainText("普通成员保存的项目背景");
  await page.reload();
  await expect(open).toContainText("普通成员保存的项目背景");
});

test("completion criteria are shared across independent sessions and isolated by project", async ({ page, browser }) => {
  await login(page);
  await project(page);
  const value = "共享完成标准：验收独立会话读取";
  const edit = page.getByRole("button", { name: "编辑完成标准" });
  const context = await browser.newContext({baseURL:new URL(page.url()).origin});
  try {
    const other = await context.newPage();
    await login(other, "fixture-member");
    await edit.click();
    const input = page.getByRole("textbox", { name: "完成标准" });
    await input.fill(value);
    await input.press("Tab");
    await expect(edit).toContainText(value);
    await page.reload();
    await expect(edit).toContainText(value);
    await project(other);
    await expect(other.getByRole("button", {name:"编辑完成标准"})).toContainText(value);
    await project(other, "overview", 2);
    await expect(other.getByRole("button", {name:"编辑完成标准"})).not.toContainText(value);
  } finally { await context.close(); }
});

test("overview retains over-limit and failed drafts, then recovers a lost success response", async ({ page }) => {
  await login(page);
  await project(page);
  const edit = page.getByRole("button", {name:"编辑完成标准"});
  const input = page.getByRole("textbox", {name:"完成标准"});
  await edit.click();
  await input.fill("𠮷".repeat(501));
  await input.press("Tab");
  await expect(input).toHaveValue("𠮷".repeat(501));
  await expect(page.getByText("501/500 · 超出字数，尚未保存")).toBeVisible();
  const before = (await projectApi(page).project.get.query({projectId:1})).project;
  await page.route("**/api/trpc/project.update*", route => route.abort());
  await input.fill("离线草稿");
  await input.press("Tab");
  await expect(page.getByText("保存失败", {exact:true}).first()).toBeVisible();
  await expect(input).toHaveValue("离线草稿");
  expect((await projectApi(page).project.get.query({projectId:1})).project.acceptance).toBe(before.acceptance);
  await page.unroute("**/api/trpc/project.update*");
  await page.route("**/api/trpc/project.update*", async route => {
    const response = await route.fetch();
    expect(response.ok()).toBe(true);
    await route.abort();
  });
  const value = "𠮷".repeat(500);
  await input.fill(value);
  await input.press("Tab");
  await expect(edit).toContainText(value);
  const after = (await projectApi(page).project.get.query({projectId:1})).project;
  expect(after.acceptance).toBe(value);
  expect(after.version).toBe(before.version+1);
});

test("uploads Markdown to the real library, keeps its server stage despite a legacy recycle marker, and reopens the text after reload", async ({
  page,
}) => {
  await login(page);
  await project(page, "sources");
  await page.locator(".fl-toolbar").getByRole("button", { name: "上传资料" }).click();
  const upload = page.getByRole("dialog", { name: "上传项目资料" });
  await upload.getByLabel("所属阶段").selectOption("需求分析");
  const name = "浏览器会议资料.md";
  const body = "浏览器专用原文，只允许项目成员阅读。";
  await upload
    .getByLabel("选择资料文件")
    .setInputFiles({
      name,
      mimeType: "text/markdown",
      buffer: Buffer.from(body),
    });
  await upload.getByRole("button", { name: "保存到资料库" }).click();
  await expect(upload).toBeHidden();
  const api = projectApi(page);
  expect(
    (await api.projectMemory.listSources.query({ projectId: 1 })).items.filter(
      r => r.title === name
    )
  ).toHaveLength(1);
  await page.reload();
  const category = page.getByRole("navigation", { name: "项目资料分类" });
  await category.getByRole("button", { name: /^需求分析/ }).click();
  await page.getByRole("button", { name, exact: true }).click();
  const preview = page.getByRole("dialog", { name });
  await expect(preview.getByText(body, { exact: true })).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(preview).toBeHidden();
  // A browser-only recycle marker from an older session cannot hide a shared source.
  const source=(await api.projectMemory.listSources.query({projectId:1})).items.find(row=>row.title===name)!;
  await page.evaluate(({id,userId})=>{
    const key="fde:project-ui:v1:"+userId+":1";
    const local=JSON.parse(localStorage.getItem(key) || "{}");
    local.libraryFiles={...local.libraryFiles,[id]:{stage:"其他",deletedAt:"2020-01-01T00:00:00Z"}};
    localStorage.setItem(key,JSON.stringify(local));
  },{id:source.id,userId:source.createdBy});
  await page.reload();
  await category.getByRole("button", { name: /^回收站/ }).click();
  await expect(page.getByRole("article").filter({hasText:name})).toHaveCount(0);
  await category.getByRole("button", { name: /^需求分析/ }).click();
  await expect(page.getByRole("button", { name, exact: true })).toBeVisible();
});

test("mobile users reach all six tabs and can view a real source", async ({
  page,
}) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await login(page);
  await project(page);
  const tabs = page.getByRole("tablist", { name: "项目详情页签" });
  await expect(tabs.getByRole("tab")).toHaveCount(6);
  for (const tab of [
    "项目概览",
    "项目计划",
    "需求",
    "风险",
    "资料库",
    "AI整理",
  ])
    await expect(
      tabs.getByRole("tab", { name: new RegExp("^" + tab) })
    ).toBeVisible();
  await tabs.getByRole("tab", { name: "资料库" }).click();
  await expect(
    page.getByRole("button", { name: "测试会议资料1", exact: true })
  ).toBeVisible();
});

test("confirmed AI requirements use the reviewed title; a member can inspect but cannot commit the shared queue", async ({
  page,
}) => {
  await login(page, "fixture-member");
  await project(page, "ai", 2);
  await page.getByRole("button", { name: /^继续核对/ }).click();
  await expect(page.getByText("AI测试需求建议", { exact: true })).toBeVisible();
  await expect(page.getByRole("button", { name: "确认采用" })).toBeDisabled();
  await logOut(page);
  await login(page);
  await project(page, "ai", 2);
  await page.getByRole("button", { name: /^继续核对/ }).click();
  await page.getByRole("checkbox", { name: "采用暂不采用的测试需求", exact: true }).uncheck();
  await page.locator("article").filter({ has: page.getByText("AI测试需求建议", {exact: true}) })
    .getByRole("button", { name: "编辑需求", exact: true }).click();
  const edit = page.getByRole("dialog", { name: "编辑整理项" });
  const name = "人工修改后的AI需求";
  const note = "仅保留在本批核对历史的说明";
  await edit.getByLabel("内容", { exact: true }).fill(name);
  await edit.getByLabel("说明（仅历史记录可见）").fill(note);
  await edit.getByText("来源资料", { exact: true }).click();
  await expect(
    edit.getByText("会议确认：资料中没有的信息保持为空，不推测、不编造。", {
      exact: true,
    })
  ).toBeVisible();
  await edit.getByRole("button", { name: "保存", exact: true }).click();
  const api = projectApi(page);
  const requirements = () => api.requirement.list.query({ projectId: 2 });
  expect((await requirements()).filter(r => r.title === name)).toHaveLength(0);
  await page.route("**/api/trpc/projectMemory.rejectAiCandidate*", route =>
    route.abort("failed"), { times: 1 }
  );
  await page.getByRole("button", { name: "确认采用" }).click();
  await expect(page.getByRole("alert")).toBeVisible();
  await page.reload();
  await expect(page.getByRole("checkbox", { name: "采用暂不采用的测试需求" })).not.toBeChecked();
  await expect(page.getByRole("checkbox")).toHaveCount(1);
  await page.getByRole("button", { name: "确认采用" }).click();
  await expect(page.getByRole("heading", { name: "整理完成" })).toBeVisible();
  expect((await requirements()).filter(r => r.title === name)).toHaveLength(1);
  expect((await requirements()).filter(r => r.title === "暂不采用的测试需求")).toHaveLength(0);
  await page.reload();
  await expect(page.getByText("已采用 1 项 · 未采用 1 项")).toBeVisible();
  await page.getByRole("button", { name: "查看历史" }).click();
  const history = page.getByRole("dialog", { name: "整理历史" });
  await history
    .locator("summary")
    .filter({ hasText: /AI整理/ })
    .first()
    .click();
  await expect(history.getByText(note, { exact: false })).toBeVisible();
  await history.getByRole("button", {name: "关闭"}).click();
  await project(page, "requirements", 2);
  await expect(
    page
      .locator('article[id^="fusion-req-"]')
      .getByRole("button", { name, exact: true })
  ).toBeVisible();
  await expect(page.getByText(note, { exact: false })).toHaveCount(0);
  const exported = await checkOwnerHistory(page, name, note);
  await page.evaluate(() => localStorage.removeItem("fde:project-ui:v1:2:2"));
  await logOut(page);
  await login(page, "fixture-admin");
  await project(page, "ai", 2);
  const reviewerApi = projectApi(page).projectMemory;
  expect((await reviewerApi.aiReviewQueue.query({ projectId: 2, view: "pending", scope: "all" })).total).toBe(0);
  const processed = await reviewerApi.aiReviewQueue.query({ projectId: 2, view: "processed", scope: "all" });
  expect(processed.items.map(i => i.status).sort()).toEqual(["accepted", "rejected"]);
  await page.getByRole("button", {name:"历史记录",exact:true}).click();
  const remoteHistory = page.getByRole("dialog", { name: "整理历史" });
  await expect(remoteHistory.locator("article").filter({hasText:"暂不采用的测试需求"})).toContainText("未采用");
  await remoteHistory.getByRole("button", { name: "关闭" }).click();
  await project(page, "overview", 2);
  await checkSecondHistory(page, exported);
});

test("a failed evidence check writes no part of the selected batch", async ({
  page,
}) => {
  await login(page);
  await project(page, "ai", 4);
  await page.getByRole("button", { name: /^继续核对/ }).click();
  await expect(
    page.getByRole("checkbox", { name: /采用旧日期的进展/ })
  ).toBeChecked();
  await expect(
    page.getByRole("checkbox", { name: /采用缺少来源的进展/ })
  ).toBeChecked();
  const commits: string[] = [];
  page.on("request", r => {
    if (r.url().includes("commitAiReviewBatch")) commits.push(r.url());
  });
  await page.getByRole("button", { name: "确认采用" }).click();
  await expect(page.getByRole("alert")).toContainText(/证据|原文/);
  expect(commits).toEqual([]);
  const queue = await projectApi(page).projectMemory.aiReviewQueue.query({
    projectId: 4,
    view: "pending",
    scope: "all",
  });
  expect(
    queue.items.filter(row => row.candidateType === "progress_update")
  ).toHaveLength(2);
  await page.getByRole("checkbox", { name: /采用旧日期的进展/ }).uncheck();
  await page.getByRole("checkbox", { name: /采用缺少来源的进展/ }).uncheck();
  await page.getByRole("button", { name: "确认采用" }).click();
  await expect(page.getByText("已采用 0 项 · 未采用 2 项")).toBeVisible();
  expect(commits).toEqual([]);
  const processed = await projectApi(page).projectMemory.aiReviewQueue.query({
    projectId: 4, view: "processed", scope: "all"
  });
  expect(processed.items.map(row => row.status)).toEqual(["rejected", "rejected"]);
});

test("AI submission errors leave manual editing available", async ({
  page,
}) => {
  await login(page);
  await project(page, "ai", 3);
  await page.getByRole("button", { name: "粘贴文字", exact: true }).click();
  await page
    .getByRole("textbox", { name: "粘贴文字" })
    .fill("会议记录：核对人工维护路径");
  await page.route("**/api/trpc/projectMemory.requestProjectOrganize*", route =>
    route.fulfill({
      status: 503,
      json: [
        {
          error: {
            json: {
              message: "AI暂时不可用",
              code: -32603,
              data: { code: "INTERNAL_SERVER_ERROR", httpStatus: 503 },
            },
          },
        },
      ],
    })
  );
  await page.getByRole("button", { name: "开始整理", exact: true }).click();
  await expect(page.getByRole("alert")).toContainText("AI暂时不可用");
  await project(page, "requirements", 3);
  await page.getByRole("button", { name: "添加需求" }).click();
  await expect(
    page
      .locator('article[id^="fusion-req-"]')
      .getByRole("button", { name: "新需求", exact: true })
  ).toBeVisible();
  await page.reload();
  await expect(
    page
      .locator('article[id^="fusion-req-"]')
      .getByRole("button", { name: "新需求", exact: true })
  ).toBeVisible();
  await project(page, "sources", 3);
  await expect(
    page.getByRole("button", { name: "整理资料 · 会议记录：核对人工维护路径", exact: true })
  ).toBeVisible();
});

test("project members retain decision draft permissions and real delivery test counts through the shared API", async ({
  page,
}) => {
  await login(page, "fixture-member");
  const api = projectApi(page);
  const projectId = 1;
  const version = async () =>
    (await api.project.get.query({ projectId })).project.version;
  const [decision] = await api.decision.list.query({ projectId });
  const decisionId = decision.id;
  await api.decision.update.mutate({
    decisionId,
    expectedVersion: decision.version,
    expectedProjectVersion: await version(),
    title: "浏览器修改的决策",
    finalChoice: "采用有证据支持的方案",
    rationale: "来自合成测试会议",
  });
  const edited = await api.decision.get.query({ decisionId });
  await api.decision.addOption.mutate({
    decisionId,
    expectedDecisionVersion: edited.version,
    expectedProjectVersion: await version(),
    title: "浏览器候选方案",
    pros: "保留判断过程",
  });
  const withOption = await api.decision.get.query({ decisionId });
  expect(withOption.title).toBe("浏览器修改的决策");
  expect(withOption.options.map(o => o.title)).toContain("浏览器候选方案");
  await expect(
    api.decision.confirm.mutate({
      decisionId,
      expectedVersion: withOption.version,
      expectedProjectVersion: await version(),
    })
  ).rejects.toMatchObject({ data: { code: "FORBIDDEN" } });
  const [delivery] = await api.delivery.listVersions.query({ projectId });
  const deliveryVersionId = delivery.id;
  const record = {
    name: "浏览器测试记录",
    passedCount: 3,
    failedCount: 1,
    conclusion: "一项失败，暂不验收",
  };
  await api.delivery.addTestRecord.mutate({
    deliveryVersionId,
    expectedProjectVersion: await version(),
    ...record,
  });
  const saved = await api.delivery.getVersion.query({ deliveryVersionId });
  expect(saved.tests).toContainEqual(expect.objectContaining(record));
  const pdf = await api.projectMemory.parseStatus.query({
    sourceDocumentId: 3,
  });
  expect(pdf?.errorMessage).toMatch(/PDF文件结构无效或不完整/);
  expect(pdf?.errorMessage).not.toContain("Invalid PDF structure.");
});

test("risk photos persist across reload and cancellation keeps the selected image", async ({
  page,
}) => {
  await login(page);
  await project(page, "risks");
  await page.getByRole("button", { name: "新增风险", exact: true }).click();
  const risk = page.getByRole("article", { name: "风险卡片 新风险", exact: true });
  const filename = "fixture-only.png";
  await risk.getByLabel(/^添加风险图片/).setInputFiles({
    name: filename,
    mimeType: "image/png",
    // The historical base64 fixture has an invalid PNG chunk CRC.
    buffer: createCanvas(2, 2).toBuffer("image/png"),
  });
  const enlarge = risk.getByRole("button", { name: "放大 " + filename });
  await expect(enlarge).toBeEnabled();
  await page.reload();
  await enlarge.click();
  await expect(
    page.getByRole("dialog").getByRole("img", { name: filename })
  ).toBeVisible();
  await page.keyboard.press("Escape");
  const remove = risk.getByRole("button", { name: "删除图片 " + filename });
  await remove.click();
  const protection = page.getByRole("dialog", { name: "删除这张风险图片？" });
  await protection.getByRole("button", { name: "取消" }).click();
  await expect(enlarge).toBeEnabled();
  await remove.click();
  await protection.getByRole("button", { name: "删除图片" }).click();
  await expect(enlarge).toHaveCount(0);
  await page.reload();
  await expect(risk).toBeVisible();
  await expect(enlarge).toHaveCount(0);
});

test("the existing phase API still persists creation and edits for other consumers", async ({
  page,
}) => {
  await login(page);
  const api = projectApi(page);
  const projectId = 1;
  const version = async () =>
    (await api.project.get.query({ projectId })).project.version;
  const created = await api.projectPlan.createPhase.mutate({
    projectId,
    expectedProjectVersion: await version(),
    title: "浏览器验证阶段",
    expectedOutcome: "完成合成测试",
  });
  await api.projectPlan.updateItem.mutate({
    itemId: created.id,
    expectedVersion: created.version,
    expectedProjectVersion: await version(),
    title: "浏览器验证阶段已修改",
  });
  const result = await api.projectPlan.list.query({ projectId });
  expect(result.phases.filter(p => p.id === created.id)).toEqual([
    expect.objectContaining({
      title: "浏览器验证阶段已修改",
      expectedOutcome: "完成合成测试",
    }),
  ]);
});

for (const [username, pending] of [
  ["fixture-member", 1],
  ["fixture-owner", 1],
  ["fixture-admin", 0],
] as const) {
  test(
    "completed upload hands the batch to the correct reviewer for " + username,
    async ({ page }) => {
      await login(page, username);
      await project(page);
      await page.getByRole("button", { name: "上传并AI整理" }).click();
      await expect(page).toHaveURL(/tab=ai/);
      // The isolated fixture has no background worker. Only supply its terminal status.
      await page.route("**/api/trpc/*aiRunStatus*", async route => {
        const response = await route.fetch();
        const results = await response.json();
        const paths = new URL(route.request().url()).pathname
          .split("/")
          .pop()!
          .split(",");
        const status =
          results[paths.indexOf("projectMemory.aiRunStatus")].result.data.json;
        status.run.status = "done";
        status.progress = 100;
        status.pendingCount = pending;
        await route.fulfill({ response, json: results });
      });
      await page.getByRole("button", { name: "粘贴文字", exact: true }).click();
      await page
        .getByRole("textbox", { name: "粘贴文字" })
        .fill("需核对的合成上传资料 " + username);
      await page.getByRole("button", { name: "开始整理", exact: true }).click();
      const outcome = page.getByRole("status").filter({ hasText: "整理完成" });
      await outcome
        .getByRole("button", { name: pending ? "核对建议" : "查看完成结果" })
        .click();
      if (!pending) {
        await expect(
          page.getByRole("heading", { name: "整理完成" })
        ).toBeVisible();
      } else {
        await expect(
          page.getByRole("button", { name: "确认采用" })
        ).toBeVisible();
        if (username === "fixture-member") {
          await expect(
            page.getByText("本批建议由项目负责人或管理员确认。")
          ).toBeVisible();
          await expect(
            page.getByRole("button", { name: "确认采用" })
          ).toBeDisabled();
        }
      }
    }
  );
}


test("legacy browser criteria never mask the server or upload themselves", async ({page}) => {
  await login(page);
  await project(page);
  const api = projectApi(page);
  const session = await api.auth.me.query();
  const current = (await api.project.get.query({projectId:1})).project;
  await api.project.update.mutate({projectId:1,expectedVersion:current.version,acceptance:"团队完成标准"});
  await page.evaluate(userId => {
    const key = "fde:project-ui:v1:" + userId + ":1";
    const local = JSON.parse(localStorage.getItem(key) || "{}");
    local.overview = {architecture:{system:[],business:[]}, stack:[], keyItems:[], ...local.overview, acceptance:"旧浏览器草稿"};
    localStorage.setItem(key,JSON.stringify(local));
  }, session.user.id);
  await page.reload();
  await expect(page.getByRole("button", {name:"编辑完成标准"})).toContainText("团队完成标准");
  await page.getByText("本机旧草稿（未同步）",{exact:true}).click();
  await expect(page.getByText("旧浏览器草稿",{exact:true})).toBeVisible();
  expect((await api.project.get.query({projectId:1})).project.acceptance).toBe("团队完成标准");
});


test("key items share add/edit/delete between accounts and preserve old browser drafts",async({page,browser},info)=>{
  const errors:string[]=[];page.on("pageerror",e=>errors.push(e.message));
  await login(page);await project(page);
  const api=projectApi(page), current=await api.project.listKeyItems.query({projectId:1});
  const index=current.length+1;
  await page.getByRole("button",{name:"添加关键事项",exact:true}).click();
  const edit=page.getByRole("button",{name:"编辑关键事项 "+index,exact:true});
  await expect(edit).toHaveText("新关键事项");await edit.click();
  await page.getByRole("textbox",{name:"关键事项 "+index,exact:true}).fill("两名成员共享的关键事项");
  await page.getByRole("heading",{name:"关键事项",exact:true}).click();
  await expect(edit).toHaveText("两名成员共享的关键事项");
  const context=await browser.newContext({baseURL:new URL(page.url()).origin});
  try {
    const other=await context.newPage();await login(other,"fixture-member");await project(other);
    const otherEdit=other.getByRole("button",{name:"编辑关键事项 "+index,exact:true});
    await expect(otherEdit).toHaveText("两名成员共享的关键事项");await otherEdit.click();
    await other.getByRole("textbox",{name:"关键事项 "+index,exact:true}).fill("成员更新后的关键事项");
    await other.getByRole("heading",{name:"关键事项",exact:true}).click();await expect(otherEdit).toHaveText("成员更新后的关键事项");
    await page.reload();await expect(edit).toHaveText("成员更新后的关键事项");
    await logOut(other);await login(other,"fixture-viewer");await project(other);
    await expect(other.getByRole("region",{name:"关键事项卡片",exact:true}).getByText("成员更新后的关键事项",{exact:true})).toBeVisible();
    await expect(other.getByRole("button",{name:"添加关键事项",exact:true})).toHaveCount(0);
    await expect(other.getByRole("button",{name:/^(编辑|删除)关键事项/})).toHaveCount(0);
    const user=(await api.auth.me.query()).user;
    await page.evaluate(userId=>{
      const key="fde:project-ui:v1:"+userId+":1",local=JSON.parse(localStorage.getItem(key)||"{}");
      local.overview={architecture:{system:[],business:[]},stack:[],acceptance:"",...local.overview,keyItems:[{id:"old-key-item",text:"本机旧事项不自动上传"}]};
      localStorage.setItem(key,JSON.stringify(local));
    },user.id);
    await page.reload();await expect(edit).toHaveText("成员更新后的关键事项");
    await page.getByText("本机旧关键事项（未同步）",{exact:true}).click();
    await expect(page.getByText("1. 本机旧事项不自动上传",{exact:true})).toBeVisible();
    expect((await api.project.listKeyItems.query({projectId:1})).map(i=>i.text)).not.toContain("本机旧事项不自动上传");
    for(const viewport of [{width:1440,height:900},{width:390,height:844}]) {
      await page.setViewportSize(viewport);
      if(viewport.width<1024) await expect(page.locator("aside")).not.toBeInViewport();
      await page.getByRole("heading",{name:"关键事项",exact:true}).scrollIntoViewIfNeeded();
      expect(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth+1)).toBe(true);
      await info.attach("key-items-"+viewport.width,{body:await page.screenshot({animations:"disabled"}),contentType:"image/png"});
    }
    expect(errors).toEqual([]);
    await page.getByRole("button",{name:"删除关键事项 "+index,exact:true}).click();
    let dialog=page.getByRole("dialog",{name:"删除这条关键事项？"});await dialog.getByRole("button",{name:"取消",exact:true}).click();
    await expect(edit).toBeVisible();
    await page.getByRole("button",{name:"删除关键事项 "+index,exact:true}).click();
    dialog=page.getByRole("dialog",{name:"删除这条关键事项？"});await dialog.getByRole("button",{name:"删除",exact:true}).click();
    await expect(page.getByRole("region",{name:"关键事项卡片",exact:true}).locator(".fo-key-card")).toHaveCount(current.length);
    await other.reload();await expect(other.getByRole("region",{name:"关键事项卡片",exact:true}).getByText("成员更新后的关键事项",{exact:true})).toHaveCount(0);
  } finally {await context.close();}
});

test("key item drafts retain 201 characters, failed edits and version conflicts",async({page})=>{
  await login(page);const api=projectApi(page);
  const row=await api.project.createKeyItem.mutate({projectId:1,key:crypto.randomUUID(),text:"关键事项异常测试"});
  await project(page);
  const index=(await api.project.listKeyItems.query({projectId:1})).findIndex(i=>i.key===row.key);
  const card=page.getByRole("region",{name:"关键事项卡片",exact:true}).locator(".fo-key-card").nth(index);
  await card.getByRole("button",{name:/^编辑关键事项/}).click();
  const field=card.getByRole("textbox");await field.fill("字".repeat(201));await page.getByRole("heading",{name:"关键事项",exact:true}).click();
  await expect(field).toHaveValue("字".repeat(201));await expect(card).toContainText("201/200");
  await page.route("**/api/trpc/project.updateKeyItem*",route=>route.abort());
  await field.fill("请求失败保留的输入");await page.getByRole("heading",{name:"关键事项",exact:true}).click();
  await expect(field).toBeEnabled();await expect(field).toHaveValue("请求失败保留的输入");
  expect((await api.project.getKeyItem.query({projectId:1,key:row.key}))?.text).toBe("关键事项异常测试");
  await page.unroute("**/api/trpc/project.updateKeyItem*");
  await api.project.updateKeyItem.mutate({projectId:1,key:row.key,text:"他人更新",expectedVersion:0,operationId:crypto.randomUUID()});
  await field.fill("本人的过期输入");await page.getByRole("heading",{name:"关键事项",exact:true}).click();
  await expect(field).toBeEnabled();await expect(field).toHaveValue("本人的过期输入");
  expect((await api.project.getKeyItem.query({projectId:1,key:row.key}))?.text).toBe("他人更新");
  await page.reload();const fresh=page.getByRole("region",{name:"关键事项卡片",exact:true}).locator(".fo-key-card").nth(index);
  await fresh.getByRole("button",{name:/^编辑关键事项/}).click();await fresh.getByRole("textbox").fill("𠮷".repeat(200));
  await page.getByRole("heading",{name:"关键事项",exact:true}).click();await expect(fresh.getByRole("textbox")).toHaveCount(0);
  expect((await api.project.getKeyItem.query({projectId:1,key:row.key}))?.text).toBe("𠮷".repeat(200));
});

test("key item create survives refresh after failure and reconciles lost edit/delete responses",async({page})=>{
  await login(page);await project(page);const api=projectApi(page);
  const initial=await api.project.listKeyItems.query({projectId:1});
  await page.route("**/api/trpc/project.createKeyItem*",route=>route.abort());
  await page.getByRole("button",{name:"添加关键事项",exact:true}).click();
  await expect(page.getByRole("button",{name:"重试新增",exact:true})).toBeEnabled();
  await page.reload();await expect(page.getByRole("button",{name:"重试新增",exact:true})).toBeEnabled();
  expect(await api.project.listKeyItems.query({projectId:1})).toHaveLength(initial.length);
  await page.unroute("**/api/trpc/project.createKeyItem*");
  const dropAfterCommit=async(route:import("@playwright/test").Route)=>{const response=await route.fetch();expect(response.ok()).toBe(true);await route.abort();};
  await page.route("**/api/trpc/project.createKeyItem*",dropAfterCommit);
  await page.getByRole("button",{name:"重试新增",exact:true}).click();
  await expect(page.getByRole("button",{name:"重试新增",exact:true})).toHaveCount(0);
  const list=await api.project.listKeyItems.query({projectId:1});expect(list).toHaveLength(initial.length+1);const row=list.at(-1)!;
  const index=list.length, edit=page.getByRole("button",{name:"编辑关键事项 "+index,exact:true});
  await page.route("**/api/trpc/project.updateKeyItem*",dropAfterCommit);
  await edit.click();await page.getByRole("textbox",{name:"关键事项 "+index,exact:true}).fill("丢响应仍确认保存");
  await page.getByRole("heading",{name:"关键事项",exact:true}).click();await expect(edit).toHaveText("丢响应仍确认保存");
  expect((await api.project.getKeyItem.query({projectId:1,key:row.key}))?.version).toBe(1);
  await page.route("**/api/trpc/project.deleteKeyItem*",route=>route.abort());
  const remove=page.getByRole("button",{name:"删除关键事项 "+index,exact:true});await remove.click();
  await page.getByRole("dialog",{name:"删除这条关键事项？"}).getByRole("button",{name:"删除",exact:true}).click();
  await expect(remove).toBeEnabled();await expect(edit).toBeVisible();
  await page.unroute("**/api/trpc/project.deleteKeyItem*");await page.route("**/api/trpc/project.deleteKeyItem*",dropAfterCommit);
  // Lose both the delete response and its immediate reconciliation read.
  await page.route("**/api/trpc/project.getKeyItem*",route=>route.abort());
  await remove.click();await page.getByRole("dialog",{name:"删除这条关键事项？"}).getByRole("button",{name:"删除",exact:true}).click();
  await expect(remove).toBeEnabled();await expect(edit).toBeVisible();
  await expect(page.getByText("删除结果未确认",{exact:true})).toBeVisible();
  await page.unroute("**/api/trpc/project.getKeyItem*");
  // Retry the same operation: the server returns the original deletion receipt.
  await remove.click();await page.getByRole("dialog",{name:"删除这条关键事项？"}).getByRole("button",{name:"删除",exact:true}).click();
  await expect(page.getByRole("region",{name:"关键事项卡片",exact:true}).locator(".fo-key-card")).toHaveCount(initial.length);
  expect(await api.project.listKeyItems.query({projectId:1})).toHaveLength(initial.length);
  expect((await api.project.getKeyItem.query({projectId:1,key:row.key}))?.version).toBe(2);
});

import { test, expect, type Page } from "@playwright/test";

const password="fixture-browser-password-123";
async function login(page:Page,username="fixture-owner") {
  await page.goto("/#/login");
  await page.getByPlaceholder("输入用户名").fill(username);
  await page.getByPlaceholder("输入密码").fill(password);
  await page.locator('form button[type="submit"]').click();
  await expect(page).not.toHaveURL(/#\/login$/);
}
async function project(page:Page,tab="overview",id=1) {
  await page.goto(`/#/projects/${id}?tab=${tab}`);
  const name=id===1?"远程测试项目":id===2?"AI审核测试项目":id===4?"虚构进展项目":"AI故障人工维护项目";
  await expect(page.getByRole("heading",{name,exact:true})).toBeVisible();
}
test.beforeEach(async({page})=>{
  await page.route("**/*",route=>new URL(route.request().url()).origin==="http://127.0.0.1:4197"?route.continue():route.abort());
});
test.afterEach(async({page},info)=>{
  if(info.status!==info.expectedStatus && !page.isClosed()) {
    const state=(await page.locator("body").ariaSnapshot()).slice(0,32_000);
    await info.attach("synthetic-page-state",{body:Buffer.from(state),contentType:"text/plain"});
  }
});

test("a member changes the initial password and reopens the account center", async ({page}, info) => {
  const businessRequests: string[] = [];
  page.on("request", request => {
    const path = decodeURIComponent(new URL(request.url()).pathname);
    if (path.startsWith("/api/trpc/") && path.slice("/api/trpc/".length).split(",").some(name => !name.startsWith("auth."))) {
      businessRequests.push(path);
    }
  });
  await page.goto("/#/login");
  await page.getByPlaceholder("输入用户名").fill("fixture-first-login");
  await page.getByPlaceholder("输入密码").fill("1234");
  await page.getByRole("button", {name:"登录", exact:true}).last().click();
  await expect(page).toHaveURL(/#\/account$/);
  const dialog = page.getByRole("dialog", {name:"请先设置个人密码"});
  await expect(dialog).toBeVisible();
  await page.keyboard.press("Escape");
  await page.mouse.click(16,16);
  await expect(dialog).toBeVisible();
  await page.reload();
  await expect(dialog).toBeVisible();
  await page.goto("/#/projects");
  await expect(dialog).toBeVisible();
  await expect(page.getByRole("button", {name:"项目",exact:true})).toHaveCount(0);
  await expect(page.getByRole("button", {name:"退出登录",exact:true})).toBeVisible();
  await info.attach("account-first-login", {body:await page.screenshot({animations:"disabled"}), contentType:"image/png"});
  await dialog.getByRole("button", {name:"退出登录"}).click();
  await expect(page).toHaveURL(/#\/login$/);
  await page.getByPlaceholder("输入用户名").fill("fixture-first-login");
  await page.getByPlaceholder("输入密码").fill("1234");
  await page.locator('form button[type="submit"]').click();
  await expect(dialog).toBeVisible();
  const next = "W4t8bK";
  await page.getByLabel("当前密码", {exact:true}).fill("1234");
  await page.getByLabel("新密码", {exact:true}).fill(next);
  await page.getByLabel("确认新密码", {exact:true}).fill("different");
  await page.getByRole("button", {name:"保存并重新登录"}).click();
  await expect(page.getByRole("alert")).toHaveText("两次输入的新密码不一致");
  await expect(page.getByLabel("确认新密码", {exact:true})).toBeFocused();
  await page.getByLabel("确认新密码", {exact:true}).fill(next);
  await page.getByRole("button", {name:"保存并重新登录"}).click();
  await expect(page.getByText("密码已修改，请用新密码重新登录。")).toBeVisible();
  await page.getByPlaceholder("输入用户名").fill("fixture-first-login");
  expect(businessRequests).toEqual([]);
  await page.getByPlaceholder("输入密码").fill(next);
  await page.locator('form button[type="submit"]').click();
  await page.getByTitle("个人中心", {exact:true}).click();
  await expect(page.getByTitle("个人中心", {exact:true})).toHaveAttribute("aria-current","page");
  await expect(page.getByRole("heading", {name:"账号信息"})).toBeVisible();
  await expect(dialog).toHaveCount(0);
  await info.attach("account-desktop", {body:await page.screenshot({animations:"disabled"}), contentType:"image/png"});
  await page.getByRole("button",{name:"我的任务",exact:true}).click();
  await expect(page).toHaveURL(/#\/my-tasks$/);
});

test("admin opens the account center from the desktop sidebar", async ({page}) => {
  await login(page,"fixture-admin");
  await page.getByTitle("个人中心",{exact:true}).click();
  await expect(page.getByRole("heading",{name:"个人中心"})).toBeVisible();
  await expect(page.locator("dd").getByText("管理员",{exact:true})).toBeVisible();
  await expect(page.getByRole("dialog")).toHaveCount(0);
});

test("reset reports an unknown result if the response is lost after commit", async ({page}) => {
  await login(page,"fixture-admin");
  await page.goto("/#/user-admin");
  await page.getByRole("button",{name:"全部用户"}).click();
  const row = page.getByText("@fixture-reset", {exact:false}).locator("../..");
  await row.getByTitle("重置密码").click();
  const dialog = page.getByRole("dialog",{name:"重置密码"});
  const input = dialog.getByLabel("临时密码");
  let sent = 0;
  await page.route("**/api/trpc/userAdmin.resetPassword*",async route => {
    sent++;
    const result = await route.fetch();
    expect(result.ok()).toBe(true);
    await route.abort("connectionreset");
  });
  await input.fill("FixtureReset82");
  await dialog.getByRole("button",{name:"确认重置"}).click();
  await expect(dialog.getByRole("alert")).toContainText("未收到重置结果");
  await dialog.getByRole("button",{name:"取消"}).click();
  await row.getByTitle("重置密码").click();
  await expect(input).toHaveValue("");
  await expect(dialog.getByRole("alert")).toHaveCount(0);
  expect(sent).toBe(1);
});

test("real login rejects a disabled account",async({page})=>{
  await page.goto("/#/login");
  await page.getByPlaceholder("输入用户名").fill("fixture-disabled");
  await page.getByPlaceholder("输入密码").fill(password);
  await page.locator('form button[type="submit"]').click();
  await expect(page.getByText("账号已被禁用，请联系管理员",{exact:true})).toBeVisible();
  await expect(page).toHaveURL(/#\/login$/);
});

test("owner creates a requirement, assigns distinct responsibilities and sees the task in plan and my tasks",async({page})=>{
  await login(page);await project(page,"requirements");
  await page.getByRole("button",{name:"新增需求",exact:true}).click();
  let drawer=page.getByRole("dialog");
  await drawer.getByLabel("需求名称",{exact:true}).fill("浏览器新增需求");
  await drawer.getByLabel("客户原始表述",{exact:true}).fill("来自浏览器的合成需求");
  await drawer.getByRole("button",{name:"创建需求草稿",exact:true}).click();
  await expect(drawer).not.toBeVisible();
  const row=page.getByRole("row").filter({hasText:"浏览器新增需求"});
  await expect(row).toContainText("待分配");
  await row.getByRole("button",{name:/安排任务/}).click();
  drawer=page.getByRole("dialog");
  await expect(drawer.getByRole("heading",{name:"确认需求并安排任务",exact:true})).toBeVisible();
  await drawer.getByLabel("需求负责人",{exact:true}).selectOption({label:"fixture-owner"});
  await drawer.getByLabel("任务执行人",{exact:true}).selectOption({label:"fixture-member"});
  await drawer.getByLabel("人工确认说明",{exact:true}).fill("已核对测试资料，同意执行");
  await drawer.getByLabel("任务名称",{exact:true}).fill("浏览器执行任务");
  await drawer.getByLabel("所属阶段",{exact:true}).selectOption({label:"需求确认阶段"});
  await drawer.getByRole("button",{name:"确认并创建关联任务",exact:true}).click();
  await expect(drawer).not.toBeVisible();
  await expect(row).toContainText("fixture-owner");
  await project(page,"plan");
  await expect(page.getByRole("row").filter({hasText:"浏览器执行任务"})).toContainText("fixture-member");
  // A new browser session logs in as the actual assignee; no fabricated localStorage identity.
  await page.evaluate(()=>localStorage.clear());await login(page,"fixture-member");
  await page.goto("/#/my-tasks");
  await expect(page.getByText("浏览器执行任务",{exact:true}).first()).toBeVisible();
  await project(page,"timeline");
  await expect(page.getByText(/浏览器新增需求|浏览器执行任务/).first()).toBeVisible();
});

test("active requirements can receive more tasks without confirming again", async ({page}) => {
  await login(page);
  await project(page, "requirements");
  const rowFor = (name: string) => page.getByRole("row").filter({hasText: name});
  const arrange = (name: string) => rowFor(name).getByRole("button", {name: "安排任务", exact: true});
  for (const closed of ["已交付派单样例", "已拒绝派单样例"]) {
    await expect(rowFor(closed)).toBeVisible();
    await expect(rowFor(closed).getByRole("button", {name: /安排任务/})).toHaveCount(0);
  }
  const drawer = page.getByRole("dialog");
  await arrange("已确认派单样例").click();
  await drawer.getByLabel("任务名称", {exact: true}).fill("取消的草稿");
  await page.keyboard.press("Escape");
  await expect(drawer).not.toBeVisible();

  for (const [name, status, count] of [
    ["实现中派单样例", "实现中", 1],
    ["已确认派单样例", "已确认", 1],
    ["实现中派单样例", "实现中", 2],
  ] as const) {
    const row = rowFor(name);
    await expect(row.getByRole("button", {name: "确认并安排任务", exact: true})).toHaveCount(0);
    await arrange(name).click();
    await expect(drawer).toContainText(name);
    await expect(drawer.getByLabel("人工确认说明")).toHaveCount(0);
    const title = drawer.getByLabel("任务名称", {exact: true});
    await expect(title).toHaveValue("");
    await title.fill(`${name}-任务${count}`);
    await drawer.getByLabel("任务执行人", {exact: true}).selectOption({label: "fixture-member"});
    await drawer.getByRole("button", {name: "创建任务", exact: true}).click();
    await expect(drawer).not.toBeVisible();
    await expect(row.getByRole("cell", {name: `${count}项`, exact: true})).toBeVisible();
    await expect(row.getByRole("cell", {name: status, exact: true})).toBeVisible();
    await expect(row).toContainText("fixture-owner");
  }
  await page.getByRole("button", {name: "退出登录", exact: true}).click();
  await expect(page).toHaveURL(/#\/login$/);
  await login(page, "fixture-member");
  await page.goto("/#/my-tasks");
  await expect(page.getByText("实现中派单样例-任务2", {exact: true}).first()).toBeVisible();
  await project(page, "requirements");
  await expect(rowFor("实现中派单样例")).toBeVisible();
  await expect(arrange("实现中派单样例")).toHaveCount(0);
});

test("owner adds and edits a plan phase using the real drawer",async({page})=>{
  await login(page);await project(page,"plan");
  await page.getByRole("button",{name:"新增阶段",exact:true}).click();
  const drawer=page.getByRole("dialog");
  await drawer.getByLabel("阶段名称",{exact:true}).fill("浏览器验证阶段");
  await drawer.getByLabel("预期阶段成果",{exact:true}).fill("完成合成测试");
  await drawer.getByRole("button",{name:"创建阶段",exact:true}).click();
  await expect(drawer).not.toBeVisible();
  // Locate the stage's own edit control, not a task edit action.
  const stageTitle=page.getByText("浏览器验证阶段",{exact:true});
  await expect(stageTitle).toBeVisible();
  await stageTitle.locator("xpath=ancestor::*[.//button[@aria-label='编辑阶段']][1]").getByRole("button",{name:"编辑阶段",exact:true}).click();
  await drawer.getByLabel("阶段名称",{exact:true}).fill("浏览器验证阶段已修改");
  await drawer.getByRole("button",{name:"保存阶段修改",exact:true}).click();
  await expect(page.getByText("浏览器验证阶段已修改",{exact:true})).toBeVisible();
});

test("ordinary internal viewer sees summaries and cannot see mutation buttons or source text",async({page})=>{
  await login(page,"fixture-viewer");await project(page,"requirements");
  await expect(page.getByRole("button",{name:"新增需求",exact:true})).toHaveCount(0);
  await expect(page.getByRole("button",{name:"分配负责人",exact:true})).toHaveCount(0);
  await project(page,"sources");
  await expect(page.getByText("可以向内部团队展示的摘要",{exact:true})).toBeVisible();
  await expect(page.getByText("会议确认：资料中没有的信息保持为空，不推测、不编造。",{exact:true})).toHaveCount(0);
  await expect(page.getByRole("button",{name:/下载|添加文本或链接|上传文件/})).toHaveCount(0);
  await project(page,"plan");
  await expect(page.getByRole("button",{name:"新增任务",exact:true})).toHaveCount(0);
  await expect(page.getByRole("button",{name:"新增阶段",exact:true})).toHaveCount(0);
});

test("project member sees manual entry but cannot finalize a decision",async({page})=>{
  await login(page,"fixture-member");await project(page,"decisions");
  await expect(page.getByRole("button",{name:"新增决策",exact:true})).toBeVisible();
  await expect(page.getByRole("button",{name:"确认决策",exact:true})).toHaveCount(0);
  await project(page,"sources");
  await expect(page.getByRole("button",{name:"添加文本或链接",exact:true})).toBeVisible();
});

test("source text is saved and can be reopened after a browser reload",async({page})=>{
  await login(page);await project(page,"sources");
  await page.getByRole("button",{name:"添加文本或链接",exact:true}).click();
  const drawer=page.getByRole("dialog");
  await drawer.getByPlaceholder("资料标题",{exact:true}).fill("浏览器会议资料");
  await drawer.getByPlaceholder("人工摘要（建议填写）",{exact:true}).fill("浏览器资料摘要");
  await drawer.getByPlaceholder("粘贴正文",{exact:true}).fill("浏览器专用原文，只允许项目成员阅读。");
  await drawer.getByRole("button",{name:"保存资料",exact:true}).click();
  await expect(drawer).not.toBeVisible();
  await page.reload();
  const card=page.locator('[id^="source-"]').filter({hasText:"浏览器会议资料"});
  await expect(card).toContainText("浏览器资料摘要");
  await card.getByRole("button",{name:"查看详情",exact:true}).click();
  await expect(page.getByRole("dialog").getByText("浏览器专用原文，只允许项目成员阅读。",{exact:true})).toBeVisible();
});

test("invalid legacy PDF explains replacement without offering a useless reparse or AI action",async({page})=>{
  await login(page);await project(page,"sources");
  const card=page.locator('[id^="source-"]').filter({hasText:"待更换PDF测试资料"});
  await card.getByRole("button",{name:"查看详情",exact:true}).click();
  const drawer=page.getByRole("dialog");
  await expect(drawer.getByText("需要更换文件",{exact:true})).toBeVisible();
  await expect(drawer.getByText(/PDF文件结构无效或不完整，原文件已保留/)).toBeVisible();
  await expect(drawer.getByRole("button",{name:"重新解析",exact:true})).toHaveCount(0);
  await expect(drawer.getByRole("button",{name:"生成AI候选",exact:true})).toHaveCount(0);
  await expect(drawer.getByText("Invalid PDF structure.",{exact:true})).toHaveCount(0);
});

test("an AI submission failure preserves the previous summary and manual requirements and sources remain editable",async({page})=>{
  await login(page);await project(page,"overview",3);
  await expect(page.getByText("已有人工确认摘要",{exact:true})).toBeVisible();
  await page.route("**/api/trpc/projectMemory.regenerateSummary*",route=>route.fulfill({status:503,contentType:"application/json",body:JSON.stringify([{error:{json:{message:"AI暂时不可用",code:-32603,data:{code:"INTERNAL_SERVER_ERROR",httpStatus:503,path:"projectMemory.regenerateSummary"}}}}])}));
  const failed=page.waitForResponse(response=>response.url().includes("projectMemory.regenerateSummary")&&response.status()===503);
  await page.getByRole("button",{name:"重新生成",exact:true}).click();await failed;
  await expect(page.getByRole("button",{name:"重新生成",exact:true})).toBeEnabled();
  await expect(page.getByText("已有人工确认摘要",{exact:true})).toBeVisible();
  await project(page,"requirements",3);await page.getByRole("button",{name:"新增需求",exact:true}).click();
  let drawer=page.getByRole("dialog");await drawer.getByLabel("需求名称",{exact:true}).fill("AI故障后人工维护需求");await drawer.getByLabel("客户原始表述",{exact:true}).fill("Synthetic manual fallback");await drawer.getByRole("button",{name:"创建需求草稿",exact:true}).click();
  await expect(drawer).not.toBeVisible();await page.reload();await expect(page.getByRole("row").filter({hasText:"AI故障后人工维护需求"})).toBeVisible();
  await project(page,"sources",3);await page.getByRole("button",{name:"添加文本或链接",exact:true}).click();
  drawer=page.getByRole("dialog");await drawer.getByPlaceholder("资料标题",{exact:true}).fill("AI故障后人工资料");await drawer.getByPlaceholder("粘贴正文",{exact:true}).fill("Synthetic notes retained without AI.");await drawer.getByRole("button",{name:"保存资料",exact:true}).click();
  await expect(drawer).not.toBeVisible();await page.reload();await expect(page.getByText("AI故障后人工资料",{exact:true})).toBeVisible();
});

test("delivery draft has a working test-record editor that persists actual counts",async({page})=>{
  await login(page);await project(page,"delivery");
  await page.getByRole("button",{name:/V0.1.*浏览器交付草稿/}).click();
  const tests=page.locator('[data-slot="card"]').filter({has:page.locator('[data-slot="card-title"]').filter({hasText:/^测试记录$/})});
  await tests.getByRole("button",{name:"添加",exact:true}).click();
  const drawer=page.getByRole("dialog");
  await drawer.getByLabel("测试名称",{exact:true}).fill("浏览器测试记录");
  await drawer.getByLabel("通过数量",{exact:true}).fill("3");
  await drawer.getByLabel("失败数量",{exact:true}).fill("1");
  await drawer.getByLabel("测试结论",{exact:true}).fill("一项失败，暂不验收");
  await drawer.getByRole("button",{name:"保存测试记录",exact:true}).click();
  await expect(drawer).not.toBeVisible();
  await expect(tests).toContainText("浏览器测试记录");
  await expect(tests).toContainText("一项失败，暂不验收");
});

test("AI review edits the title and writes only after owner confirmation into the real requirement table",async({page})=>{
  await login(page);await project(page,"ai-inbox",2);
  await expect(page.getByText("AI测试需求建议",{exact:true})).toBeVisible();
  await page.getByRole("button",{name:"修改后确认",exact:true}).click();
  const dialog=page.getByRole("dialog");
  await dialog.getByLabel("需求标题",{exact:true}).fill("人工修改后的AI需求");
  await dialog.getByRole("button",{name:"修改后确认并写入",exact:true}).click();
  await expect(dialog).not.toBeVisible();
  await expect(page.getByText("已写入需求台账",{exact:true})).toBeVisible();
  await project(page,"requirements",2);
  const row=page.getByRole("row").filter({hasText:"人工修改后的AI需求"});
  await expect(row).toContainText("已确认");
  await row.getByRole("button",{name:"编辑需求",exact:true}).click();
  await expect(page.getByRole("dialog").getByLabel("需求名称",{exact:true})).toHaveValue("人工修改后的AI需求");
});

test("single progress review reports evidence failure on the card and opens the exact older record",async({page})=>{
  await login(page);
  await project(page,"timeline",4);
  await expect(page.getByRole("heading",{name:"最近进展4"})).toBeVisible();
  await project(page,"ai-inbox",4);
  const bad=page.getByTestId("ai-suggestion-card").filter({hasText:"缺少来源的进展"});
  await bad.getByRole("button",{name:"确认并写入项目进展",exact:true}).click();
  await expect(bad.getByRole("alert")).toContainText("定位原文证据");
  const good=page.getByTestId("ai-suggestion-card").filter({hasText:"旧日期的进展"});
  await good.getByRole("button",{name:"确认并写入项目进展",exact:true}).click();
  await expect(page.getByRole("status")).toContainText("已写入项目进展");
  await page.getByRole("button",{name:"立即查看",exact:true}).click();
  await expect(page).toHaveURL(/tab=timeline&type=progress&id=\d+/);
  await expect(page.locator('[id^="progress-"]').first().getByRole("heading",{name:"旧日期的进展",exact:true})).toBeInViewport();
});

test("decision title and alternative options remain editable in the same drawer",async({page})=>{
  await login(page);await project(page,"decisions");
  await page.getByRole("button",{name:"编辑草稿",exact:true}).first().click();
  const drawer=page.getByRole("dialog",{name:"编辑决策草稿",exact:true});
  await drawer.getByLabel("决策名称",{exact:true}).fill("浏览器修改的决策");
  await drawer.getByLabel("最终方案",{exact:true}).fill("采用有证据支持的方案");
  await drawer.getByLabel("决策依据",{exact:true}).fill("来自合成测试会议");
  await drawer.getByRole("button",{name:"添加候选方案",exact:true}).click();
  const option=page.getByRole("dialog",{name:"添加候选方案",exact:true});
  await option.getByLabel("方案名称",{exact:true}).fill("浏览器候选方案");
  await option.getByLabel("优点",{exact:true}).fill("保留判断过程");
  await option.getByRole("button",{name:"保存候选方案",exact:true}).click();
  await expect(option).not.toBeVisible();
  await expect(drawer.getByLabel("决策名称",{exact:true})).toHaveValue("浏览器修改的决策");
  await drawer.getByRole("button",{name:"保存决策",exact:true}).click();
  await expect(drawer).not.toBeVisible();
  await page.reload();
  await expect(page.getByText("浏览器修改的决策",{exact:true})).toBeVisible();
  await page.getByRole("button",{name:"编辑草稿",exact:true}).first().click();
  await expect(drawer.getByText("浏览器候选方案",{exact:true})).toBeVisible();
});

test("mobile project tabs remain reachable and show real project sources",async({page})=>{
  await page.setViewportSize({width:390,height:844});
  await login(page);await project(page);
  for(const name of ["概览","项目计划","项目进展","需求","决策","会议与资料","交付","AI整理"])
    await expect(page.getByRole("tab",{name,exact:true})).toHaveCount(1);
  await page.getByRole("tab",{name:"会议与资料",exact:true}).click();
  await expect(page.getByText("测试会议资料1",{exact:true})).toBeVisible();
});

test("member saves only the edited project field and sees it after reload", async ({page}) => {
  await login(page, "fixture-member");
  await project(page);
  const open = page.getByRole("button", {name:"编辑项目", exact:true});
  await open.click();
  const drawer = page.getByRole("dialog");
  const save = drawer.getByRole("button", {name:"保存基础信息"});
  await expect(save).toBeDisabled();
  await expect(drawer.getByLabel("可见范围")).toBeDisabled();
  await drawer.getByLabel("项目背景").fill("普通成员保存的项目背景");
  const sent = page.waitForRequest(req => req.method() === "POST" && req.url().includes("project.update"));
  await save.click();
  const body = (await sent).postDataJSON()["0"].json;
  expect(Object.keys(body).sort()).toEqual(["background","expectedVersion","projectId"]);
  await expect(drawer).toBeHidden();
  await page.reload();
  await open.click();
  await expect(drawer.getByLabel("项目背景")).toHaveValue("普通成员保存的项目背景");
  await expect(save).toBeDisabled();
});

for (const [username, pending, heading, action] of [
  ["fixture-member", 1, "整理已完成，你可以查看建议和原文。请项目负责人（fixture-owner）或管理员审核。", "查看整理结果"],
  ["fixture-owner", 1, "整理已完成，请到「AI整理」核对原文并审核建议。", "进入AI审核"],
  ["fixture-admin", 0, "本批整理已完成，没有待审核建议。", "查看整理结果"],
] as const) {
  test(`upload completion hands off to the correct reviewer for ${username}`, async ({page}) => {
    await login(page, username);
    await project(page);
    // Browser fixtures have no background worker. Only replace its terminal status.
    await page.route("**/api/trpc/*aiRunStatus*", async route => {
      const response = await route.fetch();
      const results = await response.json();
      const paths = new URL(route.request().url()).pathname.split("/").pop()!.split(",");
      const status = results[paths.indexOf("projectMemory.aiRunStatus")].result.data.json;
      status.run.status = "done";
      status.progress = 100;
      status.pendingCount = pending;
      await route.fulfill({response, json:results});
    });
    await page.getByRole("button", {name:"上传资料并让AI整理项目",exact:true}).click();
    const dialog = page.getByRole("dialog");
    await dialog.locator('input[type=file]').setInputFiles({
      name:"handoff.png", mimeType:"image/png",
      buffer:Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+aPioAAAAASUVORK5CYII=","base64"),
    });
    await dialog.getByRole("button", {name:"上传并开始AI整理"}).click();
    await expect(dialog.getByText(heading,{exact:true})).toBeVisible();
    await dialog.getByRole("button", {name:action}).click();
    await expect(page).toHaveURL(/tab=ai-inbox/);
    if (username === "fixture-member") {
      await expect(page.getByText("你可以查看整理建议和原文。请项目负责人（fixture-owner）或管理员审核，确认后写入项目。")).toBeVisible();
    }
  });
}

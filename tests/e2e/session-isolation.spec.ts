import { expect, test, type Page } from "@playwright/test";

const password = "fixture-browser-password-123";
const owner = "fixture-owner";
const member = "fixture-member";

function gate() {
  let open!: () => void;
  const wait = new Promise<void>(resolve => { open = resolve; });
  return { open, wait };
}

async function submitLogin(page: Page, username: string) {
  await page.goto("/#/login");
  await page.getByPlaceholder("输入用户名").fill(username);
  await page.getByPlaceholder("输入密码").fill(password);
  await page.locator('form button[type="submit"]').click();
}

function account(page: Page, username: string) {
  return expect(page.getByTitle("个人中心", {exact:true})).toContainText(username);
}

// Deliberately delay notifications in one tab as can happen when a background tab
// is suspended. The response guard must still consult the shared committed epoch.
async function delayNotifications(page: Page) {
  await page.addInitScript(() => {
    for (const type of ["storage","focus","pageshow","visibilitychange"]) {
      window.addEventListener(type, event => {
        if (sessionStorage.getItem("fixture-delay-events")) event.stopImmediatePropagation();
      }, true);
    }
  });
}

test("same account relogin survives a late 401 from the previous session", async ({page,context}) => {
  await delayNotifications(page);
  await submitLogin(page,owner);
  await account(page,owner);
  const other = await context.newPage();
  await other.goto("/#/account");
  await account(other,owner);
  const started = gate(), release = gate();
  await page.route("**/api/trpc/*listMyTasks*", async route => {
    started.open();
    await release.wait;
    await route.fulfill({status:401,contentType:"application/json",body:"{}"});
  });
  await page.evaluate(() => sessionStorage.setItem("fixture-delay-events","1"));
  await page.getByRole("button",{name:/我的任务/}).click();
  await started.wait;
  await other.getByTitle("退出登录").click();
  await expect(other).toHaveURL(/#\/login$/);
  await submitLogin(other,owner);
  await account(other,owner);
  const lateResponse = page.waitForResponse(r => r.url().includes("listMyTasks") && r.status() === 401);
  release.open();
  await lateResponse;
  await expect(page).toHaveURL(/#\/customers$/);
  await account(page,owner);
  await other.reload();
  await account(other,owner);
});

test("ordinary tab focus preserves a project draft; switching to a temporary account discards it", async ({page,context}) => {
  await submitLogin(page,member); await account(page,member);
  await page.goto("/#/projects/1?tab=overview");
  await page.getByRole("button",{name:"编辑项目",exact:true}).click();
  const draft = page.getByRole("dialog").getByLabel("项目背景");
  await draft.fill("仅保留在成员页面的草稿");
  const other = await context.newPage();
  await other.goto("/#/my-tasks"); await account(other,member);
  await page.bringToFront();
  await expect(draft).toHaveValue("仅保留在成员页面的草稿");
  await other.goto("/#/login");
  await other.getByPlaceholder("输入用户名").fill("fixture-tab-temporary");
  await other.getByPlaceholder("输入密码").fill("1234");
  await other.locator('form button[type="submit"]').click();
  for (const tab of [page,other]) {
    await expect(tab.getByRole("dialog",{name:"请先设置个人密码"})).toBeVisible();
    await expect(tab.getByLabel("项目背景")).toHaveCount(0);
    await expect(tab.getByRole("button",{name:"项目",exact:true})).toHaveCount(0);
  }
});

test("the last login attempt wins even if an earlier successful login finishes first", async ({page,context}) => {
  const other = await context.newPage();
  const first = gate(), second = gate(), allowFirst = gate(), allowSecond = gate();
  for (const [tab,started,release] of [[page,first,allowFirst],[other,second,allowSecond]] as const) {
    await tab.route("**/api/trpc/auth.login*",async route => {
      const response = await route.fetch();
      expect(response.ok()).toBe(true);
      started.open(); await release.wait;
      await route.fulfill({response});
    });
  }
  await submitLogin(page,owner); await first.wait;
  await submitLogin(other,member); await second.wait;
  allowFirst.open();
  await expect(page.getByText("已有更新的登录操作")).toBeVisible();
  allowSecond.open();
  await account(other,member); await account(page,member);
  await expect(page).toHaveURL(/#\/customers$/);
});

test("switching accounts stops the remaining AI upload queue after a file has reached the server", async ({page,context}) => {
  await submitLogin(page,owner); await account(page,owner);
  const other = await context.newPage();
  await other.goto("/#/account"); await account(other,owner);
  await page.goto("/#/projects/1?tab=overview");
  await page.getByRole("button",{name:"上传资料并让AI整理项目",exact:true}).click();
  const dialog = page.getByRole("dialog");
  const received = gate(), release = gate();
  let uploads=0, organizeRequests=0;
  page.on("request", r => {
    if (r.url().includes("/api/project-files/upload")) uploads++;
    if (r.url().includes("requestProjectOrganize")) organizeRequests++;
  });
  await page.route("**/api/project-files/upload",async route => {
    const response = await route.fetch();
    expect(response.ok()).toBe(true);
    expect((await response.json()).item.createdBy).toBe(2);
    received.open(); await release.wait;
    // The originating document may have been discarded while delivery was paused.
    await route.fulfill({response}).catch(() => {});
  });
  const png=Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+aPioAAAAASUVORK5CYII=","base64");
  await dialog.locator("input[type=file]").setInputFiles(["one","two"].map(n=>({name:"switch-"+n+".png",mimeType:"image/png",buffer:Buffer.concat([png, Buffer.from(n)])})));
  await dialog.getByRole("button",{name:"上传并开始AI整理"}).click();
  await received.wait;
  await submitLogin(other,member);
  await account(other,member); await account(page,member);
  release.open();
  await page.waitForLoadState("networkidle");
  expect(uploads).toBe(1);
  expect(organizeRequests).toBe(0);
  await expect(dialog).toHaveCount(0);
});

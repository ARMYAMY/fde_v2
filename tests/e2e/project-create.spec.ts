import { expect, test } from "@playwright/test";
import Database from "better-sqlite3";
import { assertTestEnvironment } from "../support/environment";
import { loginProjectUser, projectApi } from "../support/projectBrowser";

let db: Database.Database;
test.beforeAll(() => {
  const safe = assertTestEnvironment(process.env, process.cwd());
  db = new Database(safe.databasePath, { readonly: true, fileMustExist: true });
});
test.afterAll(() => db?.close());

function rows(name: string) {
  return db
    .prepare("SELECT id, code, business_type FROM projects WHERE name = ?")
    .all(name) as { id: number; code: string; business_type: string }[];
}

test("the project list hands creation to the existing knowledge-pack page", async ({
  page,
}) => {
  await loginProjectUser(page);
  await page.goto("/#/projects");
  const list = page.getByRole("table", { name: "项目总览列表" });
  await expect(list).toBeVisible();
  const entry = page.getByRole("link", { name: "从知识包创建或关联" });
  await expect(entry).toHaveAttribute("href", /#\/process-recording$/);
  await expect(
    page.getByRole("button", { name: "新建商机或项目" })
  ).toHaveCount(0);
  await entry.click();
  await expect(page).toHaveURL(/#\/process-recording$/);
  await page.goBack();
  await expect(list).toBeVisible();
});

for (const businessType of ["project", "opportunity"] as const) {
  test(
    "an existing " +
      businessType +
      " created via the API appears once and opens the correct detail",
    async ({ page }) => {
      await loginProjectUser(page);
      const name = "虚构建档-" + businessType;
      expect(rows(name)).toHaveLength(0);
      const api = projectApi(page);
      const result = await api.project.create.mutate({
        customerGroupId: 1,
        ownerUserId: 2,
        name,
        businessType,
      });
      expect(rows(name)).toEqual([
        { id: result.id, code: result.code, business_type: businessType },
      ]);
      await page.goto("/#/projects");
      await page.getByRole("textbox", { name: "搜索项目" }).fill(result.code);
      const row = page.getByRole("row", { name: "查看项目 " + name });
      await expect(row).toHaveCount(1);
      await expect(row).toContainText("fixture-owner");
      await row.getByText(name, { exact: true }).click();
      await expect(
        page.getByRole("heading", { name, exact: true })
      ).toBeVisible();
      await expect(page).toHaveURL(new RegExp("#/projects/" + result.id + "$"));
      await page.getByRole("link", { name: "返回列表" }).click();
      await expect(row).toHaveCount(1);
      expect(rows(name)).toHaveLength(1);
    }
  );
}

test("rejected project inputs leave the database unchanged", async ({
  page,
}) => {
  await loginProjectUser(page);
  const api = projectApi(page);
  const base = { customerGroupId: 1, ownerUserId: 2 };
  const name = "虚构建档-不存在的客户";
  await expect(
    api.project.create.mutate({ ...base, name, customerGroupId: 999999 })
  ).rejects.toThrow("客户不存在");
  expect(rows(name)).toHaveLength(0);
  const tooLong = name + "长".repeat(201);
  await expect(
    api.project.create.mutate({ ...base, name: tooLong })
  ).rejects.toThrow();
  expect(rows(tooLong)).toHaveLength(0);
});

test("project owner, stages, blocked state and membership persist across two sessions", async ({
  page, browser,
}) => {
  test.setTimeout(75_000);
  await loginProjectUser(page);
  const api = projectApi(page);
  const name = "跨账号项目列表验收";
  const created = await api.project.create.mutate({
    customerGroupId: 1, ownerUserId: 2, name, businessType: "project",
  });
  await page.evaluate(({ id }) => {
    localStorage.setItem(`fde:project-ui:v1:2:${id}`, JSON.stringify({
      presentation: {
        owner: { id: 3, name: "fixture-member", baseOwnerId: 2 },
        stage: { name: "产品定位", baseStageId: null },
        blocked: true,
      },
    }));
  }, { id: created.id });
  await page.goto("/#/projects");
  const row = page.getByRole("row", { name: "查看项目 " + name });
  await expect(row).toContainText("fixture-owner");
  await expect(row).toContainText("进行中");
  await row.getByRole("button", { name: "更换项目负责人 " + name }).click();
  await page.getByRole("radio", { name: "设置项目负责人为 fixture-member" }).click();
  await page.getByRole("dialog", { name: "确认更换项目负责人？" })
    .getByRole("button", { name: "确认更换" }).click();
  await expect(row).toContainText("fixture-member");

  const second = await browser.newContext({ baseURL: "http://127.0.0.1:4197" });
  try {
    const memberPage = await second.newPage();
    await loginProjectUser(memberPage, "fixture-member");
    await memberPage.goto("/#/projects");
    await memberPage.getByLabel("项目列表范围").selectOption("mine");
    const memberRow = memberPage.getByRole("row", { name: "查看项目 " + name });
    await expect(memberRow).toContainText("fixture-member");
    await expect(memberRow).toContainText("fixture-owner");
    const stage = memberRow.getByLabel("当前阶段 " + name);
    for (const label of ["产品定位", "需求分析", "原型设计", "程序开发", "软件测试", "部署上线", "持续迭代"])
      await expect(stage.getByRole("option", { name: label, exact: true })).toHaveCount(1);
    await stage.selectOption({ label: "程序开发" });
    await expect(stage).toHaveValue("程序开发");
    const status = memberRow.getByLabel("项目状态 " + name);
    await status.selectOption({ label: "受阻" });
    await expect(status).toHaveValue("受阻");
    await memberPage.reload();
    await expect(memberPage.getByRole("row", { name: "查看项目 " + name })).toContainText("受阻");
    await page.reload();
    await expect(row).toContainText("程序开发");
    await expect(row).toContainText("受阻");
    await row.getByText(name, { exact: true }).click();
    await expect(page.getByText("当前阶段：", { exact: false })).toContainText("程序开发");
    await expect(page.getByText("受阻", { exact: true }).first()).toBeVisible();
    await memberPage.getByRole("row", { name: "查看项目 " + name })
      .getByLabel("项目状态 " + name).selectOption({ label: "进行中" });
    await memberPage.reload();
    const updatedRow = memberPage.getByRole("row", { name: "查看项目 " + name });
    await expect(updatedRow).toContainText("进行中");
    await memberPage.route("**/api/trpc/project.changeBlocked*", route => route.abort(), { times: 1 });
    await updatedRow.getByLabel("项目状态 " + name).selectOption({ label: "受阻" });
    await expect(memberPage.getByText("保存失败", { exact: true })).toBeVisible();
    await expect(updatedRow).toContainText("进行中");

    await updatedRow.getByRole("button", { name: "编辑项目成员 " + name }).click();
    await memberPage.getByRole("checkbox", { name: "项目成员 fixture-viewer" }).check();
    await memberPage.getByRole("button", { name: "确认", exact: true }).click();
    await expect(updatedRow).toContainText("fixture-viewer");
    const third = await browser.newContext({ baseURL: "http://127.0.0.1:4197" });
    try {
      const viewerPage = await third.newPage();
      await loginProjectUser(viewerPage, "fixture-viewer");
      await viewerPage.goto("/#/projects");
      await viewerPage.getByLabel("项目列表范围").selectOption("mine");
      await expect(viewerPage.getByRole("row", { name: "查看项目 " + name })).toBeVisible();
      await updatedRow.getByRole("button", { name: "编辑项目成员 " + name }).click();
      await memberPage.getByRole("checkbox", { name: "项目成员 fixture-viewer" }).uncheck();
      await memberPage.getByRole("button", { name: "确认", exact: true }).click();
      await expect(updatedRow).not.toContainText("fixture-viewer");
      await viewerPage.reload();
      await viewerPage.getByLabel("项目列表范围").selectOption("mine");
      await expect(viewerPage.getByRole("row", { name: "查看项目 " + name })).toHaveCount(0);
    } finally {
      await third.close();
    }
  } finally {
    await second.close();
  }
});

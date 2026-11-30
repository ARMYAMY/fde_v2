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

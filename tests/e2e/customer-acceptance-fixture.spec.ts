import { execFileSync } from "node:child_process";
import { expect, test } from "@playwright/test";
import { customerFixture as fixture } from "../../scripts/acceptance/customerFixture";
import type { CustomerFixtureIds } from "../../scripts/acceptance/loadCustomerFixture";
import { loginProjectUser, projectApi } from "../support/projectBrowser";

let ids: CustomerFixtureIds;
test.beforeAll(() => {
  // A separate process uses the real service database; the browser never mocks reads.
  const output = execFileSync(process.execPath, ["--import", "tsx", "scripts/acceptance/loadCustomerFixture.ts",
    process.env.DATABASE_PATH!, process.env.FDE_TEST_RUN_ID!, "fixture-owner"], { encoding: "utf8", timeout: 20_000 });
  ids = JSON.parse(output.trim().split("\n").at(-1)!);
});

for (const width of [1440, 390]) {
  test(`persisted acceptance example reads all customer views across sessions at ${width}px`, async ({ page, browser }, testInfo) => {
    await page.setViewportSize({ width, height: width === 1440 ? 900 : 844 });
    const errors: string[] = [];
    page.on("pageerror", error => errors.push(error.message));
    page.on("console", message => { if (message.type() === "error") errors.push(message.text()); });
    await loginProjectUser(page);
    const api = projectApi(page);
    await page.goto("/#/customers");
    await page.getByRole("textbox", { name: "搜索客户", exact: true }).fill(fixture.emptyName);
    const empty = page.getByRole("link", { name: new RegExp(fixture.emptyName) });
    await expect(empty).toContainText("0 次拜访");
    await empty.click();
    await expect(page.getByText("暂无拜访记录", { exact: true })).toBeVisible();

    await page.getByRole("link", { name: "客户总览", exact: true }).click();
    await page.getByRole("textbox", { name: "搜索客户", exact: true }).fill(fixture.name);
    const card = page.getByRole("link", { name: new RegExp(fixture.name) });
    await expect(card).toContainText("2 次拜访");
    await expect(card).toContainText("1 次沟通资料待整理");
    await card.click();
    await expect(page.getByText(fixture.summary, { exact: true })).toBeVisible();
    const navigation = page.getByRole("navigation", { name: "客户详情页签" });
    await navigation.getByRole("link", { name: "沟通记录", exact: true }).click();
    await page.getByRole("button", { name: /已保存，待整理/ }).click();
    await expect(page.getByText(/第 1 版/, { exact: false })).toBeVisible();
    await page.getByText("查看原文", { exact: true }).click();
    await expect(page.getByText(fixture.pendingOriginal, { exact: true })).toBeVisible();
    const selected = page.url();
    await page.reload();
    await expect(page).toHaveURL(selected);
    await page.getByText("查看原文", { exact: true }).click();
    await expect(page.getByText(fixture.pendingOriginal, { exact: true })).toBeVisible();
    await page.getByRole("button", { name: /已有沟通资料/ }).click();
    await expect(page.getByText("历史原稿（未登记材料版本）", { exact: true })).toBeVisible();
    await page.getByText("查看原文", { exact: true }).click();
    await expect(page.getByText(fixture.oldOriginal, { exact: true })).toBeVisible();
    await navigation.getByRole("link", { name: "沟通话术", exact: true }).click();
    await expect(page.getByText(fixture.script, { exact: true })).toBeVisible();
    await navigation.getByRole("link", { name: "关联项目", exact: true }).click();
    const projectLink = page.getByRole("link", { name: fixture.projectName, exact: true });
    await expect(projectLink).toHaveAttribute("href", `#/projects/${ids.projectId}`);
    await projectLink.click();
    await expect(page.getByRole("heading", { name: fixture.projectName, exact: true })).toBeVisible();
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(width);

    const context = await browser.newContext({ viewport: { width, height: 844 } });
    try {
      const second = await context.newPage();
      await loginProjectUser(second);
      await second.goto(selected);
      await second.getByText("查看原文", { exact: true }).click();
      await expect(second.getByText(fixture.pendingOriginal, { exact: true })).toBeVisible();
      if (width === 390) await testInfo.attach("synthetic-pending-original", {
        body: await second.locator("details[open]").screenshot({ type: "jpeg", quality: 50 }), contentType: "image/jpeg",
      });
      await loginProjectUser(second, "fixture-viewer");
      await second.goto(selected);
      await expect(second.getByRole("alert")).toContainText("无权查看或处理该拜访的原始资料");
      await expect(second.getByText(fixture.pendingOriginal, { exact: true })).toHaveCount(0);
      await expect(projectApi(second).customer.getVisitMaterials.query({ visitId: ids.pendingVisitId }))
        .rejects.toMatchObject({ data: { code: "FORBIDDEN" } });
      await expect(projectApi(second).project.get.query({ projectId: ids.projectId })).rejects.toThrow();
    } finally { await context.close(); }
    expect((await api.customerGroup.getMaster.query({ groupId: ids.groupId }))?.visits).toHaveLength(2);
    expect(errors).toEqual([]);
  });
}

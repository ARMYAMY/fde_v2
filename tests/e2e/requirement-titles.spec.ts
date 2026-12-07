import { expect, test, type Locator, type Page } from "@playwright/test";
import { loginProjectUser, projectApi } from "../support/projectBrowser";

async function newProject(page: Page, name: string) {
  await loginProjectUser(page);
  return projectApi(page).project.create.mutate({
    name, customerGroupId: 1, ownerUserId: 2, businessType: "project",
  });
}

function card(page: Page, code: string) {
  return page.locator('article[id^="fusion-req-"]').filter({
    has: page.getByText(code, { exact: true }),
  });
}

async function rename(row: Locator, from: string, to: string) {
  await row.getByRole("button", { name: from, exact: true }).click();
  const editor = row.getByRole("textbox", { name: "需求名称" });
  await editor.fill(to);
  await editor.press("Enter");
  await expect(row.getByRole("button", { name: to.trim(), exact: true })).toBeVisible();
}

for (const viewport of [{ width: 1440, height: 900 }, { width: 390, height: 844 }]) {
  test(`one-click adds and cross-stage rename advisories at ${viewport.width}px`, async ({ page }, info) => {
    await page.setViewportSize(viewport);
    const project = await newProject(page, "需求名称验收-" + viewport.width);
    const errors: string[] = [];
    page.on("pageerror", error => errors.push(error.message));
    page.on("console", message => { if (message.type() === "error") errors.push(message.text()); });
    await page.goto("/#/projects/" + project.id + "?tab=requirements");
    const add = page.getByRole("button", { name: "添加需求", exact: true });
    await add.click();
    const first = card(page, "REQ-001");
    await expect(first).toBeVisible();
    await add.click();
    const second = card(page, "REQ-002");
    const warning = second.getByRole("status").filter({ hasText: "本项目已有同名需求：REQ-001" });
    await expect(warning).toBeVisible();
    await expect(page.locator('article[id^="fusion-req-"]')).toHaveCount(2);
    await expect(page.getByText("已新增需求", { exact: true }).last()).toBeVisible();
    await expect(second.getByRole("button", { name: "新需求", exact: true })).toBeEnabled();

    await first.getByRole("combobox").selectOption("需求分析");
    await second.getByRole("combobox").selectOption("程序开发");
    await rename(first, "新需求", "支持批量导入");
    await rename(second, "新需求", "　支持批量导入 ");
    await expect(warning).toBeVisible();
    await expect(page.getByText("已保存", { exact: true }).last()).toBeVisible();
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
    expect(errors).toEqual([]);
    await info.attach("requirement-title-" + viewport.width, {
      body: await page.screenshot({ animations: "disabled", type: "jpeg", quality: 55 }),
      contentType: "image/jpeg",
    });

    // Checking an unchanged title must not disable later stage saves or lose its advisory.
    await rename(second, "支持批量导入", "支持批量导入");
    await expect(warning).toBeVisible();
    await rename(second, "支持批量导入", "独立需求");
    await expect(warning).toHaveCount(0);
    await page.reload();
    await expect(card(page, "REQ-002").getByRole("button", { name: "独立需求", exact: true })).toBeVisible();
    await expect(card(page, "REQ-001").getByRole("combobox")).toHaveValue("需求分析");
    await expect(card(page, "REQ-002").getByRole("combobox")).toHaveValue("程序开发");
  });
}

test("a stale member sees the committed codes, keeps the draft and explicitly retries", async ({ page, browser }) => {
  test.setTimeout(75_000);
  const { id: projectId } = await newProject(page, "需求名称双成员验收");
  const owner = projectApi(page);
  const projectVersion = async () => (await owner.project.get.query({ projectId })).project.version;
  await owner.project.addMember.mutate({
    projectId, userId: 3, role: "developer", expectedProjectVersion: await projectVersion(),
  });
  const ownerAdds = async (title: string) => owner.requirement.create.mutate({
    projectId, title, expectedProjectVersion: await projectVersion(),
  });
  const original = await ownerAdds("原需求");
  const memberPage = await browser.newPage({ baseURL: new URL(page.url()).origin });
  try {
    await loginProjectUser(memberPage, "fixture-member");
    await memberPage.goto("/#/projects/" + projectId + "?tab=requirements");
    const row = card(memberPage, original.code);
    await row.getByRole("button", { name: original.title, exact: true }).click();
    const editor = row.getByRole("textbox", { name: "需求名称" });
    const title = "成员刚保存的需求";
    await editor.fill(title);
    const other = await ownerAdds(title);
    await editor.press("Enter");
    const conflict = memberPage.getByRole("alert").filter({ hasText: "本次未保存" });
    await expect(conflict).toContainText("本项目已有同名需求：" + other.code);
    await expect(memberPage.getByText("已保存", { exact: true })).toHaveCount(0);
    await expect(editor).toHaveValue(title);
    expect((await owner.requirement.get.query({ requirementId: original.id })).title).toBe(original.title);

    await expect(editor).toBeEditable();
    await editor.press("Enter");
    const button = row.getByRole("button", { name: title, exact: true });
    await expect(button).toBeVisible();
    await expect(row.getByRole("status")).toHaveText("本项目已有同名需求：" + other.code);

    // Saving the unchanged name must see a new match without advancing either version.
    const third = await ownerAdds(title);
    const versionBeforeCheck = await projectVersion();
    await button.click();
    await editor.press("Enter");
    await expect(button).toBeVisible();
    await expect(row.getByRole("status")).toHaveText("本项目已有同名需求：" + other.code + "、" + third.code);
    expect(await projectVersion()).toBe(versionBeforeCheck);
    expect((await owner.requirement.get.query({ requirementId: original.id })).version).toBe(1);

    const otherDefault = await ownerAdds("新需求");
    const add = memberPage.getByRole("button", { name: "添加需求", exact: true });
    await add.click();
    await expect(conflict.filter({ hasText: otherDefault.code })).toBeVisible();
    const defaults = async () => (await owner.requirement.list.query({ projectId })).filter(r => r.title === "新需求");
    expect(await defaults()).toHaveLength(1);
    await add.click();
    await expect(memberPage.locator('article[id^="fusion-req-"]').getByRole("status")
      .filter({ hasText: "本项目已有同名需求：" + otherDefault.code })).toBeVisible();
    expect(await defaults()).toHaveLength(2);
  } finally {
    await memberPage.close();
  }
});

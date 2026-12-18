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

async function sharedProject(page: Page, name: string) {
  const { id: projectId } = await newProject(page, name);
  const owner = projectApi(page);
  const projectVersion = async () => (await owner.project.get.query({ projectId })).project.version;
  await owner.project.addMember.mutate({
    projectId, userId: 3, role: "developer", expectedProjectVersion: await projectVersion(),
  });
  const ownerAdds = async (title: string) => owner.requirement.create.mutate({
    projectId, title, expectedProjectVersion: await projectVersion(),
  });
  return { projectId, owner, projectVersion, ownerAdds };
}

test("a stale member sees the committed codes, keeps the draft and explicitly retries", async ({ page, browser }) => {
  test.setTimeout(75_000);
  const { projectId, owner, projectVersion, ownerAdds } = await sharedProject(page, "需求名称双成员验收");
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

    await row.getByRole("button", { name: "核对后继续编辑" }).click();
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

test("reconnecting during a manual requirement rename preserves the other member's saved title", async ({
  page, browser,
}) => {
  const { projectId, owner, projectVersion, ownerAdds } = await sharedProject(page, "需求名称重连验收");
  const original = await ownerAdds("原需求");
  const duplicate = await ownerAdds("同事首次改名");
  expect(original.status).toBe("confirmed");
  const requirementId = original.id;
  const read = () => owner.requirement.get.query({ requirementId });
  const member = await browser.newPage({ baseURL: new URL(page.url()).origin });
  try {
    await member.clock.install();
    await loginProjectUser(member, "fixture-member");
    await member.goto(`/#/projects/${projectId}?tab=requirements`);
    const row = card(member, original.code);
    const editor = row.getByRole("textbox", { name: "需求名称" });
    const writes: unknown[] = [];
    const procedures = (url: string) => decodeURIComponent(new URL(url).pathname).split("/").pop()!.split(",");
    member.on("request", request => {
      const index = procedures(request.url()).indexOf("requirement.update");
      if (index >= 0) writes.push(request.postDataJSON()[index].json);
    });

    for (const changed of [false, true]) {
      const initial = await read();
      const version = await projectVersion();
      const mine = "我的改名草稿";
      const theirs = changed ? "同事再次改名" : duplicate.title;
      await row.getByRole("button", { name: initial.title, exact: true }).click();
      await expect(editor).toBeFocused();
      if (changed) await editor.fill(mine);
      await owner.requirement.update.mutate({
        requirementId, title: theirs, expectedVersion: initial.version, expectedProjectVersion: version,
      });

      // Expire both queries and reconnect without remounting the open editor.
      await member.clock.fastForward(31_000);
      const detail = member.waitForResponse(response => procedures(response.url()).includes("project.get"));
      await member.evaluate(() => {
        window.dispatchEvent(new Event("offline"));
        window.dispatchEvent(new Event("online"));
      });
      const response = await detail;
      const index = procedures(response.url()).indexOf("project.get");
      expect((await response.json())[index].result.data.json.project.version).toBe(version + 1);
      await expect(row.getByRole("button", { name: "展开需求 " + theirs, exact: true })).toBeVisible();
      await expect(editor).toBeFocused();
      await expect(editor).toHaveValue(changed ? mine : initial.title);
      await editor.press("Tab");

      if (!changed) {
        await expect(row.getByRole("button", { name: theirs, exact: true })).toBeVisible();
        await expect(row.getByRole("status")).toHaveText("本项目已有同名需求：" + duplicate.code);
        expect(writes).toHaveLength(0);
      } else {
        await expect(row.getByRole("alert")).toContainText(theirs);
        await expect(editor).toHaveValue(mine);
        await expect(editor).toBeEditable();
        expect(writes).toEqual([expect.objectContaining({
          requirementId, title: mine, expectedVersion: initial.version, expectedProjectVersion: version,
        })]);
      }
      expect(await read()).toMatchObject({ title: theirs, version: initial.version + 1 });
      expect(await projectVersion()).toBe(version + 1);
      if (changed) {
        // Neither focus changes nor Enter may silently adopt the refreshed versions.
        await editor.press("Enter");
        await editor.press("Tab");
        await row.getByRole("button", { name: "核对后继续编辑" }).click();
        await expect(editor).toHaveValue(mine);
        expect(writes).toHaveLength(1);
        await editor.press("Enter");
        await expect(row.getByRole("button", { name: mine, exact: true })).toBeVisible();
        expect(writes).toHaveLength(2);
        expect(await read()).toMatchObject({ title: mine, version: initial.version + 2 });
      }
    }
  } finally {
    await member.close();
  }
});

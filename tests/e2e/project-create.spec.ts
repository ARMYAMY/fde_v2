import { expect, test, type Page } from "@playwright/test";
import Database from "better-sqlite3";
import { assertTestEnvironment } from "../support/environment";

const endpoint = "**/api/trpc/project.create*";
let db: Database.Database;
test.beforeAll(() => {
  const safe = assertTestEnvironment(process.env, process.cwd());
  db = new Database(safe.databasePath, { readonly: true, fileMustExist: true });
});
test.afterAll(() => db?.close());

function rows(name: string) {
  return db.prepare("SELECT id, code, business_type FROM projects WHERE name = ?").all(name) as
    { id: number; code: string; business_type: string }[];
}

async function prepare(page: Page, name: string, type = "project") {
  await page.goto("/#/login");
  await page.getByPlaceholder("请输入登录用户名").fill("fixture-owner");
  await page.getByPlaceholder("输入密码").fill("fixture-browser-password-123");
  await page.locator('form button[type="submit"]').click();
  await page.getByRole("button", { name: "项目", exact: true }).click();
  const open = page.getByRole("button", { name: "新建商机或项目" });
  await open.click();
  const dialog = page.getByRole("dialog");
  await dialog.getByRole("combobox", { name: /^客户/ }).selectOption("1");
  await dialog.getByRole("combobox", { name: /^类型/ }).selectOption(type);
  await expect(dialog.getByRole("combobox", { name: /^阶段/ }).locator("option:checked"))
    .toHaveText(type === "project" ? "虚构项目阶段" : "虚构商机阶段");
  const input = dialog.getByPlaceholder("例如：知识库培训试点");
  await input.fill(name);
  const create = dialog.getByRole("button", { name: "创建", exact: true });
  await expect(create).toBeEnabled();
  expect(rows(name)).toHaveLength(0);
  let requests = 0;
  page.on("request", req => {
    if (req.method() !== "POST") return;
    // Two mutations in one HTTP batch are two create operations.
    const batch = new URL(req.url()).pathname.split("/").pop()?.split(",") ?? [];
    requests += batch.filter(path => path === "project.create").length;
  });
  return {open, dialog, input, create, requests: () => requests};
}

async function verifyCreated(page: Page, name: string, type: string, requests: () => number, expectedRequests = 1) {
  await expect(page.getByRole("heading", {name, exact:true})).toBeVisible();
  const found = rows(name);
  expect(found).toHaveLength(1);
  const [row] = found;
  expect(row.business_type).toBe(type);
  await expect(page).toHaveURL(new RegExp("#/projects/" + row.id + "(?:[?].*)?$"));
  await expect(page.getByText(row.code, {exact:false}).first()).toBeVisible();
  await page.goto("/#/projects");
  await expect(page.getByRole("row").filter({hasText:name})).toContainText(row.code);
  expect(requests()).toBe(expectedRequests);
}

function gate() {
  let open!: () => void;
  const wait = new Promise<void>(resolve => { open = resolve; });
  return {open, wait};
}

// Let the real transaction commit first, but keep the originating button pending.
async function holdResponse(page: Page) {
  const committed = gate(), release = gate();
  await page.route(endpoint, async route => {
    const response = await route.fetch();
    expect(response.ok()).toBe(true);
    committed.open();
    await release.wait;
    await route.fulfill({response});
  });
  return { committed: committed.wait, release: release.open };
}

for (const type of ["opportunity", "project"]) {
  test("create returns the same " + type + " in detail, list and database", async ({page}) => {
    const name = "虚构建档-" + type;
    const form = await prepare(page, name, type);
    await form.create.click();
    await verifyCreated(page, name, type, form.requests);
  });
}

test("create survives external replacement of its visible text node", async ({page}) => {
  const name = "虚构建档-文字改写";
  const form = await prepare(page, name);
  await form.create.evaluate(button => {
    const walker = document.createTreeWalker(button, NodeFilter.SHOW_TEXT);
    while (walker.nextNode()) {
      const text = walker.currentNode as Text;
      if (text.data.trim() === "创建") {
        const wrapper = document.createElement("span");
        wrapper.textContent = text.data;
        text.replaceWith(wrapper);
        return;
      }
    }
    throw new Error("Expected the create label");
  });
  await form.create.click();
  await verifyCreated(page, name, "project", form.requests);
});

test("rapid mouse clicks with a delayed response create only one project", async ({page}) => {
  const name = "虚构建档-慢响应";
  const form = await prepare(page, name);
  const held = await holdResponse(page);
  try {
    await form.create.dblclick();
    await held.committed;
    const pending = form.dialog.getByRole("button", {name:"创建中…", exact:true});
    await expect(pending).toBeDisabled();
    const box = await pending.boundingBox();
    if (!box) throw new Error("Create button disappeared");
    await page.mouse.dblclick(box.x + box.width/2, box.y + box.height/2);
    expect(form.requests()).toBe(1);
  } finally { held.release(); }
  await verifyCreated(page, name, "project", form.requests);
});

test("pending creation locks the draft and blocks every dialog dismissal", async ({page}) => {
  const name = "虚构建档-等待期间";
  const form = await prepare(page, name);
  const held = await holdResponse(page);
  try {
    await form.create.click();
    await held.committed;
    await expect(form.dialog.getByRole("button", {name:"创建中…", exact:true})).toBeDisabled();
    await expect(form.input).toBeDisabled();
    await expect(form.dialog.locator("input:enabled, select:enabled, textarea:enabled")).toHaveCount(0);
    await expect(form.dialog.getByRole("button", {name:"Close", exact:true})).toHaveCount(0);

    const cancel = form.dialog.getByRole("button", {name:"取消"});
    await expect(cancel).toBeDisabled();
    const box = await cancel.boundingBox();
    if (!box) throw new Error("Cancel button disappeared");
    await page.mouse.click(box.x + box.width / 2, box.y + box.height / 2);
    await expect(form.dialog).toBeVisible();
    await page.keyboard.press("Escape");
    await expect(form.dialog).toBeVisible();
    await page.mouse.click(8, 8);
    await expect(form.dialog).toBeVisible();
    await expect(form.input).toHaveValue(name);
    expect(form.requests()).toBe(1);
  } finally { held.release(); }
  await verifyCreated(page, name, "project", form.requests);
});

test("after rejection an edit clears feedback and the same dialog creates successfully", async ({page}) => {
  const name = "虚构建档-原地修正";
  const invalidName = name + "长".repeat(201);
  const form = await prepare(page, invalidName);
  await form.create.click(); // The real API rejects a name longer than 200 characters.
  const alert = form.dialog.getByRole("alert");
  await expect(alert).toBeVisible();
  await expect(alert).not.toContainText("未收到创建结果");
  await expect(form.input).toHaveValue(invalidName);
  await expect(form.input).toBeEnabled();
  expect(rows(invalidName)).toHaveLength(0);
  await form.input.fill(name);
  await expect(alert).toHaveCount(0);
  await form.create.click();
  await verifyCreated(page, name, "project", form.requests, 2);
});

test("a real server rejection keeps the form and writes no project", async ({page}) => {
  const name = "虚构建档-客户不存在";
  const form = await prepare(page, name);
  await page.route(endpoint, async route => {
    const batch = route.request().postDataJSON();
    batch["0"].json.customerGroupId = 999999;
    await route.continue({postData:JSON.stringify(batch)});
  });
  await form.create.click();
  await expect(form.dialog.getByRole("alert")).toContainText("客户不存在");
  await expect(form.input).toHaveValue(name);
  expect(form.requests()).toBe(1);
  expect(rows(name)).toHaveLength(0);
});

test("lost reply after a real commit shows the saved project once after refreshing the list", async ({page}) => {
  const name = "虚构建档-响应丢失";
  const notice = "未收到创建结果。请先刷新项目列表，按名称和负责人核对，确认没有记录后再创建。";
  const form = await prepare(page, name);
  await page.route(endpoint, async route => {
    const response = await route.fetch();
    expect(response.ok()).toBe(true);
    await route.abort("connectionreset");
  });
  await form.create.click();
  await expect(form.dialog.getByRole("alert")).toHaveText(notice);
  await expect(form.input).toHaveValue(name);
  const editedName = name + "-未提交";
  await form.input.fill(editedName);
  await expect(form.dialog.getByRole("alert")).toHaveText(notice);
  await form.dialog.getByRole("button", {name:"取消"}).click();
  await expect(form.dialog).toHaveCount(0);
  await form.open.click();
  await expect(form.input).toHaveValue(editedName);
  await expect(form.dialog.getByRole("alert")).toHaveText(notice);
  expect(rows(editedName)).toHaveLength(0);
  await form.dialog.getByRole("button", {name:"取消"}).click();
  await expect(form.dialog).toHaveCount(0);
  const found = rows(name);
  expect(found).toHaveLength(1);
  await page.reload();
  const row = page.getByRole("row").filter({hasText:name});
  await expect(row).toHaveCount(1);
  await expect(row).toContainText(found[0].code);
  await expect(row).toContainText("fixture-owner");
  expect(rows(name)).toEqual(found);
  expect(form.requests()).toBe(1);
});

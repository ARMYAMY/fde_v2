import { test, expect } from "@playwright/test";
import { createCanvas } from "@napi-rs/canvas";
import { loginProjectUser, projectApi } from "../support/projectBrowser";
import { probeRiskImageEvidence, riskImageEvidence } from "../support/riskImageEvidence";

const canvas = createCanvas(4, 4);
canvas.getContext("2d").fillRect(0, 0, 4, 4);
const png = canvas.toBuffer("image/png");
const file = (name: string) => ({ name, mimeType: "image/png", buffer: png });
for (const width of [1440, 390]) {
  test(`risk images upload, reconcile and share across accounts at ${width}px`, async ({ page, browser }, info) => {
    await page.setViewportSize({ width, height: width === 390 ? 844 : 900 });
    await loginProjectUser(page);
    const api = projectApi(page);
    const { id: projectId } = await api.project.create.mutate({ customerGroupId: 1, ownerUserId: 2,
      name: `风险图片验收-${width}`, businessType: "project" });
    const version = async () => (await api.project.get.query({ projectId })).project.version;
    await api.project.addMember.mutate({ projectId, userId: 3, role: "developer", expectedProjectVersion: await version() });
    const risk = await api.projectRisk.create.mutate({ projectId, expectedProjectVersion: await version(),
      description: "合成风险图片验收", impact: "medium", likelihood: "medium", ownerUserId: 2 });
    const url = `/#/projects/${projectId}?tab=risks`;
    await page.goto(url);
    const component = page.getByLabel("服务端风险图片");
    const add = component.getByLabel(`添加风险图片 ${risk.id}`, { exact: true });
    await expect(add).toBeEnabled();
    await expect(component).not.toContainText(/静态|像素|200\s*MB/);
    const limits = page.getByRole("tooltip");
    await add.focus();
    await expect(limits).toContainText(/PNG、JPEG 或 WebP.*10 MB.*10 张.*200 MB.*8192.*1600 万像素/);
    await add.blur();
    await expect(limits).toHaveCount(0);
    await add.hover();
    await expect(limits).toContainText("8192");
    await page.keyboard.press("Escape");
    await add.setInputFiles([file("first.png"), file("second.png")]);
    await expect(component.getByRole("button", { name: "放大 first.png" })).toBeVisible();
    await expect(component.getByRole("button", { name: "放大 second.png" })).toBeVisible();
    await expect(component).not.toContainText(/上传成功|已上传2张/);
    await component.getByRole("button", { name: "放大 first.png" }).click();
    await expect(page.getByRole("dialog", { name: "first.png" })).toBeVisible();
    await page.keyboard.press("Escape");
    await page.reload();
    await expect(component.getByRole("button", { name: "放大 first.png" })).toBeVisible();
    const second = await browser.newContext({ baseURL: new URL(page.url()).origin, viewport: { width, height: 844 } });
    try {
      const member = await second.newPage();
      await loginProjectUser(member, "fixture-member"); await member.goto(url);
      await expect(member.getByRole("button", { name: "放大 first.png" })).toBeVisible();
      await expect(member.getByLabel("服务端风险图片").locator("input[type=file]")).toHaveCount(0);
      expect(await member.getByRole("img", { name: "first.png", exact: true }).evaluate((img: HTMLImageElement) => img.complete && img.naturalWidth > 0)).toBe(true);
    } finally { await second.close(); }
    const errors: string[] = [];
    page.on("pageerror", error => errors.push(error.message));
    page.on("console", message => { if (message.type() === "error") errors.push(message.text()); });
    await component.getByRole("button", { name: "删除图片 first.png" }).click();
    await page.getByRole("button", { name: "取消", exact: true }).click();
    await expect(component.getByRole("button", { name: "放大 first.png" })).toBeVisible();
    await component.getByRole("button", { name: "删除图片 first.png" }).click();
    await page.getByRole("button", { name: "删除图片", exact: true }).click();
    await expect(component.getByRole("button", { name: "放大 first.png" })).toHaveCount(0);
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
    expect(errors).toEqual([]);
    await info.attach(`risk-images-${width}`, { body: await component.screenshot({ type: "jpeg", quality: 65 }), contentType: "image/jpeg" });
    // Failure simulations intentionally create network/HTTP console messages; assertions above cover the healthy UI.
    await page.route(`**/api/project-risk-images/${projectId}/${risk.id}/uploads`, async route => {
      if (route.request().postData()?.includes("lost.png")) { await route.fetch(); await route.abort("failed"); }
      else if (route.request().postData()?.includes("failed.png")) await route.fulfill({ status: 503, json: { error: "合成上传故障" } });
      else await route.continue();
    });
    await component.locator("input[type=file]").setInputFiles([file("lost.png"), file("failed.png")]);
    await expect(component.getByRole("button", { name: "放大 lost.png" })).toBeVisible();
    await expect(component.getByRole("button", { name: "重试上传" })).toBeVisible();
    await page.unroute(`**/api/project-risk-images/${projectId}/${risk.id}/uploads`);
    await component.getByRole("button", { name: "重试上传" }).click();
    await expect(component.getByRole("button", { name: "放大 failed.png" })).toBeVisible();
    await page.route(`**/api/project-risk-images/${projectId}/${risk.id}/images/*`, async route => {
      if (route.request().method() === "DELETE") await route.fulfill({ status: 503, json: { error: "合成删除故障" } });
      else await route.continue();
    });
    await component.getByRole("button", { name: "删除图片 second.png" }).click();
    await page.getByRole("button", { name: "删除图片", exact: true }).click();
    await expect(component.getByText("合成删除故障")).toBeVisible();
    await expect(component.getByRole("button", { name: "放大 second.png" })).toBeVisible();
  });
}

test("invalid sizes create no risk upload requests or receipts, even across refresh and mixed selections", async ({ page }) => {
  await loginProjectUser(page);
  const api = projectApi(page);
  const { id: projectId } = await api.project.create.mutate({ customerGroupId: 1, ownerUserId: 2,
    name: "图片本地校验", businessType: "project" });
  const { project } = await api.project.get.query({ projectId });
  const risk = await api.projectRisk.create.mutate({ projectId, expectedProjectVersion: project.version,
    description: "合成图片大小校验", impact: "medium", likelihood: "medium", ownerUserId: 2 });
  const root = `/api/project-risk-images/${projectId}/${risk.id}`;
  const storage = `fde:risk-image-uploads:2:${projectId}:${risk.id}`;
  const receipts = () => page.evaluate(key => JSON.parse(localStorage.getItem(key) || "[]"), storage);
  const requests: string[] = [];
  page.on("request", request => {
    const path = new URL(request.url()).pathname;
    if (path === root + "/uploads" || path.startsWith(root + "/operations/")) requests.push(request.method());
  });
  await page.goto(`/#/projects/${projectId}?tab=risks`);
  const component = page.getByLabel("服务端风险图片");
  const input = component.getByLabel(`添加风险图片 ${risk.id}`, { exact: true });
  const empty = { ...file("空文件.png"), buffer: Buffer.alloc(0) };
  const oversized = { ...file("超限.png"), buffer: Buffer.alloc(10 * 1024 * 1024 + 1) };
  await input.setInputFiles([empty, oversized]);
  await expect(component.getByRole("alert")).toContainText("空文件.png：文件为空，请重新选择图片");
  await expect(component.getByRole("alert")).toContainText("超限.png：图片超过10MB");
  await expect(component.getByRole("button", { name: /核对上传结果|重试上传/ })).toHaveCount(0);
  expect(await receipts()).toEqual([]);
  await page.reload();
  await expect(input).toBeAttached();
  await expect(component.getByRole("alert")).toHaveCount(0);
  await expect(component.getByRole("button", { name: "核对上传结果" })).toHaveCount(0);
  await expect(component).not.toContainText("上次上传");
  expect(await receipts()).toEqual([]);
  expect(requests).toEqual([]);

  await input.setInputFiles([empty, file("合规.png")]);
  await expect(component.getByRole("alert")).toContainText("空文件.png：文件为空");
  await expect(component.getByRole("button", { name: "放大 合规.png" })).toBeVisible();
  expect(requests).toEqual(["GET", "POST"]);
  expect(await receipts()).toEqual([]);
});

test("JPG and JPEG distinguish a missing upload from HTTP 500 after commit across refresh", async ({ page }) => {
  await loginProjectUser(page);
  const api = projectApi(page);
  const { id: projectId } = await api.project.create.mutate({ customerGroupId: 1, ownerUserId: 2,
    name: "图片上传回执核对", businessType: "project" });
  const { project } = await api.project.get.query({ projectId });
  const risk = await api.projectRisk.create.mutate({ projectId, expectedProjectVersion: project.version,
    description: "合成网关响应", impact: "medium", likelihood: "medium", ownerUserId: 2 });
  const root = `/api/project-risk-images/${projectId}/${risk.id}`;
  const component = page.getByLabel("服务端风险图片");
  const jpeg = (name: string) => ({ name, mimeType: "image/jpeg", buffer: canvas.toBuffer("image/jpeg") });
  await page.goto(`/#/projects/${projectId}?tab=risks`);
  let posts = 0;
  await page.route(`**${root}/uploads`, async route => {
    posts++;
    if (posts === 1) expect((await route.fetch()).ok()).toBe(true);
    await route.fulfill({ status: 500, contentType: "text/html", body: "<html>gateway detail</html>" });
  });
  await component.getByLabel(`添加风险图片 ${risk.id}`, { exact: true })
    .setInputFiles([jpeg("已保存.jpeg"), jpeg("待重试.jpg")]);
  await expect(component.getByText("已上传1张，1张未完成，可重试")).toBeVisible();
  await expect(component.getByRole("button", { name: "放大 已保存.jpeg" })).toBeVisible();
  await expect(component).toContainText("图片上传失败（HTTP 500）");
  await expect(component).not.toContainText("gateway detail");
  expect(posts).toBe(2);
  const storage = `fde:risk-image-uploads:2:${projectId}:${risk.id}`;
  const remaining = await page.evaluate(key => JSON.parse(localStorage.getItem(key) || "[]"), storage);
  expect(remaining).toEqual([{ name: "待重试.jpg", key: expect.any(String), retry: "uncertain" }]);
  await page.reload();
  await component.getByRole("button", { name: "核对上传结果" }).click();
  await expect(component).toContainText("暂未查到本次上传记录");
  await expect(component).toContainText("上传结果尚未确认");
  await expect(component).not.toContainText("已核对上传结果");
  expect(posts).toBe(2);
  const retry = component.getByLabel("重新选择原文件重试 待重试.jpg");
  await retry.setInputFiles({ ...jpeg("待重试.jpg"), buffer: Buffer.alloc(0) });
  await expect(component.getByRole("alert")).toContainText("文件为空");
  expect(await page.evaluate(key => JSON.parse(localStorage.getItem(key) || "[]"), storage)).toEqual(remaining);
  expect(posts).toBe(2);
  await page.unroute(`**${root}/uploads`);
  await retry.setInputFiles(jpeg("待重试.jpg"));
  await expect(component.getByRole("alert")).toHaveCount(0);
  await expect(component.getByRole("button", { name: "放大 待重试.jpg" })).toBeVisible();
  const snapshot = await (await page.request.get(root)).json();
  expect(snapshot.images).toHaveLength(2);
  expect(snapshot.images).toContainEqual(expect.objectContaining({ name: "待重试.jpg", key: remaining[0].key }));
  expect(await (await page.request.get(`${root}/images/${remaining[0].key}`)).body()).toEqual(jpeg("待重试.jpg").buffer);
});

test("same-name selection after success and refresh uploads new bytes, while explicit retries keep their key", async ({ page }) => {
  await loginProjectUser(page);
  const api = projectApi(page);
  const { id: projectId } = await api.project.create.mutate({ customerGroupId: 1, ownerUserId: 2,
    name: "同名图片回执回归", businessType: "project" });
  const { project } = await api.project.get.query({ projectId });
  const risk = await api.projectRisk.create.mutate({ projectId, expectedProjectVersion: project.version,
    description: "同名不同字节", impact: "medium", likelihood: "medium", ownerUserId: 2 });
  const root = `/api/project-risk-images/${projectId}/${risk.id}`;
  const receiptKey = `fde:risk-image-uploads:2:${projectId}:${risk.id}`;
  await page.goto(`/#/projects/${projectId}?tab=risks`);
  const component = page.getByLabel("服务端风险图片");
  const input = component.getByLabel(`添加风险图片 ${risk.id}`, { exact: true });
  const snapshots = async () => (await (await page.request.get(root)).json()).images as { key: string; name: string }[];
  await input.setInputFiles(file("same.png"));
  await expect(component.getByRole("button", { name: "放大 same.png" })).toHaveCount(1);
  await expect.poll(() => page.evaluate(key => JSON.parse(localStorage.getItem(key) || "[]").length, receiptKey)).toBe(0);
  const first = (await snapshots())[0];
  // An older app version may have persisted a successful receipt. Refresh must reconcile it.
  await page.evaluate(({ receiptKey, first }) => localStorage.setItem(receiptKey, JSON.stringify([{ key: first.key, name: first.name }])), { receiptKey, first });
  await page.reload();
  await expect(component.getByRole("button", { name: "放大 same.png" })).toHaveCount(1);
  await expect.poll(() => page.evaluate(key => JSON.parse(localStorage.getItem(key) || "[]").length, receiptKey)).toBe(0);
  const changed = createCanvas(4, 4); changed.getContext("2d").fillStyle = "#ff0000";
  changed.getContext("2d").fillRect(0, 0, 4, 4);
  const different = changed.toBuffer("image/png");
  expect(different.equals(png)).toBe(false);
  const posted = page.waitForResponse(response => response.url().endsWith(root + "/uploads") && response.request().method() === "POST");
  await input.setInputFiles({ name: "same.png", mimeType: "image/png", buffer: different });
  const uploaded = await posted;
  expect(uploaded.status()).toBe(200);
  const uploadedKey = (await uploaded.json()).image.key;
  expect(uploadedKey).not.toBe(first.key);
  await expect(component.getByRole("button", { name: "放大 same.png" })).toHaveCount(2);
  const saved = await snapshots();
  const next = saved.find(image => image.key !== first.key)!;
  expect(next.key).toBe(uploadedKey);
  expect(await (await page.request.get(`${root}/images/${first.key}`)).body()).toEqual(png);
  expect(await (await page.request.get(`${root}/images/${next.key}`)).body()).toEqual(different);

  // Lose a real committed POST and its immediate receipt lookup, then explicitly retry the same key.
  let hideReceipt = false;
  await page.route(`**${root}/uploads`, async route => {
    await route.fetch(); hideReceipt = true; await route.abort("failed");
  });
  await page.route(`**${root}/operations/*`, async route => hideReceipt ? route.abort("failed") : route.continue());
  await input.setInputFiles(file("lost-refresh.png"));
  await expect(component.getByRole("button", { name: "重试上传" })).toBeVisible();
  const lost = (await snapshots()).find(image => image.name === "lost-refresh.png")!;
  expect(lost).toBeTruthy();
  await page.unroute(`**${root}/uploads`); await page.unroute(`**${root}/operations/*`);
  await component.getByRole("button", { name: "重试上传" }).click();
  await expect(component.getByRole("button", { name: "重试上传" })).toHaveCount(0);
  expect((await snapshots()).filter(image => image.name === "lost-refresh.png")).toEqual([lost]);
  await page.reload();
  expect(await (await page.request.get(`${root}/images/${lost.key}`)).body()).toEqual(png);
  await expect.poll(() => page.evaluate(key => JSON.parse(localStorage.getItem(key) || "[]").length, receiptKey)).toBe(0);
});

test("historical risk image notices reconcile by key and close locally across reloads", async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await loginProjectUser(page);
  const api = projectApi(page);
  const { id: projectId } = await api.project.create.mutate({ customerGroupId: 1, ownerUserId: 2,
    name: "历史上传提示", businessType: "project" });
  const { project } = await api.project.get.query({ projectId });
  const risk = await api.projectRisk.create.mutate({ projectId, expectedProjectVersion: project.version,
    description: "旧上传结果核对", impact: "medium", likelihood: "medium", ownerUserId: 2 });
  const root = `/api/project-risk-images/${projectId}/${risk.id}`;
  const storage = `fde:risk-image-uploads:2:${projectId}:${risk.id}`;
  const component = page.getByLabel("服务端风险图片");
  const receipts = () => page.evaluate(key => JSON.parse(localStorage.getItem(key) || "[]"), storage);
  const old = { key: crypto.randomUUID(), name: "同名.png" };
  const missing = { ...old, key: crypto.randomUUID(), retry: "uncertain" };
  const pending = { key: crypto.randomUUID(), name: "处理中.png" };
  const deleted = { key: crypto.randomUUID(), name: "已删除.png" };
  const seed = [deleted, old, missing];
  await page.evaluate(({ storage, seed }) => localStorage.setItem(storage, JSON.stringify(seed)), { storage, seed });
  const checked: string[] = [];
  const writes: string[] = [];
  const operation = { state: "uploading", image: pending, cleanupPending: false };
  let settled = false;
  await page.route(url => url.pathname === root || url.pathname.startsWith(root + "/"), async route => {
    const request = route.request();
    const path = new URL(request.url()).pathname;
    if (request.method() !== "GET") {
      writes.push(path);
      return route.abort();
    }
    if (path === root) return route.fulfill({ json: { images: [], pending: [operation] } });
    const key = path.split("/").pop()!;
    checked.push(key);
    if (key === deleted.key || (key === missing.key && settled)) {
      return route.fulfill({ json: { state: "deleted", image: { key }, cleanupPending: false } });
    }
    if (key === old.key) return route.fulfill({ status: 503, body: "unavailable" });
    return route.fulfill({ contentType: "application/json", body: "null" });
  });
  await page.goto(`/#/projects/${projectId}?tab=risks`);
  await expect.poll(() => checked).toContain(missing.key);
  await expect.poll(receipts).toEqual([old, missing]);
  const close = component.getByRole("button", { name: "关闭上传提示 同名.png" });
  await expect(close).toHaveCount(1);
  await component.getByRole("button", { name: "查看其他 1 条上传提示" }).click();
  await expect(close).toHaveCount(2);
  await close.last().click();
  await expect.poll(receipts).toEqual([old, { ...missing, dismissed: true }]);
  await expect(close).toHaveCount(1);
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
  await close.click();
  await expect(close).toHaveCount(0);
  await expect(component.getByText(/处理中.png：上传未完成/)).toBeVisible();
  checked.length = 0;
  settled = true;
  await page.reload();
  await expect.poll(() => checked).toContain(missing.key);
  await expect.poll(receipts).toEqual([{ ...old, dismissed: true }]);
  await expect(component.getByRole("button", { name: "核对结果" })).toBeVisible();
  await expect(component).not.toContainText("同名.png");
  await expect(component.getByRole("button", { name: "核对上传结果" })).toHaveCount(0);
  expect(writes).toEqual([]);
});

test("a late history lookup cannot erase an explicit retry or delete a new same-name image", async ({ page }) => {
  await loginProjectUser(page);
  const api = projectApi(page);
  const { id: projectId } = await api.project.create.mutate({ customerGroupId: 1, ownerUserId: 2,
    name: "核对与重试", businessType: "project" });
  const { project } = await api.project.get.query({ projectId });
  const risk = await api.projectRisk.create.mutate({ projectId, expectedProjectVersion: project.version,
    description: "合成迟到回执", impact: "medium", likelihood: "medium", ownerUserId: 2 });
  const root = `/api/project-risk-images/${projectId}/${risk.id}`;
  const storage = `fde:risk-image-uploads:2:${projectId}:${risk.id}`;
  const old = { key: crypto.randomUUID(), name: "迟到.png" };
  await page.evaluate(({ storage, old }) => localStorage.setItem(storage, JSON.stringify([old])), { storage, old });
  let retrying = false;
  let markStarted!: () => void;
  const started = new Promise<void>(resolve => { markStarted = resolve; });
  let release!: () => void;
  const hold = new Promise<void>(resolve => { release = resolve; });
  const lookup = root + "/operations/" + old.key;
  await page.route(`**${lookup}`, async route => {
    if (retrying) return route.continue();
    markStarted();
    await hold;
    return route.fulfill({ json: { state: "active", image: old } });
  });
  await page.goto(`/#/projects/${projectId}?tab=risks`);
  await started;
  const component = page.getByLabel("服务端风险图片");
  await page.route(`**${root}/uploads`, route => route.fulfill({ status: 500, body: "proxy error" }));
  retrying = true;
  try {
    await component.getByLabel("重新选择原文件重试 迟到.png").setInputFiles(file(old.name));
    await expect(component.getByRole("button", { name: "重试上传" })).toBeEnabled();
  } finally {
    const late = page.waitForResponse(response => response.url().endsWith(lookup));
    release();
    await (await late).finished();
  }
  await page.unroute(`**${root}/uploads`);
  await component.getByLabel(`添加风险图片 ${risk.id}`, { exact: true }).setInputFiles(file(old.name));
  const saved = component.getByRole("button", { name: "放大 迟到.png" });
  await expect(saved).toBeVisible();
  await expect(component.getByRole("button", { name: "重试上传" })).toBeVisible();
  await component.getByRole("button", { name: "关闭上传提示 迟到.png" }).click();
  await expect(component).not.toContainText("HTTP 500");
  expect(await page.evaluate(key => JSON.parse(localStorage.getItem(key)!), storage))
    .toEqual([{ ...old, retry: "uncertain", dismissed: true }]);
  await page.unroute(`**${lookup}`);
  await page.reload();
  await expect(saved).toBeVisible();
  await expect(component.getByRole("button", { name: "关闭上传提示 迟到.png" })).toHaveCount(0);
  const { images } = await (await page.request.get(root)).json();
  expect(images).toHaveLength(1);
  expect(images[0].key).not.toBe(old.key);
  expect(await (await page.request.get(`${root}/images/${images[0].key}`)).body()).toEqual(png);
});

test("risk text, personnel and images remain consistent when ownership changes across accounts", async ({ page, browser }) => {
  await loginProjectUser(page);
  const api = projectApi(page);
  const { id: projectId } = await api.project.create.mutate({ customerGroupId: 1, ownerUserId: 2,
    name: "风险三功能联合验收", businessType: "project" });
  for (const userId of [3, 4]) {
    const { project } = await api.project.get.query({ projectId });
    await api.project.addMember.mutate({ projectId, userId, role: "developer", expectedProjectVersion: project.version });
  }
  const detail = await api.project.get.query({ projectId });
  const risk = await api.projectRisk.create.mutate({ projectId, expectedProjectVersion: detail.project.version,
    description: "联合验收原描述", ownerUserId: 3 });
  const member = detail.members.find(person => person.userId === 3)!;
  const memberName = member.displayName || member.username;
  const url = `/#/projects/${projectId}?tab=risks`;
  const context = await browser.newContext({ baseURL: new URL(page.url()).origin });
  try {
    const former = await context.newPage();
    await loginProjectUser(former, "fixture-member"); await former.goto(url);
    await former.getByLabel(`添加风险图片 ${risk.id}`, { exact: true }).setInputFiles(file("preserved.png"));
    await expect(former.getByRole("button", { name: "放大 preserved.png" })).toBeVisible();
    await former.getByRole("button", { name: "风险内容 " + risk.code, exact: true }).click();
    await former.getByRole("textbox", { name: "风险内容 " + risk.code, exact: true }).fill("联合验收已编辑描述");
    await former.getByRole("textbox", { name: "风险内容 " + risk.code, exact: true }).press("Enter");
    await expect(former.getByRole("button", { name: "风险内容 " + risk.code, exact: true })).toContainText("联合验收已编辑描述");
    await page.goto(url);
    await page.getByRole("button", { name: "编辑风险成员 " + risk.code }).click();
    await page.getByLabel("风险主负责人 " + risk.code, { exact: true }).selectOption("4");
    await page.getByRole("checkbox", { name: "风险协作人 " + memberName, exact: true }).check();
    await page.getByRole("button", { name: "保存人员", exact: true }).click();
    await expect(page.getByRole("group", { name: "选择风险成员" })).toHaveCount(0);
    await former.reload();
    await expect(former.getByRole("button", { name: "放大 preserved.png" })).toBeVisible();
    await expect(former.getByLabel(`添加风险图片 ${risk.id}`, { exact: true })).toHaveCount(0);
    await expect(former.getByRole("button", { name: "删除图片 preserved.png" })).toHaveCount(0);
    await expect(former.getByRole("article")).toContainText("联合验收已编辑描述");
    // Switch account in the isolated context; the new owner can modify the same server-backed images.
    await context.clearCookies();
    const current = await context.newPage();
    await loginProjectUser(current, "fixture-viewer"); await current.goto(url);
    await expect(current.getByRole("button", { name: "放大 preserved.png" })).toBeVisible();
    await current.getByLabel(`添加风险图片 ${risk.id}`, { exact: true }).setInputFiles(file("new-owner.png"));
    await expect(current.getByRole("button", { name: "放大 new-owner.png" })).toBeVisible();
    await current.getByRole("button", { name: "删除图片 new-owner.png" }).click();
    await current.getByRole("button", { name: "删除图片", exact: true }).click();
    await expect(current.getByRole("button", { name: "放大 new-owner.png" })).toHaveCount(0);
    await current.reload();
    await expect(current.getByRole("button", { name: "放大 preserved.png" })).toBeVisible();
    const saved = (await api.projectRisk.list.query({ projectId }))[0];
    expect(saved).toMatchObject({ description: "联合验收已编辑描述", ownerUserId: 4 });
    expect((await api.projectRisk.people.query({ projectId })).risks[0].collaborators.map(person => person.userId)).toEqual([3]);
  } finally { await context.close(); }
});

async function recoveryFixture(page: import("@playwright/test").Page, name: string) {
  await loginProjectUser(page);
  const api = projectApi(page);
  const { id: projectId } = await api.project.create.mutate({ customerGroupId: 1, ownerUserId: 2,
    name, businessType: "project" });
  const { project } = await api.project.get.query({ projectId });
  const risk = await api.projectRisk.create.mutate({ projectId, expectedProjectVersion: project.version,
    description: name, impact: "medium", likelihood: "medium", ownerUserId: 2 });
  const root = `/api/project-risk-images/${projectId}/${risk.id}`;
  const storage = `fde:risk-image-uploads:2:${projectId}:${risk.id}`;
  const component = page.getByLabel("服务端风险图片");
  const original = { key: crypto.randomUUID(), name: "original.png" };
  await page.evaluate(({ storage, original }) => localStorage.setItem(storage, JSON.stringify([original])), { storage, original });
  const close = component.getByRole("button", { name: "关闭上传提示 original.png" });
  const receipts = () => page.evaluate(key => JSON.parse(localStorage.getItem(key) || "[]"), storage);
  const open = async () => {
    const checked = page.waitForResponse(response => response.url().endsWith(root + "/operations/" + original.key));
    await page.goto(`/#/projects/${projectId}?tab=risks`);
    await checked;
    await expect(close).toBeVisible();
  };
  return { root, storage, original, component, close, receipts, open, riskId: risk.id };
}

test("risk image evidence clears a hover boundary without changing the card or upload receipt", async ({ page }, info) => {
  const { root, original, component, close, receipts, open } = await recoveryFixture(page, "截图悬停边界");
  const failed = { state: "failed", image: { ...original, size: png.length, mimeType: "image/png" }, cleanupPending: false };
  await page.route(url => url.pathname === root || url.pathname.startsWith(root + "/"), route =>
    route.fulfill({ json: new URL(route.request().url()).pathname === root
      ? { images: [], pending: [failed] } : failed }));
  await open();
  const card = page.getByRole("article", { name: "风险卡片 截图悬停边界", exact: true });
  await page.mouse.move(0, 0);
  await card.scrollIntoViewIfNeeded();
  const box = await card.boundingBox();
  expect(box).not.toBeNull();
  // Exercise real desktop hover motion before taking the neutral evidence.
  await page.mouse.move(box!.x + box!.width / 2, box!.y + box!.height - 3);
  const sample = () => card.evaluate(element => new Promise<Array<{ y: number; transform: string; hovered: boolean }>>(resolve => {
    const frames: Array<{ y: number; transform: string; hovered: boolean }> = [];
    const tick = () => {
      frames.push({ y: element.getBoundingClientRect().y,
        transform: getComputedStyle(element).transform, hovered: element.matches(":hover") });
      if (frames.length === 60) resolve(frames);
      else requestAnimationFrame(tick);
    };
    requestAnimationFrame(tick);
  }));
  const before = await sample();
  let previousScreenshotError: string | null = null;
  try {
    // Bounded probe of the previous capture method. The real evidence below
    // retains Playwright's ordinary stability check and the test's 45s limit.
    await component.screenshot({ animations: "disabled", timeout: 1_500 });
  } catch (error) { previousScreenshotError = error instanceof Error ? error.message : String(error); }
  const beforeReceipt = await receipts();
  const evidence = await riskImageEvidence(component);
  const after = await sample();
  await info.attach("risk-hover-boundary-diagnostics", {
    body: Buffer.from(JSON.stringify({ before, previousScreenshotError, after }, null, 2)),
    contentType: "application/json",
  });
  await info.attach("risk-hover-boundary-stable", { body: evidence, contentType: "image/png" });
  expect(new Set(before.map(frame => frame.y)).size).toBeGreaterThan(1);
  expect(before.some(frame => frame.hovered)).toBe(true);
  expect(after.every(frame => !frame.hovered)).toBe(true);
  expect(new Set(after.map(frame => frame.y)).size).toBe(1);
  await expect(close).toBeVisible();
  await expect(component.getByRole("button", { name: "放弃本次上传", exact: true })).toBeVisible();
  expect(await receipts()).toEqual(beforeReceipt);
});

test("original-key retry retires the stale abandon action before the list refresh completes", async ({ page }, info) => {
  const { root, original, component, close, receipts, open, riskId } = await recoveryFixture(page, "隐藏后原编号重试");
  const failed = { state: "failed", image: { ...original, size: png.length, mimeType: "image/png" }, cleanupPending: false };
  const writes: string[] = [];
  const errors: string[] = [];
  page.on("pageerror", error => errors.push(error.message));
  page.on("console", message => { if (message.type() === "error") errors.push(message.text()); });
  // Simulate the failed reservation only. The retry POST, subsequent list and image reads use the real API.
  let retrying = false;
  let releaseList!: () => void;
  const holdList = new Promise<void>(resolve => { releaseList = resolve; });
  await page.route(url => url.pathname === root || url.pathname.startsWith(root + "/"), async route => {
    const request = route.request();
    const path = new URL(request.url()).pathname;
    if (request.method() !== "GET") writes.push(path);
    if (path === root + "/uploads") retrying = true;
    if (retrying && path === root) await holdList;
    if (!retrying) {
      if (path === root) return route.fulfill({ json: { images: [], pending: [failed] } });
      if (path === root + "/operations/" + original.key || path === root + "/operations/" + original.key + "/cleanup")
        return route.fulfill({ json: failed });
    }
    return route.continue();
  });
  await open();
  await info.attach("risk-retry-previous-capture-diagnostics", {
    body: Buffer.from(JSON.stringify(await probeRiskImageEvidence(component), null, 2)),
    contentType: "application/json",
  });
  await info.attach("risk-retry-before-dismiss", { body: await riskImageEvidence(component), contentType: "image/png" });
  await close.click();
  await expect.poll(receipts).toEqual([{ ...original, dismissed: true }]);
  await page.reload();
  const check = component.getByRole("button", { name: "核对结果", exact: true });
  await expect(check).toBeVisible();
  await expect(close).toHaveCount(0);
  expect(writes).toEqual([]);
  await check.click();
  await expect(component.getByText("上传未完成，请原上传者选择原文件重试")).toBeVisible();
  const picker = component.getByLabel("重新选择原文件重试 original.png");
  await expect(picker).toBeEnabled();
  for (const width of [1440, 1024, 390, 375]) {
    await page.setViewportSize({ width, height: width < 400 ? 844 : 900 });
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
    await info.attach("risk-retry-" + width, { body: await riskImageEvidence(component), contentType: "image/png" });
  }
  const abandon = component.getByRole("button", { name: "放弃本次上传" });
  await expect(abandon).toBeEnabled();
  const posted = page.waitForResponse(response => response.url().endsWith(root + "/uploads"));
  const refreshing = page.waitForRequest(request => retrying && request.url().endsWith(root));
  try {
    await picker.setInputFiles(file(original.name));
    const result = await posted;
    expect(result.status()).toBe(200);
    expect((await result.json()).image.key).toBe(original.key);
    await refreshing;
    await expect(component.getByLabel("添加风险图片 " + riskId, { exact: true })).toBeEnabled();
    await expect(abandon).toHaveCount(0);
    await expect(component).not.toContainText("上传未完成");
    expect(writes).toEqual([root + "/operations/" + original.key + "/cleanup", root + "/uploads"]);
  } finally { releaseList(); }
  const refreshed = await (await refreshing).response();
  expect(await refreshed?.json()).toMatchObject({ images: [original], pending: [] });
  await expect(component.getByRole("button", { name: "放大 original.png" })).toHaveCount(1);
  await expect(component).not.toContainText("上传未完成");
  await expect(picker).toHaveCount(0);
  await expect.poll(receipts).toEqual([]);
  expect(writes).toEqual([root + "/operations/" + original.key + "/cleanup", root + "/uploads"]);
  await page.reload();
  await expect(component.getByRole("button", { name: "放大 original.png" })).toBeVisible();
  await expect(close).toHaveCount(0);
  const snapshot = await (await page.request.get(root)).json();
  expect(snapshot.images).toMatchObject([original]);
  expect(snapshot.pending).toEqual([]);
  expect(await (await page.request.get(root + "/images/" + original.key)).body()).toEqual(png);
  expect(errors).toEqual([]);
});

for (const [width, committed] of [[1440, true], [390, true], [390, false]] as const) {
  test(`lost retry response and lookup block abandon until the list confirms ${committed ? "saved" : "failed"} at ${width}px`, async ({ page }, info) => {
    await page.setViewportSize({ width, height: width === 390 ? 844 : 900 });
    const { root, original, component, close, receipts, open, riskId } = await recoveryFixture(page,
      `重试丢响应-${width}-${committed ? "已保存" : "仍失败"}`);
    const failed = { state: "failed", image: { ...original, size: png.length, mimeType: "image/png" }, cleanupPending: false };
    const lookup = root + "/operations/" + original.key;
    const uploads = root + "/uploads";
    const writes: string[] = [];
    const errors: string[] = [];
    page.on("pageerror", error => errors.push(error.message));
    page.on("console", message => {
      if (message.type() !== "error") return;
      // Only the two intentionally aborted requests may report a transport error.
      if (message.text().includes("net::ERR_FAILED") && [uploads, lookup].some(path => message.location().url.endsWith(path))) return;
      errors.push(message.text());
    });
    let retried = false, lookupLost = false, abandoned = false;
    let release!: () => void;
    const holdList = new Promise<void>(resolve => { release = resolve; });
    await page.route(url => url.pathname === root || url.pathname.startsWith(root + "/"), async route => {
      const request = route.request();
      const path = new URL(request.url()).pathname;
      if (request.method() !== "GET") writes.push(request.method() + " " + path);
      if (path === uploads) {
        if (committed) {
          const saved = await route.fetch();
          expect(saved.status()).toBe(200);
          expect(await saved.json()).toMatchObject({ state: "active", image: original });
        }
        retried = true;
        return route.abort("failed");
      }
      if (path === lookup && retried && !lookupLost) {
        lookupLost = true;
        return route.abort("failed");
      }
      if (path === root && retried) await holdList;
      if (!retried || !committed) {
        if (path === root) return route.fulfill({ json: { images: [], pending: abandoned ? [] : [failed] } });
        if (path === lookup) return route.fulfill({ json: failed });
        if (path === lookup + "/abandon") {
          abandoned = true;
          return route.fulfill({ json: { ...failed, state: "deleted" } });
        }
      }
      return route.continue();
    });

    await open();
    const abandon = component.getByRole("button", { name: "放弃本次上传" });
    await expect(abandon).toBeEnabled();
    await close.click();
    const refreshing = page.waitForRequest(request => retried && request.url().endsWith(root));
    try {
      await component.getByLabel("重新选择原文件重试 original.png").setInputFiles(file(original.name));
      await refreshing;
      expect(lookupLost).toBe(true);
      await expect(component.getByLabel("添加风险图片 " + riskId, { exact: true })).toBeEnabled();
      await expect(abandon).toHaveCount(0);
      await expect(component).toContainText("上传结果尚未确认");
      await expect.poll(receipts).toEqual([{ ...original, retry: "uncertain" }]);
      expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
      await info.attach("unconfirmed-retry-" + width, { body: await component.screenshot({ animations: "disabled" }), contentType: "image/png" });
      await close.click();
      await expect(close).toHaveCount(0);
      await expect(abandon).toHaveCount(0);
      await expect.poll(receipts).toEqual([{ ...original, retry: "uncertain", dismissed: true }]);
      expect(writes).toEqual(["POST " + uploads]);
    } finally { release(); }

    if (committed) {
      const saved = component.getByRole("button", { name: "放大 original.png" });
      await expect(saved).toHaveCount(1);
      await expect(abandon).toHaveCount(0);
      await page.reload();
      await expect(saved).toHaveCount(1);
      await expect.poll(receipts).toEqual([]);
      const snapshot = await (await page.request.get(root)).json();
      expect(snapshot).toMatchObject({ images: [original], pending: [] });
      expect(await (await page.request.get(root + "/images/" + original.key)).body()).toEqual(png);
      expect(writes).toEqual(["POST " + uploads]);
    } else {
      await expect(abandon).toBeEnabled();
      await abandon.click();
      await page.getByRole("button", { name: "取消", exact: true }).click();
      expect(writes).toEqual(["POST " + uploads]);
      await abandon.click();
      await page.getByRole("button", { name: "确认放弃", exact: true }).click();
      await expect(abandon).toHaveCount(0);
      await expect.poll(receipts).toEqual([]);
      expect(writes).toEqual(["POST " + uploads, "POST " + lookup + "/abandon"]);
    }
    expect(errors).toEqual([]);
  });
}

for (const keepFailure of [false, true]) {
  test(`dismissing A while B uploads leaves ${keepFailure ? "only C" : "nothing"} to retry`, async ({ page }, info) => {
    const { root, component, close, open, riskId, receipts, original } = await recoveryFixture(page,
      keepFailure ? "批量上传保留未关闭项" : "批量上传关闭唯一失败项");
    await open();
    await close.click();
    let posts = 0;
    let releaseB!: () => void;
    const holdB = new Promise<void>(resolve => { releaseB = resolve; });
    await page.route(`**${root}/uploads`, async route => {
      posts++;
      if (posts === 1 || posts === 3) return route.fulfill({ status: 400, json: { error: "登记前失败" } });
      if (posts === 2) {
        const response = await route.fetch();
        await holdB;
        return route.fulfill({ response });
      }
      return route.continue();
    });
    const add = component.getByLabel("添加风险图片 " + riskId, { exact: true });
    const closeA = component.getByRole("button", { name: "关闭上传提示 A.png" });
    const retry = component.getByRole("button", { name: "重试上传" });
    try {
      await add.setInputFiles(keepFailure ? [file("A.png"), file("B.png"), file("C.png")] : [file("A.png"), file("B.png")]);
      await expect.poll(() => posts).toBe(2);
      await expect(add).toBeDisabled();
      await closeA.click();
      await expect(closeA).toHaveCount(0);
    } finally { releaseB(); }
    await expect(add).toBeEnabled();
    await expect(component.getByRole("button", { name: "放大 B.png" })).toBeVisible();
    await expect(closeA).toHaveCount(0);
    await info.attach("risk-batch-result", { body: await component.screenshot({ animations: "disabled" }), contentType: "image/png" });
    if (keepFailure) {
      await expect(component.getByText("已上传1张，1张未完成，可重试", { exact: true })).toBeVisible();
      await expect(component.getByRole("button", { name: "关闭上传提示 C.png" })).toBeVisible();
      await retry.click();
      await expect(component.getByRole("button", { name: "放大 C.png" })).toBeVisible();
    }
    await expect(component).not.toContainText("未完成，可重试");
    await expect(retry).toHaveCount(0);
    expect(posts).toBe(keepFailure ? 4 : 2);
    expect(await receipts()).toMatchObject([{ ...original, dismissed: true }, { name: "A.png", dismissed: true }]);
    const snapshot = await (await page.request.get(root)).json();
    expect(snapshot.images.map((image: { name: string }) => image.name).sort()).toEqual(keepFailure ? ["B.png", "C.png"] : ["B.png"]);
  });
}

test("offline failure is dismissible while list refresh is paused and other receipts remain usable", async ({ page, context }) => {
  const { component, close, original, receipts, open, riskId } = await recoveryFixture(page, "断网关闭失败提示");
  await open();
  const offlineClose = component.getByRole("button", { name: "关闭上传提示 offline.png" });
  await context.setOffline(true);
  try {
    await expect.poll(() => page.evaluate(() => navigator.onLine)).toBe(false);
    await component.getByLabel("添加风险图片 " + riskId, { exact: true }).setInputFiles(file("offline.png"));
    await expect(offlineClose).toBeEnabled();
    await component.getByRole("button", { name: "查看其他 1 条上传提示" }).click();
    await expect(close).toBeEnabled();
    await offlineClose.click();
    await expect(offlineClose).toHaveCount(0);
    expect(await receipts()).toMatchObject([original, { name: "offline.png", dismissed: true }]);
    expect(await page.evaluate(() => navigator.onLine)).toBe(false);
  } finally { await context.setOffline(false); }
  await page.reload();
  await expect(close).toBeEnabled();
  await expect(offlineClose).toHaveCount(0);
  await close.click();
  await expect(close).toHaveCount(0);
});

test("a failed browser receipt read keeps the notice until dismissal can be persisted", async ({ page }) => {
  const { component, storage, close, original, receipts, open } = await recoveryFixture(page, "回执暂不可读");
  await open();
  await page.evaluate(storage => {
    const read = Storage.prototype.getItem;
    Storage.prototype.getItem = function(key) {
      if (key === storage) {
        Storage.prototype.getItem = read;
        throw new DOMException("Synthetic unavailable storage", "SecurityError");
      }
      return read.call(this, key);
    };
  }, storage);
  await close.click();
  await expect(component.getByText("无法关闭提示，请检查浏览器存储后重试")).toBeVisible();
  await expect(close).toBeEnabled();
  expect(await receipts()).toEqual([original]);
  await close.click();
  await expect(close).toHaveCount(0);
  expect(await receipts()).toEqual([{ ...original, dismissed: true }]);
  const checked = page.waitForResponse(response => response.url().endsWith("/operations/" + original.key));
  await page.reload();
  await checked;
  await expect(close).toHaveCount(0);
});

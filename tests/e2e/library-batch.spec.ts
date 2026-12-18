import { randomUUID } from "node:crypto";
import { expect, test } from "@playwright/test";
import { syntheticWordAndSlides } from "../support/projectZipDocuments";
import { loginProjectUser, projectApi } from "../support/projectBrowser";

for (const width of [1440,390]) test(`batch uploads show partial results and reconcile lost responses at ${width}px`, async ({page,browser},info) => {
  await page.setViewportSize({width,height:width === 390 ? 844 : 900});
  const errors:string[]=[]; page.on("pageerror",error=>errors.push(error.message));
  await loginProjectUser(page);
  const api=projectApi(page);
  const {id:projectId}=await api.project.create.mutate({name:"Batch "+width,businessType:"project",ownerUserId:2,customerGroupId:1});
  await api.project.addMember.mutate({projectId,userId:3,role:"developer",expectedProjectVersion:(await api.project.get.query({projectId})).project.version});
  await page.goto(`/#/projects/${projectId}?tab=sources`);
  await page.locator(".fl-toolbar").getByRole("button",{name:"上传资料"}).click();
  const dialog=page.getByRole("dialog",{name:"上传项目资料"});
  await dialog.getByLabel("选择资料文件").setInputFiles([
    {name:"one.txt",mimeType:"text/plain",buffer:Buffer.from("first synthetic")},
    {name:"broken.png",mimeType:"image/png",buffer:Buffer.from("not a png")},
    {name:"two.txt",mimeType:"text/plain",buffer:Buffer.from("second synthetic")},
  ]);
  let posts=0;
  await page.route("**/api/project-files/upload",async route=>{
    posts++;
    const response=await route.fetch();
    if(posts===1) await route.abort("failed"); else await route.fulfill({response});
  });
  const start=dialog.getByRole("button",{name:"保存到资料库"});
  await start.dblclick();
  await expect(dialog.getByLabel("上传项 one.txt")).toContainText("已保存");
  await expect(dialog.getByLabel("上传项 broken.png")).toContainText("失败");
  await expect(dialog.getByLabel("上传项 two.txt")).toContainText("已保存");
  expect(posts).toBe(3);
  await dialog.getByLabel("上传项 broken.png").getByRole("button",{name:"重试此项"}).click();
  await expect(dialog.getByLabel("上传项 broken.png").getByRole("button",{name:"重试此项"})).toBeEnabled();
  expect(posts).toBe(4);
  expect((await api.projectMemory.listSources.query({projectId})).items).toHaveLength(2);
  expect(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth)).toBe(true);
  expect(errors).toEqual([]);
  await info.attach("batch-"+width,{body:await page.screenshot(),contentType:"image/png"});
  const context=await browser.newContext({baseURL:new URL(page.url()).origin});
  try {
    const member=await context.newPage(); await loginProjectUser(member,"fixture-member");
    await member.goto(`/#/projects/${projectId}?tab=sources`); await member.reload();
    expect((await projectApi(member).projectMemory.listSources.query({projectId})).items).toHaveLength(2);
  } finally {await context.close();}
  // Count console errors on successful requests separately from the deliberate abort and invalid image.
  page.on("console", message => { if (message.type() === "error") errors.push(message.text()); });
  await dialog.getByLabel("所属阶段").selectOption("需求分析");
  await dialog.getByLabel("选择资料文件").setInputFiles([
    { name: "合成方案.docx", mimeType: "application/octet-stream", buffer: syntheticWordAndSlides().docx },
    { name: "合成说明.md", mimeType: "text/markdown", buffer: Buffer.from("# Synthetic") },
  ]);
  await start.click();
  await expect(dialog.getByText("已保存 4 · 失败 1 · 上传中 0")).toBeVisible();
  await expect(dialog.getByRole("button", { name: "关闭上传窗口" })).toBeEnabled();
  expect(posts).toBe(6);
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
  expect(errors).toEqual([]);
  await info.attach("saved-" + width, { body: await page.screenshot(), contentType: "image/png" });
});

test("stalled upload and receipt bodies time out, release the queue and allow reconciliation", async ({ page }) => {
  await loginProjectUser(page);
  const api = projectApi(page);
  const { id: projectId } = await api.project.create.mutate({
    name: "Synthetic stalled upload bodies", businessType: "project", ownerUserId: 2, customerGroupId: 1,
  });
  await page.goto(`/#/projects/${projectId}?tab=sources`);
  await page.locator(".fl-toolbar").getByRole("button", { name: "上传资料" }).click();
  const dialog = page.getByRole("dialog", { name: "上传项目资料" });
  await dialog.getByLabel("选择资料文件").setInputFiles(["first", "next"].map(name => ({
    name: name + ".txt", mimeType: "text/plain", buffer: Buffer.from("synthetic " + name),
  })));
  await page.clock.install();
  await page.evaluate(() => {
    const realFetch = window.fetch.bind(window);
    const seen = new Set<string>();
    window.fetch = async (input, init) => {
      const response = await realFetch(input, init);
      const url = response.url;
      const method = init?.method ?? "GET";
      if (!url.includes("/api/project-files/upload") || seen.has(method)) return response;
      seen.add(method);
      const signal = init!.signal!;
      return new Response(new ReadableStream({
        start(controller) {
          controller.enqueue(new TextEncoder().encode('{"'));
          signal.addEventListener("abort", () => controller.error(signal.reason), { once: true });
          document.documentElement.setAttribute("data-stalled", method);
        },
      }), { status: response.status });
    };
  });
  const posts: string[] = [];
  const lookups: string[] = [];
  page.on("request", request => {
    if (request.method() === "POST" && request.url().endsWith("/api/project-files/upload")) posts.push(request.url());
    if (request.url().includes("/api/project-files/uploads/")) lookups.push(request.url());
  });
  await dialog.getByRole("button", { name: "保存到资料库" }).click();
  for (const method of ["POST", "GET"]) {
    await expect(page.locator("html")).toHaveAttribute("data-stalled", method);
    await expect(dialog.getByText("已保存 0 · 失败 0 · 上传中 2")).toBeVisible();
    await page.clock.fastForward(method === "POST" ? 120_000 : 4_000);
  }
  const first = dialog.getByLabel("上传项 first.txt");
  await expect(first).toContainText("已保存");
  await expect(dialog.getByLabel("上传项 next.txt")).toContainText("已保存");
  await expect(dialog).not.toContainText(/待确认|核对结果|等待上传/);
  await expect(dialog.getByText("已保存 2 · 失败 0 · 上传中 0")).toBeVisible();
  expect(posts).toHaveLength(2);
  expect(lookups).toHaveLength(2);
  expect(lookups[1]).toBe(lookups[0]);
  await dialog.getByRole("button", { name: "关闭上传窗口" }).click();
  await expect(dialog).toBeHidden();
});

test("a gateway HTML 413 counts as failed and the next file is saved", async ({ page }) => {
  await loginProjectUser(page);
  const api = projectApi(page);
  const { id: projectId } = await api.project.create.mutate({
    name: "Synthetic gateway rejection", businessType: "project", ownerUserId: 2, customerGroupId: 1,
  });
  await page.goto(`/#/projects/${projectId}?tab=sources`);
  await page.locator(".fl-toolbar").getByRole("button", { name: "上传资料" }).click();
  const dialog = page.getByRole("dialog", { name: "上传项目资料" });
  await dialog.getByLabel("选择资料文件").setInputFiles(["oversize.txt", "valid.txt"].map(name => ({
    name, mimeType: "text/plain", buffer: Buffer.from("synthetic " + name),
  })));
  // The gateway answers the first POST before it reaches the application's receipt store.
  await page.route("**/api/project-files/upload", route => route.fulfill({
    status: 413, contentType: "text/html", body: "<html><h1>413 Request Entity Too Large</h1></html>",
  }), { times: 1 });
  await dialog.getByRole("button", { name: "保存到资料库" }).click();
  const rejected = dialog.getByLabel("上传项 oversize.txt");
  await expect(rejected.getByRole("status")).toContainText(/失败.*50\s*MiB/);
  await expect(dialog.getByLabel("上传项 valid.txt")).toContainText("已保存");
  await expect(rejected.getByRole("button", { name: "重试此项" })).toBeEnabled();
  await expect(dialog.getByText(/已保存 1 · 失败 1 · 上传中 0/)).toBeVisible();
  const { items } = await api.projectMemory.listSources.query({ projectId });
  expect(items.map(source => source.title)).toEqual(["valid.txt"]);
});

test("DOCX survives a stopped response and reload without a new POST, preserving stage counts and bytes", async ({ page }) => {
  await loginProjectUser(page);
  const api = projectApi(page);
  const { id: projectId } = await api.project.create.mutate({
    name: "Synthetic DOCX recovery", businessType: "project", ownerUserId: 2, customerGroupId: 1,
  });
  await page.goto("/#/projects/" + projectId + "?tab=sources");
  const open = page.locator(".fl-toolbar").getByRole("button", { name: "上传资料" });
  await open.click();
  const dialog = page.getByRole("dialog", { name: "上传项目资料" });
  const name = "合成技术方案.docx";
  const buffer = syntheticWordAndSlides().docx;
  await dialog.getByLabel("所属阶段").selectOption("程序开发");
  await dialog.getByLabel("选择资料文件").setInputFiles({ name, mimeType: "application/octet-stream", buffer });
  let posts = 0;
  await page.route("**/api/project-files/upload", async route => {
    posts++;
    const response = await route.fetch();
    expect(response.status()).toBe(201);
    await route.abort();
  });
  const lookup = "**/api/project-files/uploads/**";
  await page.route(lookup, route => route.fulfill({ json: { operation: null } }));
  const first = page.waitForResponse(lookup);
  await dialog.getByRole("button", { name: "保存到资料库" }).click();
  const url = (await first).url();
  await dialog.getByRole("button", { name: "停止上传" }).click();
  await expect(dialog.getByLabel("上传项 " + name)).toContainText("无法确认是否保存");
  await page.unroute(lookup);
  await page.reload();
  const read = page.waitForResponse(url);
  await open.click();
  expect((await read).status()).toBe(200);
  await expect(dialog.getByLabel("上传项 " + name)).toContainText("已保存");
  await dialog.getByRole("button", { name: "关闭上传窗口" }).click();
  await expect(dialog).toBeHidden();
  expect(posts).toBe(1);
  const nav = page.getByRole("navigation", { name: "项目资料分类" });
  for (const label of ["全部资料", "程序开发"])
    await expect(nav.getByRole("button", { name: new RegExp(label) }).locator("small")).toHaveText("1");
  await expect(page.getByRole("button", { name, exact: true })).toBeVisible();
  const { items } = await api.projectMemory.listSources.query({ projectId });
  expect(items).toHaveLength(1);
  const download = await page.request.get("/api/project-files/" + items[0].id + "/download");
  expect(download.status()).toBe(200);
  expect((await download.body()).equals(buffer)).toBe(true);
});

test("twenty pending uploads do not block a new batch or evict later unresolved operations", async ({ page }) => {
  await loginProjectUser(page);
  const api = projectApi(page);
  const { id: projectId } = await api.project.create.mutate({
    name: "Synthetic earlier batches", businessType: "project", ownerUserId: 2, customerGroupId: 1,
  });
  await page.goto("/#/projects/" + projectId + "?tab=sources");
  const key = "library-uploads:" + projectId + ":2";
  const oldIds: string[] = await page.evaluate(storageKey => {
    const rows = Array.from({ length: 20 }, (_, i) => ({
      id: crypto.randomUUID(), name: "old-" + i + ".txt", stage: "需求分析",
      occurredAt: new Date().toISOString(), pending: true, digest: "a".repeat(64),
    }));
    sessionStorage.setItem(storageKey, JSON.stringify(rows));
    return rows.map(row => row.id);
  }, key);
  let posts = 0;
  const queries: string[] = [];
  await page.route("**/api/project-files/uploads/**", async route => {
    const id = new URL(route.request().url()).pathname.split("/").pop()!;
    queries.push(id);
    const operation = oldIds.includes(id) ? { state: "pending", operationId: id } : null;
    await route.fulfill({ json: { operation } });
  });
  await page.route("**/api/project-files/upload", async route => {
    posts++;
    // One new operation also loses its reply before registration.
    if (posts === 1) await route.abort();
    else await route.continue();
  });
  const open = page.locator(".fl-toolbar").getByRole("button", { name: "上传资料" });
  await open.click();
  const dialog = page.getByRole("dialog", { name: "上传项目资料" });
  const history = dialog.getByRole("region", { name: "此前上传" });
  const current = dialog.getByRole("region", { name: "本次上传" });
  const input = dialog.getByLabel("选择资料文件");
  const files = Array.from({ length: 21 }, (_, i) => ({
    name: "new-" + i + ".txt", mimeType: "text/plain", buffer: Buffer.from("current batch " + i),
  }));
  await expect(history.getByLabel(/^上传项 /)).toHaveCount(20);
  await expect(input).toBeEnabled();
  await input.setInputFiles({ ...files[0], name: "old-0.txt" });
  await expect(dialog.getByRole("alert")).toContainText("同名文件有未完成的上传");
  await input.setInputFiles(files.slice(0, 20));
  await expect(current.getByLabel(/^上传项 /)).toHaveCount(20);
  await input.setInputFiles(files[20]);
  await expect(dialog.getByRole("alert")).toContainText("每批最多20个文件");
  await expect(current.getByLabel("上传项 new-20.txt")).toHaveCount(0);
  await dialog.getByRole("button", { name: "保存到资料库" }).click();
  await expect(current.getByText("已保存 19 · 失败 1 · 上传中 0")).toBeVisible({ timeout: 25_000 });
  expect((await api.projectMemory.listSources.query({ projectId })).items).toHaveLength(19);
  const old = history.getByLabel("上传项 old-0.txt");
  await expect(old.getByLabel("重新选择原文件")).toHaveCount(0);
  const count = () => queries.filter(id => id === oldIds[0]).length;
  expect(count()).toBe(4);
  await old.getByRole("button", { name: "重试读取" }).click();
  await expect.poll(count).toBe(8);
  await expect(old).toContainText("服务端仍在处理");
  expect(posts).toBe(20);
  await page.reload();
  await open.click();
  await expect(history.getByLabel(/^上传项 /)).toHaveCount(21);
  await expect(history.getByLabel("上传项 new-0.txt")).toBeVisible();
  await expect(history.getByLabel("上传项 old-19.txt")).toBeVisible();
  expect(posts).toBe(20);
});

test("without Web Crypto a reopened upload accepts only the original bytes and reuses the same operation", async ({ page }, info) => {
  await loginProjectUser(page);
  const api = projectApi(page);
  const { id: projectId } = await api.project.create.mutate({
    name: "Synthetic legacy upload recovery", businessType: "project", ownerUserId: 2, customerGroupId: 1,
  });
  await page.addInitScript(() => Object.defineProperty(crypto, "subtle", { configurable: true, value: undefined }));
  await page.goto("/#/projects/" + projectId + "?tab=sources");
  await page.reload();
  expect(await page.evaluate(() => Boolean(crypto.subtle))).toBe(false);
  const open = page.locator(".fl-toolbar").getByRole("button", { name: "上传资料" });
  const dialog = page.getByRole("dialog", { name: "上传项目资料" });
  const original = { name: "原件.txt", mimeType: "text/plain", buffer: Buffer.from("synthetic-A") };
  const key = "library-uploads:" + projectId + ":2";
  let posts = 0;
  await page.route("**/api/project-files/upload", async route => {
    if (++posts === 1) await route.abort();
    else await route.continue();
  });
  await open.click();
  await dialog.getByLabel("所属阶段").selectOption("程序开发");
  await dialog.getByLabel("选择资料文件").setInputFiles(original);
  const read = page.waitForResponse("**/api/project-files/uploads/**");
  await dialog.getByRole("button", { name: "保存到资料库" }).click();
  const first = await read;
  expect((await first.json()).operation).toBeNull();
  await dialog.getByRole("button", { name: "停止上传" }).click();
  await expect(dialog.getByLabel("上传项 原件.txt")).toContainText("无法确认是否保存");
  const operationId = new URL(first.url()).pathname.split("/").pop()!;
  const legacyId = await page.evaluate(storageKey => {
    const rows = JSON.parse(sessionStorage.getItem(storageKey)!);
    const id = crypto.randomUUID();
    rows.push({ id, name: "legacy.txt", occurredAt: new Date().toISOString(), stage: "需求分析" });
    sessionStorage.setItem(storageKey, JSON.stringify(rows));
    return id;
  }, key);

  await page.reload();
  await open.click();
  const legacy = dialog.getByLabel("上传项 legacy.txt");
  await expect(legacy).toContainText("旧记录缺少文件校验值");
  await expect(legacy).toContainText(legacyId);
  await legacy.getByRole("button", { name: "重试读取" }).click();
  await expect(legacy).toContainText("未收到保存回执");
  await expect(legacy).not.toContainText("重新选择原文件");
  await expect(legacy.locator("input")).toHaveCount(0);
  const row = dialog.getByLabel("上传项 原件.txt");
  const replace = row.getByLabel("重新选择原文件");
  await expect(replace).toBeEnabled();
  await replace.setInputFiles({ ...original, buffer: Buffer.from("synthetic-B") });
  await expect(dialog.getByRole("alert")).toContainText("文件与原操作不一致");
  expect(posts).toBe(1);
  await info.attach("upload-recovery", { body: await page.screenshot(), contentType: "image/png" });
  await replace.setInputFiles(original);
  await expect(row).toContainText("已保存");
  expect(posts).toBe(2);
  const { items } = await api.projectMemory.listSources.query({ projectId });
  expect(items).toHaveLength(1);
  expect(items[0].materialStage).toBe("程序开发");
  expect((await (await page.request.get(first.url())).json()).operation).toMatchObject({
    operationId, state: "saved", sourceDocumentId: items[0].id,
  });
  const response = await page.request.get("/api/project-files/" + items[0].id + "/download");
  expect((await response.body()).equals(original.buffer)).toBe(true);
});

test("two saved receipts refreshing the cache cannot cancel the foreground upload version read", async ({ page }) => {
  await loginProjectUser(page);
  const api = projectApi(page);
  const { id: projectId } = await api.project.create.mutate({
    name: "Synthetic interleaved receipts", businessType: "project", ownerUserId: 2, customerGroupId: 1,
  });
  await page.goto("/#/projects/" + projectId + "?tab=sources");
  const nav = page.getByRole("navigation", { name: "项目资料分类" });
  const total = nav.getByRole("button", { name: /^全部资料/ }).locator("small");
  await expect(total).toHaveText("0");

  // Save A and B on the server while the open page still has its original list.
  const past = ["old-A.txt", "old-B.txt"].map(name => ({
    id: randomUUID(), name, stage: "需求分析", occurredAt: new Date().toISOString(),
  }));
  for (const row of past) {
    const { project } = await api.project.get.query({ projectId });
    const response = await page.request.post("/api/project-files/upload", {
      multipart: {
        projectId: String(projectId), expectedProjectVersion: String(project.version), operationId: row.id,
        title: row.name, materialStage: row.stage, occurredAt: row.occurredAt,
        file: { name: row.name, mimeType: "text/plain", buffer: Buffer.from(row.name) },
      },
    });
    expect(response.status()).toBe(201);
  }
  await page.evaluate(({ projectId, past }) => {
    sessionStorage.setItem("library-uploads:" + projectId + ":2", JSON.stringify(past));
  }, { projectId, past });

  let releaseB!: () => void, releaseReads!: () => void;
  const holdB = new Promise<void>(resolve => { releaseB = resolve; });
  const holdReads = new Promise<void>(resolve => { releaseReads = resolve; });
  const receipts: string[] = [];
  let reads = 0, posts = 0;
  page.on("request", request => {
    if (request.method() === "POST" && request.url().endsWith("/api/project-files/upload")) posts++;
  });
  await page.route("**/api/project-files/uploads/**", async route => {
    const id = new URL(route.request().url()).pathname.split("/").pop()!;
    receipts.push(id);
    const response = await route.fetch();
    if (id === past[1].id) await holdB;
    await route.fulfill({ response });
  });
  await page.route(url => decodeURIComponent(url.pathname).split("/").pop()?.split(",").includes("project.get") === true,
    async route => {
      // Hold A's refresh and the independent foreground read until B has refreshed the cache.
      const index = ++reads;
      const response = await route.fetch();
      if (index <= 2) await holdReads;
      await route.fulfill({ response });
    });

  const dialog = page.getByRole("dialog", { name: "上传项目资料" });
  try {
    await page.locator(".fl-toolbar").getByRole("button", { name: "上传资料" }).click();
    await expect(dialog.getByLabel("上传项 old-A.txt")).toContainText("已保存");
    await expect.poll(() => reads).toBe(1);
    await dialog.getByLabel("所属阶段").selectOption("程序开发");
    await dialog.getByLabel("选择资料文件").setInputFiles({
      name: "new.txt", mimeType: "text/plain", buffer: Buffer.from("new foreground document"),
    });
    await dialog.getByRole("button", { name: "保存到资料库" }).click();
    await expect.poll(() => reads).toBe(2);
    releaseB();
    await expect(dialog.getByLabel("上传项 old-B.txt")).toContainText("已保存");
    await expect.poll(() => reads).toBe(3);
    expect(posts).toBe(0);
  } finally {
    releaseB();
    releaseReads();
  }

  await expect(dialog.getByLabel("上传项 new.txt")).toContainText("已保存");
  await expect(dialog).not.toContainText("无法读取项目版本");
  await dialog.getByRole("button", { name: "关闭上传窗口" }).click();
  expect(receipts.sort()).toEqual(past.map(row => row.id).sort());
  expect(posts).toBe(1);
  await expect(total).toHaveText("3");
  await expect(nav.getByRole("button", { name: /^需求分析/ }).locator("small")).toHaveText("2");
  await expect(nav.getByRole("button", { name: /^程序开发/ }).locator("small")).toHaveText("1");
  const { items } = await api.projectMemory.listSources.query({ projectId });
  expect(items.map(row => row.title).sort()).toEqual(["new.txt", "old-A.txt", "old-B.txt"]);
});

for (const accessLevel of ["restricted", "internal"] as const) {
  test("upload stops before sending bytes when membership is revoked in a " + accessLevel + " project", async ({ page, browser }) => {
    await loginProjectUser(page);
    const api = projectApi(page);
    const { id: projectId } = await api.project.create.mutate({
      name: "Synthetic upload revocation " + accessLevel, businessType: "project", ownerUserId: 2, customerGroupId: 1, accessLevel,
    });
    await api.project.addMember.mutate({
      projectId, userId: 3, role: "developer", expectedProjectVersion: (await api.project.get.query({ projectId })).project.version,
    });
    const context = await browser.newContext({ baseURL: new URL(page.url()).origin });
    try {
      const member = await context.newPage();
      await loginProjectUser(member, "fixture-member");
      await member.goto("/#/projects/" + projectId + "?tab=sources");
      await member.locator(".fl-toolbar").getByRole("button", { name: "上传资料" }).click();
      const dialog = member.getByRole("dialog", { name: "上传项目资料" });
      await dialog.getByLabel("选择资料文件").setInputFiles({
        name: "denied.txt", mimeType: "text/plain", buffer: Buffer.from("never upload"),
      });
      const detail = await api.project.get.query({ projectId });
      await api.project.removeMember.mutate({
        projectId, memberId: detail.members.find(row => row.userId === 3)!.id, expectedProjectVersion: detail.project.version,
      });
      let posts = 0;
      member.on("request", request => {
        if (request.method() === "POST" && request.url().endsWith("/api/project-files/upload")) posts++;
      });
      await dialog.getByRole("button", { name: "保存到资料库" }).click();
      const message = accessLevel === "internal" ? "当前账号无权上传项目资料" : "无法读取项目版本";
      await expect(dialog.getByLabel("上传项 denied.txt")).toContainText("失败：" + message);
      expect(posts).toBe(0);
      expect((await api.projectMemory.listSources.query({ projectId })).items).toHaveLength(0);
    } finally { await context.close(); }
  });
}

import { randomUUID } from "node:crypto";
import { readFile } from "node:fs/promises";
import { expect, test, type Page } from "@playwright/test";
import { loginProjectUser, projectApi } from "../support/projectBrowser";

// A UTF-8 filesystem locale lets isolated Chromium suggest the original Chinese filename.
test.use({ launchOptions: { env: { ...process.env, LANG: "C.UTF-8", LC_ALL: "C.UTF-8" } } });

async function expectUnavailable(page: Page, path: string) {
  const response = await page.request.get(path);
  expect([403, 404]).toContain(response.status());
  expect(response.headers()["content-disposition"]).toBeUndefined();
  expect(await response.json()).toMatchObject({error:expect.any(String)});
}

test("only a manager can purge a restored and recycled original, and can recover a lost receipt", async ({ page, browser }, info) => {
  test.setTimeout(90_000);
  await loginProjectUser(page);
  const api = projectApi(page);
  const { id: projectId } = await api.project.create.mutate({
    name: "受控清理验收", customerGroupId: 1, ownerUserId: 2, businessType: "project",
  });
  const scope = { projectId };
  const version = async () => (await api.project.get.query(scope)).project.version;
  await api.project.addMember.mutate({ projectId, userId: 3, role: "developer", expectedProjectVersion: await version() });
  const bytes = Buffer.from("synthetic purge lifecycle");
  const name = "合成生命周期.txt";
  const uploaded = await page.request.post("/api/project-files/upload", { multipart: {
    projectId: String(projectId), expectedProjectVersion: String(await version()), title: name,
    materialStage:"其他", operationId: randomUUID(), occurredAt: new Date().toISOString(),
    file: { name, mimeType:"text/plain", buffer:bytes },
  } });
  expect(uploaded.status()).toBe(201);
  const { item } = await uploaded.json();
  const downloadPath = "/api/project-files/" + item.id + "/download";
  const url = "/#/projects/" + projectId + "?tab=sources";
  const memberContext = await browser.newContext({baseURL:new URL(page.url()).origin});
  try {
    const member = await memberContext.newPage();
    await loginProjectUser(member, "fixture-member");
    await member.goto(url);
    await page.goto(url);
    const preview = member.getByRole("dialog", {name, exact:true});
    await member.getByRole("button", {name, exact:true}).click();
    await expect(preview).toContainText(bytes.toString("utf8"));
    const download = preview.getByRole("link", {name:"下载原文件",exact:true});
    await expect(download).toHaveAttribute("href",downloadPath);
    expect(await (await member.request.get(downloadPath)).body()).toEqual(bytes);

    const target = {projectId, kind:"file" as const, id:String(item.id)};
    const recycle = (expectedVersion: number) => api.libraryRecycle.change.mutate({
      ...target, expectedVersion, action:"recycle", operationId:randomUUID(),
    });
    const recycled = await recycle(item.version);
    await expectUnavailable(member, downloadPath);
    const restored = await api.libraryRecycle.change.mutate({...target,expectedVersion:recycled.version,action:"restore",operationId:randomUUID()});
    expect(await (await member.request.get(downloadPath)).body()).toEqual(bytes);
    const downloadEvent = member.waitForEvent("download");
    await download.click();
    const file = await downloadEvent;
    expect(file.suggestedFilename()).toBe(name);
    expect(await readFile((await file.path())!)).toEqual(bytes);
    await recycle(restored.version);
    await Promise.all([member.reload(), page.reload()]);
    const section = /^回收站\s*1$/;
    await Promise.all([page.getByRole("button",{name:section}).click(), member.getByRole("button",{name:section}).click()]);
    await expect(member.getByRole("article").filter({hasText:name})).toBeVisible();
    await expect(member.getByRole("button",{name:"彻底删除",exact:true})).toHaveCount(0);

    const errors: string[] = [];
    page.on("pageerror", error => errors.push(error.message));
    page.on("console", msg => { if(msg.type()==="error") errors.push(msg.text()); });
    const purge = page.getByRole("article").filter({hasText:name}).getByRole("button",{name:"彻底删除",exact:true});
    const dialog = page.getByRole("dialog",{name:"彻底删除这条记录？"});
    for (const width of [1440, 390]) {
      await page.setViewportSize({width,height:width===390 ? 844 : 900});
      await purge.click();
      await expect(dialog).toContainText(name);
      await expect(dialog).toContainText("无法从回收站恢复");
      await expect(dialog).toContainText("清理这份资料的原文件");
      expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
      await info.attach("彻底删除确认-" + width,{body:await dialog.screenshot({type:"jpeg",quality:55}),contentType:"image/jpeg"});
      await dialog.getByRole("button",{name:"取消"}).click();
      await expect(purge).toBeEnabled();
    }
    expect(await api.libraryRecycle.list.query(scope)).toHaveLength(1);

    // The server commits and the application receives an unusable response. Keep the real
    // operation id, version and confirmation token through a reload for the next acknowledgment.
    const postBodies: string[] = [];
    await page.route(/\/api\/trpc\/libraryRecycle\.purge(?:\?|$)/, async route => {
      postBodies.push(route.request().postData() ?? "");
      if (postBodies.length > 1) return route.continue();
      const response = await route.fetch();
      expect(response.ok()).toBe(true);
      const [entry] = await response.json();
      expect(entry.result.data.json.cleanup).toBe("cleaned");
      return route.fulfill({status:200,json:[{error:{json:{message:"未收到原操作回执",code:-32603,
        data:{code:"INTERNAL_SERVER_ERROR",httpStatus:503}}}}]});
    });
    await purge.click();
    await dialog.getByRole("button",{name:"确认彻底删除"}).click();
    await expect(page.getByRole("button",{name:"核对原操作结果"})).toBeVisible();
    await page.reload();
    await page.getByRole("navigation",{name:"项目资料分类"}).getByRole("button",{name:/^回收站\s*0$/}).click();
    await page.getByRole("button",{name:"核对原操作结果"}).click();
    await expect(page.getByText("记录已移除，原文件已清理",{exact:true})).toBeVisible();
    expect(postBodies).toHaveLength(2);
    expect(postBodies[1]).toEqual(postBodies[0]);
    await expect(page.getByRole("button",{name:"核对原操作结果"})).toHaveCount(0);
    await member.reload();
    await expect(member.getByRole("button",{name:/^回收站\s*0$/})).toBeVisible();
    await expectUnavailable(member, downloadPath);
    expect(await api.libraryRecycle.list.query(scope)).toEqual([]);
    expect(errors).toEqual([]);
  } finally {
    await memberContext.close();
  }
});

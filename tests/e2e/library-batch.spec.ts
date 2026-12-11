import { expect, test } from "@playwright/test";
import { loginProjectUser, projectApi } from "../support/projectBrowser";

for (const width of [1440,390]) test(`batch uploads show partial results and reconcile lost responses at ${width}px`, async ({page,browser},info) => {
  await page.setViewportSize({width,height:900});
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
    await page.clock.fastForward(120_000);
  }
  const first = dialog.getByLabel("上传项 first.txt");
  await expect(first).toContainText("结果待确认");
  await expect(dialog.getByLabel("上传项 next.txt")).toContainText("已保存");
  const retry = first.getByRole("button", { name: "核对结果" });
  await expect(retry).toBeEnabled();
  await retry.click();
  await expect(first).toContainText("已保存");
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
  await expect(dialog.getByText(/已保存 1 · 失败 1 · 待确认 0/)).toBeVisible();
  const { items } = await api.projectMemory.listSources.query({ projectId });
  expect(items.map(source => source.title)).toEqual(["valid.txt"]);
});

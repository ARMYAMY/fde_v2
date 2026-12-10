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

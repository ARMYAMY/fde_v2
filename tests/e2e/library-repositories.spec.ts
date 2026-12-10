import { expect, test } from "@playwright/test";
import { loginProjectUser, projectApi } from "../support/projectBrowser";

test.afterEach(async ({page}, info) => {
  if (info.status !== info.expectedStatus) {
    console.log("Repository check failed", info.errors[0]?.message?.slice(0, 450),
      await page.locator("form [role=alert]").allTextContents());
  }
});

for (const width of [1440, 390]) {
  test(`repository draft, recovery and second account at ${width}px`, async ({page,browser},info) => {
    await page.setViewportSize({width,height:900});
    await loginProjectUser(page);
    const api = projectApi(page);
    const {id:projectId} = await api.project.create.mutate({
      name: "共享仓库 " + width, customerGroupId:1, ownerUserId:2, businessType:"project",
    });
    const detail = await api.project.get.query({projectId});
    await api.project.addMember.mutate({projectId,userId:3,role:"developer",expectedProjectVersion:detail.project.version});
    const url = `/#/projects/${projectId}?tab=sources`;
    await page.goto(url);
    const category = page.getByRole("navigation",{name:"项目资料分类"}).getByRole("button",{name:/代码仓库/});
    await category.click();
    await page.locator(".fl-toolbar").getByRole("button",{name:"添加仓库"}).click();
    const name = page.locator("form").getByLabel("仓库名称", {exact:true});
    const address = "https://github.com/fixture/example";
    await name.fill("示例仓库");
    await page.getByLabel("仓库地址").fill(address);
    await page.getByLabel("维护成员").selectOption("3");
    const save = page.getByRole("button",{name:"保存仓库"});
    const path = "**/api/trpc/libraryRepositories.save*";
    await page.route(path, route => route.abort("failed"));
    await save.click();
    await expect(page.locator("form").getByRole("alert")).toBeVisible();
    await expect(name).toHaveValue("示例仓库");
    await page.unroute(path);
    await page.route(path,async route => {
      const response = await route.fetch();
      await route.abort("failed");
      const batch = await response.json();
      expect(batch[0]?.error, "server must commit before response loss").toBeUndefined();
      expect(batch[0]?.result?.data?.json?.id).toMatch(/^link:/);
    });
    await save.click();
    await expect(name).toHaveCount(0);
    await page.unroute(path);
    const entries = await api.libraryRepositories.list.query({projectId});
    expect(entries).toHaveLength(1);
    const record = entries[0];
    expect(record).toMatchObject({url:address,maintainerId:3});
    await page.getByRole("button",{name:"更多操作 示例仓库"}).click();
    await page.getByRole("menuitem",{name:"编辑仓库"}).click();
    await name.fill("核对后的名称");
    await api.libraryRepositories.save.mutate({...record, projectId,operationId:crypto.randomUUID(),
      expectedVersion:record.version, description:"另一账号提交的说明"});
    await save.click();
    await expect(name).toHaveValue("核对后的名称");
    await page.getByRole("button",{name:"已核对，保留我的填写"}).click();
    await save.click();
    await expect(name).toHaveCount(0);
    await page.reload();
    await category.click();
    await expect(page.getByRole("button",{name:"核对后的名称",exact:true})).toBeVisible();
    const row = page.locator(".fl-repository-row").filter({has:page.getByRole("button",{name:"核对后的名称",exact:true})});
    await info.attach("仓库记录-"+width,{
      body:await row.screenshot({type:"jpeg",quality:30,animations:"disabled"}),
      contentType:"image/jpeg",
    });
    const context = await browser.newContext({baseURL:new URL(page.url()).origin,viewport:{width,height:900}});
    try {
      const second = await context.newPage();
      await loginProjectUser(second,"fixture-member");
      await second.goto(url);
      await second.getByRole("navigation",{name:"项目资料分类"}).getByRole("button",{name:/代码仓库/}).click();
      await second.getByLabel("搜索仓库名称或地址").fill("核对后");
      await second.getByRole("button",{name:"核对后的名称",exact:true}).click();
      await expect(second.getByLabel("仓库地址")).toHaveValue(address);
    } finally { await context.close(); }
  });
}

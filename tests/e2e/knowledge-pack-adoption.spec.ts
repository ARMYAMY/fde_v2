import { expect, test } from "@playwright/test";
import { loginProjectUser, projectApi } from "../support/projectBrowser";

// Simulate only the configured AI boundary. Both details are read from the isolated server.
for (const width of [1440, 390]) {
  test('joint adoption preserves selection and relationship at ' + width, async ({ page }) => {
    await page.setViewportSize({ width, height: 900 });
    await loginProjectUser(page, "fixture-owner");
    const name = "合成联合验收-" + width + "-" + Date.now();
    await page.route(/\/api\/trpc\/[^?]*aiSettings\.status/, async route => {
      const upstream = await route.fetch();
      const procedures = new URL(route.request().url()).pathname.split("/").at(-1)!.split(",");
      const data = await upstream.json();
      const configured = { result: { data: { json: { state: "configured", version: 1 } } } };
      if (Array.isArray(data)) data[procedures.indexOf("aiSettings.status")] = configured;
      else expect(procedures).toEqual(["aiSettings.status"]);
      await route.fulfill({ response: upstream, json: Array.isArray(data) ? data : configured });
    });
    const pack = {
      customer_summary: "联合核对",
      projectItems: [
        {kind:"requirement",text:"验收需求",quote:"验证入档"},
        {kind:"task",text:"执行验证",quote:"本次目标"},
        {kind:"risk",text:"无依据风险",quote:"原文不存在"},
      ],
      projectChanges: {
        objective: { value: "验证入档", quote: "验证入档" },
        background: { value: "不采纳的内容", quote: "原文不存在" },
      },
    };
    await page.route("**/api/ai/chat", route => route.fulfill({ json: {
      choices: [{ message: { content: JSON.stringify(pack) } }],
    } }));
    await page.goto("/#/process-recording");
    await page.getByRole("button", {name:/客户＋项目/}).click();
    await page.getByPlaceholder(/^输入新客户名称/).fill(name);
    await page.locator("select").filter({has:page.locator('option[value="制造业"]')}).selectOption("制造业");
    await page.getByPlaceholder("填写新项目名称").fill(name+"项目");
    await page.getByRole("button", {name:/上传转写文字/}).click();
    await page.getByRole("textbox", {name:"拜访原文"}).fill("本次目标是验证入档");
    await page.getByRole("button", {name:"下一步：预览与核对"}).click();
    await expect(page.getByRole("checkbox", {name:"项目背景"})).not.toBeChecked();
    await expect(page.getByRole("checkbox", {name:"项目目标"})).toBeChecked();
    await page.getByRole("textbox", {name:"项目目标"}).fill("人工核对目标");
    await expect(page.getByRole("checkbox",{name:"新增风险"})).toHaveCount(0);
    await page.getByRole("checkbox",{name:"新增需求"}).check();
    await page.getByRole("checkbox",{name:"新增任务"}).check();
    await page.getByRole("combobox",{name:/关联需求/}).selectOption({label:"本次 · 验收需求"});
    await page.reload();
    await expect(page.getByRole("combobox",{name:/关联需求/})).toHaveValue("proposal-0");
    await expect(page.getByRole("textbox", {name:"项目目标"})).toHaveValue("人工核对目标");
    await page.getByRole("button", {name:"采纳所选变化"}).click();
    const link = page.getByRole("link", {name:"查看项目",exact:true});
    await expect(link).toBeVisible();
    const projectId = Number((await link.getAttribute("href"))?.split("/").pop());
    const api = projectApi(page);
    const { project } = await api.project.get.query({projectId});
    expect(project.objective).toBe("人工核对目标");
    expect(project.background).toBeNull();
    const requirements = await api.requirement.list.query({projectId});
    expect(requirements.map(row=>row.title)).toEqual(["验收需求"]);
    const visits = await api.customer.listByName.query({name});
    expect(visits).toHaveLength(1);
    const visit = await api.customer.getBySlug.query({slug:visits[0].slug});
    expect(visit?.customerGroupId).toBe(project.customerGroupId);
    const master = await api.customerGroup.getMaster.query({groupId: project.customerGroupId});
    expect(master).toMatchObject({ name, industry:"制造业", canWrite:true });
    expect(master?.ownerUserId).toBeTruthy();
    expect(master?.visits.map(row => row.id)).toContain(visit?.id);
    expect(visit?.data).not.toHaveProperty("projectChanges");
    expect(visit?.data).not.toHaveProperty("projectItems");
    await page.reload();
    await page.getByRole("button", {name:/客户＋项目/}).click();
    await page.locator("select").filter({has:page.locator('option[value="__new__"]')})
      .selectOption(String(project.customerGroupId));
    const context = page.getByRole("complementary", {name:"关联客户主档"});
    await expect(context).toContainText(name);
    await expect(context).toContainText("制造业");
    await expect(context).toContainText("已登记 1 次拜访");
  });
}

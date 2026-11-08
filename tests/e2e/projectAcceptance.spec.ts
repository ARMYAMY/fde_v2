import { test, expect, type Page } from "@playwright/test";
import fs from "node:fs";
const captures: Array<{screen:string;width:number;kind:string;jpeg:string}> = [];
async function login(page:Page,username="fixture-owner") {
  await page.goto("/#/login");await page.getByPlaceholder("输入用户名").fill(username);await page.getByPlaceholder("输入密码").fill("fixture-browser-password-123");await page.locator('form button[type="submit"]').click();await expect(page).not.toHaveURL(/#\/login$/);
}
async function project(page:Page,tab="overview",id=4) {
  await page.goto(`/#/projects/${id}?tab=${tab}`);await expect(page.getByRole("heading",{name:id===5?"独立导航验收项目":"综合验收项目",exact:true})).toBeVisible();
}
test.beforeEach(async({page})=>{await page.route("**/*",route=>new URL(route.request().url()).origin==="http://127.0.0.1:4197"?route.continue():route.abort());});
test.afterEach(async({page},info)=>{
  if(info.status!==info.expectedStatus && !page.isClosed()) {
    try { console.error("SYNTHETIC_ACCEPTANCE_FAILURE_STATE "+JSON.stringify((await page.locator('body').ariaSnapshot({timeout:3000})).slice(0,16_000))); }
    catch { console.error("SYNTHETIC_ACCEPTANCE_FAILURE_STATE unavailable"); }
  }
});
test.afterAll(()=>{
  if (!captures.length) return;
  const report=JSON.stringify({syntheticOnly:true,productionAccess:false,captures});
  if(Buffer.byteLength(report)>2*1024*1024)throw Error("Visual review report exceeds bounded export limit");
  fs.writeFileSync("/scratch/reports/project-parity-review.json",report,{flag:"wx"});
});

test("cross-section AI review excludes broken references and writes editable formal objects together",async({page})=>{
  await login(page);await project(page,"ai-inbox");
  await expect(page.getByText(/关联建议不完整：/)).toBeVisible();
  await expect(page.getByRole("checkbox",{name:"选择关联缺失的任务建议",exact:true})).toHaveCount(0);
  await expect(page.getByRole("heading",{name:"合成客户联系人",exact:true})).toBeVisible();
  await page.getByRole("button",{name:/^任务 2$/}).click();
  await page.getByRole("button",{name:"返回全部建议",exact:true}).click();
  await page.getByRole("checkbox",{name:"全选可批量确认的建议",exact:true}).check();
  await page.getByRole("button",{name:"检查并写入已选择内容",exact:true}).click();
  const preview=page.getByRole("dialog");await expect(preview).toContainText("共选择 8 条建议");
  await preview.getByRole("button",{name:"确认并写入项目",exact:true}).click();await expect(preview).not.toBeVisible();
  await project(page,"requirements");await expect(page.getByRole("row").filter({hasText:"完整业务能力需求"})).toContainText("已确认");
  await project(page,"decisions");await expect(page.getByText("有证据的业务决策",{exact:true})).toBeVisible();
  await project(page,"plan");const task=page.getByRole("row").filter({hasText:"AI确认后可编辑的任务"});await expect(task).toContainText("REQ-002");await task.getByRole("button",{name:"编辑",exact:true}).click();
  const drawer=page.getByRole("dialog");await drawer.getByLabel("任务名称",{exact:true}).fill("AI任务经人工继续修改");await drawer.getByRole("button",{name:"保存任务信息",exact:true}).click();await expect(drawer.getByRole("heading",{name:/AI任务经人工继续修改/})).toBeVisible();await page.reload();await expect(page.getByRole("row").filter({hasText:"AI任务经人工继续修改"})).toBeVisible();
  await project(page,"timeline");await expect(page.getByText("AI确认后的阶段简报",{exact:true}).first()).toBeVisible();
  await project(page);await expect(page.getByText("AI整理后的背景",{exact:true})).toBeVisible();await expect(page.getByText("合成客户联系人",{exact:false}).first()).toBeVisible();
});

test("editing a risk preserves its assigned owner and a manual progress note survives reload",async({page})=>{
  await login(page);await project(page);
  await page.getByRole("button").filter({hasText:"已分配的风险"}).click();
  const risk=page.getByRole("dialog");await expect(risk.getByRole("combobox",{name:"风险负责人",exact:true})).toHaveValue("3");await risk.getByRole("textbox",{name:"可能影响",exact:true}).fill("已核对风险影响");await risk.getByRole("button",{name:"保存风险",exact:true}).click();await expect(risk).not.toBeVisible();await page.reload();
  await page.getByRole("button").filter({hasText:"已分配的风险"}).click();await expect(risk.getByRole("combobox",{name:"风险负责人",exact:true})).toHaveValue("3");await page.keyboard.press("Escape");
  await project(page,"timeline");await page.getByRole("button",{name:"记录进展",exact:true}).click();const progress=page.getByRole("dialog");await progress.getByLabel("进展标题",{exact:true}).fill("人工补充的阶段进展");await progress.getByLabel("下一步",{exact:true}).fill("核对正式关联");await progress.getByRole("button",{name:"保存进展",exact:true}).click();await expect(progress).not.toBeVisible();await page.reload();await expect(page.getByText("人工补充的阶段进展",{exact:true}).first()).toBeVisible();
});

test("task and delivery filters lead to their own details instead of the requirement page",async({page})=>{
  await login(page);await project(page,"timeline",5);await page.getByRole("button",{name:"任务",exact:true}).click();await page.getByRole("button",{name:"查看项目计划",exact:true}).first().click();await expect(page).toHaveURL(/tab=plan/);await expect(page.getByRole("dialog").getByLabel("任务名称",{exact:true})).toHaveValue("独立导航任务");
  await page.goBack();await expect(page.getByRole("button",{name:"任务",exact:true})).toHaveAttribute("aria-pressed","true");
  await project(page,"delivery",5);await page.getByRole("button",{name:/V0.1.*综合验收草稿/}).click();await page.getByRole("button",{name:"编辑版本",exact:true}).click();const editor=page.getByRole("dialog");await editor.getByLabel("版本名称",{exact:true}).fill("可追溯的交付草稿");await editor.getByRole("button",{name:/保存/}).last().click();await expect(editor).not.toBeVisible();
  await project(page,"timeline",5);await page.getByRole("button",{name:"交付",exact:true}).click();await page.getByRole("button",{name:"查看交付版本",exact:true}).first().click();await expect(page).toHaveURL(/tab=delivery/);await expect(page.getByText(/V0.1 · 可追溯的交付草稿/)).toBeVisible();
});

test("ordinary team viewers get read-only risk details without a misleading save action",async({page})=>{
  await login(page,"fixture-viewer");await project(page);await page.getByRole("button").filter({hasText:"已分配的风险"}).click();const detail=page.getByRole("dialog");await expect(detail.getByRole("heading",{name:"查看项目风险",exact:true})).toBeVisible();await expect(detail.getByRole("textbox",{name:"风险描述",exact:true})).toBeDisabled();await expect(detail.getByRole("button",{name:"保存风险",exact:true})).toHaveCount(0);
});

test("capture all eight formal sections and their approved prototype references on GitHub",async({page})=>{
  test.setTimeout(90_000);await login(page);
  const screens=[['overview','概览'],['plan','项目计划'],['timeline','项目进展'],['requirements','需求'],['decisions','决策'],['sources','会议与资料'],['delivery','交付'],['ai-inbox','AI整理']];
  const failures:string[]=[];page.on('pageerror',error=>failures.push(error.name));
  for(const width of [1440,390]) {
    await page.setViewportSize({width,height:900});
    for(const [tab,label] of screens){await project(page,tab);await expect(page.getByRole('tab',{name:tab==='ai-inbox'?/^AI整理/:label,exact:tab!=='ai-inbox'})).toBeVisible();await page.evaluate("document.fonts.ready.then(() => undefined)");await page.evaluate("window.scrollTo(0,0)");captures.push({screen:tab,width,kind:'formal',jpeg:(await page.screenshot({type:'jpeg',quality:30,animations:'disabled'})).toString('base64')});}
  }
  await page.setViewportSize({width:1440,height:900});
  await page.goto('about:blank');
  let apiCalls=0;await page.route('**/api/**',route=>{apiCalls++;return route.abort();});
  await page.goto('/prototype-preview/prototype.html');await page.getByText('Cargoplus宜运邮件处理智能体系统',{exact:true}).first().click();
  for(const [tab,label] of screens){await page.getByRole('tab',{name:new RegExp('^'+label)}).click();await page.evaluate("window.scrollTo(0,0)");captures.push({screen:tab,width:1440,kind:'prototype',jpeg:(await page.screenshot({type:'jpeg',quality:30,animations:'disabled'})).toString('base64')});}
  expect(apiCalls).toBe(0);expect(failures).toEqual([]);expect(captures).toHaveLength(24);
});

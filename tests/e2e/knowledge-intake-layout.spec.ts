import { expect, test } from "@playwright/test";
import { build } from "esbuild";
import path from "node:path";
import { loginProjectUser } from "../support/projectBrowser";

// Bundle only this fixture inside the isolated runner. No test-only route in the application.
test("knowledge intake layout and read-only sample at four widths", async ({ page }, testInfo) => {
  const { outputFiles } = await build({
    entryPoints: ["tests/support/knowledgeIntakeFixture.tsx"],
    alias: { "@": path.resolve("src"), "@contracts": path.resolve("contracts") },
    write: false, bundle: true, outfile: "preview.js", platform: "browser", jsx: "automatic",
    define: { "import.meta.env.DEV": "false", "import.meta.env.VITE_PROJECT_BROWSER_SAMPLE": "undefined" },
  });
  await loginProjectUser(page);
  const styles = await page.evaluate(() => Array.from(document.styleSheets).map(sheet => sheet.href).filter(Boolean));
  await page.route("**/__knowledge_intake_fixture", route => route.fulfill({
    contentType: "text/html",
    body: '<!doctype html><html lang="zh-CN"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><body style="background:#f5f6fa;margin:0"><main id="fixture" style="padding:16px"></main></body></html>',
  }));
  await page.goto("/__knowledge_intake_fixture");
  const errors: string[] = [];
  page.on("pageerror", error => errors.push(error.message));
  page.on("console", m => { if (m.type() === "error") errors.push(m.text()); });
  const writes: string[] = [];
  page.on("request", req => { if (req.method() !== "GET") writes.push(req.method()); });
  for (const href of styles) if (href) await page.addStyleTag({url:href});
  await page.addStyleTag({content:outputFiles.find(f => f.path.endsWith(".css"))!.text});
  await page.addScriptTag({content:outputFiles.find(f => f.path.endsWith(".js"))!.text});
  const box = page.locator(".kp-workspace");
  for (const width of [1440,1024,390,375]) {
    await page.setViewportSize({width,height:width < 600 ? 844 : 900});
    const capture = async (stage: string) => {
      expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
      await testInfo.attach("intake-" + width + "-" + stage,{
        body:await box.screenshot({type:"jpeg",quality:60}),contentType:"image/jpeg",
      });
    };
    await page.getByRole("button",{name:/客户＋项目/}).click();
    await expect(page.getByPlaceholder("填写新项目名称")).toBeVisible();
    const tops = await box.locator(".kp-identity select").evaluateAll(nodes =>
      nodes.map(node => node.getBoundingClientRect().top));
    expect(tops).toHaveLength(2);
    expect(Math.abs(tops[0] - tops[1])).toBeLessThan(1);
    await capture("entry");
    await page.getByRole("button",{name:"加载内置样例"}).click();
    await page.getByRole("button",{name:"预览样例"}).click();
    await page.getByRole("checkbox",{name:"验收标准"}).uncheck();
    await page.getByRole("textbox",{name:"项目目标"}).fill("手工定稿");
    await page.getByRole("button",{name:"本次资料分析"}).click();
    await expect(page.getByText("首批试点覆盖订单审核，减少重复录入。",{exact:true})).toBeVisible();
    await page.getByRole("button",{name:"变更预览"}).click();
    await page.getByRole("checkbox",{name:"只看采纳后结果"}).check();
    await expect(page.getByText("手工定稿",{exact:true})).toBeVisible();
    await capture("review");
    await page.getByRole("button",{name:"完成样例核对"}).click();
    await expect(page.getByRole("status")).toContainText("已选 3 项变化");
    await capture("done");
    await page.getByRole("button",{name:"退出样例"}).click();
    await page.getByRole("button",{name:"移除样例"}).click();
  }
  await page.locator('input[type="file"]').setInputFiles([
    {name:"会议.txt",mimeType:"text/plain",buffer:Buffer.from("正文一")},
    {name:"补录.txt",mimeType:"text/plain",buffer:Buffer.from("正文二")},
  ]);
  await page.getByRole("checkbox",{name:"使用材料 补录.txt"}).uncheck();
  await page.getByText(/查看已选正文/).click();
  await expect(page.getByText("正文一",{exact:true})).toBeVisible();
  await page.getByRole("button",{name:/^文字/}).click();
  await page.getByRole("textbox",{name:"补充文字"}).fill("第三份材料");
  await page.getByRole("button",{name:/文档/}).click();
  await page.getByRole("button",{name:/^文字/}).click();
  await expect(page.getByRole("textbox",{name:"补充文字"})).toHaveValue("第三份材料");
  expect(errors).toEqual([]);
  expect(writes).toEqual([]);
});

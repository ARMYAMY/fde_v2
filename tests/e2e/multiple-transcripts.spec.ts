import { expect, test } from "@playwright/test";
import superjson from "superjson";
import { loginProjectUser, projectApi } from "../support/projectBrowser";

// Only the model response is controlled; files, parsing, login and material persistence use the real application.
for (const width of [1440, 390]) {
  test(`multiple transcripts preserve selection order through generation and saving at ${width}px`, async ({ page }, info) => {
    await page.setViewportSize({ width, height: width === 1440 ? 900 : 844 });
    const errors: string[] = [];
    page.on("pageerror", error => errors.push(error.message));
    page.on("console", message => { if (message.type() === "error") errors.push(message.text()); });
    await loginProjectUser(page);
    await page.route(/\/api\/trpc\/[^?]*aiSettings\.status/, async route => {
      const upstream = await route.fetch();
      const procedures = new URL(route.request().url()).pathname.split("/").at(-1)!.split(",");
      const data = await upstream.json();
      const configured = { result: { data: { json: { state: "configured", version: 1 } } } };
      if (Array.isArray(data)) data[procedures.indexOf("aiSettings.status")] = configured;
      else expect(procedures).toEqual(["aiSettings.status"]);
      await route.fulfill({ response: upstream, json: Array.isArray(data) ? data : configured });
    });

    const first = "虚构第一份转写：讨论工厂质检。\n保留  两个空格、𠮷字与标点。";
    const removed = "虚构已移除材料：这段独有正文不能进入生成或保存。";
    const appended = "虚构追加转写：确认售后知识沉淀。\n本段应位于第一份之后。";
    const merged = `${first}\n\n${appended}`;
    let modelCalls = 0;
    await page.route("**/api/ai/**", async route => {
      expect(new URL(route.request().url()).pathname).toBe("/api/ai/chat");
      const payload = route.request().postDataJSON();
      expect(payload.purpose).toBe("knowledge_package");
      const messages = payload.messages as { role: string; content: string }[];
      expect(messages).toHaveLength(1);
      expect(messages[0].role).toBe("user");
      const transcript = messages[0].content.split("【录音转写稿】\n")[1]?.split("\n\n请按以下结构输出")[0];
      expect(transcript).toBe(merged);
      expect(messages[0].content).not.toContain(removed);
      modelCalls++;
      await route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify({
        choices: [{ message: { content: JSON.stringify({ customer_summary: "虚构多文件摘要" }) } }],
      }) });
    });

    await page.goto("/#/process-recording");
    await page.getByRole("button", { name: /上传转写文字/ }).click();
    const name = `虚构多文件首次生成-${width}-${Date.now()}`;
    await page.getByPlaceholder(/^输入新客户名称/).fill(name);
    await page.locator("select").filter({ has: page.locator('option[value="制造业"]') }).selectOption("制造业");
    const input = page.locator('input[type="file"]');
    await expect(input).toHaveAttribute("multiple", "");
    const text = page.getByRole("textbox", { name: "拜访原文" });
    const list = page.getByRole("list", { name: "已选文字文件" });
    const generate = page.getByRole("button", { name: "使用 AI 生成客户知识包", exact: true });
    const file = (name: string, content: string) => ({ name, mimeType: "text/plain", buffer: Buffer.from(content) });
    async function expectFiles(names: string[]) {
      await expect(list.getByRole("listitem")).toHaveCount(names.length);
      expect(await list.getByRole("button", { name: /^移除 / }).evaluateAll(buttons =>
        buttons.map(button => button.getAttribute("aria-label")))).toEqual(names.map(name => `移除 ${name}`));
    }

    await input.setInputFiles([file("第一份.txt", first), file("待移除.md", removed)]);
    await expect(text).toHaveValue(`${first}\n\n${removed}`);
    await expectFiles(["第一份.txt", "待移除.md"]);
    await input.setInputFiles({ name: "损坏.docx", mimeType: "application/octet-stream", buffer: Buffer.from("not a docx") });
    await expect(list.getByRole("listitem").filter({ hasText: "损坏.docx" })).toContainText("文件无法读取");
    await expect(generate).toBeDisabled();
    await expect(text).toHaveValue(`${first}\n\n${removed}`);
    await page.getByRole("button", { name: "移除 损坏.docx", exact: true }).click();
    await expect(generate).toBeEnabled();
    await expectFiles(["第一份.txt", "待移除.md"]);

    await input.setInputFiles(file("追加.md", appended));
    await expect(text).toHaveValue(`${first}\n\n${removed}\n\n${appended}`);
    await expectFiles(["第一份.txt", "待移除.md", "追加.md"]);
    await page.getByRole("button", { name: "移除 待移除.md", exact: true }).click();
    await expect(text).toHaveValue(merged);
    await expectFiles(["第一份.txt", "追加.md"]);
    await page.reload();
    await expect(text).toHaveValue(merged);
    await expectFiles(["第一份.txt", "追加.md"]);
    await expect(generate).toBeEnabled();
    expect(modelCalls).toBe(0);
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
    await list.scrollIntoViewIfNeeded();
    await info.attach(`multiple-transcripts-${width}`, {
      body: await page.screenshot({ animations: "disabled", type: "jpeg", quality: 50 }), contentType: "image/jpeg",
    });
    const extraWidth = width === 1440 ? 1024 : 375;
    await page.setViewportSize({ width: extraWidth, height: 844 });
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
    await list.scrollIntoViewIfNeeded();
    await info.attach(`multiple-transcripts-${extraWidth}`, {
      body: await page.screenshot({ animations: "disabled", type: "jpeg", quality: 50 }), contentType: "image/jpeg",
    });
    await page.setViewportSize({ width, height: width === 1440 ? 900 : 844 });

    await generate.click();
    await expect(page.getByRole("heading", { name: "核对本次知识包" })).toBeVisible();
    expect(modelCalls).toBe(1);
    await page.getByRole("button", { name: "重新处理", exact: true }).click();
    await expect(text).toHaveValue(merged);
    await expectFiles(["第一份.txt", "追加.md"]);
    const saving = page.waitForRequest(request => request.method() === "POST" &&
      new URL(request.url()).pathname.includes("customer.saveVisitMaterials"));
    await page.getByRole("button", { name: "先保存资料", exact: true }).click();
    const body = (await saving).postDataJSON();
    const submitted = superjson.deserialize<{ content: string; fileName?: string }>(body["0"] ?? body);
    expect(submitted.content).toBe(merged);
    expect(submitted.fileName).toBeUndefined();
    await expect(page.getByRole("link", { name: "查看沟通记录", exact: true })).toBeVisible();
    const visits = await projectApi(page).customer.listByName.query({ name });
    expect(visits).toHaveLength(1);
    expect(await projectApi(page).customer.getVisitMaterials.query({ visitId: visits[0].id }))
      .toMatchObject({ version: 1, content: merged, fileName: null });
    expect(modelCalls).toBe(1);
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
    expect(errors).toEqual([]);
  });
}

import { expect, test, type Page } from "@playwright/test";
const password = "fixture-browser-password-123";
async function login(page: Page, username: string) {
  await page.goto("/#/login");
  await page.getByPlaceholder("输入用户名").fill(username);
  await page.getByPlaceholder("输入密码").fill(password);
  await page.locator('form button[type="submit"]').click();
  await expect(page).not.toHaveURL(/#\/login$/);
}
test.beforeEach(async ({ page }) => {
  await page.route("**/*", route =>
    new URL(route.request().url()).origin === "http://127.0.0.1:4197"
      ? route.continue()
      : route.abort()
  );
});
test("member has no settings entry and generates/saves on the unchanged knowledge-pack page without a personal key", async ({
  page,
}) => {
  await login(page, "fixture-member");
  await expect(
    page.getByRole("button", { name: "API设置", exact: true })
  ).toHaveCount(0);
  await page.goto("/#/settings");
  await expect(page).toHaveURL(/#\/dashboard$/);
  await page.goto("/#/process-recording");
  await expect(
    page.getByRole("heading", { name: "录音处理", exact: true })
  ).toBeVisible();
  await expect(
    page.getByText(
      "上传音频自动转写，或直接上传已转写文字，AI 生成客户知识包",
      { exact: true }
    )
  ).toBeVisible();
  await page.getByRole("button", { name: /上传转写文字/ }).click();
  await page
    .getByPlaceholder("输入新客户名称，例如：云汉芯城")
    .fill(`浏览器共享Key合成客户-${Date.now()}`);
  await page.locator("select").nth(1).selectOption("制造业");
  await page
    .locator("textarea")
    .fill("浏览器虚构会议：提取明确需求，资料没有的信息不编造。");
  await expect(
    page.getByText("尚未配置 SenseAudio API Key", { exact: true })
  ).toHaveCount(0);
  const generate = page.getByRole("button", {
    name: "使用 AI 生成客户知识包",
    exact: true,
  });
  await expect(generate).toBeEnabled();
  await generate.click();
  await expect(page.getByText("JSON 解析成功", { exact: true })).toBeVisible();
  await page
    .getByRole("button", { name: "保存到客户知识库", exact: true })
    .click();
  await expect(
    page.getByRole("link", { name: "查看客户知识库", exact: true })
  ).toBeVisible();
  expect(
    await page.evaluate(() => localStorage.getItem("senseaudio_api_key"))
  ).toBeNull();
});
test("admin keeps the original settings page, tests and saves centrally, then sees persistence after reload", async ({
  page,
}) => {
  await login(page, "fixture-admin");
  await page.goto("/#/settings");
  await expect(
    page.getByRole("heading", { name: "API 设置", exact: true })
  ).toBeVisible();
  const input = page.getByLabel("SenseAudio API Key", { exact: true });
  await expect(input).toHaveValue("");
  await input.fill("test-only-browser-replacement-key");
  await page.getByRole("button", { name: "检测连接", exact: true }).click();
  await expect(page.getByRole("status")).toHaveText("检测完成，尚未保存。");
  await page.getByRole("button", { name: "检测并保存", exact: true }).click();
  await expect(page.getByRole("status")).toHaveText(
    "团队配置已保存，新的请求将使用此配置。"
  );
  await page.reload();
  await expect(input).toHaveValue("");
  await expect(
    page.getByText("团队 API Key 已配置", { exact: true })
  ).toBeVisible();
  expect(await page.evaluate(() => JSON.stringify(localStorage))).not.toContain(
    "test-only-browser-replacement-key"
  );
});
test("member keeps the original audio mode and transcribes without a personal provider key", async ({
  page,
}) => {
  await login(page, "fixture-member");
  await page.goto("/#/process-recording");
  await page
    .getByPlaceholder("输入新客户名称，例如：云汉芯城")
    .fill("浏览器录音合成客户");
  const wav = Buffer.alloc(60);
  wav.write("RIFF");
  wav.write("WAVE", 8);
  await page
    .locator('input[type="file"]')
    .first()
    .setInputFiles({
      name: "synthetic.wav",
      mimeType: "audio/wav",
      buffer: wav,
    });
  const transcribe = page.getByRole("button", {
    name: "开始语音转写",
    exact: true,
  });
  await expect(transcribe).toBeEnabled();
  await transcribe.click();
  await expect(
    page.getByRole("heading", { name: "转写完成", exact: true })
  ).toBeVisible();
  await expect(page.getByText("浏览器合成转写", { exact: true })).toBeVisible();
  expect(
    await page.evaluate(() => localStorage.getItem("senseaudio_api_key"))
  ).toBeNull();
});

import { test, expect } from "@playwright/test";

for (const width of [1440, 390]) {
  test(`quote preflight checks load without AI at ${width}px`, async ({ page }) => {
    await page.setViewportSize({ width, height: 900 });
    await page.goto("/#/login");
    await page.getByPlaceholder("请输入登录用户名").fill("fixture-owner");
    await page.getByPlaceholder("输入密码").fill("fixture-browser-password-123");
    await page.locator('form button[type="submit"]').click();
    await expect(page).not.toHaveURL(/#\/login/);
    const sessionCookie = (await page.context().cookies()).find(cookie => cookie.name === "ai_fde_token");
    expect(sessionCookie).toBeTruthy();

    // 登录态已迁 HttpOnly Cookie；page.request 共享同一 cookie jar，无需 Authorization 头。
    const response = await page.request.post("/api/trpc/quote.create", {
      data: {
        json: {
          title: `发送前检查演练 ${width}`,
          customerName: "虚构报价客户",
          config: {
            mode: "product", editionKey: "standard", seats: 20, storageGb: 500,
            projects: 5, termMonths: 12, taxMode: "inclusive", addons: [], manualDiscountPercent: 0,
          },
        },
      },
    });
    expect(response.ok()).toBe(true);
    const quoteId = (await response.json()).result.data.json.quote.id;
    const aiRequests: string[] = [];
    const errors: string[] = [];
    page.on("request", request => {
      if (/openjiuwenKb\./.test(request.url())) aiRequests.push(request.url());
    });
    page.on("pageerror", error => errors.push(error.message));
    await page.goto(`/#/quotes/${quoteId}`);
    const check = page.locator("#quote-preflight");
    await expect(check.getByText(/付款条件未填写/)).toBeVisible();
    const badge = page.getByRole("region", { name: "报价进展" }).getByRole("button", { name: /\d+ 项待补/ });
    await expect(badge).toBeVisible();
    await badge.click();
    await expect(check).toBeFocused();
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(width);
    await page.getByRole("button", { name: "打开报价参谋" }).click();
    const assistant = page.getByRole("dialog", { name: "报价参谋" });
    await expect(assistant).toBeVisible();
    expect(aiRequests).toHaveLength(0);
    await assistant.getByRole("button", { name: "生成 AI 归纳" }).click();
    await expect(assistant.getByText("【模拟】这是一段测试文本。")).toBeVisible();
    expect(aiRequests).toHaveLength(1);
    expect(aiRequests[0]).toContain("openjiuwenKb.summarizeReview");
    expect(errors).toEqual([]);
  });
}

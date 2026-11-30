import { test, expect } from "@playwright/test";
import fs from "node:fs";

// All paths are owned by the isolated browser fixture. Swap the symlink just as
// a running release would switch its public directory, without modifying assets.
function switchRelease(directory: string) {
  fs.symlinkSync(directory, "/scratch/browser-next");
  fs.renameSync("/scratch/browser-next", "/scratch/browser-active");
}

test("a signed-in old page opens the project after its unused chunk is retired", async ({ page }) => {
  switchRelease("/scratch/browser-previous");
  try {
    await page.goto("/#/login");
    await page.getByPlaceholder("请输入登录用户名").fill("fixture-owner");
    await page.getByPlaceholder("输入密码").fill("fixture-browser-password-123");
    await page.locator('form button[type="submit"]').click();
    await expect(page.getByRole("heading", { name: "客户总览", exact: true })).toBeVisible();
    const projects = page.getByRole("navigation").getByRole("button", { name: "项目", exact: true });
    await expect(projects).toBeVisible();
    const entry = page.locator('script[type="module"][src]');
    const oldEntry = await entry.getAttribute("src");
    expect(oldEntry).toBeTruthy();
    const oldChunks = fs.readdirSync("/scratch/browser-previous/assets");
    const currentChunks = new Set(fs.readdirSync("/scratch/browser-public/assets"));
    const retired = new Set(oldChunks.filter(name => name.endsWith(".js") && !currentChunks.has(name)));
    expect([...retired].filter(name => /^ProjectList-.*\.js$/.test(name))).toHaveLength(1);
    const requestedRetired = new Set<string>();
    let navigations = 0;
    page.on("request", request => {
      if (request.isNavigationRequest() && request.frame() === page.mainFrame()) navigations++;
      const pathname = new URL(request.url()).pathname;
      if (pathname.startsWith("/assets/") && retired.has(pathname.slice("/assets/".length))) {
        requestedRetired.add(pathname);
      }
    });
    switchRelease("/scratch/browser-public");
    await projects.click();
    const row = page.getByRole("row", { name: "查看项目 远程测试项目", exact: true });
    await expect(row).toBeVisible();
    // The old route can first request a shared chunk. The recovery reload may
    // cancel another in-flight request before Chromium emits its response.
    expect(requestedRetired.size).toBeGreaterThan(0);
    for (const pathname of requestedRetired) {
      expect((await page.request.get(pathname)).status()).toBe(404);
    }
    expect(navigations).toBe(1);
    await expect(entry).not.toHaveAttribute("src", oldEntry!);
    await row.getByText("远程测试项目", {exact: true}).click();
    await expect(page.getByRole("heading", { name: "远程测试项目", exact: true })).toBeVisible();
  } finally {
    switchRelease("/scratch/browser-public");
  }
});

test("only versioned static files are cached for a year", async ({ request }) => {
  const html = await request.get("/");
  expect(html.headers()["cache-control"]).toBe("no-cache");
  const entry = (await html.text()).match(/<script[^>]*src="([^"]+\.js)"/)?.[1];
  expect(entry).toBeTruthy();
  let decoded: Buffer | undefined;
  for (const encoding of ["gzip", "identity"]) {
    const asset = await request.get(entry!, { headers: { "Accept-Encoding": encoding } });
    expect(asset.status()).toBe(200);
    const body = await asset.body();
    if (decoded) expect(body.equals(decoded)).toBe(true);
    decoded = body;
    expect(asset.headers()["content-encoding"]).toBe(encoding === "gzip" ? "gzip" : undefined);
    expect(asset.headers()["vary"].toLowerCase()).toContain("accept-encoding");
    expect(asset.headers()["cache-control"]).toContain("immutable");
  }
  expect((await request.get("/assets/retired-12345678.js", {headers:{Accept:"text/html"}})).status()).toBe(404);
  expect((await request.get("/api/trpc/ping")).headers()["cache-control"] ?? "").not.toContain("immutable");
});

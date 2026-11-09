import { test, expect } from "@playwright/test";
import fs from "node:fs";

// All paths are owned by the isolated browser fixture. Swap the symlink just as
// a running release would switch its public directory, without modifying assets.
function switchRelease(directory: string) {
  fs.symlinkSync(directory, "/scratch/browser-next");
  fs.renameSync("/scratch/browser-next", "/scratch/browser-active");
}

for (const [version, expectedReloads] of [["previous", 1], ["deployed", 0]] as const) {
test(`a signed-in ${version} page opens the project after the version changes`, async ({ page }) => {
  switchRelease(`/scratch/browser-${version}`);
  try {
    await page.goto("/#/login");
    await page.getByPlaceholder("输入用户名").fill("fixture-owner");
    await page.getByPlaceholder("输入密码").fill("fixture-browser-password-123");
    await page.locator('form button[type="submit"]').click();
    const projects = page.getByRole("button", { name: "项目", exact: true });
    await expect(projects).toBeVisible();
    let missing = 0;
    let navigations = 0;
    page.on("response", response => {
      if (response.status() === 404 && /\/assets\/ProjectList-/.test(response.url())) missing++;
    });
    page.on("request", request => { if (request.isNavigationRequest()) navigations++; });
    switchRelease("/scratch/browser-public");
    await projects.click();
    const row = page.getByRole("row").filter({ hasText: "远程测试项目" });
    await expect(row).toBeVisible();
    expect(missing).toBe(expectedReloads);
    expect(navigations).toBe(expectedReloads);
    await row.click();
    await expect(page.getByRole("heading", { name: "远程测试项目", exact: true })).toBeVisible();
  } finally {
    switchRelease("/scratch/browser-public");
  }
});
}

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

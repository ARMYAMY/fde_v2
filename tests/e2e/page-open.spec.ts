/// <reference lib="dom" />
import { expect, test } from "@playwright/test";

test.use({baseURL:"https://127.0.0.1:18890",ignoreHTTPSErrors:true});

// Same browser, link and visible element on both builds. Each trial starts with
// Playwright's empty context, then reopens the page with its normal HTTP cache.
for (const [name, url, selector] of [
  ["home", "/", "h1"],
  ["login", "/#/login", 'input[placeholder="输入用户名"]'],
]) {
  for (const trial of [1, 2, 3]) {
    test(`open ${name} on a 2 Mbps link, trial ${trial}`, async ({ page }) => {
      const session = await page.context().newCDPSession(page);
      await session.send("Network.enable");
      await session.send("Network.emulateNetworkConditions", {
        offline: false, latency: 70, downloadThroughput: 250000, uploadThroughput: 125000,
      });
      for (const visit of ["first", "repeat"]) {
        await page.goto(url, { waitUntil: "commit" });
        const visible = await page.waitForFunction((s: string) => {
          const node = document.querySelector(s);
          return node && node.getBoundingClientRect().height > 0 && performance.now();
        }, selector, {timeout: 20000});
        const ms = Math.round(await visible.jsonValue() as number);
        await page.waitForLoadState("load");
        const assetBytes = await page.evaluate(() => performance.getEntriesByType("resource")
          .filter(entry => new URL(entry.name).pathname.startsWith("/assets/"))
          .reduce((sum, entry) => sum + (entry as PerformanceResourceTiming).transferSize, 0));
        console.log("PAGE_OPEN", JSON.stringify({ name, visit, trial, ms, assetBytes }));
        expect(ms).toBeGreaterThan(0);
        if (visit === "repeat") expect(assetBytes).toBe(0);
        await page.goto("about:blank");
      }
    });
  }
}

/// <reference lib="dom" />
import { expect, test } from "@playwright/test";
import fs from "node:fs";

// Same browser, link and visible element on both builds. Each trial starts with
// Playwright's empty context, then reopens the page with its normal HTTP cache.
for (const version of ["deployed", "public"]) {
for (const [name, url, selector] of [
  ["home", "/", "h1"],
  ["login", "/#/login", 'input[placeholder="输入用户名"]'],
]) {
  for (const trial of [1, 2, 3]) {
    test(`${version} open ${name} on a 2 Mbps link, trial ${trial}`, async ({ page }) => {
      fs.symlinkSync("/scratch/browser-" + version, "/scratch/browser-next");
      fs.renameSync("/scratch/browser-next", "/scratch/browser-active");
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
        }, selector);
        const ms = Math.round(await visible.jsonValue() as number);
        await page.waitForLoadState("load");
        const assetBytes = await page.evaluate(() => performance.getEntriesByType("resource")
          .filter(entry => new URL(entry.name).pathname.startsWith("/assets/"))
          .reduce((sum, entry) => sum + (entry as PerformanceResourceTiming).transferSize, 0));
        console.log("PAGE_OPEN", JSON.stringify({ version, name, visit, trial, ms, assetBytes }));
        expect(ms).toBeGreaterThan(0);
        await page.goto("about:blank");
      }
    });
  }
}
}

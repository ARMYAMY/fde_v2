import { readFile } from "node:fs/promises";
import { expect, test } from "@playwright/test";
import { loginProjectUser, projectApi } from "../support/projectBrowser";

// Like library-download.spec.ts, restore the UTF-8 filesystem locale stripped by the CI launcher.
test.use({
  launchOptions: {
    env: { ...process.env, LANG: "C.UTF-8", LC_ALL: "C.UTF-8" },
  },
});

for (const width of [1440, 390]) {
  test(
    "server Markdown selection and download at " + width + "px",
    async ({ page }) => {
      await page.setViewportSize({ width, height: width === 390 ? 844 : 900 });
      await loginProjectUser(page);
      const api = projectApi(page);
      const name = "合成导出 " + width;
      const { id } = await api.project.create.mutate({
        name,
        customerGroupId: 1,
        ownerUserId: 2,
        businessType: "project",
      });
      await page.goto("/#/projects/" + id + "?tab=sources");
      await page
        .getByRole("button", { name: "导出项目资料", exact: true })
        .click();
      const dialog = page.getByRole("dialog", { name: "导出项目资料" });
      await dialog.getByRole("radio", { name: "Markdown 汇总" }).check();
      await dialog.getByRole("button", { name: "清空", exact: true }).click();
      for (const module of [/^项目概览/, /^项目风险/])
        await dialog.getByRole("checkbox", { name: module }).check();
      const [file, response] = await Promise.all([
        page.waitForEvent("download"),
        page.waitForResponse(
          r =>
            r.url().endsWith("/api/project-export/markdown") &&
            r.request().method() === "POST"
        ),
        dialog.getByRole("button", { name: "导出所选内容" }).click(),
      ]);
      expect(response.status()).toBe(200);
      const disposition = response.headers()["content-disposition"];
      const suggested = decodeURIComponent(disposition.split("UTF-8''")[1]);
      expect(suggested).toContain(name + "-项目资料.md");
      expect(file.suggestedFilename()).toBe(suggested);
      expect(await file.failure()).toBeNull();
      const bytes = await readFile((await file.path())!);
      expect(Number(response.headers()["content-length"])).toBe(bytes.length);
      // Compare the actual file with raw HTTP bytes, independent of Chromium's
      // DevTools representation of a fetch consumed as a Blob. Same cookie and snapshot.
      const direct = await page.request.post(response.url(), {
        data: response.request().postDataJSON(),
      });
      expect(direct.status()).toBe(200);
      expect(direct.headers()["content-disposition"]).toBe(disposition);
      expect(bytes).toEqual(await direct.body());
      const body = bytes.toString("utf8");
      expect(body).toContain("# " + name);
      expect(body.match(/^## .+$/gm)).toEqual([
        "## 项目基本信息",
        "## 项目概览",
        "## 项目风险",
      ]);
      expect(body).toContain("## 项目风险\n\n暂无记录");
      await dialog.getByRole("button", { name: "完成", exact: true }).click();
    }
  );
}

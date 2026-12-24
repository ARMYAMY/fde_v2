import { expect, test } from "@playwright/test";
import { loginProjectUser, projectApi } from "../support/projectBrowser";

for (const viewport of [{ width: 1440, height: 900 }, { width: 390, height: 844 }]) {
  test(`Gantt sorts saved dates independently of the requirement list at ${viewport.width}px`, async ({ page }, info) => {
    await page.setViewportSize(viewport);
    await loginProjectUser(page);
    const errors: string[] = [];
    page.on("pageerror", error => errors.push(error.message));
    page.on("console", msg => {
      if (msg.type() === "error") errors.push(msg.text());
    });

    const api = projectApi(page);
    const { id: projectId } = await api.project.create.mutate({
      customerGroupId: 1, ownerUserId: 2, name: "甘特图排序-" + viewport.width, businessType: "project",
    });
    const version = async () => (await api.project.get.query({ projectId })).project.version;
    const ids: number[] = [];
    for (const letter of "ABCDEF") {
      const req = await api.requirement.create.mutate({
        projectId, title: "需求" + letter, priority: "medium", expectedProjectVersion: await version(),
      });
      ids.push(req.id);
    }
    // #389 example in creation order. F has no tasks.
    const periods = [
      ["A", "03", "17"],
      ["B", "01", "08"],
      ["C", "09", "10"],
      ["D", "01", "01"],
      ["E", "01", "04"],
    ];
    await api.projectPlan.createTasks.mutate({
      projectId,
      expectedProjectVersion: await version(),
      tasks: periods.map(([letter, start, end], i) => ({
        title: "排期" + letter,
        requirementIds: [ids[i]],
        priority: "medium" as const,
        plannedStartDate: "2026-12-" + start,
        plannedEndDate: "2026-12-" + end,
      })),
    });

    await page.goto(`/#/projects/${projectId}?tab=requirements`);
    const chart = page.locator("section.p17-requirement-gantt");
    const filter = chart.getByRole("combobox", { name: "甘特图阶段" });
    const names = chart.locator("button.p17-gantt-name");
    const bars = chart.locator("button.p17-gantt-bar");
    const checkRows = async (order: string) => {
      const expected = [...order].map(letter => "需求" + letter);
      await expect(names).toHaveText(expected);
      await expect(bars).toHaveCount(5);
      expect(await bars.evaluateAll(nodes => nodes.map(node =>
        node.getAttribute("aria-label")?.split("，")[0]
      ))).toEqual(expected.slice(0, 5));
      await expect(chart.locator(".p17-gantt-unscheduled")).toHaveText("待安排");
      // Include heading rows in the alignment check when all stages are shown.
      expect(await chart.evaluate(el => {
        const labels = el.querySelectorAll(".p17-gantt-name");
        const tracks = el.querySelectorAll(".p17-gantt-row");
        return labels.length === tracks.length && Array.from(labels).every((label, index) =>
          Math.abs(label.getBoundingClientRect().top - tracks[index].getBoundingClientRect().top) <= 1
        );
      })).toBe(true);
    };
    await checkRows("DEBACF");
    await filter.selectOption("全部");
    await expect(chart.locator(".p30-gantt-stage-name").first()).toHaveText("产品定位");
    await checkRows("DEBACF");
    await filter.selectOption("产品定位");
    await expect(chart.locator(".p30-gantt-stage-name")).toHaveCount(0);
    const listSort = page.getByRole("combobox", { name: "需求排序" });
    await listSort.selectOption("desc");
    await expect(page.locator(".p15-requirement-code")).toHaveText([
      "REQ-006", "REQ-005", "REQ-004", "REQ-003", "REQ-002", "REQ-001",
    ]);
    await checkRows("DEBACF");
    await info.attach("gantt-order-" + viewport.width, {
      body: await chart.screenshot({ animations: "disabled", type: "jpeg", quality: 75 }),
      contentType: "image/jpeg",
    });

    const scroll = chart.locator(".p17-gantt-scroll");
    const left = await scroll.evaluate(el => el.scrollLeft);
    await scroll.press("ArrowRight");
    await expect.poll(() => scroll.evaluate(el => el.scrollLeft)).toBeGreaterThan(left);
    await names.nth(2).click();
    await expect(page.getByRole("button", { name: "收起需求 需求B" })).toBeVisible();
    await bars.nth(3).click();
    await expect(page.getByRole("button", { name: "收起需求 需求A" })).toBeVisible();
    const edit = page.getByRole("button", { name: "编辑计划时间：排期A" });
    await edit.click();
    await page.getByLabel("计划开始日期", { exact: true }).fill("2026-12-01");
    await page.getByLabel("计划结束日期", { exact: true }).fill("2026-12-03");
    await checkRows("DEBACF");
    await edit.click();
    await checkRows("DAEBCF");
    await page.reload();
    await checkRows("DAEBCF");
    await expect(bars.nth(1)).toHaveAttribute("aria-label", /^需求A，2026年12月1日 至 2026年12月3日，/);
    await expect(listSort).toHaveValue("desc");
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
    expect(errors).toEqual([]);
  });
}

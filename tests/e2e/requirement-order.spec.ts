import { expect, test } from "@playwright/test";
import { loginProjectUser, projectApi } from "../support/projectBrowser";

test("requirement list follows saved stages without reordering the Gantt or moving tasks", async ({
  page,
}, info) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await loginProjectUser(page);
  const api = projectApi(page);
  const { id: projectId } = await api.project.create.mutate({
    customerGroupId: 1,
    ownerUserId: 2,
    name: "合成需求排序",
    businessType: "project",
  });
  const version = async () =>
    (await api.project.get.query({ projectId })).project.version;
  const ids: number[] = [];
  for (const stage of [
    "程序开发",
    "产品定位",
    "软件测试",
    "需求分析",
    "程序开发",
    "原型设计",
    "持续迭代",
    "部署上线",
  ] as const) {
    const req = await api.requirement.create.mutate({
      projectId,
      title: "排序样例" + (ids.length + 1),
      priority: "medium",
      expectedProjectVersion: await version(),
    });
    ids.push(req.id);
    if (stage !== "产品定位")
      await api.requirement.update.mutate({
        requirementId: req.id,
        stage,
        expectedProjectVersion: await version(),
        expectedVersion: req.version,
      });
  }
  const confirmed = await api.requirement.get.query({ requirementId: ids[1] });
  await api.requirement.confirm.mutate({
    requirementId: confirmed.id,
    confirmationNote: "合成验收",
    expectedVersion: confirmed.version,
    expectedProjectVersion: await version(),
  });
  await page.evaluate(
    ({ projectId, id }) => {
      localStorage.setItem(
        "fde:project-ui:v1:2:" + projectId,
        JSON.stringify({
          planning: {
            order: "desc",
            stages: { [id]: "产品定位" },
            collaborators: {},
            hiddenRequirements: [],
            hiddenTasks: [],
          },
        })
      );
    },
    { projectId, id: ids[0] }
  );
  await page.goto("/#/projects/" + projectId + "?tab=requirements");
  const sort = page.getByRole("combobox", { name: "需求排序" });
  const stages = page.locator(
    ".p15-requirement-list select[aria-label$=' 所属阶段']"
  );
  const check = async (...codes: number[]) => {
    await expect
      .poll(() =>
        stages.evaluateAll(nodes =>
          nodes.map(node => node.getAttribute("aria-label"))
        )
      )
      .toEqual(
        codes.map(n => "REQ-" + String(n).padStart(3, "0") + " 所属阶段")
      );
  };
  await expect(sort).toHaveValue("stage");
  await check(2, 4, 6, 1, 5, 3, 8, 7);
  const chart = page.locator("section.p17-requirement-gantt");
  await chart
    .getByRole("combobox", { name: "甘特图阶段" })
    .selectOption("全部");
  const labels = chart.locator(".p17-gantt-name");
  await expect(labels).toContainText([/排序样例2/]);
  const before = await labels.allTextContents();
  const header = page.locator(".p15-requirements > header");
  await info.attach("order-desktop", {
    body: await header.screenshot({
      animations: "disabled",
      type: "jpeg",
      quality: 60,
    }),
    contentType: "image/jpeg",
  });
  await sort.selectOption("asc");
  await check(1, 2, 3, 4, 5, 6, 7, 8);
  await sort.selectOption("desc");
  await check(8, 7, 6, 5, 4, 3, 2, 1);
  expect(await labels.allTextContents()).toEqual(before);
  await page.reload();
  await expect(sort).toHaveValue("desc");
  await check(8, 7, 6, 5, 4, 3, 2, 1);
  await sort.selectOption("stage");
  const stage = page.getByRole("combobox", { name: "REQ-005 所属阶段" });
  await stage.selectOption("产品定位");
  await check(2, 5, 4, 6, 1, 3, 8, 7);
  await page.getByRole("button", { name: "添加需求", exact: true }).click();
  await check(2, 5, 9, 4, 6, 1, 3, 8, 7);
  await page.reload();
  await expect(sort).toHaveValue("stage");
  await check(2, 5, 9, 4, 6, 1, 3, 8, 7);
  await expect(stage).toHaveValue("产品定位");
  await page.setViewportSize({ width: 390, height: 844 });
  await expect(sort).toBeVisible();
  expect(
    await page.evaluate(
      () => document.documentElement.scrollWidth <= window.innerWidth
    )
  ).toBe(true);
  await info.attach("order-mobile", {
    body: await header.screenshot({
      animations: "disabled",
      type: "jpeg",
      quality: 60,
    }),
    contentType: "image/jpeg",
  });
  const card = page.locator("#fusion-req-" + ids[1]);
  await card.getByRole("button", { name: "展开需求 排序样例2" }).click();
  await card.getByRole("button", { name: "新增任务", exact: true }).click();
  await card
    .getByRole("button", { name: "编辑任务：新任务", exact: true })
    .click();
  const title = card.getByRole("textbox", { name: "任务名称", exact: true });
  await title.fill("排序验收任务");
  await title.press("Enter");
  const edit = card.getByRole("button", {
    name: "编辑任务：排序验收任务",
    exact: true,
  });
  await expect(edit).toBeVisible();
  await sort.selectOption("desc");
  await expect(edit).toBeVisible();
  await card.getByRole("button", { name: "收起需求 排序样例2" }).click();
  await expect(edit).not.toBeVisible();
  await card.getByRole("button", { name: "展开需求 排序样例2" }).click();
  await expect(edit).toBeVisible();
});

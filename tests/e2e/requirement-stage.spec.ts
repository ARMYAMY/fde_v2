import { expect, test, type Page } from "@playwright/test";
import { loginProjectUser, projectApi } from "../support/projectBrowser";

test("a confirmed requirement keeps its stage on cancel or failed save", async ({
  page,
}) => {
  await loginProjectUser(page);
  const api = projectApi(page);
  const { id: projectId } = await api.project.create.mutate({
    customerGroupId: 1,
    ownerUserId: 2,
    name: "阶段修改失败回读验收",
    businessType: "project",
  });
  const projectVersion = async () =>
    (await api.project.get.query({ projectId })).project.version;
  const req = await api.requirement.create.mutate({
    projectId,
    title: "已确认的合成需求",
    priority: "medium",
    expectedProjectVersion: await projectVersion(),
  });
  await api.requirement.confirm.mutate({
    requirementId: req.id,
    confirmationNote: "合成验收资料",
    expectedVersion: req.version,
    expectedProjectVersion: await projectVersion(),
  });
  await openRequirements(page, projectId);
  const stage = page.getByRole("combobox", {
    name: req.code + " 所属阶段",
    exact: true,
  });
  const reason = page.getByRole("textbox", {
    name: "阶段变更原因",
    exact: true,
  });
  const submit = page.getByRole("button", {
    name: "确认修改阶段",
    exact: true,
  });

  await stage.selectOption("软件测试");
  await expect(reason).toBeVisible();
  await page.getByRole("button", { name: "取消", exact: true }).click();
  await expect(stage).toHaveValue("产品定位");
  expect(
    (await api.requirement.get.query({ requirementId: req.id })).stage
  ).toBe("产品定位");

  await stage.selectOption("软件测试");
  await reason.fill("测试组已接手");
  await page.route("**/api/trpc/requirement.update*", route => route.abort());
  const failed = page.waitForEvent("requestfailed", request =>
    request.url().includes("/api/trpc/requirement.update")
  );
  await submit.click();
  await failed;
  await page.reload();
  await expect(stage).toHaveValue("产品定位");
  await page.unroute("**/api/trpc/requirement.update*");
  await stage.selectOption("软件测试");
  await reason.fill("测试组已接手");
  await submit.click();
  await expect
    .poll(
      async () =>
        (await api.requirement.get.query({ requirementId: req.id })).stage
    )
    .toBe("软件测试");
});

async function openRequirements(page: Page, projectId: number) {
  await page.goto(`/#/projects/${projectId}?tab=requirements`);
  await expect(
    page.getByRole("heading", { name: "项目需求", exact: true })
  ).toBeVisible();
}

function gantt(page: Page) {
  return page.locator("section.p17-requirement-gantt");
}

for (const viewport of [
  { width: 1440, height: 900 },
  { width: 390, height: 844 },
]) {
  test(`requirement stage survives refresh across accounts and all three views at ${viewport.width}px`, async ({
    page,
    browser,
  }, info) => {
    await page.setViewportSize(viewport);
    await loginProjectUser(page);
    const api = projectApi(page);
    const { id: projectId } = await api.project.create.mutate({
      customerGroupId: 1,
      ownerUserId: 2,
      name: `需求阶段共享验收 ${viewport.width}`,
      businessType: "project",
    });
    const readProject = async () =>
      (await api.project.get.query({ projectId })).project;
    const project = await readProject();
    await api.project.addMember.mutate({
      projectId,
      userId: 4,
      role: "observer",
      expectedProjectVersion: project.version,
    });
    const sibling = await api.requirement.create.mutate({
      projectId,
      title: "同阶段的另一条需求",
      priority: "medium",
      expectedProjectVersion: (await readProject()).version,
    });
    await openRequirements(page, projectId);
    await page.getByRole("button", { name: "添加需求", exact: true }).click();
    const card = page.locator('article[id^="fusion-req-"]').filter({
      has: page.getByRole("button", { name: "新需求", exact: true }),
    });
    const stage = card.getByRole("combobox", { name: /所属阶段$/ });
    await expect(stage).toHaveValue("产品定位");
    const rows = await api.requirement.list.query({ projectId });
    const created = rows.find(row => row.title === "新需求");
    if (!created) throw new Error("Missing newly created requirement");

    const context = await browser.newContext({
      baseURL: new URL(page.url()).origin,
      viewport,
    });
    try {
      const reader = await context.newPage();
      await loginProjectUser(reader, "fixture-viewer");
      await openRequirements(reader, projectId);
      const readerStage = reader.getByRole("combobox", {
        name: created.code + " 所属阶段",
        exact: true,
      });
      await expect(readerStage).toHaveValue("产品定位");
      await expect(readerStage).toBeDisabled();
      // This browser used to override the team's stage with a personal selection.
      await reader.evaluate(
        ({ projectId, id }) => {
          localStorage.setItem(
            "fde:project-ui:v1:4:" + projectId,
            JSON.stringify({
              planning: {
                stages: { [id]: "原型设计" },
                collaborators: {},
                hiddenRequirements: [],
                hiddenTasks: [],
                order: "desc",
              },
            })
          );
        },
        { projectId, id: created.id }
      );

      await stage.selectOption("部署上线");
      await expect
        .poll(
          async () =>
            (await api.requirement.get.query({ requirementId: created.id }))
              .stage
        )
        .toBe("部署上线");
      await reader.reload();
      await expect(readerStage).toHaveValue("部署上线");
      await expect(
        reader.getByRole("combobox", { name: sibling.code + " 所属阶段" })
      ).toHaveValue("产品定位");

      const chart = gantt(reader);
      const filter = chart.getByRole("combobox", { name: "甘特图阶段" });
      await filter.selectOption("产品定位");
      await expect(
        chart.getByRole("button", { name: sibling.title, exact: true })
      ).toBeVisible();
      await expect(
        chart.getByRole("button", { name: created.title, exact: true })
      ).toHaveCount(0);
      await filter.selectOption("部署上线");
      await expect(
        chart.getByRole("button", { name: created.title, exact: true })
      ).toBeVisible();

      await reader.goto(`/#/projects/${projectId}?tab=plan`);
      const progress = reader.locator("section.p30-stage-progress");
      const originalGroup = progress
        .locator("article")
        .filter({ has: reader.getByRole("button", { name: /^产品定位/ }) });
      const newGroup = progress
        .locator("article")
        .filter({ has: reader.getByRole("button", { name: /^部署上线/ }) });
      await originalGroup.getByRole("button", { name: /^产品定位/ }).click();
      await newGroup.getByRole("button", { name: /^部署上线/ }).click();
      await expect(
        originalGroup.getByRole("button", { name: sibling.title, exact: true })
      ).toBeVisible();
      await expect(
        originalGroup.getByRole("button", { name: created.title, exact: true })
      ).toHaveCount(0);
      await expect(
        newGroup.getByRole("button", { name: created.title, exact: true })
      ).toBeVisible();
      expect((await readProject()).stageId).toBe(project.stageId);
      await info.attach("shared-stage", {
        body: await reader.screenshot(),
        contentType: "image/png",
      });
    } finally {
      await context.close();
    }
  });
}

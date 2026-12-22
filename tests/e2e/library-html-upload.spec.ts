import { expect, test } from "@playwright/test";
import { loginProjectUser, projectApi } from "../support/projectBrowser";

function prototype(index: number) {
  // The ZIP64 locator contains one raw control byte and four literal escape characters.
  const html = [
    "\uFEFF<!doctype html><html><head><meta charset=utf-8>",
    "<style>body{color:#222}</style></head><body>",
    "<button>合成原型 " + index + "</button>",
    "<script>document.title='unexpected-execution'</script>",
    "<!--" + "x".repeat(1024 * 1024 + index * 256 * 1024) + "-->",
    '<script type="text/javascript">',
    'const zip=["PK\x03\x04","PK\x01\x02","PK\x05\x06","PK\x06\x06","PK\x06\\x07","PK\\x07\\b"];',
    "</script></body></html>\r\n",
  ].join("");
  const buffer = Buffer.from(html);
  expect(buffer.includes(Buffer.from("504b065c783037", "hex"))).toBe(true);
  expect(
    buffer.filter(byte => byte < 32 && byte !== 10 && byte !== 13)
  ).toHaveLength(9);
  return {
    name: "prototype-" + index + ".html",
    mimeType: "text/html",
    buffer,
  };
}

// Independent of the five ZIP64 fixtures: only this local header mixes raw and escaped bytes.
function mixedHeaderPrototype() {
  const buffer = Buffer.from(
    '<!doctype html><html><script>const local="PK\x03\\x04";</script></html>'
  );
  expect(buffer.includes(Buffer.from("22504b035c78303422", "hex"))).toBe(true);
  return { name: "mixed-header.html", mimeType: "text/html", buffer };
}

test("five ZIP64 prototypes and a mixed ZIP header survive batch retry and second-member download", async ({
  page,
  browser,
}) => {
  test.setTimeout(90000);
  await loginProjectUser(page);
  const api = projectApi(page);
  const { id: projectId } = await api.project.create.mutate({
    name: "合成 HTML 原型校验",
    ownerUserId: 2,
    businessType: "project",
    customerGroupId: 1,
  });
  await api.project.addMember.mutate({
    projectId,
    userId: 3,
    role: "developer",
    expectedProjectVersion: (await api.project.get.query({ projectId })).project
      .version,
  });
  const url = "/#/projects/" + projectId + "?tab=sources";
  await page.goto(url);
  await page
    .locator(".fl-toolbar")
    .getByRole("button", { name: "上传资料" })
    .click();
  const dialog = page.getByRole("dialog", { name: "上传项目资料" });
  await dialog.getByLabel("所属阶段").selectOption("原型设计");
  const header = mixedHeaderPrototype();
  const files = [...Array.from({ length: 5 }, (_, i) => prototype(i)), header];
  const invalid = {
    name: "broken.html",
    mimeType: "text/html",
    buffer: Buffer.from(
      '<html><script>const x="PK\x03\x04\x00"</script></html>'
    ),
  };
  await dialog
    .getByLabel("选择资料文件")
    .setInputFiles([files[0], invalid, ...files.slice(1)]);
  const statuses: number[] = [];
  page.on("response", response => {
    if (new URL(response.url()).pathname === "/api/project-files/upload")
      statuses.push(response.status());
  });
  await dialog.getByRole("button", { name: "保存到资料库" }).click();
  await expect.poll(() => statuses.length, { timeout: 30000 }).toBe(7);
  expect(statuses).toEqual([201, 415, 201, 201, 201, 201, 201]);
  await expect(dialog.getByText("已保存 6 · 失败 1 · 上传中 0")).toBeVisible({
    timeout: 30000,
  });
  const failed = dialog.getByLabel("上传项 broken.html");
  await expect(failed).toContainText("文件内容与格式不匹配");
  const retry = failed.getByRole("button", { name: "重试此项" });
  await retry.click();
  await expect
    .poll(() => statuses)
    .toEqual([201, 415, 201, 201, 201, 201, 201, 415]);
  await expect(retry).toBeEnabled();
  await page.reload();
  await expect(
    page.getByRole("button", { name: header.name, exact: true })
  ).toBeVisible();
  await expect(
    page.getByRole("button", { name: files[0].name, exact: true })
  ).toBeVisible();
  expect(
    (await api.projectMemory.listSources.query({ projectId })).items
  ).toHaveLength(6);

  const context = await browser.newContext({
    baseURL: new URL(page.url()).origin,
  });
  try {
    const member = await context.newPage();
    await loginProjectUser(member, "fixture-member");
    await member.goto(url);
    await member.reload();
    await expect(
      member.getByRole("button", { name: header.name, exact: true })
    ).toBeVisible();
    const records = (
      await projectApi(member).projectMemory.listSources.query({ projectId })
    ).items;
    expect(records).toHaveLength(6);
    for (const file of files) {
      const row = records.find(item => item.originalFileName === file.name);
      expect(row).toMatchObject({
        materialStage: "原型设计",
        fileSize: file.buffer.length,
        mimeType: "text/html",
      });
      const response = await member.request.get(
        "/api/project-files/" + row!.id + "/download"
      );
      expect(response.status()).toBe(200);
      expect(response.headers()["content-disposition"]).toMatch(/^attachment;/);
      expect(response.headers()["content-security-policy"]).toBe("sandbox");
      expect(response.headers()["x-content-type-options"]).toBe("nosniff");
      expect((await response.body()).equals(file.buffer)).toBe(true);
    }
    await member
      .getByRole("button", { name: files[0].name, exact: true })
      .click();
    const preview = member.getByRole("dialog");
    await expect(
      preview.getByRole("link", { name: "下载原文件", exact: true })
    ).toBeVisible();
    await expect(preview.locator("iframe,object,embed")).toHaveCount(0);
    await expect(member).not.toHaveTitle("unexpected-execution");
  } finally {
    await context.close();
  }
});

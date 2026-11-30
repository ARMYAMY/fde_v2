import { expect, test } from "@playwright/test";
import { loginProjectUser, projectApi } from "../support/projectBrowser";

test("mixed organizer uploads keep completed text sources and retry the failed PDF after reload", async ({
  page,
}) => {
  await loginProjectUser(page);
  const api = projectApi(page);
  const project = await api.project.create.mutate({
    customerGroupId: 1,
    ownerUserId: 2,
    name: "虚构混合上传验证",
    businessType: "project",
  });
  await page.goto(`/#/projects/${project.id}?tab=ai`);
  const input = page.getByLabel("上传本次资料");
  await expect(input).toHaveAttribute("accept", /\.md/);
  await page.locator(".fo-ai-upload").evaluate(dropZone => {
    const data = new DataTransfer();
    data.items.add(new File(["fixture"], "unsupported.xyz"));
    dropZone.dispatchEvent(
      new DragEvent("drop", { dataTransfer: data, bubbles: true })
    );
  });
  await expect(page.getByRole("alert")).toContainText(
    "unsupported.xyz 的文件格式暂不支持"
  );
  const start = page.getByRole("button", { name: "开始整理", exact: true });
  await expect(start).toBeDisabled();

  await input.setInputFiles([
    {
      name: "纪要.MD",
      mimeType: "text/markdown",
      buffer: Buffer.from("# 合成纪要"),
    },
    {
      name: "任务.txt",
      mimeType: "text/plain",
      buffer: Buffer.from("合成任务正文"),
    },
    {
      name: "附件.pdf",
      mimeType: "application/pdf",
      buffer: Buffer.from(
        "%PDF-1.4\n" +
          "1 0 obj\n<< /Type /Catalog /Pages 2 0 R >>\nendobj\n" +
          "2 0 obj\n<< /Type /Pages /Kids [3 0 R] /Count 1 >>\nendobj\n" +
          "3 0 obj\n<< /Type /Page /Parent 2 0 R /MediaBox [0 0 300 200] /Resources << >> >>\nendobj\n" +
          "xref\n0 4\n0000000000 65535 f \n0000000009 00000 n \n0000000058 00000 n \n0000000115 00000 n \n" +
          "trailer\n<< /Size 4 /Root 1 0 R >>\n" +
          "startxref\n203\n%%EOF\n"
      ),
    },
  ]);
  await page.route(
    "**/api/project-files/upload",
    route => route.fulfill({ status: 503, json: { error: "合成上传故障" } }),
    { times: 1 }
  );
  await start.click();
  await expect(page.getByRole("alert")).toHaveText("合成上传故障");
  const sources = async () =>
    (await api.projectMemory.listSources.query({ projectId: project.id }))
      .items;
  const saved = await sources();
  expect(saved.map(s => [s.title, s.sourceType, s.contentText])).toEqual(
    expect.arrayContaining([
      ["纪要.MD", "note", "# 合成纪要"],
      ["任务.txt", "note", "合成任务正文"],
    ])
  );
  expect(saved).toHaveLength(2);

  await page.reload();
  const picked = page.locator(".fo-picked-files");
  for (const name of ["纪要.MD", "任务.txt", "附件.pdf"]) {
    await expect(picked.getByText(name, { exact: true })).toBeVisible();
  }
  const requestRun = page.waitForRequest(
    req =>
      req.method() === "POST" &&
      req.url().includes("projectMemory.requestProjectOrganize")
  );
  await start.click();
  const request = await requestRun;
  const afterRetry = await sources();
  expect(afterRetry).toHaveLength(3);
  expect(afterRetry.find(s => s.title === "附件.pdf")?.sourceType).toBe("file");
  for (const source of saved)
    expect(afterRetry.map(s => s.id)).toContain(source.id);
  const submittedIds: number[] =
    request.postDataJSON()["0"].json.sourceDocumentIds;
  expect(submittedIds.sort((a, b) => a - b)).toEqual(
    afterRetry.map(s => s.id).sort((a, b) => a - b)
  );
});

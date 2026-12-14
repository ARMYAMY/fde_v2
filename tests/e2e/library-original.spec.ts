import { syntheticWordAndSlides, syntheticWorkbooks } from "../support/projectZipDocuments";
import { readZipEntries } from "../../api/lib/minizip";
import { createHash, randomUUID } from "node:crypto";
import { readFile } from "node:fs/promises";
import { createCanvas } from "@napi-rs/canvas";
import { expect, test } from "@playwright/test";
import * as XLSX from "xlsx";
import { loginProjectUser, projectApi } from "../support/projectBrowser";

function container(names: string[], zip: boolean) {
  const cfb = XLSX.CFB.utils.cfb_new();
  for (const name of names)
    XLSX.CFB.utils.cfb_add(cfb, name, Buffer.from("fixture " + name));
  return Buffer.from(
    XLSX.CFB.write(cfb, { type: "buffer", fileType: zip ? "zip" : "cfb" })
  );
}

test("stores the original bytes of all sixteen formats and returns the same record to another member", async ({
  page,
  browser,
}) => {
  await loginProjectUser(page);
  const api = projectApi(page);
  const project = await api.project.create.mutate({
    name: "合成单文件验收",
    businessType: "project",
    ownerUserId: 2,
    customerGroupId: 1,
  });
  const projectId = project.id;
  await api.project.addMember.mutate({
    projectId,
    userId: 3,
    role: "developer",
    expectedProjectVersion: (await api.project.get.query({ projectId })).project
      .version,
  });
  const canvas = createCanvas(2, 2);
  const jpg = canvas.toBuffer("image/jpeg");
  canvas.getContext("2d").fillStyle = "white";
  canvas.getContext("2d").fillRect(0, 0, 2, 2);
  const blank = await page.context().newPage();
  const pdf = await (async () => {
    try {
      await blank.setContent("<p>Synthetic ZIP fixture</p>");
      return await blank.pdf();
    } finally {
      await blank.close();
    }
  })();
  const frame = Buffer.alloc(417);
  frame.set([0xff, 0xfb, 0x90, 0x00]);
  const fixtures: Record<string, Buffer> = {
    pdf,
    doc: container(["WordDocument"], false),
    ppt: container(["PowerPoint Document"], false),
    ...syntheticWordAndSlides(),
    ...syntheticWorkbooks(),
    md: Buffer.from("\uFEFF  # synthetic markdown  \r\n"),
    txt: Buffer.from("\uFEFF  synthetic text\r\n", "utf16le"),
    html: Buffer.from("<!doctype html><html><body>fixture</body></html>"),
    png: canvas.toBuffer("image/png"),
    jpg,
    jpeg: canvas.toBuffer("image/jpeg"),
    webp: canvas.toBuffer("image/webp"),
    mp3: Buffer.concat(Array.from({ length: 80 }, () => frame)),
    zip: container(["fixture.txt"], true),
  };
  const other = await browser.newContext({
    baseURL: new URL(page.url()).origin,
  });
  try {
    const member = await other.newPage();
    await loginProjectUser(member, "fixture-member");
    for (const [ext, buffer] of Object.entries(fixtures)) {
      const name = "library-original-274." + ext.toUpperCase();
      const version = (await api.project.get.query({ projectId })).project
        .version;
      const form = {
        projectId: String(projectId),
        expectedProjectVersion: String(version),
        title: name,
        materialStage: "需求分析",
        occurredAt: new Date().toISOString(),
        operationId: randomUUID(),
        file: { name, mimeType: "application/octet-stream", buffer },
      };
      const url = "/api/project-files/upload";
      const response = await page.request.post(url, { multipart: form });
      expect(response.status(), name).toBe(201);
      const { item } = await response.json();
      expect(item).toMatchObject({
        projectId,
        originalFileName: name,
        materialStage: "需求分析",
        fileSize: buffer.length,
        fileSha256: createHash("sha256").update(buffer).digest("hex"),
      });
      const retry = await page.request.post(url, { multipart: form });
      expect(await retry.json()).toMatchObject({
        duplicate: true,
        item: { id: item.id },
        operationId: form.operationId,
      });
      const raw = await member.request.get(
        "/api/project-files/" + item.id + "/download"
      );
      expect(raw.status()).toBe(200);
      expect(await raw.body()).toEqual(buffer);
      if (ext === "md") {
        const spoof = { ...form, file: { ...form.file, name: "fake.png" } };
        expect(
          (await page.request.post(url, { multipart: spoof })).status()
        ).toBe(415);
        const changed = {
          ...form,
          expectedProjectVersion: String(version + 1),
          file: { ...form.file, buffer: Buffer.from("different") },
        };
        expect(
          (await page.request.post(url, { multipart: changed })).status()
        ).toBe(409);
        expect(
          (
            await page.request.post(url, {
              multipart: { ...form, replacesSourceDocumentId: "2" },
            })
          ).status()
        ).toBe(409);
        expect(
          (
            await page.request.post(url, {
              multipart: { ...form, operationId: randomUUID(), replacesSourceDocumentId: "2" },
            })
          ).status()
        ).toBe(400);
      }
    }
    // Reuse the sixteen actual uploads above, including HTML and an opaque ZIP.
    const inventory = await api.projectExport.inventory.query({ projectId });
    expect(inventory.materials).toBe(16);
    const archive = await page.request.post("/api/project-export/zip", {
      data: { projectId, selected: ["library"], snapshot: inventory.snapshot, images: false, history: false, format: "zip" },
    });
    expect(archive.status()).toBe(200);
    const entries = readZipEntries(await archive.body());
    expect(entries.map(entry => entry.name).slice(0, 2)).toEqual(["项目汇总.md", "05_资料库.md"]);
    expect(entries).toHaveLength(18);
    for (const [extension, original] of Object.entries(fixtures)) {
      const path = "资料/需求分析/library-original-274." + extension.toUpperCase();
      const extracted = entries.find(entry => entry.name === path);
      expect(extracted, path).toBeDefined();
      expect(createHash("sha256").update(extracted!.data).digest("hex"), path)
        .toBe(createHash("sha256").update(original).digest("hex"));
      if (extension === "xlsx" || extension === "xls") {
        // Keep parser cursor and helper properties off the original export bytes.
        const workbook = XLSX.read(Buffer.from(extracted!.data), { type: "buffer" });
        expect(workbook.Sheets.Export.B1.v).toBe(305);
      }
    }
    // Cross-check the six-module preview and the partial API export against the same originals.
    await page.goto("/#/projects/" + projectId + "?tab=sources");
    await page.getByRole("button", { name: "导出项目资料", exact: true }).click();
    const dialog = page.getByRole("dialog", { name: "导出项目资料" });
    await dialog.getByRole("checkbox", { name: "附带风险与架构图片" }).uncheck();
    const preview = dialog.locator(".p57-export-tree");
    const documents = [
      "项目汇总.md", "01_项目概览.md", "02_项目计划.md", "03_需求与任务.md",
      "04_项目风险.md", "05_资料库.md", "06_代码仓库.md",
    ];
    await expect(preview.locator("li span")).toHaveText([...documents, "资料/"]);
    await expect(preview.locator("li small")).toHaveText("16 项");
    const [file] = await Promise.all([
      page.waitForEvent("download"),
      dialog.getByRole("button", { name: "导出所选内容" }).click(),
    ]);
    const full = readZipEntries(await readFile((await file.path())!));
    expect(full.slice(0, documents.length).map(entry => entry.name)).toEqual(documents);
    const fullOriginals = full.slice(documents.length);
    const partialOriginals = entries.slice(2);
    expect(fullOriginals.map(item => item.name)).toEqual(partialOriginals.map(item => item.name));
    for (const [index, item] of fullOriginals.entries()) {
      const partial = partialOriginals[index];
      expect(item.data.length, item.name).toBe(partial.data.length);
      expect(createHash("sha256").update(item.data).digest("hex"), item.name)
        .toBe(createHash("sha256").update(partial.data).digest("hex"));
      expect(item.data.equals(partial.data), item.name).toBe(true);
    }
    await dialog.getByRole("button", { name: "完成", exact: true }).click();

    const outsider = await browser.newContext({
      baseURL: new URL(page.url()).origin,
    });
    try {
      const viewer = await outsider.newPage();
      await loginProjectUser(viewer, "fixture-viewer");
      const forbidden = await viewer.request.post("/api/project-files/upload", {
        multipart: {
          projectId: String(projectId),
          expectedProjectVersion: "0",
          title: "denied.txt",
          occurredAt: new Date().toISOString(),
          file: {
            name: "denied.txt",
            mimeType: "text/plain",
            buffer: Buffer.from("denied"),
          },
        },
      });
      expect([403, 404]).toContain(forbidden.status());
    } finally {
      await outsider.close();
    }
    await member.goto("/#/projects/" + projectId + "?tab=sources");
    await member.reload();
    await expect(
      member.getByRole("button", {
        name: "library-original-274.MD",
        exact: true,
      })
    ).toBeVisible();
    const records = (
      await projectApi(member).projectMemory.listSources.query({ projectId })
    ).items;
    expect(
      records.filter(row => row.title.startsWith("library-original-274."))
    ).toHaveLength(16);
  } finally {
    await other.close();
  }
});

test("keeps the selected original after a failed request and recovers a lost success response", async ({
  page,
}) => {
  await loginProjectUser(page);
  await page.setViewportSize({ width: 390, height: 844 });
  const api = projectApi(page);
  const { id: projectId } = await api.project.create.mutate({
    name: "合成上传重试",
    businessType: "project",
    ownerUserId: 2,
    customerGroupId: 1,
  });
  await page.goto("/#/projects/" + projectId + "?tab=sources");
  await page
    .locator(".fl-toolbar")
    .getByRole("button", { name: "上传资料" })
    .click();
  const dialog = page.getByRole("dialog", { name: "上传项目资料" });
  await dialog.getByLabel("所属阶段").selectOption("需求分析");
  const name = "合成回执.txt";
  await dialog.getByLabel("选择资料文件").setInputFiles({
    name,
    mimeType: "text/plain",
    buffer: Buffer.from(" keep original " + "\r\n"),
  });
  const submit = dialog.getByRole("button", { name: "保存到资料库" });
  const route = "**/api/project-files/upload";
  await page.route(
    route,
    r => r.fulfill({ status: 400, json: { error: "合成登记失败" } }),
    { times: 1 }
  );
  await submit.click();
  await expect(dialog.getByLabel("上传项 " + name)).toContainText("合成登记失败");
  expect(
    (await api.projectMemory.listSources.query({ projectId })).items
  ).toHaveLength(0);
  await page.route(
    route,
    async r => {
      const response = await r.fetch();
      expect(response.status()).toBe(201);
      await r.abort();
    },
    { times: 1 }
  );
  await dialog.getByRole("button", { name: "重试此项" }).click();
  await expect(dialog.getByLabel("上传项 " + name)).toContainText("已保存");
  await dialog.getByRole("button", { name: "关闭", exact: true }).click();
  await expect(dialog).toBeHidden();
  await page.reload();
  await expect(page.getByRole("button", { name, exact: true })).toBeVisible();
  expect(
    (await api.projectMemory.listSources.query({ projectId })).items
  ).toHaveLength(1);
});

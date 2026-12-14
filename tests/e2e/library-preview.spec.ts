import { randomUUID } from "node:crypto";
import { readFile } from "node:fs/promises";
import { createCanvas } from "@napi-rs/canvas";
import { expect, test, type Locator, type Page } from "@playwright/test";
import { CFB } from "xlsx";
import { loginProjectUser, projectApi } from "../support/projectBrowser";

function twoPagePdf() {
  const pages = ["1 0 0", "0 0 1"].map(color => color + " rg 0 0 40 40 re f");
  const objects = [
    "<< /Type /Catalog /Pages 2 0 R >>",
    "<< /Type /Pages /Kids [3 0 R 4 0 R] /Count 2 >>",
    ...[5, 6].map(
      stream =>
        `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 40 40] /Resources << >> /Contents ${stream} 0 R >>`
    ),
    ...pages.map(
      stream => `<< /Length ${stream.length} >>\nstream\n${stream}\nendstream`
    ),
  ];
  let pdf = "%PDF-1.4\n";
  const offsets = objects.map((object, i) => {
    const offset = pdf.length;
    pdf += `${i + 1} 0 obj\n${object}\nendobj\n`;
    return offset;
  });
  const xref = pdf.length;
  const size = objects.length + 1;
  pdf += `xref\n0 ${size}\n0000000000 65535 f \n`;
  for (const offset of offsets)
    pdf += String(offset).padStart(10, "0") + " 00000 n \n";
  return Buffer.from(
    pdf +
      `trailer\n<< /Size ${size} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF\n`
  );
}

function compound(parts: string[], zip: boolean) {
  const document = CFB.utils.cfb_new();
  for (const part of parts)
    CFB.utils.cfb_add(document, part, Buffer.from("<fixture/>"));
  return Buffer.from(
    CFB.write(document, { type: "buffer", fileType: zip ? "zip" : "cfb" })
  );
}

function viewableOriginals() {
  const image = createCanvas(3, 2);
  const ctx = image.getContext("2d");
  ctx.fillStyle = "red";
  ctx.fillRect(0, 0, 3, 2);
  const jpg = image.toBuffer("image/jpeg");
  ctx.fillStyle = "blue";
  ctx.fillRect(0, 0, 3, 2);
  // Each MPEG-1 Layer III frame has empty side information and represents silence.
  const frame = Buffer.alloc(417);
  frame.set([0xff, 0xfb, 0x90, 0x00]);
  return {
    pdf: twoPagePdf(),
    png: image.toBuffer("image/png"),
    jpeg: image.toBuffer("image/jpeg"),
    jpg,
    webp: image.toBuffer("image/webp"),
    md: Buffer.from(
      "# 纪要\n<script>document.title='fixture-script-ran'</script>"
    ),
    txt: Buffer.from("\uFEFF历史文本\r\n第二行", "utf16le"),
    mp3: Buffer.concat(Array.from({ length: 80 }, () => frame)),
  };
}

function downloadOnlyOriginals() {
  return {
    doc: compound(["WordDocument"], false),
    ppt: compound(["PowerPoint Document"], false),
    xls: compound(["Workbook"], false),
    docx: compound(["[Content_Types].xml", "word/document.xml"], true),
    pptx: compound(["[Content_Types].xml", "ppt/presentation.xml"], true),
    xlsx: compound(["[Content_Types].xml", "xl/workbook.xml"], true),
    html: Buffer.from(
      "<!doctype html><html><script>document.title='fixture-script-ran'</script></html>"
    ),
    zip: compound(["ignored.txt"], true),
  };
}

async function createProject(page: Page, files: Record<string, Buffer>) {
  await loginProjectUser(page);
  const api = projectApi(page);
  const { id: projectId } = await api.project.create.mutate({
    name: "资料库预览验收",
    businessType: "project",
    customerGroupId: 1,
    ownerUserId: 2,
  });
  const version = async () =>
    (await api.project.get.query({ projectId })).project.version;
  await api.project.addMember.mutate({
    projectId,
    userId: 3,
    role: "developer",
    expectedProjectVersion: await version(),
  });
  for (const [extension, bytes] of Object.entries(files)) {
    const name = "preview-269." + extension;
    const response = await page.request.post("/api/project-files/upload", {
      multipart: {
        projectId: String(projectId),
        expectedProjectVersion: String(await version()),
        title: name,
        occurredAt: new Date().toISOString(),
        materialStage: "需求分析",
        operationId: randomUUID(),
        file: { name, mimeType: "application/octet-stream", buffer: bytes },
      },
    });
    expect(response.status(), name).toBe(201);
  }
  return { projectId, url: `/#/projects/${projectId}?tab=sources` };
}

async function openPreview(
  page: Page,
  extension: string,
  usePreviewAction: boolean
) {
  const name = "preview-269." + extension;
  const nameButton = page.getByRole("button", { name, exact: true });
  if (usePreviewAction) {
    await page
      .getByRole("article")
      .filter({ has: nameButton })
      .getByRole("button", { name: "预览", exact: true })
      .click();
  } else {
    await nameButton.click();
  }
  const dialog = page.getByRole("dialog", { name, exact: true });
  await expect(dialog).toBeVisible();
  return dialog;
}

async function closePreview(dialog: Locator) {
  await dialog
    .getByRole("button", { name: "关闭", exact: true })
    .last()
    .click();
  await expect(dialog).toBeHidden();
}

async function pageColor(dialog: Locator) {
  return dialog.locator("canvas").evaluate((canvas: HTMLCanvasElement) => {
    const ctx = canvas.getContext("2d");
    const rgba = ctx?.getImageData(
      Math.floor(canvas.width / 2),
      Math.floor(canvas.height / 2),
      1,
      1
    ).data;
    return rgba ? Array.from(rgba).slice(0, 3) : [];
  });
}

test("another member can read text, navigate PDF, view images and play server audio", async ({
  page,
  browser,
}) => {
  const files = viewableOriginals();
  const { url, projectId } = await createProject(page, files);
  const context = await browser.newContext({
    baseURL: new URL(page.url()).origin,
  });
  try {
    const member = await context.newPage();
    await loginProjectUser(member, "fixture-member");
    await member.goto(url);
    await member.reload();
    for (const ext of Object.keys(files)) {
      const dialog = await openPreview(member, ext, ext !== "md");
      await expect(dialog).toContainText("需求分析");
      if (ext === "md" || ext === "txt") {
        await expect(dialog.locator("pre")).toContainText(
          ext === "md" ? "<script>document.title" : "历史文本"
        );
        expect(await member.title()).not.toBe("fixture-script-ran");
      } else if (ext === "pdf") {
        await expect(dialog.locator("canvas")).toBeVisible();
        await expect.poll(() => pageColor(dialog)).toEqual([255, 0, 0]);
        await dialog.getByRole("button", { name: /下一页/ }).click();
        await expect.poll(() => pageColor(dialog)).toEqual([0, 0, 255]);
      } else if (ext === "mp3") {
        const audio = dialog.locator("audio[controls]");
        await expect(audio).toBeVisible();
        await audio.evaluate(async (element: HTMLAudioElement) => {
          element.muted = true;
          await element.play();
        });
        await expect
          .poll(() =>
            audio.evaluate((element: HTMLAudioElement) => element.currentTime)
          )
          .toBeGreaterThan(0);
        await audio.evaluate((element: HTMLAudioElement) => element.pause());
        await expect(audio).toHaveJSProperty("paused", true);
      } else {
        await expect(dialog.locator("img")).toHaveJSProperty("naturalWidth", 3);
      }
      await expect(
        dialog.getByRole("link", { name: "下载原文件", exact: true })
      ).toBeVisible();
      await closePreview(dialog);
    }
    const same = await openPreview(member, "md", true);
    await expect(same.locator("pre")).toContainText("<script>document.title");
    const href = await same
      .getByRole("link", { name: "下载原文件", exact: true })
      .getAttribute("href");
    expect(href).toBeTruthy();
    const owner = projectApi(page);
    const membership = await owner.project.get.query({ projectId });
    await owner.project.removeMember.mutate({
      projectId,
      memberId: membership.members.find(person => person.userId === 3)!.id,
      expectedProjectVersion: membership.project.version,
    });
    // A retained URL must reauthorize when requested after membership is removed.
    expect([403, 404]).toContain((await member.request.get(href!)).status());
    await closePreview(same);
    const denied = await openPreview(member, "md", false);
    await expect(denied).toContainText(/无权|资料信息|不可用|项目不存在/);
    await expect(
      denied.getByRole("link", { name: "下载原文件", exact: true })
    ).toHaveCount(0);
    await expect(denied).not.toContainText("<script>document.title");
  } finally {
    await context.close();
  }
});

test("a damaged PDF reports a preview error and keeps its original download available", async ({
  page,
}) => {
  const bytes = Buffer.from("%PDF-1.4\n% fixture without a catalog\n%%EOF");
  const { url } = await createProject(page, { pdf: bytes });
  await page.goto(url);
  const dialog = await openPreview(page, "pdf", false);
  await expect(dialog.getByRole("alert")).toContainText("无法显示");
  await expect(dialog.locator("canvas")).toHaveCount(0);
  const download = page.waitForEvent("download");
  await dialog.getByRole("link", { name: "下载原文件", exact: true }).click();
  expect(await readFile((await (await download).path())!)).toEqual(bytes);
});

test("mobile members see explicit download guidance and get original Office, HTML and ZIP bytes", async ({
  page,
}) => {
  await page.setViewportSize({ width: 390, height: 844 });
  const files = downloadOnlyOriginals();
  const { url } = await createProject(page, files);
  await page.goto(url);
  for (const [ext, bytes] of Object.entries(files)) {
    const dialog = await openPreview(page, ext, false);
    await expect(
      dialog.getByText(/下载原文件查看|暂不支持.*预览/).first()
    ).toBeVisible();
    await expect(dialog.locator("iframe,object,embed")).toHaveCount(0);
    const downloaded = page.waitForEvent("download");
    await dialog.getByRole("link", { name: "下载原文件", exact: true }).click();
    const file = await downloaded;
    expect(file.suggestedFilename()).toBe("preview-269." + ext);
    expect(await readFile((await file.path())!)).toEqual(bytes);
    expect(await page.title()).not.toBe("fixture-script-ran");
    await closePreview(dialog);
  }
});

"use strict";

const { createHash, randomUUID } = require("node:crypto");
const { readFile, writeFile } = require("node:fs/promises");
const { createRequire } = require("node:module");
const { chromium, expect } = createRequire("/dependencies/package.json")("@playwright/test");

const [phase, origin, receiptPath] = process.argv.slice(2);
const username = process.env.FDE_PROBE_USERNAME;
const initialPassword = process.env.FDE_PROBE_PASSWORD_INITIAL;
const password = process.env.FDE_PROBE_PASSWORD_NEW;
// Real binary file: text uploads use a different path and do not exercise the attachment disk.
const png = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAIAAACQd1PeAAAADElEQVR4nGP4z8AAAAMBAQDJ/pLvAAAAAElFTkSuQmCC",
  "base64",
);
const sha256 = bytes => createHash("sha256").update(bytes).digest("hex");
const positiveId = id => Number.isSafeInteger(id) && id > 0;
let step = "arguments";
const httpFailures = [];
const browserSignals = new Set();
let lastRoute = "before-navigation";

// Keep only known route shapes, resource categories and status codes (no URL query or form content).
function observe(page) {
  page.on("framenavigated", frame => {
    if (frame !== page.mainFrame()) return;
    const url = new URL(frame.url());
    const route = url.hash.split("?")[0];
    lastRoute = url.origin === origin && url.pathname === "/" && /^#\/(?:login|account|customers|projects(?:\/\d+)?)$/.test(route)
      ? "/" + route : url.origin === origin ? "other-local-route" : "before-or-outside-app";
  });
  page.on("pageerror", error => {
    const kind = ["ReferenceError", "TypeError", "SyntaxError", "RangeError"].includes(error.name) ? error.name : "Error";
    browserSignals.add("pageerror:" + kind);
  });
  page.on("requestfailed", request => {
    if (new URL(request.url()).origin === origin && browserSignals.size < 12)
      browserSignals.add("requestfailed:" + request.resourceType());
  });
}

class ProbeFailure extends Error {}
function check(value, message) {
  if (!value) throw new ProbeFailure(message);
}

async function login(page, secret, destination) {
  const flow = destination === "#/account" ? "initial login" : "login with changed password";
  step = flow + ": open login page";
  await page.goto("/#/login");
  step = flow + ": enter username";
  await page.locator("#auth-username").fill(username);
  step = flow + ": enter password";
  await page.locator("#auth-password").fill(secret);
  step = flow + ": submit form";
  await page.getByRole("button", { name: "进入系统", exact: true }).click();
  step = flow + ": wait for account route";
  await page.waitForURL(url => url.origin === origin && url.hash === destination);
}

// The application hands interactive project creation to its AI knowledge-pack flow.
// Exercise the authenticated creation APIs on the real server without enabling external AI.
async function createProject(page, name) {
  const mutate = async (procedure, input) => {
    const response = await page.request.post("/api/trpc/" + procedure, {
      data: { json: input }, timeout: 20_000,
    });
    check(response.ok(), procedure + " HTTP " + response.status());
    return (await response.json()).result?.data?.json;
  };
  const response = await page.request.get("/api/trpc/auth.me", { timeout: 20_000 });
  check(response.ok(), "auth.me HTTP " + response.status());
  const actor = (await response.json()).result?.data?.json?.user;
  check(actor?.username === username && positiveId(actor.id), "unexpected authenticated user");
  const group = await mutate("customerGroup.create", { name: "客户-" + name });
  check(positiveId(group?.id) && group.existed === false, "fresh customer creation failed");
  const project = await mutate("project.create", {
    name, customerGroupId: group.id, ownerUserId: actor.id, businessType: "project",
  });
  check(positiveId(project?.id), "project creation returned no ID");
  return project.id;
}

async function exerciseQuoteContract(page, receipt, create) {
  const call = async (procedure, input, mutation = false) => {
    const response = mutation
      ? await page.request.post("/api/trpc/" + procedure, { data: { json: input }, timeout: 20_000 })
      : await page.request.get("/api/trpc/" + procedure + "?input=" + encodeURIComponent(JSON.stringify({ json: input })), { timeout: 20_000 });
    check(response.ok(), procedure + " HTTP " + response.status());
    return (await response.json()).result?.data?.json;
  };
  if (create) {
    const quote = await call("quote.create", { title: "Synthetic packaged quote", customerName: "Synthetic packaged customer",
      requestId: "packaged-quote-" + randomUUID(), config: { mode: "project",
        phases: [{ key: "delivery", name: "Synthetic delivery", lines: [{ roleKey: "developer", days: 2 }] }],
        expenses: [], taxMode: "exclusive", manualDiscountPercent: 0 } }, true);
    check(positiveId(quote?.quote?.id), "quote creation returned no ID");
    receipt.quoteId = quote.quote.id;
    const result = await call("quoteContract.createFromQuote", { quoteId: receipt.quoteId }, true);
    check(positiveId(result?.contractId), "contract creation returned no ID");
    receipt.contractId = result.contractId;
    for (const status of ["finalized", "signed"]) {
      const doc = await call("quoteContract.get", { contractId: receipt.contractId });
      await call("quoteContract.changeStatus", { contractId: receipt.contractId, editToken: doc.editToken, status }, true);
    }
  }
  check(positiveId(receipt.quoteId) && positiveId(receipt.contractId), "missing packaged quote/contract receipt");
  const contract = await call("quoteContract.get", { contractId: receipt.contractId });
  check(contract.status === "signed" && contract.quoteId === receipt.quoteId, "signed contract readback differs");
  await call("quoteContract.reviewFeed", { contractId: receipt.contractId });
}

async function openLibrary(page, receipt) {
  await page.goto("/#/projects");
  const row = page.getByRole("row", { name: "查看项目 " + receipt.projectName, exact: true });
  await row.getByText(receipt.projectName, { exact: true }).click();
  await page.waitForURL(url => url.hash === "#/projects/" + receipt.projectId);
  await expect(page.getByRole("heading", { name: receipt.projectName, exact: true })).toBeVisible();
  await page.getByRole("tab", { name: "资料库", exact: true }).click();
}

async function uploadAttachment(page, receipt) {
  await page.locator(".fl-toolbar").getByRole("button", { name: "上传资料", exact: true }).click();
  const dialog = page.getByRole("dialog", { name: "上传项目资料", exact: true });
  await dialog.getByLabel("选择资料文件").setInputFiles({
    name: receipt.fileName, mimeType: "image/png", buffer: png,
  });
  const [response] = await Promise.all([
    page.waitForResponse(res => res.url() === origin + "/api/project-files/upload" && res.request().method() === "POST"),
    dialog.getByRole("button", { name: "保存到资料库", exact: true }).click(),
  ]);
  check(response.status() === 201, "attachment upload HTTP " + response.status());
  const { item, duplicate } = await response.json();
  check(duplicate === false && positiveId(item?.id) && item.projectId === receipt.projectId &&
    item.fileSha256 === receipt.sha256 && item.fileSize === png.length &&
    item.originalFileName === receipt.fileName, "unexpected persisted attachment metadata");
  await dialog.waitFor({ state: "hidden" });
  return item.id;
}

async function downloadAttachment(page, receipt) {
  const endpoint = origin + "/api/project-files/" + receipt.sourceId + "/download";
  const [response] = await Promise.all([
    page.waitForResponse(res => res.url() === endpoint && res.request().method() === "GET"),
    page.getByRole("button", { name: receipt.fileName, exact: true }).click(),
  ]);
  check(response.status() === 200, "attachment download HTTP " + response.status());
  const dialog = page.getByRole("dialog", { name: receipt.fileName, exact: true });
  const [download] = await Promise.all([
    page.waitForEvent("download"),
    dialog.getByRole("link", { name: "下载原文件", exact: true }).click(),
  ]);
  check(download.suggestedFilename() === receipt.fileName, "download filename changed");
  const bytes = await readFile(await download.path());
  check(bytes.equals(png) && sha256(bytes) === receipt.sha256, "downloaded attachment bytes changed");
}

async function run() {
  check((phase === "create" || phase === "restore") && origin === "http://127.0.0.1:18080" &&
    receiptPath && username && password && (phase === "restore" || initialPassword), "invalid CI probe arguments");
  step = "launch isolated Chromium";
  const browser = await chromium.launch({ headless: true });
  try {
    const context = await browser.newContext({
      baseURL: origin, viewport: { width: 1440, height: 1000 }, serviceWorkers: "block",
    });
    context.setDefaultTimeout(20_000);
    const page = await context.newPage();
    observe(page);
    page.on("response", res => {
      const url = new URL(res.url());
      if (url.origin === origin && res.status() >= 400 && httpFailures.length < 10)
        httpFailures.push(res.status() + " " + url.pathname.slice(0, 140));
    });
    if (phase === "create") {
      step = "initial login";
      await login(page, initialPassword, "#/account");
      step = "forced password change";
      await page.getByLabel("原密码", { exact: true }).fill(initialPassword);
      await page.getByLabel("新密码", { exact: true }).fill(password);
      await page.getByLabel("确认新密码", { exact: true }).fill(password);
      await page.getByRole("button", { name: "保存新密码", exact: true }).click();
      await page.waitForURL(url => url.hash === "#/login");
    }
    step = "login with changed password";
    await login(page, password, "#/customers");
    let receipt;
    if (phase === "create") {
      step = "create customer and project through authenticated HTTP";
      const unique = randomUUID();
      const projectName = "隔离验收-" + unique;
      const projectId = await createProject(page, projectName);
      receipt = { projectName, projectId, fileName: "synthetic-" + unique + ".png", sha256: sha256(png) };
    } else {
      step = "read original business receipt";
      receipt = JSON.parse(await readFile(receiptPath, "utf8"));
      check(positiveId(receipt.projectId) && positiveId(receipt.sourceId) && receipt.sha256 === sha256(png),
        "invalid business receipt");
    }
    step = "open matching project from catalog";
    await openLibrary(page, receipt);
    if (phase === "create") {
      step = "upload original binary through project library";
      receipt.sourceId = await uploadAttachment(page, receipt);
    }
    step = "quote and contract use before backup or after restore";
    await exerciseQuoteContract(page, receipt, phase === "create");
    step = "download original from project library and compare bytes";
    await downloadAttachment(page, receipt);
    if (phase === "create")
      await writeFile(receiptPath, JSON.stringify(receipt) + "\n", { flag: "wx", mode: 0o600 });
    console.log("FDE_BUSINESS_BROWSER " + JSON.stringify({ phase, projectId: receipt.projectId,
      sourceId: receipt.sourceId, sha256: receipt.sha256, downloadedBytes: png.length, status: "passed" }));
  } finally {
    await browser.close();
  }
}

// Playwright's call log can contain the value passed to fill(). Report only curated diagnostics.
run().catch(error => {
  console.error("FDE_BUSINESS_BROWSER_FAILED " + JSON.stringify({ phase, step, httpFailures,
    lastRoute, browserSignals: [...browserSignals],
    reason: error instanceof ProbeFailure ? error.message : error.name }));
  process.exitCode = 1;
});

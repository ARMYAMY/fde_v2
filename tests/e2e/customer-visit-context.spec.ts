import { randomUUID } from "node:crypto";
import { expect, test, type Page } from "@playwright/test";
import { loginProjectUser, projectApi } from "../support/projectBrowser";

function customerField(page: Page) {
  return page.getByRole("combobox", { name: /^客户名称/ });
}

function industryField(page: Page) {
  return page.getByRole("combobox", { name: /^客户行业/ });
}

async function openVisit(page: Page, groupId: number) {
  await page.goto(`/#/customers/profile?groupId=${groupId}`);
  await page.getByRole("link", { name: "记录拜访", exact: true }).click();
}

async function restoreCustomer(page: Page, name: string) {
  const toggle = page.getByRole("button", { name: "已归档草稿", exact: true });
  if (await toggle.getAttribute("aria-expanded") === "true") {
    await page.getByRole("button", { name: "重新加载归档", exact: true }).click();
  } else {
    await toggle.click();
  }
  await page.getByRole("article", { name, exact: true }).first().getByRole("button", { name: "恢复草稿", exact: true }).click();
  const dialog = page.getByRole("dialog", { name: "恢复拜访草稿？", exact: true });
  await dialog.getByRole("button", { name: "归档并恢复", exact: true }).click();
  await expect(dialog).toHaveCount(0);
  await expect(toggle).toBeEnabled();
}

async function originalStorage(page: Page) {
  return page.evaluate(async () => {
    const active = JSON.parse(localStorage.getItem("fde_generate_state:1") || "null");
    const snapshot = await new Promise<{ ids: string[]; embedded: boolean }>((resolve, reject) => {
      const open = indexedDB.open("fde-recording-drafts", 1);
      open.onerror = () => reject(open.error);
      open.onsuccess = () => {
        const database = open.result;
        const transaction = database.transaction(["drafts", "draftFiles"], "readonly");
        const files = transaction.objectStore("draftFiles").getAll();
        const drafts = transaction.objectStore("drafts").getAll();
        transaction.onabort = () => { database.close(); reject(transaction.error); };
        transaction.oncomplete = () => {
          database.close();
          resolve({ ids: files.result.filter(entry => entry.userId === 1).map(entry => entry.id).sort(),
            embedded: drafts.result.filter(entry => entry.userId === 1).some(entry => entry.state.file instanceof File
              || entry.state.textFiles.some((file: { originalFile?: File }) => file.originalFile instanceof File)),
          });
        };
      };
    });
    return { ...snapshot, audioId: active?.audioStorageId ?? null,
      textIds: (active?.textFiles ?? []).map((entry: { fileStorageId?: string }) => entry.fileStorageId),
    };
  });
}

async function configureAi(page: Page) {
  await page.route(/\/api\/trpc\/[^?]*aiSettings\.status/, async route => {
    const upstream = await route.fetch();
    const procedures = new URL(route.request().url()).pathname.split("/").at(-1)!.split(",");
    const body = await upstream.json();
    const configured = { result: { data: { json: { state: "configured", version: 1 } } } };
    if (Array.isArray(body)) body[procedures.indexOf("aiSettings.status")] = configured;
    else expect(procedures).toEqual(["aiSettings.status"]);
    await route.fulfill({ response: upstream, json: Array.isArray(body) ? body : configured });
  });
}

async function expectForbiddenSave(page: Page, procedure: "saveVisitMaterials" | "createFromPack", label: string) {
  const response = page.waitForResponse(reply => reply.url().includes(`/api/trpc/customer.${procedure}`)
    && reply.request().method() === "POST");
  await page.getByRole("button", { name: label, exact: true }).click();
  const denied = await response;
  expect(denied.status()).toBe(403);
  const body = await denied.json();
  expect(Array.isArray(body) ? body[0] : body).toMatchObject({ error: { json: { data: { code: "FORBIDDEN" } } } });
}

// Login, directory authorization, draft persistence and material registration use the real isolated application.
for (const { width, view } of [
  { width: 1440, view: "overview" },
  { width: 1024, view: "visits" },
  { width: 390, view: "projects" },
  { width: 375, view: "talktracks" },
]) {
  test(`a zero-visit customer supplies identity and preserves the ${view} return path at ${width}px`, async ({ page }, info) => {
    const errors: string[] = [];
    page.on("pageerror", error => errors.push(error.message));
    page.on("console", message => { if (message.type() === "error") errors.push(message.text()); });
    await page.setViewportSize({ width, height: width === 1440 ? 900 : 844 });
    await loginProjectUser(page, "fixture-admin");
    const api = projectApi(page);
    const name = `虚构入口-${width}-${randomUUID()}`;
    const master = await api.customerGroup.createMaster.mutate({ name, industry: "制造业" });
    const source = `/customers/profile?groupId=${master.id}&view=${view}&source=visit%2F${width}`;
    await page.goto(`/#${source}`);
    await expect(page.getByRole("heading", { name, exact: true })).toBeVisible();
    const record = page.getByRole("link", { name: "记录拜访", exact: true });
    const target = new URLSearchParams((await record.getAttribute("href"))!.split("?")[1]);
    expect(target.get("newVisitCustomerGroupId")).toBe(String(master.id));
    expect(target.get("returnTo")).toBe(source);
    await record.click();
    await expect(customerField(page)).toHaveValue(String(master.id));
    await expect(industryField(page)).toHaveValue("制造业");
    const purpose = page.getByPlaceholder("例如：技术交流、首次破冰、Demo演示...");
    const participants = page.getByPlaceholder("例如：客户CTO、我方FDE");
    const visitAt = page.locator('input[type="datetime-local"]');
    await expect(purpose).toHaveValue("");
    await expect(participants).toHaveValue("");
    await expect(visitAt).toHaveValue("");
    await industryField(page).selectOption("教育");
    await purpose.fill("本次实际拜访目的");
    await participants.fill("本次客户甲、FDE乙");
    await visitAt.fill("2026-12-01T10:20");
    await page.getByRole("button", { name: /上传转写文字/ }).click();
    const text = page.getByRole("textbox", { name: "拜访原文", exact: true });
    const original = `虚构${width}档新拜访正文，保存应关联同一主档。`;
    await text.fill(original);
    await page.reload();
    await expect(customerField(page)).toHaveValue(String(master.id));
    await expect(industryField(page)).toHaveValue("教育");
    await expect(purpose).toHaveValue("本次实际拜访目的");
    await expect(participants).toHaveValue("本次客户甲、FDE乙");
    await expect(visitAt).toHaveValue("2026-12-01T10:20");
    await expect(text).toHaveValue(original);
    await expect(page.getByRole("dialog", { name: "切换拜访草稿？" })).toHaveCount(0);
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(width);
    await info.attach(`customer-visit-context-${width}`, {
      body: await page.screenshot({ type: "jpeg", quality: 50 }), contentType: "image/jpeg",
    });
    await page.getByRole("button", { name: "先保存资料", exact: true }).click();
    await expect(page.getByRole("link", { name: "查看沟通记录", exact: true })).toBeVisible();
    const saved = await api.customerGroup.getMaster.query({ groupId: master.id });
    expect(saved).toMatchObject({ id: master.id, name, industry: "制造业", visits: [expect.objectContaining({
      customerGroupId: master.id, visitNumber: 1, visitPurpose: "本次实际拜访目的",
    })] });
    expect(await api.customer.getVisitMaterials.query({ visitId: saved!.visits[0].id }))
      .toMatchObject({ content: original, participants: "本次客户甲、FDE乙" });
    await page.getByRole("link", { name: "返回客户详情", exact: true }).click();
    await expect(page).toHaveURL(`/#${source}`);
    await expect(page.getByRole("heading", { name, exact: true })).toBeVisible();
    await page.reload();
    await expect(page.getByRole("heading", { name, exact: true })).toBeVisible();
    expect((await api.customerGroup.getMaster.query({ groupId: master.id }))!.visits).toHaveLength(1);
    expect(errors).toEqual([]);
  });
}

test("a zero-visit owner retains a denied registration draft before saving a generated pack", async ({ page }) => {
  await loginProjectUser(page);
  await configureAi(page);
  const api = projectApi(page);
  const master = await api.customerGroup.createMaster.mutate({ name: `虚构零拜访权限-${randomUUID()}`, industry: "制造业" });
  const original = "虚构零拜访负责人的原始材料，登记拒绝后仍应保留。";
  const reviewed = "虚构零拜访负责人核对后的摘要";
  await page.route("**/api/ai/chat", route => route.fulfill({
    status: 200, contentType: "application/json", body: JSON.stringify({
      choices: [{ message: { content: JSON.stringify({ customer_summary: "虚构零拜访生成摘要" }) } }],
    }),
  }));
  await openVisit(page, master.id);
  await expect(customerField(page)).toHaveValue(String(master.id));
  await page.getByRole("button", { name: /上传转写文字/ }).click();
  const text = page.getByRole("textbox", { name: "拜访原文", exact: true });
  await text.fill(original);
  expect((await api.customerGroup.getMaster.query({ groupId: master.id }))!.visits).toHaveLength(0);

  await expectForbiddenSave(page, "saveVisitMaterials", "先保存资料");
  await expect(page.getByRole("alert").filter({ hasText: "只能为自己负责的客户登记拜访资料" })).toBeVisible();
  await expect(text).toHaveValue(original);
  expect(await page.evaluate(() => JSON.parse(localStorage.getItem("fde_generate_state:2")!))).toMatchObject({
    customerGroupId: master.id, customerName: master.name, textInput: original, step: "upload",
  });
  await page.reload();
  await expect(customerField(page)).toHaveValue(String(master.id));
  await expect(text).toHaveValue(original);
  expect((await api.customerGroup.getMaster.query({ groupId: master.id }))!.visits).toHaveLength(0);

  await page.getByRole("button", { name: "使用 AI 生成客户知识包", exact: true }).click();
  await expect(page.getByRole("heading", { name: "核对本次知识包", exact: true })).toBeVisible();
  await page.getByRole("textbox", { name: "客户摘要", exact: true }).fill(reviewed);
  await page.getByRole("button", { name: "保存到客户知识库", exact: true }).click();
  await expect(page.getByRole("status").filter({ hasText: "客户知识包已保存" })).toBeVisible();
  const saved = await api.customerGroup.getMaster.query({ groupId: master.id });
  expect(saved).toMatchObject({ id: master.id, name: master.name, visits: [expect.objectContaining({
    customerGroupId: master.id, name: master.name, summary: reviewed, data: { customer_summary: reviewed },
  })] });
  expect(saved!.visits).toHaveLength(1);
  expect(await api.visitAnalysis.transcript.query({ customerId: saved!.visits[0].id }))
    .toMatchObject({ found: true, content: original });
});

test("switching and restoring archives preserves both customers' complete text materials", async ({ page }, info) => {
  await page.setViewportSize({ width: 375, height: 844 });
  await loginProjectUser(page, "fixture-admin");
  const api = projectApi(page);
  const suffix = randomUUID();
  const a = await api.customerGroup.createMaster.mutate({ name: `虚构甲-${suffix}`, industry: "制造业" });
  const b = await api.customerGroup.createMaster.mutate({ name: `虚构乙-${suffix}`, industry: "教育" });
  const historySlug = `archive-history-${suffix}`;
  await api.customer.createFromPack.mutate({ slug: historySlug, name: a.name, customerGroupId: a.id,
    industry: "制造业", summary: "归档来源的历史拜访", data: {}, visitNumber: 1 });
  const sourceA = `/customers/profile?groupId=${a.id}&view=visits&visit=${historySlug}&source=archive%2Freturn`;
  const sourceB = `/customers/profile?groupId=${b.id}`;
  await page.goto(`/#${sourceA}`);
  await page.getByRole("link", { name: "记录拜访", exact: true }).click();
  await page.getByRole("button", { name: /上传转写文字/ }).click();
  const first = "虚构甲第一份原文\n保留  双空格与𠮷字。";
  const second = "虚构甲第二份原文，保持选取顺序。";
  const file = (name: string, content: string) => ({ name, mimeType: "text/plain", buffer: Buffer.from(content) });
  await page.locator('input[type="file"]').setInputFiles([file("甲第一份.txt", first), file("甲第二份.md", second)]);
  const text = page.getByRole("textbox", { name: "拜访原文", exact: true });
  await expect(text).toHaveValue(`${first}\n\n${second}`);
  const originals = await originalStorage(page);
  expect(originals.ids).toHaveLength(2);
  expect(originals.textIds).toEqual(expect.arrayContaining(originals.ids));
  await industryField(page).selectOption("金融业");
  await page.getByPlaceholder("例如：技术交流、首次破冰、Demo演示...").fill("甲的目的");
  await page.getByPlaceholder("例如：客户CTO、我方FDE").fill("甲的参与人");
  await page.locator('input[type="datetime-local"]').fill("2026-12-01T09:00");
  await openVisit(page, b.id);
  const switchDialog = page.getByRole("dialog", { name: "切换拜访草稿？", exact: true });
  await expect(switchDialog.getByRole("button", { name: "继续原草稿", exact: true })).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(switchDialog).toHaveCount(0);
  await expect(customerField(page)).toHaveValue(String(a.id));
  await expect(text).toHaveValue(`${first}\n\n${second}`);
  await expect(customerField(page)).toBeEnabled();
  expect(await originalStorage(page)).toEqual(originals);
  await openVisit(page, b.id);
  await switchDialog.getByRole("button", { name: "归档并切换", exact: true }).click();
  await expect(customerField(page)).toHaveValue(String(b.id));
  const archivedFiles = await page.evaluate(async groupId => {
    type Saved = { state: { customerGroupId: number; textFiles: { name: string; fileStorageId: string; originalFile?: File }[] } };
    const saved = await new Promise<{ drafts: Saved[]; files: { id: string; file: File }[] }>((resolve, reject) => {
      const open = indexedDB.open("fde-recording-drafts", 1);
      open.onerror = () => reject(open.error);
      open.onsuccess = () => {
        const database = open.result;
        const transaction = database.transaction(["drafts", "draftFiles"], "readonly");
        const drafts = transaction.objectStore("drafts").getAll();
        const files = transaction.objectStore("draftFiles").getAll();
        transaction.onabort = () => { database.close(); reject(transaction.error); };
        transaction.oncomplete = () => { database.close(); resolve({ drafts: drafts.result, files: files.result }); };
      };
    });
    const archived = saved.drafts.find(draft => draft.state.customerGroupId === groupId)!;
    return Promise.all(archived.state.textFiles.map(async entry => ({
      name: entry.name, embedded: entry.originalFile instanceof File,
      bytes: Array.from(new Uint8Array(await saved.files.find(file => file.id === entry.fileStorageId)!.file.arrayBuffer())),
    })));
  }, a.id);
  expect(archivedFiles).toEqual([
    { name: "甲第一份.txt", embedded: false, bytes: Array.from(Buffer.from(first)) },
    { name: "甲第二份.md", embedded: false, bytes: Array.from(Buffer.from(second)) },
  ]);
  await expect(text).toHaveCount(0);
  await expect(page.getByPlaceholder("例如：技术交流、首次破冰、Demo演示...")).toHaveValue("");
  await page.getByRole("button", { name: /上传转写文字/ }).click();
  await text.fill("虚构乙独立正文");
  await page.getByPlaceholder("例如：技术交流、首次破冰、Demo演示...").fill("乙的目的");
  await restoreCustomer(page, a.name);
  await expect(customerField(page)).toHaveValue(String(a.id));
  await expect(industryField(page)).toHaveValue("金融业");
  await expect(text).toHaveValue(`${first}\n\n${second}`);
  await expect(page.getByPlaceholder("例如：技术交流、首次破冰、Demo演示...")).toHaveValue("甲的目的");
  await expect(page.getByPlaceholder("例如：客户CTO、我方FDE")).toHaveValue("甲的参与人");
  await expect(page.locator('input[type="datetime-local"]')).toHaveValue("2026-12-01T09:00");
  const list = page.getByRole("list", { name: "已选文字文件", exact: true });
  await expect(list.getByRole("listitem")).toHaveCount(2);
  expect(await originalStorage(page)).toEqual(originals);
  expect(await list.getByRole("button", { name: /^移除 / }).evaluateAll(buttons =>
    buttons.map(button => button.getAttribute("aria-label")))).toEqual(["移除 甲第一份.txt", "移除 甲第二份.md"]);
  await page.reload();
  await expect(text).toHaveValue(`${first}\n\n${second}`);
  await expect(list.getByRole("listitem")).toHaveCount(2);
  await page.getByRole("link", { name: "返回客户详情", exact: true }).click();
  await expect(page).toHaveURL(`/#${sourceA}`);
  await page.getByRole("link", { name: "记录拜访", exact: true }).click();
  await expect(text).toHaveValue(`${first}\n\n${second}`);
  expect(await originalStorage(page)).toEqual(originals);
  await restoreCustomer(page, a.name);
  await expect(text).toHaveValue(`${first}\n\n${second}`);
  expect(await originalStorage(page)).toEqual(originals);
  await restoreCustomer(page, b.name);
  await expect(customerField(page)).toHaveValue(String(b.id));
  await expect(text).toHaveValue("虚构乙独立正文");
  await expect(page.getByPlaceholder("例如：技术交流、首次破冰、Demo演示...")).toHaveValue("乙的目的");
  await expect(list.getByRole("listitem")).toHaveCount(0);
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(375);
  await info.attach("customer-draft-restored-375", {
    body: await page.screenshot({ type: "jpeg", quality: 50 }), contentType: "image/jpeg",
  });
  await page.getByRole("link", { name: "返回客户详情", exact: true }).click();
  await expect(page).toHaveURL(`/#${sourceB}`);
  expect((await api.customerGroup.getMaster.query({ groupId: a.id }))!.visits).toHaveLength(1);
  expect((await api.customerGroup.getMaster.query({ groupId: b.id }))!.visits).toHaveLength(0);
});

test("an archived audio file retains its real upload bytes after restoration and refresh", async ({ page }) => {
  await loginProjectUser(page, "fixture-admin");
  await configureAi(page);
  const api = projectApi(page);
  const a = await api.customerGroup.createMaster.mutate({ name: `虚构音频甲-${randomUUID()}` });
  const b = await api.customerGroup.createMaster.mutate({ name: `虚构音频乙-${randomUUID()}` });
  const bytes = Buffer.from("524946462c00000057415645666d74201000000001000100401f0000401f00000100080064617461080000000020406080a0c0ff", "hex");
  await openVisit(page, a.id);
  await expect(customerField(page)).toHaveValue(String(a.id));
  await expect(customerField(page)).toBeEnabled();
  await page.locator('input[type="file"]').setInputFiles({ name: "真实合成音频.wav", mimeType: "audio/wav", buffer: bytes });
  await expect(page.getByText("真实合成音频.wav", { exact: true })).toBeVisible();
  await expect.poll(async () => (await originalStorage(page)).ids.length).toBe(1);
  const originals = await originalStorage(page);
  expect(originals.ids).toEqual([originals.audioId]);
  await openVisit(page, a.id);
  await expect(customerField(page)).toBeEnabled();
  await expect(page.getByText("真实合成音频.wav", { exact: true })).toBeVisible();
  expect(await originalStorage(page)).toEqual(originals);
  await openVisit(page, b.id);
  await page.getByRole("dialog", { name: "切换拜访草稿？", exact: true })
    .getByRole("button", { name: "继续原草稿", exact: true }).click();
  await expect(page.getByText("真实合成音频.wav", { exact: true })).toBeVisible();
  await expect(customerField(page)).toBeEnabled();
  expect(await originalStorage(page)).toEqual(originals);
  await openVisit(page, b.id);
  await page.getByRole("dialog", { name: "切换拜访草稿？", exact: true })
    .getByRole("button", { name: "归档并切换", exact: true }).click();
  await expect(customerField(page)).toHaveValue(String(b.id));
  await page.reload();
  await restoreCustomer(page, a.name);
  await expect(page.getByText("真实合成音频.wav", { exact: true })).toBeVisible();
  await page.reload();
  await expect(page.getByText("真实合成音频.wav", { exact: true })).toBeVisible();
  expect(await originalStorage(page)).toEqual(originals);
  await restoreCustomer(page, a.name);
  await expect(page.getByText("真实合成音频.wav", { exact: true })).toBeVisible();
  expect(await originalStorage(page)).toEqual(originals);
  let transcriptions = 0;
  await page.route("**/api/ai/transcribe", async route => {
    expect(route.request().postDataBuffer()!.includes(bytes)).toBe(true);
    transcriptions++;
    await route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify({ text: "虚构音频恢复后的转写", duration: 1 }) });
  });
  // 在原件已恢复的真实页面延迟下一次归档读取，核对整个主表单已先被锁住。
  const toggle = page.getByRole("button", { name: "已归档草稿", exact: true });
  if (await toggle.getAttribute("aria-expanded") === "true") {
    await page.getByRole("button", { name: "重新加载归档", exact: true }).click();
  } else await toggle.click();
  await expect(page.getByRole("button", { name: "重新加载归档", exact: true })).toBeEnabled();
  await page.evaluate(() => {
    const open = indexedDB.open.bind(indexedDB);
    const success = Object.getOwnPropertyDescriptor(IDBRequest.prototype, "onsuccess")?.set;
    if (!success) throw Error("The browser does not expose IndexedDB success events");
    const control = window as Window & { resumeArchiveRead?: () => void };
    indexedDB.open = (...args: Parameters<IDBFactory["open"]>) => {
      const request = open(...args);
      if (args[0] === "fde-recording-drafts" && sessionStorage.getItem("pauseArchiveRead") === "1") {
        sessionStorage.removeItem("pauseArchiveRead");
        Object.defineProperty(request, "onsuccess", { configurable: true,
          set(handler: IDBRequest["onsuccess"]) {
            success.call(request, (event: Event) => {
              control.resumeArchiveRead = () => { handler?.call(request, event); };
              sessionStorage.setItem("archiveReadPaused", "1");
            });
          },
        });
      }
      return request;
    };
    sessionStorage.setItem("pauseArchiveRead", "1");
  });
  await page.getByRole("article", { name: b.name, exact: true }).first().getByRole("button", { name: "恢复草稿", exact: true }).click();
  await expect.poll(() => page.evaluate(() => sessionStorage.getItem("archiveReadPaused"))).toBe("1");
  const transcribe = page.getByRole("button", { name: "开始语音转写", exact: true });
  await expect(transcribe).toBeDisabled();
  await transcribe.evaluate(button => button.dispatchEvent(new MouseEvent("click", { bubbles: true })));
  expect(transcriptions).toBe(0);
  await page.evaluate(() => {
    const control = window as Window & { resumeArchiveRead?: () => void };
    const resume = control.resumeArchiveRead!;
    delete control.resumeArchiveRead;
    resume();
  });
  await page.getByRole("dialog", { name: "恢复拜访草稿？", exact: true })
    .getByRole("button", { name: "归档并恢复", exact: true }).click();
  await expect(customerField(page)).toHaveValue(String(b.id));
  await expect(page.getByText("真实合成音频.wav", { exact: true })).toHaveCount(0);
  expect(transcriptions).toBe(0);
  await restoreCustomer(page, a.name);
  await expect(page.getByText("真实合成音频.wav", { exact: true })).toBeVisible();
  expect(await originalStorage(page)).toEqual(originals);
  await page.getByRole("button", { name: "开始语音转写", exact: true }).click();
  await expect(page.getByText("虚构音频恢复后的转写", { exact: true })).toBeVisible();
  expect(transcriptions).toBe(1);
});

test("archive rollback and a later local-state failure retain one recoverable audio original", async ({ page }) => {
  await loginProjectUser(page, "fixture-admin");
  await configureAi(page);
  const api = projectApi(page);
  const a = await api.customerGroup.createMaster.mutate({ name: `虚构原件保护甲-${randomUUID()}` });
  const b = await api.customerGroup.createMaster.mutate({ name: `虚构原件保护乙-${randomUUID()}` });
  await openVisit(page, a.id);
  await expect(customerField(page)).toHaveValue(String(a.id));
  await expect(customerField(page)).toBeEnabled();
  await openVisit(page, b.id);
  await page.getByRole("dialog", { name: "切换拜访草稿？", exact: true })
    .getByRole("button", { name: "归档并切换", exact: true }).click();
  await expect(customerField(page)).toHaveValue(String(b.id));
  await restoreCustomer(page, a.name);
  await expect(customerField(page)).toHaveValue(String(a.id));
  await page.evaluate(targetId => {
    const open = indexedDB.open.bind(indexedDB);
    indexedDB.open = (...args: Parameters<IDBFactory["open"]>) => {
      if (sessionStorage.getItem("failOriginalSelection") === "1") throw new DOMException("Synthetic original quota", "QuotaExceededError");
      return open(...args);
    };
    const add = IDBObjectStore.prototype.add;
    IDBObjectStore.prototype.add = function (...args: Parameters<IDBObjectStore["add"]>) {
      if (this.name === "drafts" && sessionStorage.getItem("failArchiveWrite") === "1") throw new DOMException("Synthetic archive quota", "QuotaExceededError");
      return add.apply(this, args);
    };
    const setItem = Storage.prototype.setItem;
    Storage.prototype.setItem = function (key: string, value: string) {
      if (key === "fde_generate_state:1" && sessionStorage.getItem("failTargetState") === "1"
        && JSON.parse(value).customerGroupId === targetId) throw new DOMException("Synthetic active quota", "QuotaExceededError");
      return setItem.call(this, key, value);
    };
    sessionStorage.setItem("failOriginalSelection", "1");
  }, b.id);
  const bytes = Buffer.from("524946462c00000057415645666d74201000000001000100401f0000401f00000100080064617461080000000020406080a0c0ff", "hex");
  await page.locator('input[type="file"]').setInputFiles({ name: "配额失败后保留.wav", mimeType: "audio/wav", buffer: bytes });
  await expect(page.getByText(/未能持久保存音频/)).toBeVisible();
  await page.evaluate(() => {
    sessionStorage.removeItem("failOriginalSelection");
    sessionStorage.setItem("failArchiveWrite", "1");
  });
  await restoreCustomer(page, b.name);
  await expect(page.getByRole("alert").filter({ hasText: "Synthetic archive quota" })).toBeVisible();
  await expect(customerField(page)).toHaveValue(String(a.id));
  await expect(page.getByText("配额失败后保留.wav", { exact: true })).toBeVisible();
  expect((await originalStorage(page)).ids).toHaveLength(0);
  await page.evaluate(() => {
    sessionStorage.removeItem("failArchiveWrite");
    sessionStorage.setItem("failTargetState", "1");
  });
  await restoreCustomer(page, b.name);
  await expect(page.getByRole("alert").filter({ hasText: "浏览器无法保存切换后的草稿" })).toBeVisible();
  await expect(customerField(page)).toHaveValue(String(a.id));
  const protectedOriginals = await originalStorage(page);
  expect(protectedOriginals.ids).toHaveLength(1);
  expect(protectedOriginals.embedded).toBe(false);
  await page.evaluate(() => sessionStorage.removeItem("failTargetState"));
  await restoreCustomer(page, b.name);
  await expect(customerField(page)).toHaveValue(String(b.id));
  expect((await originalStorage(page)).ids).toEqual(protectedOriginals.ids);
  await restoreCustomer(page, a.name);
  await expect(page.getByText("配额失败后保留.wav", { exact: true })).toBeVisible();
  const recovered = await originalStorage(page);
  expect(recovered.ids).toEqual(protectedOriginals.ids);
  expect(recovered.audioId).toBe(protectedOriginals.ids[0]);
  await page.route("**/api/ai/transcribe", async route => {
    expect(route.request().postDataBuffer()!.includes(bytes)).toBe(true);
    await route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify({ text: "虚构配额恢复转写", duration: 1 }) });
  });
  await page.getByRole("button", { name: "开始语音转写", exact: true }).click();
  await expect(page.getByText("虚构配额恢复转写", { exact: true })).toBeVisible();
});

test("an embedded-file archive survives interrupted migration and then reuses its original reference", async ({ page }) => {
  await loginProjectUser(page, "fixture-admin");
  const api = projectApi(page);
  const a = await api.customerGroup.createMaster.mutate({ name: `虚构旧归档甲-${randomUUID()}` });
  const b = await api.customerGroup.createMaster.mutate({ name: `虚构旧归档乙-${randomUUID()}` });
  await openVisit(page, a.id);
  await expect(customerField(page)).toHaveValue(String(a.id));
  await expect(customerField(page)).toBeEnabled();
  await openVisit(page, b.id);
  await page.getByRole("dialog", { name: "切换拜访草稿？", exact: true })
    .getByRole("button", { name: "归档并切换", exact: true }).click();
  await expect(customerField(page)).toHaveValue(String(b.id));
  const archiveId = `fixture-embedded-archive-${randomUUID()}`;
  const original = "虚构旧归档原字节，保留  双空格与𠮷字。";
  await page.evaluate(async ({ archiveId, group, original }) => {
    const state = JSON.parse(localStorage.getItem("fde_generate_state:1")!);
    const file = new File([original], "旧内嵌原件.txt", { type: "text/plain", lastModified: 100 });
    await new Promise<void>((resolve, reject) => {
      const open = indexedDB.open("fde-recording-drafts", 1);
      open.onerror = () => reject(open.error);
      open.onsuccess = () => {
        const database = open.result;
        const transaction = database.transaction("drafts", "readwrite");
        transaction.objectStore("drafts").add({ id: archiveId, userId: 1, savedAt: Date.now() + 1000,
          state: { ...state, customerGroupId: group.id, customerName: group.name, mode: "text", textInput: original,
            textFiles: [{ id: "legacy-original", name: file.name, size: file.size, status: "ready", text: original, originalFile: file }],
          },
        });
        transaction.onabort = () => { database.close(); reject(transaction.error); };
        transaction.oncomplete = () => { database.close(); resolve(); };
      };
    });
    const put = IDBObjectStore.prototype.put;
    IDBObjectStore.prototype.put = function (...args: Parameters<IDBObjectStore["put"]>) {
      if (this.name === "drafts" && sessionStorage.getItem("interruptLegacyMigration") === "1") {
        throw new DOMException("Synthetic legacy migration abort", "QuotaExceededError");
      }
      return put.apply(this, args);
    };
    sessionStorage.setItem("interruptLegacyMigration", "1");
  }, { archiveId, group: a, original });
  await page.getByRole("button", { name: "已归档草稿", exact: true }).click();
  await page.getByRole("article", { name: a.name, exact: true }).first().getByRole("button", { name: "恢复草稿", exact: true }).click();
  await expect(page.getByRole("alert").filter({ hasText: "Synthetic legacy migration abort" })).toBeVisible();
  await expect(customerField(page)).toHaveValue(String(b.id));
  const interrupted = await page.evaluate(async archiveId => {
    return new Promise<{ embedded: boolean; files: number }>((resolve, reject) => {
      const open = indexedDB.open("fde-recording-drafts", 1);
      open.onerror = () => reject(open.error);
      open.onsuccess = () => {
        const database = open.result;
        const transaction = database.transaction(["drafts", "draftFiles"], "readonly");
        const archive = transaction.objectStore("drafts").get(archiveId);
        const files = transaction.objectStore("draftFiles").count();
        transaction.onabort = () => { database.close(); reject(transaction.error); };
        transaction.oncomplete = () => {
          database.close(); resolve({ embedded: archive.result.state.textFiles[0].originalFile instanceof File, files: files.result });
        };
      };
    });
  }, archiveId);
  expect(interrupted).toEqual({ embedded: true, files: 0 });
  await page.evaluate(() => sessionStorage.removeItem("interruptLegacyMigration"));
  await restoreCustomer(page, a.name);
  await expect(customerField(page)).toHaveValue(String(a.id));
  const text = page.getByRole("textbox", { name: "拜访原文", exact: true });
  await expect(text).toHaveValue(original);
  const migrated = await originalStorage(page);
  expect(migrated.ids).toHaveLength(1);
  expect(migrated.textIds).toEqual(migrated.ids);
  expect(migrated.embedded).toBe(false);
  const storedBytes = await page.evaluate(async ({ archiveId, fileId }) => {
    const saved = await new Promise<{ id: string; state: { textFiles: { fileStorageId: string }[] }; file: File }>((resolve, reject) => {
      const open = indexedDB.open("fde-recording-drafts", 1);
      open.onerror = () => reject(open.error);
      open.onsuccess = () => {
        const database = open.result;
        const transaction = database.transaction(["drafts", "draftFiles"], "readonly");
        const archive = transaction.objectStore("drafts").get(archiveId);
        const file = transaction.objectStore("draftFiles").get(fileId);
        transaction.onabort = () => { database.close(); reject(transaction.error); };
        transaction.oncomplete = () => { database.close(); resolve({ ...archive.result, file: file.result.file }); };
      };
    });
    return { id: saved.id, fileId: saved.state.textFiles[0].fileStorageId,
      bytes: Array.from(new Uint8Array(await saved.file.arrayBuffer())) };
  }, { archiveId, fileId: migrated.ids[0] });
  expect(storedBytes).toEqual({ id: archiveId, fileId: migrated.ids[0], bytes: Array.from(Buffer.from(original)) });
  await restoreCustomer(page, a.name);
  await expect(text).toHaveValue(original);
  expect(await originalStorage(page)).toEqual(migrated);
  await page.reload();
  await expect(text).toHaveValue(original);
  expect(await originalStorage(page)).toEqual(migrated);
});

test("renamed customers with history start a fresh visit from their current master identity", async ({ page }) => {
  await loginProjectUser(page, "fixture-admin");
  await configureAi(page);
  const api = projectApi(page);
  const originalName = `虚构改名前-${randomUUID()}`;
  const master = await api.customerGroup.createMaster.mutate({ name: originalName, industry: "制造业" });
  const old = await api.customer.createFromPack.mutate({
    name: originalName, customerGroupId: master.id, slug: `fixture-context-history-${master.id}`,
    industry: "金融业", visitNumber: 7, visitPurpose: "历史目的不能带入", data: { participants: ["历史参与人"] },
  });
  await page.goto(`/#/customers/${old.slug}?view=visits&visit=${old.slug}`);
  await page.getByRole("button", { name: "编辑客户资料", exact: true }).click();
  const dialog = page.getByRole("dialog", { name: "编辑客户资料", exact: true });
  const renamed = `虚构改名后-${master.id}`;
  await page.route("**/api/ai/chat", async route => {
    const request = route.request().postDataJSON();
    const messages = JSON.stringify(request.messages);
    expect(messages).toContain(renamed);
    expect(messages).toContain("教育");
    expect(messages).not.toContain("历史目的不能带入");
    expect(messages).not.toContain("历史参与人");
    await route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify({
      choices: [{ message: { content: JSON.stringify({ customer_summary: "虚构改名后本次摘要" }) } }],
    }) });
  });
  await dialog.getByLabel("客户名称").fill(renamed);
  await dialog.getByLabel("所属行业").fill("教育");
  await dialog.getByRole("button", { name: "保存客户", exact: true }).click();
  await page.getByRole("link", { name: "记录拜访", exact: true }).click();
  await expect(customerField(page)).toHaveValue(String(master.id));
  await expect(customerField(page).locator("option:checked")).toContainText(renamed);
  await expect(customerField(page).locator("option:checked")).not.toContainText(originalName);
  await expect(industryField(page)).toHaveValue("教育");
  await expect(page.getByPlaceholder("例如：技术交流、首次破冰、Demo演示...")).toHaveValue("");
  await expect(page.getByPlaceholder("例如：客户CTO、我方FDE")).toHaveValue("");
  await expect(page.locator('input[type="datetime-local"]')).toHaveValue("");
  await page.getByRole("button", { name: /上传转写文字/ }).click();
  await page.getByRole("textbox", { name: "拜访原文", exact: true }).fill("虚构改名后本次原文");
  await page.getByRole("button", { name: "使用 AI 生成客户知识包", exact: true }).click();
  await expect(page.getByRole("heading", { name: "核对本次知识包", exact: true })).toBeVisible();
  await page.getByRole("button", { name: "保存到客户知识库", exact: true }).click();
  await expect(page.getByRole("status").filter({ hasText: "客户知识包已保存" })).toBeVisible();
  const current = await api.customerGroup.getMaster.query({ groupId: master.id });
  expect(current).toMatchObject({ id: master.id, name: renamed, industry: "教育" });
  expect(current!.visits).toHaveLength(2);
  expect(current!.visits.every(visit => visit.customerGroupId === master.id)).toBe(true);
  expect(await api.customer.getBySlug.query({ slug: old.slug })).toMatchObject({ visitNumber: 7, visitPurpose: "历史目的不能带入", industry: "金融业" });
});

test("failed archive storage keeps the active customer and materials available for retry", async ({ page }) => {
  await loginProjectUser(page, "fixture-admin");
  const api = projectApi(page);
  const a = await api.customerGroup.createMaster.mutate({ name: `虚构存储甲-${randomUUID()}` });
  const b = await api.customerGroup.createMaster.mutate({ name: `虚构存储乙-${randomUUID()}` });
  await openVisit(page, a.id);
  await page.getByRole("button", { name: /上传转写文字/ }).click();
  const text = page.getByRole("textbox", { name: "拜访原文", exact: true });
  await text.fill("虚构存储失败仍需保留的正文");
  const installStorageFailure = () => {
    const open = indexedDB.open.bind(indexedDB);
    indexedDB.open = (...args: Parameters<IDBFactory["open"]>) => {
      if (args[0] === "fde-recording-drafts" && sessionStorage.getItem("allowDraftStorage") !== "1") {
        throw new DOMException("Synthetic draft storage failure", "QuotaExceededError");
      }
      return open(...args);
    };
  };
  await page.addInitScript(installStorageFailure);
  await page.evaluate(installStorageFailure);
  await openVisit(page, b.id);
  await page.getByRole("dialog", { name: "切换拜访草稿？", exact: true })
    .getByRole("button", { name: "归档并切换", exact: true }).click();
  await expect(page.getByRole("alert").filter({ hasText: "Synthetic draft storage failure" })).toBeVisible();
  await expect(customerField(page)).toHaveValue(String(a.id));
  await expect(text).toHaveValue("虚构存储失败仍需保留的正文");
  expect(await page.evaluate(() => JSON.parse(localStorage.getItem("fde_generate_state:1")!).textInput))
    .toBe("虚构存储失败仍需保留的正文");
  expect((await api.customerGroup.getMaster.query({ groupId: b.id }))!.visits).toHaveLength(0);

  await page.evaluate(() => sessionStorage.setItem("allowDraftStorage", "1"));
  await page.getByRole("button", { name: "继续当前草稿", exact: true }).click();
  await page.getByRole("button", { name: /上传录音文件/ }).click();
  const audioA = Buffer.from("524946462c00000057415645666d74201000000001000100401f0000401f00000100080064617461080000000020406080a0c0ff", "hex");
  const audioB = Buffer.from(audioA);
  audioB[audioB.length - 1] = 0x7f;
  const input = page.locator('input[type="file"]');
  await input.setInputFiles({ name: "已持久保存音频A.wav", mimeType: "audio/wav", buffer: audioA });
  await expect.poll(() => page.evaluate(() => JSON.parse(localStorage.getItem("fde_generate_state:1")!).audioStorageId))
    .toEqual(expect.any(String));
  await page.evaluate(() => sessionStorage.setItem("allowDraftStorage", "0"));
  await input.setInputFiles({ name: "存储失败音频B.wav", mimeType: "audio/wav", buffer: audioB });
  await expect(page.getByText(/未能持久保存.*音频/)).toBeVisible();
  await page.evaluate(() => sessionStorage.setItem("allowDraftStorage", "1"));
  await page.reload();
  await expect(customerField(page)).toBeEnabled();
  await expect(page.getByText("已持久保存音频A.wav", { exact: true })).toHaveCount(0);
  expect(await page.evaluate(() => JSON.parse(localStorage.getItem("fde_generate_state:1")!)))
    .toMatchObject({ audioStorageId: null, audioFileInfo: { name: "存储失败音频B.wav" } });
  await expect(page.getByText(/存储失败音频B\.wav.*重新选择|重新选择.*存储失败音频B\.wav/)).toBeVisible();

  await input.setInputFiles({ name: "已持久保存音频A.wav", mimeType: "audio/wav", buffer: audioA });
  await expect.poll(() => page.evaluate(() => JSON.parse(localStorage.getItem("fde_generate_state:1")!).audioStorageId))
    .toEqual(expect.any(String));
  await page.getByRole("button", { name: "移除音频", exact: true }).click();
  await page.reload();
  await expect(customerField(page)).toBeEnabled();
  await expect(page.getByText("已持久保存音频A.wav", { exact: true })).toHaveCount(0);
  await expect(page.getByRole("button", { name: "移除音频", exact: true })).toHaveCount(0);
  expect(await page.evaluate(() => JSON.parse(localStorage.getItem("fde_generate_state:1")!)))
    .toMatchObject({ audioStorageId: null, audioFileInfo: null });
});

test("another account on the same browser cannot load or restore the previous account's drafts", async ({ page }) => {
  await loginProjectUser(page);
  const api = projectApi(page);
  const a = await api.customerGroup.createMaster.mutate({ name: `虚构账号甲-${randomUUID()}` });
  const b = await api.customerGroup.createMaster.mutate({ name: `虚构账号乙-${randomUUID()}` });
  await openVisit(page, a.id);
  await page.getByRole("button", { name: /上传转写文字/ }).click();
  await page.getByRole("textbox", { name: "拜访原文", exact: true }).fill("上一个账号的归档正文");
  await openVisit(page, b.id);
  await page.getByRole("dialog", { name: "切换拜访草稿？", exact: true })
    .getByRole("button", { name: "归档并切换", exact: true }).click();
  await page.getByRole("button", { name: /上传转写文字/ }).click();
  await page.getByRole("textbox", { name: "拜访原文", exact: true }).fill("上一个账号的活动正文");
  await page.getByRole("button", { name: "退出登录", exact: true }).click();
  await loginProjectUser(page, "fixture-viewer");
  await page.goto("/#/process-recording");
  await expect(customerField(page)).toHaveValue("__new__");
  await page.getByRole("button", { name: /上传转写文字/ }).click();
  await expect(page.getByRole("textbox", { name: "拜访原文", exact: true })).toHaveValue("");
  await page.getByRole("button", { name: "已归档草稿", exact: true }).click();
  await expect(page.getByRole("article", { name: a.name, exact: true })).toHaveCount(0);
  await expect(page.getByRole("button", { name: "恢复草稿", exact: true })).toHaveCount(0);
  await page.getByRole("button", { name: "已归档草稿", exact: true }).click();
  await page.getByRole("button", { name: "退出登录", exact: true }).click();
  await loginProjectUser(page);
  await page.goto("/#/process-recording");
  await expect(customerField(page)).toHaveValue(String(b.id));
  await expect(page.getByRole("textbox", { name: "拜访原文", exact: true })).toHaveValue("上一个账号的活动正文");
  await restoreCustomer(page, a.name);
  await expect(page.getByRole("textbox", { name: "拜访原文", exact: true })).toHaveValue("上一个账号的归档正文");
});

test("revoked access and forged context identifiers preserve the original draft without creating visits", async ({ page, browser }) => {
  await loginProjectUser(page);
  await configureAi(page);
  const api = projectApi(page);
  const master = await api.customerGroup.createMaster.mutate({ name: `虚构撤权-${randomUUID()}`, industry: "制造业" });
  const reviewed = "虚构撤权后仍需保留的人工核对摘要";
  await page.route("**/api/ai/chat", route => route.fulfill({
    status: 200, contentType: "application/json", body: JSON.stringify({
      choices: [{ message: { content: JSON.stringify({ customer_summary: "虚构撤权保存前生成摘要" }) } }],
    }),
  }));
  await openVisit(page, master.id);
  await page.getByRole("button", { name: /上传转写文字/ }).click();
  const original = "虚构撤权前已填材料不能丢失";
  await page.getByRole("textbox", { name: "拜访原文", exact: true }).fill(original);
  const context = await browser.newContext();
  try {
    const adminPage = await context.newPage();
    await loginProjectUser(adminPage, "fixture-admin");
    const admin = projectApi(adminPage);
    await admin.customerGroup.transferOwner.mutate({ groupId: master.id, expectedOwnerUserId: 2, ownerUserId: 4 });
    await page.reload();
    await expect(page.getByRole("alert").filter({ hasText: /权限|无权|不可用/ })).toBeVisible();
    expect(await page.evaluate(() => JSON.parse(localStorage.getItem("fde_generate_state:2")!).textInput)).toBe(original);
    await expectForbiddenSave(page, "saveVisitMaterials", "先保存资料");
    await expect(page.getByRole("alert").filter({ hasText: "只能为自己负责的客户登记拜访资料" })).toBeVisible();
    await expect(page.getByRole("textbox", { name: "拜访原文", exact: true })).toHaveValue(original);
    expect(await page.evaluate(() => JSON.parse(localStorage.getItem("fde_generate_state:2")!))).toMatchObject({
      customerGroupId: master.id, textInput: original, step: "upload",
    });
    await page.reload();
    await expect(page.getByRole("textbox", { name: "拜访原文", exact: true })).toHaveValue(original);
    expect((await admin.customerGroup.getMaster.query({ groupId: master.id }))!.visits).toHaveLength(0);

    await page.getByRole("button", { name: "使用 AI 生成客户知识包", exact: true }).click();
    await expect(page.getByRole("heading", { name: "核对本次知识包", exact: true })).toBeVisible();
    const summary = page.getByRole("textbox", { name: "客户摘要", exact: true });
    await summary.fill(reviewed);
    await expectForbiddenSave(page, "createFromPack", "保存到客户知识库");
    await expect(page.getByRole("alert").filter({ hasText: "保存到数据库失败" })).toBeVisible();
    await expect(summary).toHaveValue(reviewed);
    expect(await page.evaluate(() => JSON.parse(localStorage.getItem("fde_generate_state:2")!))).toMatchObject({
      customerGroupId: master.id, textInput: original, step: "review", parsedJson: { customer_summary: reviewed },
    });
    await page.reload();
    await expect(summary).toHaveValue(reviewed);
    expect(await page.evaluate(() => JSON.parse(localStorage.getItem("fde_generate_state:2")!))).toMatchObject({
      customerGroupId: master.id, textInput: original, step: "review", parsedJson: { customer_summary: reviewed },
    });
    expect((await admin.customerGroup.getMaster.query({ groupId: master.id }))!.visits).toHaveLength(0);
    for (const id of ["-1", "1.5", "9007199254740992", "999999999"]) {
      await page.goto(`/#/process-recording?newVisitCustomerGroupId=${id}&returnTo=%2Fcustomers`);
      await expect(page.getByRole("alert").filter({ hasText: /新拜访客户引用无效|客户不存在/ })).toBeVisible();
      expect(await page.evaluate(() => JSON.parse(localStorage.getItem("fde_generate_state:2")!))).toMatchObject({
        customerGroupId: master.id, textInput: original, parsedJson: { customer_summary: reviewed },
      });
    }
    expect((await admin.customerGroup.getMaster.query({ groupId: master.id }))!.visits).toHaveLength(0);
  } finally {
    await context.close();
  }
});

test("a legacy browser draft requires explicit import and customer authorization", async ({ page }) => {
  await loginProjectUser(page);
  const api = projectApi(page);
  const master = await api.customerGroup.createMaster.mutate({ name: `虚构旧稿-${randomUUID()}`, industry: "制造业" });
  await page.evaluate(({ id, name }) => localStorage.setItem("fde_generate_state", JSON.stringify({
    step: "upload", mode: "text", customerGroupId: id, customerName: name,
    customerIndustry: "教育", textInput: "虚构归属未知旧正文", visitPurpose: "旧稿目的",
  })), master);
  await page.goto("/#/process-recording");
  await expect(customerField(page)).toHaveValue("__new__");
  await expect(page.getByText(/归属.*未知|无法确认.*归属/)).toBeVisible();
  await page.getByRole("button", { name: "导入此浏览器旧草稿", exact: true }).click();
  const dialog = page.getByRole("dialog", { name: "恢复拜访草稿？", exact: true });
  await dialog.getByRole("button", { name: "继续当前草稿", exact: true }).click();
  await expect(customerField(page)).toHaveValue("__new__");
  expect(await page.evaluate(() => localStorage.getItem("fde_generate_state"))).not.toBeNull();
  await page.getByRole("button", { name: "导入此浏览器旧草稿", exact: true }).click();
  await dialog.getByRole("button", { name: "归档并恢复", exact: true }).click();
  await expect(customerField(page)).toHaveValue(String(master.id));
  await expect(page.getByRole("textbox", { name: "拜访原文", exact: true })).toHaveValue("虚构归属未知旧正文");
  await page.reload();
  await expect(page.getByRole("textbox", { name: "拜访原文", exact: true })).toHaveValue("虚构归属未知旧正文");
  const restricted = await api.customerGroup.createMaster.mutate({ name: `虚构旧稿受限-${randomUUID()}` });
  await api.customerGroup.transferOwner.mutate({ groupId: restricted.id, expectedOwnerUserId: 2, ownerUserId: 4 });
  await page.evaluate(({ id, name }) => localStorage.setItem("fde_generate_state", JSON.stringify({
    step: "upload", mode: "text", customerGroupId: id, customerName: name, textInput: "无权旧正文",
  })), restricted);
  await page.reload();
  await page.getByRole("button", { name: "导入此浏览器旧草稿", exact: true }).click();
  await dialog.getByRole("button", { name: "归档并恢复", exact: true }).click();
  await expect(page.getByRole("alert").filter({ hasText: /权限|无权|不可用/ })).toBeVisible();
  await expect(customerField(page)).toHaveValue(String(master.id));
  await expect(page.getByRole("textbox", { name: "拜访原文", exact: true })).toHaveValue("虚构归属未知旧正文");
  expect(await page.evaluate(() => JSON.parse(localStorage.getItem("fde_generate_state")!).textInput)).toBe("无权旧正文");
});

test("an interrupted text read retries from the persisted original after refresh", async ({ page }) => {
  await loginProjectUser(page, "fixture-admin");
  const api = projectApi(page);
  const master = await api.customerGroup.createMaster.mutate({ name: `虚构中断重读-${randomUUID()}` });
  await openVisit(page, master.id);
  await expect(customerField(page)).toHaveValue(String(master.id));
  await expect(customerField(page)).toBeEnabled();
  let failContext = true;
  await page.route(/\/api\/trpc\/[^?]*customerGroup\.getMaster/, async route => {
    const response = await route.fetch();
    if (!failContext) { await route.fulfill({ response }); return; }
    const procedures = decodeURIComponent(new URL(route.request().url()).pathname).split("/").at(-1)!.split(",");
    const body = await response.json();
    const failed = { error: { json: { message: "合成客户上下文暂时不可读", code: -32603,
      data: { code: "INTERNAL_SERVER_ERROR", httpStatus: 503, path: "customerGroup.getMaster" },
    } } };
    if (Array.isArray(body)) body[procedures.indexOf("customerGroup.getMaster")] = failed;
    await route.fulfill({ response, json: Array.isArray(body) ? body : failed });
  });
  await page.reload();
  await expect(page.getByRole("alert").filter({ hasText: "合成客户上下文暂时不可读" })).toBeVisible();
  await page.getByRole("button", { name: /上传转写文字/ }).click();
  const name = "读取中断原件.txt";
  const original = "虚构读取中断原文\n恢复后保留  双空格、𠮷字与全部字节。";
  await page.evaluate(fileName => {
    const arrayBuffer = File.prototype.arrayBuffer;
    File.prototype.arrayBuffer = function () {
      if (this.name === fileName) return new Promise<ArrayBuffer>(() => {});
      return arrayBuffer.call(this);
    };
  }, name);
  await page.locator('input[type="file"]').setInputFiles({ name, mimeType: "text/plain", buffer: Buffer.from(original) });
  const list = page.getByRole("list", { name: "已选文字文件", exact: true });
  await expect(list.getByRole("listitem")).toContainText("正在读取");
  await expect.poll(() => page.evaluate(async () => {
    const draft = JSON.parse(localStorage.getItem("fde_generate_state:1")!);
    const entry = draft?.textFiles?.[0];
    if (!entry?.fileStorageId) return null;
    const stored = await new Promise<{ userId: number; file: File } | undefined>((resolve, reject) => {
      const open = indexedDB.open("fde-recording-drafts", 1);
      open.onerror = () => reject(open.error);
      open.onsuccess = () => {
        const database = open.result;
        const read = database.transaction("draftFiles", "readonly").objectStore("draftFiles").get(entry.fileStorageId);
        read.onerror = () => { database.close(); reject(read.error); };
        read.onsuccess = () => { database.close(); resolve(read.result); };
      };
    });
    if (stored?.userId !== 1 || !(stored.file instanceof File)) return null;
    const buffer = await Blob.prototype.arrayBuffer.call(stored.file);
    return { status: entry.status, fileStorageId: entry.fileStorageId, bytes: Array.from(new Uint8Array(buffer)) };
  })).toEqual({ status: "reading", fileStorageId: expect.any(String), bytes: Array.from(Buffer.from(original)) });
  const originals = await originalStorage(page);
  expect(originals.ids).toHaveLength(1);
  const continueDraft = page.getByRole("button", { name: "继续当前草稿", exact: true });
  await expect(continueDraft).toBeDisabled();
  await expect(page.getByRole("button", { name: "重新读取客户", exact: true })).toBeDisabled();
  await continueDraft.evaluate(button => button.dispatchEvent(new MouseEvent("click", { bubbles: true })));
  expect(await page.evaluate(() => JSON.parse(localStorage.getItem("fde_generate_state:1")!).textFileStatus)).toBe("reading");
  await page.reload();
  await expect(list.getByRole("listitem")).toContainText("文件读取中断");
  await page.getByRole("button", { name: `重新读取 ${name}`, exact: true }).click();
  const text = page.getByRole("textbox", { name: "拜访原文", exact: true });
  await expect(text).toHaveValue(original);
  await expect(list.getByRole("listitem")).toHaveCount(1);
  await expect(list.getByRole("listitem")).toContainText("已读取");
  expect(await originalStorage(page)).toEqual(originals);
  await expect(continueDraft).toBeEnabled();
  failContext = false;
  await continueDraft.click();
  await expect(page.getByRole("button", { name: "已归档草稿", exact: true })).toBeEnabled();
  await expect(continueDraft).toHaveCount(0);
  await expect(text).toHaveValue(original);
  expect(await page.evaluate(() => JSON.parse(localStorage.getItem("fde_generate_state:1")!).textFileStatus)).toBeNull();
  await page.reload();
  await expect(text).toHaveValue(original);
  await expect(list.getByRole("listitem")).toContainText(name);
  await expect(list.getByRole("listitem")).toContainText("已读取");
  await page.getByRole("button", { name: "先保存资料", exact: true }).click();
  await expect(page.getByRole("link", { name: "查看沟通记录", exact: true })).toBeVisible();
  const saved = await api.customerGroup.getMaster.query({ groupId: master.id });
  expect(saved!.visits).toHaveLength(1);
  expect(await api.customer.getVisitMaterials.query({ visitId: saved!.visits[0].id }))
    .toMatchObject({ content: original, fileName: name });
});

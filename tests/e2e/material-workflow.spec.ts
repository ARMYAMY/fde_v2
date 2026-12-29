import { expect, test, type Page, type TestInfo } from "@playwright/test";
import { loginProjectUser, projectApi } from "../support/projectBrowser";
import { materialReviewPath } from "../../src/components/knowledge-pack/materialContext";
import { organizeVisitMaterialInput } from "../../contracts/visitMaterialOrganization";
import { commitmentReviewInput } from "../../contracts/customerConfirmedCommitments";
import { ownerPreviewFixture, reviewCommitmentFixture, seedCommitmentFixture } from "../support/customerCommitmentFixtures";

async function ensureMobileSidebarClosed(page: Page) {
  if ((page.viewportSize()?.width ?? 1440) >= 1024) return;
  const sidebar = page.locator("aside").filter({ has: page.getByRole("navigation", { name: "主导航", exact: true }) });
  if (await page.getByRole("button", { name: "关闭侧边栏", exact: true }).count() > 1) {
    await sidebar.getByRole("button", { name: "关闭侧边栏", exact: true }).click();
  }
  await expect.poll(() => sidebar.evaluate(element => element.getBoundingClientRect().right)).toBeLessThanOrEqual(0);
}

async function verifyCandidateSources(page: Page, version: number, quotes: { needQuote: string; commitmentQuote: string }, info?: TestInfo) {
  const candidates = page.getByRole("region", { name: "固定分析候选", exact: true });
  for (const [id, quote] of [["need:0", quotes.needQuote], ["commitment:customer:0", quotes.commitmentQuote]]) {
    const button = candidates.locator(`[data-candidate-id="${id}"]`).getByRole("button", { name: "查看原文", exact: true });
    await button.click();
    const dialog = page.getByRole("dialog", { name: "候选原文", exact: true });
    await expect(dialog.getByText(`版本 ${version}`, { exact: true })).toBeVisible();
    await expect(dialog.locator("mark")).toHaveText(quote);
    await expect(dialog.getByRole("region", { name: "材料原文", exact: true })).toContainText(quote);
    if (info && id === "commitment:customer:0") await info.attach(`candidate-citation-v${version}-${page.viewportSize()?.width}`, {
      body: await dialog.screenshot({ type: "jpeg", quality: 60 }), contentType: "image/jpeg",
    });
    await page.keyboard.press("Escape");
    await expect(dialog).toHaveCount(0);
    await expect(button).toBeFocused();
  }
}

for (const width of [1440, 1024, 390, 375]) test(`same-visit batches traverse real queue and review at ${width}px`, async ({ page, browser }, info) => {
  const errors: string[] = [];
  page.on("pageerror", error => errors.push(error.message));
  await page.setViewportSize({ width, height: width < 500 ? 844 : 900 });
  await loginProjectUser(page);
  const api = projectApi(page);
  const versions = [
    { marker: "material-history-v1", customerSnapshot: "第一版固定分析", needQuote: "客户希望报告保留订单编号。", commitmentQuote: "客户承诺周五提供验收清单。" },
    { marker: "material-history-v2", customerSnapshot: "第二版固定分析", needQuote: "客户希望报告增加签收时间。", commitmentQuote: "客户承诺周一提供设备清单。" },
  ].map(version => ({ ...version, content: [version.marker, "合成会议 📝", version.needQuote, version.commitmentQuote].join("\n") }));
  const name = `合成闭环客户-${width}`;
  const saved = await api.customer.saveVisitMaterials.mutate({ submissionId: crypto.randomUUID(), newCustomerName: name,
    content: versions[0].content, participants: "合成参与人", visitPurpose: "验证同拜访资料" });
  const visit = { customerGroupId: saved.customerGroupId, visitId: saved.visitId };
  const first = (await api.visitAnalysis.listMaterialBatches.query(visit)).batches[0].versions[0];
  const back = `/customers/${encodeURIComponent(name)}?${new URLSearchParams({ groupId: String(saved.customerGroupId), view: "visits", visit: saved.slug })}`;
  const models = async () => (await (await page.request.get("/__test__/material-model-calls")).json()).calls as number;
  const before = await models();
  await page.goto(`/#${materialReviewPath({ ...visit, batchId: first.batchId, version: first.version }, back)}`);
  await expect(page.getByRole("region", { name: "登记版本 1 原文" })).toHaveText(versions[0].content);
  await page.reload();
  await expect(page.getByRole("button", { name: "整理并预览", exact: true })).toBeVisible();
  expect(await models()).toBe(before);
  await page.getByRole("button", { name: "整理并预览", exact: true }).click();
  await expect(page.getByRole("heading", { name: "本次整理结果核对", exact: true })).toBeVisible();
  const firstMaterial = await api.visitAnalysis.getMaterialBatch.query({ ...visit, batchId: first.batchId, version: first.version });
  expect(firstMaterial).toMatchObject({ status: "done", taskId: expect.any(Number), resultId: expect.any(Number) });
  const firstRef = { ...visit, batchId: first.batchId, version: first.version, taskId: firstMaterial.taskId!, summaryId: firstMaterial.resultId! };
  const originalFirst = await api.visitAnalysisHistory.get.query({ visitId: saved.visitId, summaryId: firstRef.summaryId });
  await verifyCandidateSources(page, 1, versions[0]);
  const afterFirstAnalysis = await models();
  expect(afterFirstAnalysis).toBeGreaterThan(before);
  await page.getByRole("link", { name: "返回原客户拜访", exact: true }).first().click();
  expect(await models()).toBe(afterFirstAnalysis);
  // The user-facing #78 entry writes a real second batch, without another visit.
  await page.goto(`/#/process-recording?${new URLSearchParams({ customerGroupId: String(saved.customerGroupId), visitId: String(saved.visitId), action: "append", returnTo: back })}`);
  // Hold the real file-read boundary so participant editing overlaps its await.
  await page.evaluate(content => {
    File.prototype.text = function () {
      return new Promise<string>(resolve => {
        (window as unknown as { releaseMaterialRead: () => void }).releaseMaterialRead = () => resolve(content);
      });
    };
  }, versions[1].content);
  await page.getByLabel("补录文字资料文件").setInputFiles({ name: "second.txt", mimeType: "text/plain", buffer: Buffer.from("synthetic deferred file") });
  await expect(page.getByText("正在读取文字资料…", { exact: true })).toBeVisible();
  await page.getByRole("textbox", { name: "参与人", exact: true }).fill("读取期间补填的参与人");
  await page.evaluate(() => (window as unknown as { releaseMaterialRead: () => void }).releaseMaterialRead());
  await expect(page.getByRole("textbox", { name: "补录资料正文", exact: true })).toHaveValue(versions[1].content);
  await page.reload();
  await expect(page.getByRole("textbox", { name: "参与人", exact: true })).toHaveValue("读取期间补填的参与人");
  await expect(page.getByRole("textbox", { name: "补录资料正文", exact: true })).toHaveValue(versions[1].content);
  await expect(page.getByText("来源文件：second.txt", { exact: false })).toBeVisible();
  await page.getByRole("button", { name: "保存为新批次", exact: true }).click();
  await expect(page.getByRole("region", { name: "登记版本 2 原文" })).toHaveText(versions[1].content);
  await expect(page.getByText("参与人：读取期间补填的参与人", { exact: true })).toBeVisible();
  expect(await api.customer.listByName.query({ name })).toHaveLength(1);
  expect(await models()).toBe(afterFirstAnalysis);
  const secondPath = page.url();
  // Same record restores in a new browser context with no local draft.
  const other = await browser.newContext({ baseURL: new URL(page.url()).origin, viewport: { width, height: 900 } });
  try {
    const next = await other.newPage();
    await loginProjectUser(next);
    await next.goto(secondPath);
    await expect(next.getByRole("region", { name: "登记版本 2 原文" })).toHaveText(versions[1].content);
    await next.goto(`/#${materialReviewPath({ ...visit, batchId: first.batchId, version: first.version }, back)}`);
    await expect(next.getByRole("region", { name: "登记版本 1 原文" })).toHaveText(versions[0].content);
  } finally { await other.close(); }
  // Lose only the browser response after the real API committed/enqueued.
  let submits = 0;
  const payloads: (string | null)[] = [];
  await page.route(/\/api\/trpc\/visitAnalysis\.organizeMaterialBatch(?:\?|$)/, async route => {
    submits++; payloads.push(route.request().postData());
    const response = await route.fetch();
    if (submits === 1) await route.abort("failed"); else await route.fulfill({ response });
  });
  await page.getByRole("button", { name: "整理并预览", exact: true }).click();
  await expect(page.getByRole("alert")).toBeVisible();
  await page.getByRole("button", { name: "整理并预览", exact: true }).click();
  await expect(page.getByRole("heading", { name: "本次整理结果核对", exact: true })).toBeVisible();
  expect(payloads).toHaveLength(2);
  expect(payloads[0]).toBe(payloads[1]);
  expect(await models()).toBeGreaterThan(afterFirstAnalysis);
  await verifyCandidateSources(page, 2, versions[1]);
  const second = (await api.visitAnalysis.listMaterialBatches.query(visit)).batches.flatMap(batch => batch.versions).find(version => version.version === 2);
  expect(second).toMatchObject({ status: "done", taskId: expect.any(Number), resultId: expect.any(Number) });
  const originalSecond = await api.visitAnalysisHistory.get.query({ visitId: saved.visitId, summaryId: second!.resultId! });
  expect(await api.visitAnalysisHistory.list.query({ visitId: saved.visitId })).toMatchObject([
    { summaryId: originalSecond.summaryId, analysisVersion: 2, materialVersion: 2 },
    { summaryId: originalFirst.summaryId, analysisVersion: 1, materialVersion: 1 },
  ]);
  for (const [analysis, version] of [[originalFirst, versions[0]], [originalSecond, versions[1]]] as const) {
    expect(analysis.summary.customerSnapshot).toBe(version.customerSnapshot);
    expect(analysis.candidates).toEqual([
      { id: "need:0", category: "need", content: version.needQuote, evidence: {
        materialVersion: analysis.materialVersion, quote: version.needQuote,
        start: version.content.indexOf(version.needQuote), end: version.content.indexOf(version.needQuote) + version.needQuote.length,
      } },
      { id: "commitment:customer:0", category: "commitment", owner: "customer", dueDate: null, content: version.commitmentQuote, evidence: {
        materialVersion: analysis.materialVersion, quote: version.commitmentQuote,
        start: version.content.indexOf(version.commitmentQuote), end: version.content.indexOf(version.commitmentQuote) + version.commitmentQuote.length,
      } },
    ]);
  }
  const snapshot = page.getByRole("tabpanel", { name: "本次摘要", exact: true });
  await expect(snapshot.getByRole("textbox", { name: "客户现状摘要", exact: true })).toBeVisible();
  await snapshot.getByRole("textbox", { name: "客户现状摘要", exact: true }).fill("人工核对：保存到原拜访。");
  await page.getByRole("button", { name: "确认并保存到原拜访", exact: true }).click();
  await expect(page.getByRole("status").filter({ hasText: "已保存到原拜访" })).toContainText("已保存到原拜访");
  await page.reload();
  await expect(page.getByRole("textbox", { name: "客户现状摘要", exact: true })).toHaveValue("人工核对：保存到原拜访。");
  const beforeReview = await models();
  // Two real authorized sessions: a stale draft must recover without storage cleanup.
  const reviewerContext = await browser.newContext({ baseURL: new URL(page.url()).origin });
  try {
    const reviewer = await reviewerContext.newPage();
    await loginProjectUser(reviewer, "fixture-admin");
    await reviewer.goto(page.url());
    await page.getByRole("textbox", { name: "客户现状摘要", exact: true }).fill("A尚未保存的草稿");
    await reviewer.getByRole("textbox", { name: "客户现状摘要", exact: true }).fill("B已保存的修改");
    await reviewer.getByRole("button", { name: "确认并保存到原拜访", exact: true }).click();
    await expect(reviewer.getByRole("status").filter({ hasText: "已保存到原拜访" })).toContainText("已保存到原拜访");
    await page.getByRole("button", { name: "确认并保存到原拜访", exact: true }).click();
    await expect(page.getByRole("alert").filter({ hasText: "核对结果已由其他操作修改" })).toBeVisible();
    await page.reload();
    await expect(page.getByRole("textbox", { name: "客户现状摘要", exact: true })).toHaveValue("A尚未保存的草稿");
    await page.getByRole("button", { name: "读取最新结果进行核对", exact: true }).click();
    const latest = page.getByRole("region", { name: "最新服务端核对结果", exact: true });
    await expect(latest.getByRole("textbox", { name: "客户现状摘要", exact: true })).toHaveValue("B已保存的修改");
    await expect(latest.getByRole("textbox", { name: "客户现状摘要", exact: true })).toBeDisabled();
    const draft = page.getByRole("region", { name: "本地核对草稿", exact: true });
    await expect(draft.getByRole("textbox", { name: "客户现状摘要", exact: true })).toHaveValue("A尚未保存的草稿");
    await draft.getByRole("textbox", { name: "客户现状摘要", exact: true }).fill("已明确合并A和B的核对结果");
    await page.getByRole("button", { name: "已核对并合并，使用当前草稿", exact: true }).click();
    await page.reload();
    await expect(page.getByRole("textbox", { name: "客户现状摘要", exact: true })).toHaveValue("已明确合并A和B的核对结果");
    await page.getByRole("button", { name: "确认并保存到原拜访", exact: true }).click();
    await expect(page.getByRole("status").filter({ hasText: "已保存到原拜访" })).toContainText("已保存到原拜访");
    await reviewer.reload();
    await expect(reviewer.getByRole("textbox", { name: "客户现状摘要", exact: true })).toHaveValue("已明确合并A和B的核对结果");
  } finally { await reviewerContext.close(); }
  expect(await models()).toBe(beforeReview);
  expect(await api.customer.listByName.query({ name })).toHaveLength(1);
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
  expect(errors).toEqual([]);
  await info.attach(`same-visit-review-${width}`, { body: await page.screenshot({ type: "jpeg", quality: 50 }), contentType: "image/jpeg" });

  expect(await api.customerGroup.setBusinessState.mutate({ groupId: saved.customerGroupId, primaryBusinessState: "project" }))
    .toMatchObject({ success: true, changed: true });
  expect(await api.customerGroup.getBusinessState.query({ groupId: saved.customerGroupId })).toMatchObject({ primaryBusinessState: "project" });
  const firstReview = await api.visitAnalysis.materialResult.query(firstRef);
  const editedFirst = `人工修订第一版摘要-${width}`;
  const reviewedFirst = await api.visitAnalysis.reviewMaterialResult.mutate({
    ...firstRef, expectedTaskVersion: firstReview.taskVersion, expectedReviewToken: firstReview.reviewToken,
    summary: { ...firstReview.summary, customerSnapshot: editedFirst },
  });
  expect(reviewedFirst).toMatchObject({ summary: { customerSnapshot: editedFirst }, generatedSummary: originalFirst.summary, candidates: originalFirst.candidates });
  expect(await api.visitAnalysisHistory.get.query({ visitId: saved.visitId, summaryId: firstRef.summaryId })).toEqual(originalFirst);
  expect(await api.visitAnalysisHistory.get.query({ visitId: saved.visitId, summaryId: originalSecond.summaryId })).toEqual(originalSecond);

  page.on("console", event => { if (event.type() === "error") errors.push(event.text()); });
  await page.getByRole("link", { name: "返回原客户拜访", exact: true }).first().click();
  const select = page.getByLabel("选择分析版本", { exact: true });
  await expect(select).toHaveValue("");
  const detail = page.getByRole("region", { name: "历史分析详情", exact: true });
  for (const [analysis, version] of [[originalSecond, versions[1]], [originalFirst, versions[0]]] as const) {
    await select.selectOption(String(analysis.summaryId));
    await expect(select).toHaveValue(String(analysis.summaryId));
    await expect(detail).toContainText(`分析版本 ${analysis.analysisVersion} · 材料版本 ${analysis.materialVersion}`);
    await expect(detail).toContainText(version.customerSnapshot);
    await expect(detail.locator("blockquote")).toHaveText([version.needQuote, version.commitmentQuote]);
    await expect(detail).not.toContainText(editedFirst);
    await info.attach(`material-analysis-history-v${analysis.materialVersion}-${width}`, {
      body: await page.getByRole("region", { name: "历史分析", exact: true }).screenshot({ type: "jpeg", quality: 50 }), contentType: "image/jpeg",
    });
  }
  const firstHistoryPath = new URL(page.url()).hash.slice(1);
  expect(Object.fromEntries(new URL(firstHistoryPath, "http://fixture.invalid").searchParams)).toMatchObject({
    groupId: String(saved.customerGroupId), visit: saved.slug, view: "visits", analysis: String(originalFirst.summaryId),
  });
  await page.reload();
  await expect(select).toHaveValue(String(originalFirst.summaryId));
  await expect(detail).toContainText(versions[0].customerSnapshot);
  await expect(detail.locator("blockquote")).toHaveText([versions[0].needQuote, versions[0].commitmentQuote]);
  const historyContext = await browser.newContext({ baseURL: new URL(page.url()).origin, viewport: { width, height: width < 500 ? 844 : 900 } });
  try {
    const next = await historyContext.newPage();
    next.on("pageerror", error => errors.push(error.message));
    next.on("console", event => { if (event.type() === "error") errors.push(event.text()); });
    await loginProjectUser(next);
    await next.goto(`/#${firstHistoryPath}`);
    const restored = next.getByRole("region", { name: "历史分析详情", exact: true });
    await expect(next.getByLabel("选择分析版本", { exact: true })).toHaveValue(String(originalFirst.summaryId));
    await expect(restored).toContainText(versions[0].customerSnapshot);
    await expect(restored.locator("blockquote")).toHaveText([versions[0].needQuote, versions[0].commitmentQuote]);
    expect(await projectApi(next).visitAnalysisHistory.get.query({ visitId: saved.visitId, summaryId: firstRef.summaryId })).toEqual(originalFirst);
  } finally { await historyContext.close(); }
  expect((await api.customerGroup.list.query()).find(group => group.id === saved.customerGroupId)?.visitCount).toBe(1);
  expect((await api.customerGroup.visits.query({ groupId: saved.customerGroupId })).map(row => row.id)).toEqual([saved.visitId]);
  expect(await models()).toBe(beforeReview);
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
  expect(errors).toEqual([]);
  await page.goto(`/#${materialReviewPath({ ...visit, batchId: first.batchId, version: first.version }, back)}`);
  await expect(page.getByRole("heading", { name: "本次整理结果核对", exact: true })).toBeVisible();
  await verifyCandidateSources(page, 1, versions[0]);
  await page.getByRole("tab", { name: "沟通与行动", exact: true }).click();
  await page.getByRole("textbox", { name: /拜访承诺.*客户承诺.*内容/ }).fill("人工编辑后的承诺内容");
  await verifyCandidateSources(page, 1, versions[0], info);
  await info.attach(`fixed-candidate-sources-${width}`, { body: await page.screenshot({ type: "jpeg", quality: 50 }), contentType: "image/jpeg" });
  if (width === 1440) {
    const deniedContext = await browser.newContext({ baseURL: new URL(page.url()).origin });
    try {
      const denied = await deniedContext.newPage();
      await loginProjectUser(denied, "fixture-viewer");
      await denied.goto(page.url());
      await expect(denied.getByRole("alert")).toContainText("无权查看或处理");
      await expect(denied.getByRole("button", { name: "查看原文", exact: true })).toHaveCount(0);
      await expect(denied.getByRole("region", { name: "材料原文", exact: true })).toHaveCount(0);
    } finally { await deniedContext.close(); }
  }
  expect(await models()).toBe(beforeReview);
  expect(errors).toEqual([]);
});

test("previews owner and date independently without silently adopting only the supported selections", async ({ page }, info) => {
  const errors: string[] = [];
  page.on("pageerror", error => errors.push(error.message));
  await loginProjectUser(page);
  const api = projectApi(page);
  const name = `合成字段预览客户-${crypto.randomUUID()}`;
  const saved = await api.customer.saveVisitMaterials.mutate({
    submissionId: crypto.randomUUID(), newCustomerName: name, content: seedCommitmentFixture.content,
  });
  const visit = { customerGroupId: saved.customerGroupId, visitId: saved.visitId };
  const first = (await api.visitAnalysis.listMaterialBatches.query(visit)).batches[0].versions[0];
  const seedMaterial = { ...visit, batchId: first.batchId, version: first.version };
  const seedTask = await api.visitAnalysis.organizeMaterialBatch.mutate({ ...seedMaterial, requestId: crypto.randomUUID() });
  await expect.poll(async () => (await api.visitAnalysis.getMaterialBatch.query(seedMaterial)).status).toBe("done");
  const seedResult = await api.visitAnalysis.getMaterialBatch.query(seedMaterial);
  const seedRef = { ...seedMaterial, taskId: seedTask.taskId, summaryId: seedResult.resultId! };
  const seedAnalysis = await api.visitAnalysis.materialResult.query(seedRef);
  const seedArchive = await api.visitAnalysis.confirmedCommitments.query(seedRef);
  const seedProjection = await api.candidate.materialCandidates.query(seedRef);
  await api.candidate.reviewCommitments.mutate({
    ...seedRef, analysisVersion: seedAnalysis.analysisVersion, expectedTaskVersion: seedAnalysis.taskVersion,
    expectedReviewToken: seedAnalysis.reviewToken, archiveSnapshotVersion: seedArchive.archiveSnapshotVersion,
    summary: seedAnalysis.summary, decisions: seedProjection.items.map(item => ({
      candidateId: item.candidateId, candidateVersion: seedAnalysis.analysisVersion,
      expectedCandidateVersion: item.version!, operation: "create" as const,
    })),
  });
  const original = await api.visitAnalysis.confirmedCommitments.query(seedRef);
  const target = original.items.find(item => item.value.content === ownerPreviewFixture.content)!;
  expect(target.confirmation).toBe("accepted");
  const actionsBefore = await api.actionItem.list.query({ customerGroupId: saved.customerGroupId });
  const content = [ownerPreviewFixture.marker, `preview-target-${target.id}`, ownerPreviewFixture.quote, ownerPreviewFixture.additionQuote].join("\n");
  const next = await api.visitAnalysis.appendVisitMaterials.mutate({ ...visit, submissionId: crypto.randomUUID(), content });
  const back = `/customers/${encodeURIComponent(name)}?${new URLSearchParams({ groupId: String(saved.customerGroupId), view: "visits", visit: saved.slug })}`;
  await page.goto(`/#${materialReviewPath(next, back)}`);
  await page.getByRole("button", { name: "整理并预览", exact: true }).click();
  await expect(page.getByRole("heading", { name: "本次整理结果核对", exact: true })).toBeVisible();
  const result = await api.visitAnalysis.getMaterialBatch.query(next);
  const ref = { ...next, taskId: result.taskId!, summaryId: result.resultId! };
  const before = await api.visitAnalysis.confirmedCommitments.query(ref);
  const pending = await api.candidate.inbox.query({ customerGroupId: visit.customerGroupId, sourceVisitId: visit.visitId, status: "pending", limit: 50 });
  expect(pending.items).toHaveLength(2);
  const disposition = page.getByRole("group", { name: "承诺候选处置", exact: true });
  const owner = disposition.getByRole("combobox", { name: /发送验收清单.*承诺方/ });
  const date = disposition.getByRole("combobox", { name: /发送验收清单.*到期日/ });
  const addition = disposition.getByRole("combobox", { name: /新增承诺/ });
  const adopt = page.getByRole("button", { name: "确认采用并保存", exact: true });
  await disposition.getByRole("button", { name: "覆盖（2 项）", exact: true }).click();
  await addition.selectOption("append");
  await expect(owner).toHaveValue("replace");
  await expect(date).toHaveValue("replace");
  await expect(page.getByRole("status").filter({ hasText: "当前选择包含仅供预览" })).toBeVisible();
  await expect(adopt).toBeDisabled();
  await disposition.getByRole("button", { name: "预览档案变更", exact: true }).click();
  const preview = disposition.getByRole("region", { name: "累计档案预览", exact: true });
  await expect(preview).toContainText("我方");
  await expect(preview).toContainText(ownerPreviewFixture.dueDate);
  await date.selectOption("defer");
  await expect(preview.getByRole("heading", { name: "发送验收清单 · 到期日", exact: true })).toHaveCount(0);
  await expect(preview).toContainText("暂缓项");
  await expect(adopt).toBeDisabled();
  for (const width of [1440, 1024, 390, 375]) {
    await page.setViewportSize({ width, height: width < 500 ? 844 : 900 });
    await ensureMobileSidebarClosed(page);
    await expect(preview).toBeVisible();
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
    await info.attach(`commitment-owner-preview-${width}`, {
      body: await disposition.screenshot({ type: "jpeg", quality: 55 }), contentType: "image/jpeg",
    });
  }
  await disposition.getByRole("button", { name: "退出预览", exact: true }).click();
  await expect(owner).toHaveValue("replace");
  await expect(date).toHaveValue("defer");
  await expect(adopt).toBeDisabled();
  await owner.selectOption("defer");
  await expect(adopt).toBeEnabled();
  await expect(page.getByRole("status").filter({ hasText: "当前选择包含仅供预览" })).toHaveCount(0);
  expect((await api.visitAnalysis.confirmedCommitments.query(ref)).items).toEqual(before.items);
  expect((await api.visitAnalysis.confirmedCommitments.query(ref)).archiveSnapshotVersion).toBe(before.archiveSnapshotVersion);
  expect(await api.actionItem.list.query({ customerGroupId: saved.customerGroupId })).toEqual(actionsBefore);
  expect(await api.candidate.inbox.query({ customerGroupId: visit.customerGroupId, sourceVisitId: visit.visitId, status: "pending", limit: 50 })).toEqual(pending);
  const calls = (await (await page.request.get("/__test__/material-model-calls")).json()).calls as number;
  await page.reload();
  await expect(owner).toHaveValue("");
  await expect(date).toHaveValue("");
  await expect(addition).toHaveValue("");
  await expect(adopt).toBeDisabled();
  expect((await api.visitAnalysis.confirmedCommitments.query(ref)).items).toEqual(before.items);
  expect((await (await page.request.get("/__test__/material-model-calls")).json()).calls).toBe(calls);
  await owner.selectOption("defer");
  await date.selectOption("defer");
  await addition.selectOption("append");
  await expect(adopt).toBeEnabled();
  await adopt.click();
  await expect(page.getByRole("status").filter({ hasText: "已采用 1 项，暂缓 1 项" })).toBeVisible();
  const after = await api.visitAnalysis.confirmedCommitments.query(ref);
  for (const item of before.items) expect(after.items.find(entry => entry.id === item.id)).toEqual(item);
  expect(after.items).toHaveLength(before.items.length + 1);
  expect(after.items.find(item => item.value.content === ownerPreviewFixture.addition)?.value.owner).toBe("customer");
  expect(await api.customer.listByName.query({ name })).toHaveLength(1);
  expect((await (await page.request.get("/__test__/material-model-calls")).json()).calls).toBe(calls);
  expect(errors).toEqual([]);
});

for (const width of [1440, 390]) test(`retries the persisted failed material task from its customer record at ${width}px`, async ({ page }, info) => {
  const errors: string[] = [];
  page.on("pageerror", error => errors.push(error.message));
  await page.setViewportSize({ width, height: width < 500 ? 844 : 900 });
  await loginProjectUser(page);
  const api = projectApi(page);
  const marker = `material-retry-${width}-${crypto.randomUUID()}`;
  const content = `${marker}\n合成失败恢复原文，重试后仍须保留这个登记版本。`;
  const name = `合成失败恢复客户-${width}`;
  const saved = await api.customer.saveVisitMaterials.mutate({
    submissionId: crypto.randomUUID(), newCustomerName: name, content, visitPurpose: "验证原任务失败恢复",
  });
  const visit = { customerGroupId: saved.customerGroupId, visitId: saved.visitId };
  const version = (await api.visitAnalysis.listMaterialBatches.query(visit)).batches[0].versions[0];
  const ref = { ...visit, batchId: version.batchId, version: version.version };
  const back = `/customers/${encodeURIComponent(name)}?${new URLSearchParams({ groupId: String(saved.customerGroupId), view: "visits", visit: saved.slug })}`;
  const models = async () => (await (await page.request.get("/__test__/material-model-calls")).json()).calls as number;
  const controlPath = "/__test__/material-model-failure";
  const blocked = await page.request.post(controlPath, { data: { marker, blocked: true } });
  expect(blocked.ok()).toBe(true);
  try {
    const before = await models();
    await page.goto(`/#${back}`);
    await page.getByRole("button", { name: /查看材料与整理.*版本 1/ }).click();
    await expect(page.getByRole("region", { name: "登记版本 1 原文" })).toHaveText(content);
    await page.getByRole("button", { name: "开始整理这版原文", exact: true }).click();
    await expect.poll(async () => (await api.visitAnalysis.getMaterialBatch.query(ref)).status).toBe("failed");
    const failed = await api.visitAnalysis.getMaterialBatch.query(ref);
    expect(failed).toMatchObject({ ...ref, status: "failed", taskId: expect.any(Number), taskVersion: expect.any(Number), resultId: null });
    await expect(page.getByRole("alert").filter({ hasText: "整理失败" })).toBeVisible();
    await expect(page.getByRole("button", { name: "重新整理这版原文", exact: true })).toBeVisible();
    const failedCalls = await models();
    expect(failedCalls).toBeGreaterThan(before);
    await info.attach(`material-failed-${width}`, { body: await page.screenshot({ type: "jpeg", quality: 50 }), contentType: "image/jpeg" });

    await page.goto("/#/customers");
    await page.goto(`/#${back}`);
    await page.getByRole("button", { name: /查看材料与整理.*版本 1/ }).click();
    await expect(page.getByRole("region", { name: "登记版本 1 原文" })).toHaveText(content);
    await expect(page.getByRole("alert").filter({ hasText: "整理失败" })).toBeVisible();
    expect(await api.visitAnalysis.getMaterialBatch.query(ref)).toMatchObject({
      ...ref, content, status: "failed", taskId: failed.taskId, taskVersion: failed.taskVersion,
    });
    expect(await models()).toBe(failedCalls);

    const retries: unknown[] = [];
    await page.route(/\/api\/trpc\/visitAnalysis\.organizeMaterialBatch(?:\?|$)/, async route => {
      const input = organizeVisitMaterialInput.parse(route.request().postDataJSON()[0].json);
      expect(input).toMatchObject({ ...ref, expectedTaskVersion: failed.taskVersion });
      retries.push(input);
      // Release only after the page sends its explicit retry to the real API.
      const released = await page.request.post(controlPath, { data: { marker, blocked: false } });
      expect(released.ok()).toBe(true);
      expect((await released.json()).failedCalls).toBeGreaterThan(0);
      await route.continue();
    }, { times: 1 });
    await page.getByRole("button", { name: "重新整理这版原文", exact: true }).click();
    await expect.poll(async () => (await api.visitAnalysis.getMaterialBatch.query(ref)).status).toBe("done");
    expect(retries).toHaveLength(1);
    const completed = await api.visitAnalysis.getMaterialBatch.query(ref);
    expect(completed).toMatchObject({ ...ref, content, status: "done", taskId: failed.taskId, resultId: expect.any(Number) });
    expect(completed.taskVersion!).toBeGreaterThan(failed.taskVersion!);
    const reviewLink = page.getByRole("link", { name: "打开核对页", exact: true });
    await expect(reviewLink).toBeVisible();
    const reviewPath = new URL((await reviewLink.getAttribute("href"))!.replace(/^#/, ""), "http://fixture.invalid");
    expect(Object.fromEntries(reviewPath.searchParams)).toMatchObject({
      customerGroupId: String(ref.customerGroupId), visitId: String(ref.visitId), batchId: String(ref.batchId),
      materialVersion: String(ref.version), taskId: String(failed.taskId), resultId: String(completed.resultId),
    });
    await reviewLink.click();
    await expect(page.getByRole("heading", { name: "本次整理结果核对", exact: true })).toBeVisible();
    const beforeReview = await models();
    const reviewed = `人工核对：${width}px原任务失败恢复成功。`;
    await page.getByRole("textbox", { name: "客户现状摘要", exact: true }).fill(reviewed);
    await page.getByRole("button", { name: "确认并保存到原拜访", exact: true }).click();
    await expect(page.getByRole("status").filter({ hasText: "已保存到原拜访" })).toContainText("已保存到原拜访");
    await page.reload();
    await expect(page.getByRole("textbox", { name: "客户现状摘要", exact: true })).toHaveValue(reviewed);
    expect(await api.customer.listByName.query({ name })).toHaveLength(1);
    const batches = await api.visitAnalysis.listMaterialBatches.query(visit);
    expect(batches.batches).toHaveLength(1);
    expect(batches.batches[0].versions).toHaveLength(1);
    expect(await api.visitAnalysis.getMaterialBatch.query(ref)).toMatchObject({ ...ref, content, taskId: failed.taskId, resultId: completed.resultId });
    expect(await models()).toBe(beforeReview);
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
    expect(errors).toEqual([]);
    await info.attach(`material-retried-review-${width}`, { body: await page.screenshot({ type: "jpeg", quality: 50 }), contentType: "image/jpeg" });
  } finally {
    await page.request.delete(`${controlPath}/${encodeURIComponent(marker)}`);
  }
});

test("compares then adopts fixed commitment decisions and reads cumulative sources at four viewport widths", async ({ page, browser }, info) => {
  const errors: string[] = [];
  let expectedNetworkFailure = false;
  page.on("pageerror", error => errors.push(error.message));
  page.on("console", event => {
    if (event.type() === "error" && !(expectedNetworkFailure && /ERR_FAILED|Failed to fetch|NetworkError/u.test(event.text()))) {
      errors.push(event.text());
    }
  });
  await loginProjectUser(page);
  const api = projectApi(page);
  const name = `合成承诺比对客户-${crypto.randomUUID()}`;
  const saved = await api.customer.saveVisitMaterials.mutate({
    submissionId: crypto.randomUUID(), newCustomerName: name, content: seedCommitmentFixture.content,
  });
  const visit = { customerGroupId: saved.customerGroupId, visitId: saved.visitId };
  const first = (await api.visitAnalysis.listMaterialBatches.query(visit)).batches[0].versions[0];
  const seedMaterial = { ...visit, batchId: first.batchId, version: first.version };
  const seedTask = await api.visitAnalysis.organizeMaterialBatch.mutate({ ...seedMaterial, requestId: crypto.randomUUID() });
  await expect.poll(async () => (await api.visitAnalysis.getMaterialBatch.query(seedMaterial)).status).toBe("done");
  const seedResult = await api.visitAnalysis.getMaterialBatch.query(seedMaterial);
  const seedRef = { ...seedMaterial, taskId: seedTask.taskId, summaryId: seedResult.resultId! };
  const pendingSeed = await api.candidate.inbox.query({ customerGroupId: visit.customerGroupId, sourceVisitId: visit.visitId, status: "pending", limit: 50 });
  expect(pendingSeed.items).toHaveLength(3);
  for (const candidate of pendingSeed.items) {
    expect(candidate).toMatchObject({ sourceSummaryId: seedRef.summaryId, operation: "create" });
  }
  const seedAnalysis = await api.visitAnalysis.materialResult.query(seedRef);
  const seedArchive = await api.visitAnalysis.confirmedCommitments.query(seedRef);
  const seedProjection = await api.candidate.materialCandidates.query(seedRef);
  await api.candidate.reviewCommitments.mutate({
    ...seedRef, analysisVersion: seedAnalysis.analysisVersion, expectedTaskVersion: seedAnalysis.taskVersion,
    expectedReviewToken: seedAnalysis.reviewToken, archiveSnapshotVersion: seedArchive.archiveSnapshotVersion,
    summary: seedAnalysis.summary, decisions: seedProjection.items.map(item => {
      expect(item.extractionCandidateId).not.toBeNull();
      expect(item.version).not.toBeNull();
      return { candidateId: item.candidateId, candidateVersion: seedAnalysis.analysisVersion,
        expectedCandidateVersion: item.version!, operation: "create" as const };
    }),
  });
  const snapshotBefore = await api.visitAnalysis.confirmedCommitments.query(seedRef);
  expect(snapshotBefore.items).toHaveLength(3);
  expect(snapshotBefore.items.every(item => item.confirmation === "accepted")).toBe(true);
  expect(snapshotBefore.items.map(item => item.value)).toEqual(expect.arrayContaining(
    seedCommitmentFixture.commitments.map(item => ({ category: "commitment", content: item.content, owner: "customer", dueDate: item.dueDate })),
  ));
  const actionsBefore = await api.actionItem.list.query({ customerGroupId: visit.customerGroupId });
  const reviewMaterial = await api.visitAnalysis.appendVisitMaterials.mutate({
    ...visit, submissionId: crypto.randomUUID(), content: reviewCommitmentFixture.content,
  });
  const back = `/customers/${encodeURIComponent(name)}?${new URLSearchParams({ groupId: String(saved.customerGroupId), view: "visits", visit: saved.slug })}`;
  await page.goto(`/#${materialReviewPath(reviewMaterial, back)}`);
  await expect(page.getByRole("region", { name: `登记版本 ${reviewMaterial.version} 原文`, exact: true })).toHaveText(reviewCommitmentFixture.content);
  await page.getByRole("button", { name: "整理并预览", exact: true }).click();
  await expect(page.getByRole("heading", { name: "本次整理结果核对", exact: true })).toBeVisible();
  const reviewResult = await api.visitAnalysis.getMaterialBatch.query(reviewMaterial);
  expect(reviewResult.status).toBe("done");
  const reviewRef = { ...reviewMaterial, taskId: reviewResult.taskId!, summaryId: reviewResult.resultId! };
  const pendingReview = await api.candidate.inbox.query({ customerGroupId: visit.customerGroupId, sourceVisitId: visit.visitId, status: "pending", limit: 50 });
  expect(pendingReview.items).toHaveLength(4);
  const candidates = page.getByRole("region", { name: "固定分析候选", exact: true });
  await expect(candidates.locator("[data-candidate-id]")).toHaveCount(4);
  const disposition = page.getByRole("group", { name: "承诺候选处置", exact: true });
  const plan = disposition.getByRole("combobox", { name: /提供联调计划.*到期日/ });
  const training = disposition.getByRole("combobox", { name: /安排培训.*到期日/ });
  const addition = disposition.getByRole("combobox", { name: /新增承诺/ });
  const evidence = disposition.getByRole("combobox", { name: /发送验收清单.*补充证据/ });
  await disposition.getByRole("button", { name: "覆盖（2 项）", exact: true }).click();
  await expect(plan).toHaveValue("replace");
  await expect(training).toHaveValue("replace");
  await training.selectOption("defer");
  await addition.selectOption("append");
  await evidence.selectOption("attach_evidence");
  await disposition.getByRole("button", { name: "预览档案变更", exact: true }).click();
  const preview = disposition.getByRole("region", { name: "累计档案预览", exact: true });
  await expect(preview).toBeVisible();
  await expect(disposition.getByRole("status")).toHaveText("2 项拟变更 · 1 项证据补充 · 1 项暂缓");
  await expect(preview).toContainText("2026-12-25");
  await expect(preview).toContainText("准备部署手册");
  await expect(preview.getByRole("heading", { name: "暂缓项", exact: true })).toBeVisible();
  await expect(preview).toContainText("安排培训");
  await expect(preview).toContainText("新增来源");
  await expect(preview).toContainText(reviewCommitmentFixture.commitments[0].quote);
  await expect(preview).toContainText("拟补充分配建议");
  const evidenceChange = preview.locator("li").filter({ has: page.getByRole("heading", { name: "发送验收清单 · 补充证据", exact: true }) });
  await expect(evidenceChange.getByText("正式承诺", { exact: true })).toBeVisible();
  await expect(evidenceChange.getByText("预览后承诺", { exact: true })).toBeVisible();
  await expect(evidenceChange.locator("dd").filter({ hasText: "2026-12-20" })).toHaveCount(2);
  await plan.selectOption("");
  await expect(disposition.getByRole("status")).toHaveText("1 项拟变更 · 1 项证据补充 · 1 项暂缓");
  await expect(preview.getByRole("heading", { name: "提供联调计划 · 到期日", exact: true })).toHaveCount(0);
  expect(await api.actionItem.list.query({ customerGroupId: visit.customerGroupId })).toEqual(actionsBefore);
  await plan.selectOption("replace");
  await expect(disposition.getByRole("status")).toHaveText("2 项拟变更 · 1 项证据补充 · 1 项暂缓");

  for (const width of [1440, 1024, 390, 375]) {
    await page.setViewportSize({ width, height: width < 500 ? 844 : 900 });
    await ensureMobileSidebarClosed(page);
    for (const [index, label, oldDate] of [
      [0, "重复", "2026-12-20"],
      [1, "补充", "未记录"],
      [2, "冲突", "2026-12-21"],
      [3, "补充", "无旧值"],
    ] as const) {
      const row = candidates.locator(`[data-candidate-id="commitment:customer:${index}"]`);
      await expect(row.getByText(label, { exact: true })).toBeVisible();
      const values = row.locator("dl dd");
      await expect(values.first()).toContainText(reviewCommitmentFixture.commitments[index].content);
      await expect(values.first()).toContainText(reviewCommitmentFixture.commitments[index].dueDate ?? "未记录");
      await expect(values.nth(1)).toContainText(oldDate);
      if (index < seedCommitmentFixture.commitments.length) {
        await expect(values.nth(1)).toContainText(seedCommitmentFixture.commitments[index].content);
      }
    }
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
    expect(errors).toEqual([]);
    await info.attach(`commitment-comparison-${width}`, {
      body: await candidates.screenshot({ type: "jpeg", quality: 55 }), contentType: "image/jpeg",
    });
    await expect(preview).toBeVisible();
    await info.attach(`commitment-archive-preview-${width}`, {
      body: await preview.screenshot({ type: "jpeg", quality: 55 }), contentType: "image/jpeg",
    });
  }

  await disposition.getByRole("button", { name: "退出预览", exact: true }).click();
  await expect(preview).toBeHidden();
  await expect(plan).toHaveValue("replace");
  await expect(training).toHaveValue("defer");
  await expect(addition).toHaveValue("append");
  await expect(evidence).toHaveValue("attach_evidence");
  const snapshotAfter = await api.visitAnalysis.confirmedCommitments.query(reviewRef);
  expect(snapshotAfter.items).toEqual(snapshotBefore.items);
  expect(snapshotAfter.archiveSnapshotVersion).toBe(snapshotBefore.archiveSnapshotVersion);
  expect(await api.actionItem.list.query({ customerGroupId: visit.customerGroupId })).toEqual(actionsBefore);
  const callsBeforeRefresh = (await (await page.request.get("/__test__/material-model-calls")).json()).calls as number;
  await page.reload();
  await expect(candidates.locator('[data-candidate-id="commitment:customer:0"]').getByText("重复", { exact: true })).toBeVisible();
  await expect(candidates.locator('[data-candidate-id="commitment:customer:3"]').getByText("无旧值", { exact: true })).toBeVisible();
  await expect(disposition.getByRole("combobox")).toHaveCount(4);
  for (const control of [plan, training, addition, evidence]) await expect(control).toHaveValue("");
  await expect(preview).toBeHidden();
  expect((await api.visitAnalysis.confirmedCommitments.query(reviewRef)).items).toEqual(snapshotBefore.items);
  expect(await api.actionItem.list.query({ customerGroupId: visit.customerGroupId })).toEqual(actionsBefore);
  expect(await api.candidate.inbox.query({ customerGroupId: visit.customerGroupId, sourceVisitId: visit.visitId, status: "pending", limit: 50 })).toEqual(pendingReview);
  expect((await (await page.request.get("/__test__/material-model-calls")).json()).calls).toBe(callsBeforeRefresh);
  // #224: a malformed date on an independent new commitment must never look like a safe supplement.
  await page.getByRole("tab", { name: "沟通与行动", exact: true }).click();
  const newDate = page.getByRole("textbox", { name: "拜访承诺 / 客户承诺 / 第 4 项 / 截止日期", exact: true });
  await newDate.fill("2026-02-30");
  const invalidRow = candidates.locator('[data-candidate-id="commitment:customer:3"]');
  for (const width of [1440, 1024, 390, 375]) {
    await page.setViewportSize({ width, height: width < 500 ? 844 : 900 });
    await ensureMobileSidebarClosed(page);
    await expect(invalidRow.getByText("待核对", { exact: true })).toBeVisible();
    await expect(invalidRow).toContainText("到期日需要人工核对");
    await expect(invalidRow.getByText("无旧值", { exact: true })).toHaveCount(0);
    await expect(invalidRow.locator("dl dd").first()).toContainText("2026-02-30");
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
    expect(errors).toEqual([]);
    await info.attach(`commitment-invalid-date-${width}`, {
      body: await invalidRow.screenshot({ type: "jpeg", quality: 55 }), contentType: "image/jpeg",
    });
  }
  expect(await api.actionItem.list.query({ customerGroupId: visit.customerGroupId })).toEqual(actionsBefore);
  await newDate.fill(reviewCommitmentFixture.commitments[3].dueDate!);
  await expect(invalidRow.getByText("无旧值", { exact: true })).toBeVisible();
  // Reuse this exact two-round fixture for the #352 formal adoption path.
  await page.getByRole("tab", { name: "沟通与行动", exact: true }).click();
  const finalContent = "准备部署手册与验收说明";
  await page.getByRole("textbox", { name: "拜访承诺 / 客户承诺 / 第 4 项 / 内容", exact: true }).fill(finalContent);
  await page.getByRole("textbox", { name: "拜访承诺 / 客户承诺 / 第 2 项 / 截止日期", exact: true }).fill("2026-12-26");
  await plan.selectOption("replace");
  await training.selectOption("defer");
  await addition.selectOption("append");
  await evidence.selectOption("attach_evidence");
  await disposition.getByRole("button", { name: "预览档案变更", exact: true }).click();
  await expect(preview).toContainText(finalContent);
  await expect(preview).toContainText("2026-12-26");
  const submissions: unknown[] = [];
  const responses: { ordinal: number; status: number; body: unknown }[] = [];
  const adopted = page.getByRole("status").filter({ hasText: "已采用 3 项，暂缓 1 项" });
  try {
    await page.route(/\/api\/trpc\/candidate\.reviewCommitments(?:\?|$)/u, async route => {
      const body = commitmentReviewInput.parse(route.request().postDataJSON()[0].json);
      const ordinal = submissions.push(body);
      const response = await route.fetch();
      const payload: unknown = await response.json();
      responses.push({ ordinal, status: response.status(), body: payload });
      expect(response.ok()).toBe(true);
      expect(payload).toMatchObject([{ result: { data: { json: {
        success: true, summaryId: reviewRef.summaryId, decisions: expect.any(Array),
      } } } }]);
      if (ordinal === 1) await route.abort("failed");
      else await route.fulfill({ response });
    });
    expectedNetworkFailure = true;
    await page.getByRole("button", { name: "确认采用并保存", exact: true }).click();
    await expect(page.getByRole("alert").filter({ hasText: "原采用请求和核对草稿已保留" })).toBeVisible();
    const retry = page.getByRole("button", { name: "核对原采用请求", exact: true });
    await expect(retry).toBeVisible();
    await expect(retry).toBeEnabled();
    expect(submissions).toHaveLength(1);
    await page.reload();
    await retry.click();
    await expect(adopted).toBeVisible();
    expect(submissions).toHaveLength(2);
    expect(submissions[1]).toEqual(submissions[0]);
    expectedNetworkFailure = false;
  } catch (failure) {
    console.error("commitment adoption diagnostic", JSON.stringify({ requestCount: submissions.length,
      responses: responses.slice(0, 3), alerts: (await page.getByRole("alert").allTextContents()).slice(0, 5),
      statuses: (await page.getByRole("status").allTextContents()).slice(0, 5),
    }).slice(0, 12000));
    await info.attach("commitment-adoption-failure", {
      body: await page.screenshot({ type: "jpeg", quality: 55 }), contentType: "image/jpeg",
    });
    throw failure;
  }
  const formal = await api.actionItem.list.query({ customerGroupId: visit.customerGroupId });
  expect(formal).toHaveLength(4);
  expect(formal.find(item => item.content === "提供联调计划")?.dueDate).toBe("2026-12-26");
  expect(formal.find(item => item.content === "安排培训")?.dueDate).toBe("2026-12-21");
  expect(formal.find(item => item.content === "发送验收清单")?.dueDate).toBe("2026-12-20");
  expect(formal.find(item => item.content === finalContent)?.dueDate).toBe(reviewCommitmentFixture.commitments[3].dueDate);
  expect(formal.some(item => item.content === "准备部署手册")).toBe(false);
  const decisions = await api.candidate.materialCandidates.query(reviewRef);
  expect(decisions.items.filter(item => item.status === "accepted")).toHaveLength(3);
  expect(decisions.items.filter(item => item.decision === "defer")).toHaveLength(1);
  for (const width of [1440, 1024, 390, 375]) {
    await page.setViewportSize({ width, height: width < 500 ? 844 : 900 });
    await ensureMobileSidebarClosed(page);
    await adopted.scrollIntoViewIfNeeded();
    await expect(adopted).toBeInViewport();
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
    await info.attach(`commitment-adopted-${width}`, {
      body: await page.screenshot({ type: "jpeg", quality: 50 }), contentType: "image/jpeg",
    });
  }
  const cumulativePath = `/#/customers/${encodeURIComponent(name)}?${new URLSearchParams({ groupId: String(saved.customerGroupId), view: "overview" })}`;
  await page.goto(cumulativePath);
  const cumulative = page.getByRole("region", { name: "客户累计承诺", exact: true });
  await expect(cumulative).toContainText(finalContent);
  await expect(cumulative.locator("article")).toHaveCount(4);
  await page.reload();
  await expect(cumulative).toContainText(finalContent);
  for (const width of [1440, 1024, 390, 375]) {
    await page.setViewportSize({ width, height: width < 500 ? 844 : 900 });
    await ensureMobileSidebarClosed(page);
    await cumulative.scrollIntoViewIfNeeded();
    await expect(cumulative).toBeInViewport();
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
    await info.attach(`commitment-cumulative-${width}`, {
      body: await cumulative.screenshot({ type: "jpeg", quality: 55 }), contentType: "image/jpeg",
    });
  }
  const another = await browser.newContext({ baseURL: new URL(page.url()).origin });
  try {
    const otherPage = await another.newPage();
    await loginProjectUser(otherPage);
    await otherPage.goto(cumulativePath);
    await expect(otherPage.getByRole("region", { name: "客户累计承诺", exact: true })).toContainText(finalContent);
    expect(await projectApi(otherPage).actionItem.confirmedArchive.query({ groupId: visit.customerGroupId }))
      .toEqual(await api.actionItem.confirmedArchive.query({ groupId: visit.customerGroupId }));
  } finally { await another.close(); }
  const third = await api.visitAnalysis.appendVisitMaterials.mutate({
    ...visit, submissionId: crypto.randomUUID(), content: "第三批合成材料，原承诺仍引用第二批。",
  });
  expect(third.version).toBeGreaterThan(reviewRef.version);
  const addedItem = cumulative.locator("article").filter({ has: page.getByText(finalContent, { exact: true }) });
  await addedItem.getByRole("button", { name: `查看材料版本 ${reviewRef.version} 来源`, exact: true }).click();
  const sourceDialog = page.getByRole("dialog", { name: "承诺采用来源", exact: true });
  await expect(sourceDialog.locator("mark")).toHaveText(reviewCommitmentFixture.commitments[3].quote);
  await expect(sourceDialog).toContainText(`材料版本 ${reviewRef.version}`);
  await sourceDialog.locator("summary").filter({ hasText: "查看当时分析原结果" }).click();
  await expect(sourceDialog.locator("pre")).toContainText("准备部署手册");
  await info.attach("commitment-fixed-source-after-append", {
    body: await sourceDialog.screenshot({ type: "jpeg", quality: 55 }), contentType: "image/jpeg",
  });
  await page.keyboard.press("Escape");
  expect(await api.customer.listByName.query({ name })).toHaveLength(1);
  expect((await (await page.request.get("/__test__/material-model-calls")).json()).calls).toBe(callsBeforeRefresh);

  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
  expect(errors).toEqual([]);
});

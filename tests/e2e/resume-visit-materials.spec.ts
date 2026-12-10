// Client contract coverage adapted from Leoooolily's fa08230e browser scenario.
// Real customer setup; the new material/model boundary is controlled while its
// shared production bootstrap and knowledge-pack host are integrated separately.
import { expect, test } from "@playwright/test";
import { loginProjectUser, projectApi } from "../support/projectBrowser";
import { organizeVisitMaterialInput } from "../../contracts/visitMaterialOrganization";

for (const width of [1440, 390]) {
  test(`restores an exact material version, refreshes and explicitly retries at ${width}px`, async ({ page }, testInfo) => {
    const errors: string[] = [];
    page.on("pageerror", error => errors.push(error.message));
    page.on("console", event => { if (event.type() === "error") errors.push(event.text()); });
    await page.setViewportSize({ width, height: width === 1440 ? 900 : 844 });
    await loginProjectUser(page);
    const api = projectApi(page);
    const name = `虚构材料恢复 ${width} ${Date.now()}`;
    const saved = await api.customer.saveVisitMaterials.mutate({ submissionId: crypto.randomUUID(), newCustomerName: name, content: "第一版原文，客户同意提供清单。", visitPurpose: "版本核对" });
    if (width === 390) await page.addInitScript(() => {
      // Non-secure/older clients can lack randomUUID; use the existing business
      // ID compatibility helper, never a new credential/randomness mechanism.
      Object.defineProperty(globalThis.crypto, "randomUUID", { value: undefined, configurable: true });
    });
    const writes: Record<string, unknown>[] = [];
    let canOrganize = true;
    let state: "pending" | "failed" | "done" = "pending";
    const versionRow = (batchId: number, version: number) => ({ batchId, version, fileName: `合成版本${version}.txt`, participants: "虚构参与人", status: version === 1 ? state : "pending", taskId: version === 1 && state !== "pending" ? 540 : null, taskVersion: state === "failed" ? 3 : 8, progress: 0, resultId: version === 1 && state === "done" ? 7890 : null });

    await page.route(/\/api\/trpc\/[^?]*visitAnalysis\.(materialOrganizationAvailability|listMaterialBatches|getMaterialBatch|organizeMaterialBatch|materialResult)/, async route => {
      const url = new URL(route.request().url());
      const procedures = url.pathname.split("/").at(-1)!.split(",");
      const input = route.request().method() === "POST" ? route.request().postDataJSON() : JSON.parse(url.searchParams.get("input") ?? "{}");
      if (route.request().method() === "POST") {
        if (!procedures.every(procedure => procedure === "visitAnalysis.organizeMaterialBatch")) throw new Error("Unexpected mutation batch in material fixture");
        const response = procedures.map((_procedure, index) => {
          writes.push(organizeVisitMaterialInput.parse(input[index].json)); state = writes.length === 1 ? "failed" : "done";
          return { result: { data: { json: { taskId: 540, taskVersion: state === "failed" ? 3 : 8, done: false } } } };
        });
        await route.fulfill({ status: 200, json: response });
        return;
      }
      const upstream = await route.fetch();
      const response = await upstream.json();
      for (const [index, procedure] of procedures.entries()) {
        const ref = input[index]?.json;
        let data: unknown;
        if (procedure === "visitAnalysis.materialOrganizationAvailability") data = { available: true };
        if (procedure === "visitAnalysis.listMaterialBatches") data = { canOrganize, canReview: canOrganize, batches: [
          { batchId: 10, versions: [versionRow(10, 3), versionRow(10, 1)] },
          { batchId: 20, versions: [versionRow(20, 2)] },
        ] };
        if (procedure === "visitAnalysis.getMaterialBatch") data = {
          ...ref, ...versionRow(ref.batchId, ref.version), canOrganize, canReview: canOrganize,
          content: ref.version === 1 ? "第一版原文，客户同意提供清单。" : ref.version === 2 ? "第二批独立资料。" : "第一批的修订稿。",
        };
        if (procedure === "visitAnalysis.materialResult") data = {
          summaryId: 7890, taskId: 540, visitId: saved.visitId, customerGroupId: saved.customerGroupId,
          batchId: 10, materialVersion: 1, analysisVersion: 1, createdAt: null, canReview: canOrganize,
          summary: { customerSnapshot: "只属于第一版的整理结果", newNeeds: [], attitudeChanges: [], riskSignals: [], stageSuggestion: "核对", commitments: { byUs: [], byCustomer: [{ content: "提供清单", evidence: { quote: "客户同意提供清单。" }, dueDate: null, suggestedRole: "sales", suggestedPriority: "normal", suggestionReason: "合成验证", existingItemId: null }] } }, delta: null,
          candidates: [{ id: "commitment:customer:0", category: "commitment", owner: "customer", dueDate: null, content: "提供清单", evidence: { materialVersion: 1, quote: "客户同意提供清单。", start: 6, end: 15 } }],
        };
        if (data !== undefined) response[index] = { result: { data: { json: data } } };
      }
      // Only the above new procedures are substituted. Existing customer and
      // permission responses in a tRPC batch retain their real payloads.
      await route.fulfill({ response: upstream, status: 200, json: response });
    });

    await page.goto(`/#/customers/${encodeURIComponent(name)}?groupId=${saved.customerGroupId}&view=visits&visit=${saved.slug}`);
    await page.getByRole("button", { name: /查看材料与整理.*版本 2/ }).click();
    await expect(page.getByRole("region", { name: "登记版本 2 原文" })).toHaveText("第二批独立资料。");
    const exactPath = page.url();
    await page.reload();
    await expect(page).toHaveURL(exactPath);
    await expect(page.getByRole("region", { name: "登记版本 2 原文" })).toHaveText("第二批独立资料。");
    expect(writes).toEqual([]);
    await page.getByRole("button", { name: /查看材料与整理.*版本 1/ }).click();
    await expect(page.getByRole("region", { name: "登记版本 1 原文" })).toHaveText("第一版原文，客户同意提供清单。");
    await page.getByRole("button", { name: "开始整理这版原文", exact: true }).click();
    await expect(page.getByRole("alert")).toContainText("整理失败");
    await page.getByRole("button", { name: "重新整理这版原文", exact: true }).click();
    await expect(page.getByRole("region", { name: "本版整理结果" })).toContainText("只属于第一版的整理结果");
    expect(writes).toHaveLength(2);
    expect(writes[0]).toMatchObject({ customerGroupId: saved.customerGroupId, visitId: saved.visitId, batchId: 10, version: 1 });
    expect(writes[1]).toMatchObject({ customerGroupId: saved.customerGroupId, visitId: saved.visitId, batchId: 10, version: 1, expectedTaskVersion: 3 });
    expect(writes[0].requestId).toBe(writes[1].requestId);
    expect(await api.customer.listByName.query({ name })).toHaveLength(1);
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(width);
    const card = page.getByRole("heading", { name: "材料批次", exact: true }).locator("../..");
    await testInfo.attach(`material-version-${width}`, { body: await card.screenshot({ type: "jpeg", quality: 20 }), contentType: "image/jpeg" });

    canOrganize = false;
    await page.reload();
    await expect(page.getByText("当前账号可以查看原文，无权发起整理。", { exact: true })).toBeVisible();
    await page.getByRole("button", { name: /查看材料与整理.*版本 2/ }).click();
    await expect(page.getByRole("region", { name: "登记版本 2 原文" })).toHaveText("第二批独立资料。");
    await expect(page.getByRole("button", { name: "开始整理这版原文", exact: true })).toHaveCount(0);
    expect(writes).toHaveLength(2);
    expect(errors).toEqual([]);
  });
}

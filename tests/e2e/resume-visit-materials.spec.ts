import { expect, test } from "@playwright/test";
import { loginProjectUser, projectApi } from "../support/projectBrowser";

test("opens an exact registered version, retries that version and opens its review", async ({ page }) => {
  await loginProjectUser(page);
  const api = projectApi(page);
  const customerName = `虚构继续整理-${Date.now()}`;
  const { customerGroupId, visitId } = await api.customer.saveVisitMaterials.mutate({
    submissionId: crypto.randomUUID(),
    newCustomerName: customerName,
    visitNumber: 1,
    visitPurpose: "技术交流",
    content: "第一次登记的脱敏原文。",
  });
  const secondOriginal = "后续登记的不同原文。";
  const secondVersion = 2;
  const summaryId = 7890;
  const conflictMessage = "已有相同的行动项，请刷新后核对";
  const requests: unknown[] = [];
  const reviewRequests: unknown[] = [];
  const candidateRequests: unknown[] = [];
  let canOrganize = true;
  let status: "pending" | "failed" | "done" = "pending";

  // The isolated browser does not invoke a model. Drive failure and success at the tRPC boundary.
  await page.route("**/api/trpc/visitAnalysis.organizeMaterialBatch*", async route => {
    requests.push(route.request().postDataJSON()["0"].json);
    status = requests.length === 1 ? "failed" : "done";
    await route.fulfill({ json: [{ result: { data: { json: { taskId: 540 } } } }] });
  });
  await page.route("**/api/trpc/candidate.accept*", route => route.fulfill({
    status: 409,
    json: [{ error: { json: { message: conflictMessage, code: -32009, data: { code: "CONFLICT", httpStatus: 409 } } } }],
  }));
  await page.route(/\/api\/trpc\/[^?]*(visitAnalysis\.(listMaterialBatches|getMaterialBatch|latest)|candidate\.inbox)/, async route => {
    const url = new URL(route.request().url());
    const procedures = url.pathname.split("/").at(-1)!.split(",");
    const inputs = JSON.parse(url.searchParams.get("input") ?? "{}");
    const upstream = await route.fetch();
    const response = await upstream.json();
    for (const [index, procedure] of procedures.entries()) {
      const input = inputs[index]?.json;
      let result;
      if (procedure === "visitAnalysis.listMaterialBatches") {
        result = {
          canOrganize,
          batches: [
            { version: 1, fileName: "初稿.txt", status },
            { version: secondVersion, fileName: "修订.txt", status: "pending" },
          ],
        };
      } else if (procedure === "visitAnalysis.getMaterialBatch") {
        const first = input.version === 1;
        result = {
          version: input.version,
          content: first ? "第一次登记的脱敏原文。" : secondOriginal,
          fileName: first ? "初稿.txt" : "修订.txt",
          participants: "客户甲",
          canOrganize,
          canReview: canOrganize,
          status: first ? status : "pending",
          progress: 0,
          resultId: first && status === "done" ? summaryId : null,
        };
      } else if (procedure === "visitAnalysis.latest" && input?.summaryId === summaryId) {
        reviewRequests.push(input);
        result = {
          found: true, id: summaryId, confirmState: "ai_generated",
          summary: { customerSnapshot: "仅第一版的核对结果" }, delta: null, stale: false,
        };
      } else if (procedure === "candidate.inbox" && input?.sourceSummaryId === summaryId) {
        candidateRequests.push(input);
        result = { items: [{
          id: 417, version: 1, operation: "create", evidenceQuote: "第一次登记的脱敏原文。",
          payload: { owner: "customer", content: "提供验收清单", dueDate: null, suggestedPriority: null },
        }] };
      }
      if (result) response[index] = { result: { data: { json: result } } };
    }
    await route.fulfill({ response: upstream, json: response });
  });

  await page.goto(`/#/customers/${encodeURIComponent(customerName)}`);
  const oldBatch = page.getByRole("listitem").filter({ hasText: "初稿.txt" });
  const newBatch = page.getByRole("listitem").filter({ hasText: "修订.txt" });
  await newBatch.getByRole("button", { name: "继续整理（第 2 版）" }).click();
  await expect(newBatch.getByRole("region", { name: "登记原文" })).toHaveText(secondOriginal);
  await newBatch.getByRole("button", { name: "收起材料（第 2 版）" }).click();
  expect(requests).toEqual([]);

  await oldBatch.getByRole("button", { name: "继续整理（第 1 版）" }).click();
  await expect(oldBatch.getByRole("region", { name: "登记原文" })).toHaveText("第一次登记的脱敏原文。");
  await oldBatch.getByRole("button", { name: "开始整理" }).click();
  await expect(oldBatch.getByRole("alert")).toContainText("整理失败");
  await oldBatch.getByRole("button", { name: "收起材料（第 1 版）" }).click();
  await oldBatch.getByRole("button", { name: "继续整理（第 1 版）" }).click();
  await oldBatch.getByRole("button", { name: "重新整理" }).click();
  await expect(oldBatch.getByRole("heading", { name: "核对本批整理结果" })).toBeFocused();
  await expect(oldBatch.getByText("仅第一版的核对结果")).toBeVisible();
  await expect(oldBatch.getByRole("button", { name: "开始整理" })).toHaveCount(0);
  expect(requests).toEqual([{ customerGroupId, visitId, version: 1 }, { customerGroupId, visitId, version: 1 }]);
  expect(reviewRequests).toContainEqual({ customerId: visitId, summaryId });
  await expect.poll(() => candidateRequests).toContainEqual({
    sourceVisitId: visitId, sourceSummaryId: summaryId, status: "pending", limit: 20,
  });
  await oldBatch.getByRole("button", { name: "接受", exact: true }).click();
  await expect(oldBatch.getByRole("alert")).toContainText(conflictMessage);
  expect(await api.customer.listByName.query({ name: customerName })).toHaveLength(1);

  canOrganize = false;
  await page.reload();
  await expect(page.getByText("当前账号无权发起整理。", { exact: true })).toBeVisible();
  await newBatch.getByRole("button", { name: "查看材料（第 2 版）" }).click();
  await expect(newBatch.getByRole("region", { name: "登记原文" })).toHaveText(secondOriginal);
  await expect(newBatch.getByRole("button", { name: "开始整理" })).toHaveCount(0);
  expect(requests).toHaveLength(2);
});

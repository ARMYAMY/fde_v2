import { beforeEach, describe, expect, it, vi } from "vitest";
import { TRPCError } from "@trpc/server";
const mocks = vi.hoisted(() => ({
  user: vi.fn(), contract: vi.fn(), confirmation: vi.fn(),
  docx: vi.fn(() => Buffer.from("PK-test")), pdf: vi.fn(async () => Buffer.from("%PDF-test")),
}));
vi.mock("../context", () => ({ getSessionUserFromRequest: mocks.user }));
vi.mock("../services/quoteContractService", () => ({ getQuoteContract: mocks.contract }));
vi.mock("../services/quoteConfirmationService", () => ({ loadQuoteConfirmation: mocks.confirmation, publishedDocument: (doc: unknown) => doc }));
vi.mock("../services/quoteContractDocx", () => ({ buildContractDocx: mocks.docx }));
vi.mock("../services/quoteContractPdf", () => ({ buildContractPdf: mocks.pdf }));
vi.mock("../services/quoteConfirmationDocx", () => ({ buildConfirmationDocx: mocks.docx }));
vi.mock("../services/quoteConfirmationPdf", () => ({ buildConfirmationPdf: mocks.pdf }));
vi.mock("../services/quoteConfirmationMail", () => ({ MAIL_ATTACHMENT_META: { pdf: { extension: "pdf", mime: "application/pdf" }, docx: { extension: "docx", mime: "application/vnd.openxmlformats-officedocument.wordprocessingml.document" } } }));
vi.mock("../services/quoteAccess", () => ({ assertQuoteReadable: vi.fn(async () => undefined) }));
import { quoteContractRoutes } from "./quoteContract";
import { quoteConfirmationRoutes } from "./quoteConfirmation";
let userId = 10000;
beforeEach(() => {
  vi.clearAllMocks();
  mocks.user.mockResolvedValue({ id: ++userId, role: "user" });
  const doc = { contractNo: "CT-20261117-0001", customerName: "某客户", quoteNo: "SZKT-20261117-0001", summary: { revisionNo: 1 } };
  mocks.contract.mockResolvedValue(doc); mocks.confirmation.mockResolvedValue(doc);
});
describe.each([["contract", quoteContractRoutes], ["confirmation", quoteConfirmationRoutes]] as const)("%s download boundary", (_name, routes) => {
  it("requires authentication before reading data", async () => {
    mocks.user.mockResolvedValue(null);
    expect((await routes.request("/1/pdf")).status).toBe(401);
    expect(mocks.contract).not.toHaveBeenCalled(); expect(mocks.confirmation).not.toHaveBeenCalled();
  });
  it("rejects partial IDs before rendering", async () => {
    expect((await routes.request("/1junk/pdf")).status).toBe(400);
    expect(mocks.pdf).not.toHaveBeenCalled();
  });
  it("maps not-found and approval errors to correct HTTP status", async () => {
    for (const [code, status] of [["NOT_FOUND", 404], ["PRECONDITION_FAILED", 412]] as const) {
      mocks.contract.mockRejectedValue(new TRPCError({ code })); mocks.confirmation.mockRejectedValue(new TRPCError({ code }));
      expect((await routes.request("/1/pdf")).status).toBe(status);
    }
    expect(mocks.pdf).not.toHaveBeenCalled();
  });
  it("returns only buffer contents with private no-store headers", async () => {
    const response = await routes.request("/1/pdf");
    expect(response.status).toBe(200);
    expect(await response.text()).toBe("%PDF-test");
    expect(response.headers.get("cache-control")).toBe("no-store");
    expect(response.headers.get("x-content-type-options")).toBe("nosniff");
    if (_name === "contract") expect(mocks.contract).toHaveBeenCalledWith(expect.anything(), 1, true);
  });
});

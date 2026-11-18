import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  user: vi.fn(),
  detail: vi.fn(),
  pdf: vi.fn(async () => Buffer.from("%PDF-quote")),
  company: vi.fn(() => ({ fullName: "FDE 技术交付中心", website: "", defaultOwnerPhone: "", defaultOwnerEmail: "" })),
}));

vi.mock("../context", () => ({ getSessionUserFromRequest: mocks.user }));
vi.mock("../services/quoteService", () => ({ getQuoteDetail: mocks.detail }));
vi.mock("../services/quotePdf", () => ({ buildQuotePdf: mocks.pdf }));
vi.mock("../services/companyProfile", () => ({ getCompanyProfile: mocks.company }));

import { quoteDocumentRoutes } from "./quoteDocument";

const ownerId = 41;

function quoteDetail(overrides: { canExport?: boolean; ownerUserId?: number } = {}) {
  return {
    quote: {
      id: 7,
      quoteNo: "SZKT-20261118-0001",
      title: "动物医院一体化交付",
      customerName: "浙江大学动物医院",
      ownerUserId: overrides.ownerUserId ?? ownerId,
      ownerName: "local dev",
      ownerUsername: "devlocal",
      presentationJson: {},
      currentRevisionNo: 0,
      createdAt: "2026-11-18T00:00:00.000Z",
    },
    currentRevision: {
      revisionNo: 0,
      priceBookVersion: 2,
      breakdownJson: { config: { mode: "project", taxMode: "exclusive" }, lines: [], totals: {}, priceBookVersion: 2 },
      approvalGate: { canExport: overrides.canExport ?? true, costUnknown: false, requiresApproval: false, approved: true, reasons: [] },
    },
    revisions: [],
    events: [],
  };
}

beforeEach(() => {
  vi.clearAllMocks();
  mocks.user.mockResolvedValue({ id: ownerId, role: "user", username: "devlocal", displayName: null });
  mocks.detail.mockResolvedValue(quoteDetail());
});

describe("quote document PDF route", () => {
  it("requires authentication before reading a quote", async () => {
    mocks.user.mockResolvedValue(null);
    expect((await quoteDocumentRoutes.request("/7/pdf")).status).toBe(401);
    expect(mocks.detail).not.toHaveBeenCalled();
  });

  it("rejects invalid quote ids, versions and formats before rendering", async () => {
    for (const url of ["/0/pdf", "/7junk/pdf", "/7/docx"]) {
      expect((await quoteDocumentRoutes.request(url)).status).toBe(400);
    }
    expect((await quoteDocumentRoutes.request("/7/pdf?revisionNo=-1")).status).toBe(400);
    expect(mocks.pdf).not.toHaveBeenCalled();
  });

  it("only lets the owner or an admin export the quote", async () => {
    mocks.user.mockResolvedValue({ id: 99, role: "user", username: "other", displayName: null });
    expect((await quoteDocumentRoutes.request("/7/pdf?revisionNo=0")).status).toBe(403);
    expect(mocks.pdf).not.toHaveBeenCalled();
    mocks.user.mockResolvedValue({ id: 99, role: "admin", username: "admin", displayName: null });
    expect((await quoteDocumentRoutes.request("/7/pdf?revisionNo=0")).status).toBe(200);
  });

  it("blocks revisions that fail the approval gate", async () => {
    mocks.detail.mockResolvedValue(quoteDetail({ canExport: false }));
    expect((await quoteDocumentRoutes.request("/7/pdf?revisionNo=0")).status).toBe(412);
    expect(mocks.pdf).not.toHaveBeenCalled();
  });

  it("returns the PDF bytes with an attachment filename", async () => {
    const response = await quoteDocumentRoutes.request("/7/pdf?revisionNo=0&mode=man_day");
    expect(response.status).toBe(200);
    expect(response.headers.get("content-type")).toContain("application/pdf");
    expect(response.headers.get("content-disposition")).toContain("filename*=UTF-8''");
    expect(response.headers.get("content-disposition")).toContain(encodeURIComponent("SZKT-20261118-0001-报价单.pdf"));
    expect(await response.text()).toBe("%PDF-quote");
    expect(mocks.pdf).toHaveBeenCalledWith(expect.objectContaining({ revisionNo: 0, mode: "man_day" }));
  });
});

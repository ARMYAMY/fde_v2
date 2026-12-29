import { describe, expect, it } from "vitest";
import { createTransferTickets, type TransferClaim } from "../../api/core/project/libraryTransferTickets";
import { sameOriginal, verifiedMetadata } from "../../domain/project/libraryTransfer";
import { libraryFileLimit } from "../../contracts/libraryUpload";

const claim: TransferClaim = {
  userId: 9, tokenId: 23, requestOperationId: 12,
  original: { projectId: 7, sourceDocumentId: 6, version: 0, projectVersion: 4,
    membershipId: 5, storageKey: "7/synthetic.txt", fileName: "合成.txt", fileSize: 1,
    fileSha256: "a".repeat(64) },
};

describe("one-time project original tickets", () => {
  it("binds both identities, burns once, and loses outstanding tickets on restart", () => {
    const book = createTransferTickets();
    const { ticket } = book.issue(claim)!;
    expect(ticket).toMatch(/^[A-Za-z0-9_-]{43}$/);
    expect(Buffer.from(ticket, "base64url")).toHaveLength(32);
    expect(createTransferTickets().take(ticket, claim)).toBeNull();
    expect(book.take(ticket, { ...claim, userId: 11 })).toBeNull();
    expect(book.take(ticket, { ...claim, tokenId: 24 })).toBeNull();
    expect(book.take(ticket, claim)).toEqual(claim);
    expect(book.take(ticket, claim)).toBeNull();
    const revoked = book.issue(claim)!;
    revoked.revoke();
    expect(book.take(revoked.ticket, claim)).toBeNull();
  });

  it("refuses at the exact 60s boundary, including when the wall clock has not moved", () => {
    let now = 10;
    const book = createTransferTickets(() => now);
    const first = book.issue(claim)!, second = book.issue(claim)!;
    now += 59_999;
    expect(book.take(first.ticket, claim)).toEqual(claim);
    now += 1;
    expect(book.take(second.ticket, claim)).toBeNull();
  });

  it("limits outstanding tickets per token and process, reclaiming expired entries", () => {
    let now = 0;
    const book = createTransferTickets(() => now);
    for (let tokenId = 1; tokenId <= 128; tokenId++) {
      for (let j = 0; j < 4; j++) expect(book.issue({ ...claim, tokenId })).not.toBeNull();
      expect(book.issue({ ...claim, tokenId })).toBeNull();
    }
    expect(book.issue({ ...claim, tokenId: 129 })).toBeNull();
    now = 60_000;
    expect(book.issue(claim)).not.toBeNull();
  });

  it("holds one slot per user, two overall, and a stale release cannot free a later slot", () => {
    const book = createTransferTickets();
    const release = book.acquire(1)!;
    expect(book.acquire(1)).toBeNull();
    const other = book.acquire(2)!;
    expect(book.acquire(3)).toBeNull();
    release();
    const replacement = book.acquire(1)!;
    release();
    expect(book.acquire(1)).toBeNull();
    other();
    replacement();
    expect(book.acquire(3)).toBeTypeOf("function");
  });

  it("requires all version and ownership fields even for identical bytes", () => {
    const { original } = claim;
    expect(sameOriginal(original, { ...original })).toBe(true);
    for (const change of [
      { projectId: 8 }, { sourceDocumentId: 7 }, { version: 2 }, { membershipId: null },
      { projectVersion: 5 }, { storageKey: "7/new.txt" }, { fileName: "改名.txt" },
      { fileSize: 2 }, { fileSha256: "b".repeat(64) },
    ]) expect(sameOriginal(original, { ...original, ...change })).toBe(false);
  });

  it("does not guess missing, malformed or oversized metadata", () => {
    const metadata = { originalFileName: "方案 #1.TxT", fileSize: libraryFileLimit, fileSha256: "A".repeat(64) };
    expect(verifiedMetadata(metadata)).toMatchObject({ fileName: metadata.originalFileName });
    for (const patch of [
      { fileSha256: null }, { fileSha256: "bad" }, { fileSize: libraryFileLimit + 1 },
      { fileSize: 0 }, { fileSize: null }, { originalFileName: null }, { originalFileName: "bad.exe" },
      { originalFileName: "hybrid.txt\n" }, { originalFileName: "../private.txt" },
    ]) expect(verifiedMetadata({ ...metadata, ...patch })).toBeNull();
  });
});

import { describe, expect, it } from "vitest";
import { hasValidSignature } from "./projectFiles";

describe("project file signature validation", () => {
  it("accepts supported file signatures", () => {
    expect(hasValidSignature(".pdf", new Uint8Array([0x25, 0x50, 0x44, 0x46]))).toBe(true);
    expect(hasValidSignature(".png", new Uint8Array([0x89, 0x50, 0x4e, 0x47]))).toBe(true);
    expect(hasValidSignature(".jpg", new Uint8Array([0xff, 0xd8, 0xff]))).toBe(true);
    expect(hasValidSignature(".docx", new Uint8Array([0x50, 0x4b, 0x03, 0x04]))).toBe(true);
    expect(hasValidSignature(".xlsx", new Uint8Array([0x50, 0x4b, 0x03, 0x04]))).toBe(true);
    expect(hasValidSignature(".pptx", new Uint8Array([0x50, 0x4b, 0x03, 0x04]))).toBe(true);
    expect(hasValidSignature(".xls", new Uint8Array([0xd0, 0xcf, 0x11, 0xe0]))).toBe(true);
    expect(hasValidSignature(".webp", new Uint8Array([0x52,0x49,0x46,0x46,0,0,0,0,0x57,0x45,0x42,0x50]))).toBe(true);
  });

  it("rejects renamed or unsupported content", () => {
    expect(hasValidSignature(".pdf", new Uint8Array([0x50, 0x4b, 0x03, 0x04]))).toBe(false);
    expect(hasValidSignature(".png", new Uint8Array([0xff, 0xd8, 0xff]))).toBe(false);
    expect(hasValidSignature(".exe", new Uint8Array([0x4d, 0x5a]))).toBe(false);
  });
});

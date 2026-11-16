import { afterEach, describe, expect, it, vi } from "vitest";
import { createBusinessId } from "../src/lib/businessId";
const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
afterEach(() => vi.unstubAllGlobals());
describe("business ID compatibility", () => {
  it("uses native randomUUID with its crypto receiver", () => {
    const crypto = { randomUUID() { expect(this).toBe(crypto); return "native-id"; } };
    vi.stubGlobal("crypto", crypto);
    expect(createBusinessId()).toBe("native-id");
  });
  it("uses getRandomValues without randomUUID and sets RFC4122 version/variant", () => {
    const crypto = { getRandomValues: vi.fn(function (this: unknown, bytes: Uint8Array) { expect(this).toBe(crypto); bytes.fill(255); return bytes; }) };
    vi.stubGlobal("crypto", crypto);
    expect(createBusinessId()).toBe("ffffffff-ffff-4fff-bfff-ffffffffffff");
    expect(crypto.getRandomValues).toHaveBeenCalledOnce();
  });
  it.each([undefined, {}])("handles missing crypto capabilities: %s", crypto => {
    vi.stubGlobal("crypto", crypto);
    const ids = Array.from({ length: 1000 }, createBusinessId);
    expect(ids.every(id => uuid.test(id))).toBe(true);
    expect(new Set(ids).size).toBe(ids.length);
  });
});

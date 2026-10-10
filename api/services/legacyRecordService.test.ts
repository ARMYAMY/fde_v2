import { describe, expect, it } from "vitest";
import { assertMatchingCustomer } from "./legacyRecordService";

describe("legacy record assignment policy", () => {
  it("accepts a source and project from the same customer", () => {
    expect(() => assertMatchingCustomer(7, 7)).not.toThrow();
  });

  it("rejects cross-customer assignment", () => {
    expect(() => assertMatchingCustomer(7, 8)).toThrow("不属于同一客户");
  });
});

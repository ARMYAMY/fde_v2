import { describe, expect, it } from "vitest";
import { nextAccountStatus } from "./accountLifecycle";

describe("account lifecycle", () => {
  it("allows only the documented transitions", () => {
    expect(nextAccountStatus("approve", "pending")).toBe("approved");
    expect(nextAccountStatus("approve", "rejected")).toBe("approved");
    expect(nextAccountStatus("reject", "pending")).toBe("rejected");
    expect(nextAccountStatus("disable", "approved")).toBe("disabled");
    expect(nextAccountStatus("enable", "disabled")).toBe("approved");
  });

  it("rejects invalid transitions", () => {
    expect(nextAccountStatus("enable", "rejected")).toBeNull();
    expect(nextAccountStatus("disable", "pending")).toBeNull();
    expect(nextAccountStatus("reject", "approved")).toBeNull();
    expect(nextAccountStatus("approve", "disabled")).toBeNull();
    expect(nextAccountStatus("approve", "unknown")).toBeNull();
  });
});

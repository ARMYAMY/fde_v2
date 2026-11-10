import { describe, expect, it } from "vitest";
import { passwordProblem } from "./passwordPolicy";

describe("new password policy", () => {
  it.each(["G7m3pK", "a1b2c3", "A1B2C3", "k".repeat(99) + "4"])("accepts valid boundaries and letter cases", value => {
    expect(passwordProblem(value)).toBeNull();
  });
  it.each(["Gp1gr", "k".repeat(100) + "4", "abcdef", "129378", "中文密码abc2",
    "A7b?gh", "A7b gh", "A7bcgh\n", "全角A7", "Abc１２３", "abc123", "ABC123", "a1a1a1"])("rejects %j", value => {
    expect(passwordProblem(value)).toBeTruthy();
  });
});

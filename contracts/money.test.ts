import { describe, expect, it } from "vitest";
import { formatCentsInChinese } from "./money";

describe("人民币大写金额", () => {
  it.each([
    [0, "零元整"],
    [100, "壹元整"],
    [500800, "伍仟零捌元整"],
    [1050, "壹拾元伍角"],
    [1001, "壹拾元零壹分"],
    [100105, "壹仟零壹元零伍分"],
    [508800, "伍仟零捌拾捌元整"],
    [123456789012, "壹拾贰亿叁仟肆佰伍拾陆万柒仟捌佰玖拾元壹角贰分"],
    [100010000000, "壹拾亿零壹拾万元整"],
    [120000340, "壹佰贰拾万零叁元肆角"],
  ])("%s 分 → %s", (cents, expected) => {
    expect(formatCentsInChinese(cents as number)).toBe(expected);
  });

  it("负数带「负」前缀", () => {
    expect(formatCentsInChinese(-100)).toBe("负壹元整");
  });
});

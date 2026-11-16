import { describe, expect, it } from "vitest";
import {
  pertExpected,
  pertSigma,
  marketPosition,
  marketAcceptance,
  workBlockToBuilderItem,
  WORK_BLOCKS,
} from "./workBlocks";

describe("workBlocks — PERT 三点估算", () => {
  it("期望基线 = (O + 4M + P) / 6", () => {
    // (2 + 4×4 + 6) / 6 = 24/6 = 4
    expect(pertExpected({ optimistic: 2, mostLikely: 4, pessimistic: 6 })).toBe(4);
    // (12 + 4×18 + 30) / 6 = 114/6 = 19
    expect(pertExpected({ optimistic: 12, mostLikely: 18, pessimistic: 30 })).toBe(19);
  });

  it("标准差 = (P - O) / 6", () => {
    expect(pertSigma({ optimistic: 2, pessimistic: 8 })).toBeCloseTo(1, 2);
    expect(pertSigma({ optimistic: 6, pessimistic: 12 })).toBeCloseTo(1, 2);
  });

  it("工作块库覆盖四大业态且 O ≤ M ≤ P", () => {
    const categories = new Set(WORK_BLOCKS.map(block => block.category));
    expect(categories.size).toBe(4);
    WORK_BLOCKS.forEach(block => {
      expect(block.optimistic).toBeLessThanOrEqual(block.mostLikely);
      expect(block.mostLikely).toBeLessThanOrEqual(block.pessimistic);
      expect(block.marketMax).toBeGreaterThanOrEqual(block.marketMin);
    });
  });
});

describe("workBlocks — 市场公允对照", () => {
  const block = { marketMin: 100000, marketMax: 160000 };

  it("带内价格 = 公允", () => {
    expect(marketAcceptance(120000, block)).toBe("公允");
    expect(marketPosition(120000, block.marketMin, block.marketMax)).toBeCloseTo(0.33, 2);
  });

  it("低于带下限 = 偏低，高于带上限 = 偏高", () => {
    expect(marketAcceptance(90000, block)).toBe("偏低");
    expect(marketAcceptance(180000, block)).toBe("偏高");
  });

  it("非法价格带返回无参考/null", () => {
    expect(marketAcceptance(100000, { marketMin: 100, marketMax: 100 })).toBe("无参考");
    expect(marketPosition(100000, 100, 100)).toBeNull();
  });
});

describe("workBlocks — 实例化为 Builder 条目", () => {
  it("工作块转 Builder 条目带 PERT 人天", () => {
    const block = WORK_BLOCKS.find(entry => entry.key === "agent-rag-platform")!;
    const item = workBlockToBuilderItem(block, "algo_eng");
    expect(item.name).toBe(block.name);
    expect(item.roleId).toBe("algo_eng");
    expect(item.days).toBe(pertExpected(block));
  });

  it("外包工作块按人月实例化，不与天数重复计量", () => {
    const block = WORK_BLOCKS.find(entry => entry.key === "out-fde-onsite")!;
    const item = workBlockToBuilderItem(block, "mid_fde");
    expect(item.kind).toBe("outsourcing");
    expect(item.headcount).toBe(1);
    expect(item.months).toBe(pertExpected(block));
    expect(item.days).toBe(0);
  });

  it("硬件工作块按采购金额计价，加入时不产生人天或角色", () => {
    const block = WORK_BLOCKS.find(entry => entry.key === "appliance-node")!;
    const item = workBlockToBuilderItem(block, "mid_fde");
    expect(item.kind).toBe("hardware");
    expect(item.roleId).toBe("");
    expect(item.days).toBe(0);
    expect(item.extraCost).toBe(0);
  });
});

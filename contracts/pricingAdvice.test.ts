import { describe, expect, it } from "vitest";
import { computeBuilderQuote, DEFAULT_TAX_CONFIG, type BuilderItem } from "./builder";
import { pricingAdvice } from "./pricingAdvice";
const item: BuilderItem = { id: "a", kind: "custom", name: "开发", note: "", roleId: "dev", taxCategory: "service_6", days: 1, factor: 1, headcount: 0, months: 0, extraCost: 0, discountPct: null };
const summary = (cost: number | null = 600, kind: BuilderItem["kind"] = "custom") => computeBuilderQuote([{ ...item, kind }], [{ id: "dev", name: "开发", pricePerDay: 1000, costPerDay: cost }], 100, DEFAULT_TAX_CONFIG);
describe("explainable internal pricing advice", () => {
 it("rounds the floor upward and exposes pre-tax room", () => { const advice = pricingAdvice(summary(), 35); expect(advice.ready).toBe(true); if(advice.ready) { expect(advice.floorCents).toBe(93458); expect(advice.roomCents).toBe(100000 - 93458); expect(1 - 60000 / advice.floorCents - 0.008).toBeGreaterThanOrEqual(.35); } });
 it("does not invent a floor when costs are missing", () => { expect(pricingAdvice(summary(null),35).ready).toBe(false); expect(pricingAdvice(summary(0,"hardware"),35).ready).toBe(false); });
 it("reports a shortfall and rejects an impossible margin", () => { const advice=pricingAdvice(summary(900),35); expect(advice.ready && advice.roomCents < 0).toBe(true); expect(pricingAdvice(summary(),100).ready).toBe(false); });
 it("keeps exact cent boundaries exact", () => { const advice=pricingAdvice(summary(600),40); expect(advice.ready && advice.floorCents).toBe(101352); });
 it("does not claim readiness for a zero-workload row", () => { const result=summary(); result.lines[0].effortDays=0; expect(pricingAdvice(result,35).ready).toBe(false); });
 it("handles fractional margin percentages without understating the floor", () => { const advice=pricingAdvice(summary(),33.33); expect(advice.ready && advice.floorCents).toBe(91089); });
 it("accepts tiny valid percentages expressed with scientific notation", () => { const advice=pricingAdvice(summary(),1e-7); expect(advice.ready && advice.floorCents).toBe(60484); });
});

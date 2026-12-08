// @vitest-environment happy-dom
import { describe, expect, it } from "vitest";
import { buildNavItems, visibleNavItemsFor } from "../src/components/layout/appNav";

const navItems = buildNavItems("https://asset-center.fixture.invalid/workbench");

describe("#246 consolidated primary navigation", () => {
  it("keeps the eight confirmed entries with system settings last", () => {
    expect(navItems.map(item => item.label)).toEqual(["工作台", "知识包生成", "客户", "项目", "知识库", "合同", "报价", "系统设置"]);
  });
  it("places staff tools inside settings rather than duplicating a primary entry", () => {
    for (const admin of [false, true]) {
      const paths = visibleNavItemsFor(navItems, admin, true).map(item => item.path);
      expect(paths).not.toContain("/staff");
      expect(paths).toContain("/system-settings");
      expect(paths).toHaveLength(8);
    }
    // Admin-only staff tools and direct-route guards remain covered in browser/adminRoute tests.
  });
  it("still honors the independent project feature switch", () => {
    expect(visibleNavItemsFor(navItems, true, false).map(item => item.path)).not.toContain("/projects");
    expect(visibleNavItemsFor(navItems, false, false).map(item => item.path)).not.toContain("/projects");
  });
});

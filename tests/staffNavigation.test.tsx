// @vitest-environment happy-dom
/**
 * #44 导航过滤回归：非管理员不渲染「人员资源库」，管理员才可见。
 */
import { describe, expect, it } from "vitest";
import { buildNavItems, visibleNavItemsFor } from "../src/components/layout/appNav";

const navItems = buildNavItems("https://asset-center.fixture.invalid/workbench");

describe("#44 人员资源库导航仅管理员可见", () => {
  it("navItems 将 /staff 标记为 adminOnly", () => {
    const staff = navItems.find(item => item.path === "/staff");
    expect(staff?.label).toBe("人员资源库");
    expect(staff?.adminOnly).toBe(true);
  });

  it("普通成员导航不含人员资源库，管理员导航包含", () => {
    const member = visibleNavItemsFor(navItems, false, true).map(item => item.path);
    const admin = visibleNavItemsFor(navItems, true, true).map(item => item.path);
    expect(member).not.toContain("/staff");
    expect(admin).toContain("/staff");
    expect(member).toContain("/dashboard");
  });

  it("项目特性开关仍独立生效", () => {
    expect(visibleNavItemsFor(navItems, true, false).map(item => item.path)).not.toContain("/projects");
    expect(visibleNavItemsFor(navItems, false, false).map(item => item.path)).not.toContain("/projects");
  });
});

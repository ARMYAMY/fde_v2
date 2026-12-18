import { Library } from "lucide-react";
import { GameIcon } from "@/components/icons/GameIcon";
import { presetIconSvg } from "@/components/icons/presetIcons";
import type { WorkspaceFrameNavItem } from "./WorkspaceFrame";

export function navGlyph(svg: string) {
  return function NavGlyph({ className }: { className?: string }) {
    return <GameIcon svg={svg} size={18} className={className} />;
  };
}
export type AppNavItem = WorkspaceFrameNavItem & { projectFeature?: boolean; adminOnly?: boolean };

/** Issue #246: user-confirmed order; auxiliary tools live inside their workspace sections. */
export function buildNavItems(_assetCenterUrl?: string): AppNavItem[] {
  return [
    { path: "/dashboard", label: "工作台", icon: navGlyph(presetIconSvg.dashboard) },
    { path: "/process-recording", label: "知识包生成", icon: navGlyph(presetIconSvg.knowledgePack) },
    { path: "/customers", label: "客户", icon: navGlyph(presetIconSvg.customers) },
    { path: "/projects", label: "项目", icon: navGlyph(presetIconSvg.projects), projectFeature: true },
    { path: "/library", label: "知识库", icon: Library },
    { path: "/contracts", label: "合同", icon: navGlyph(presetIconSvg.contracts) },
    { path: "/quotes", label: "报价", icon: navGlyph(presetIconSvg.quotes) },
    { path: "/system-settings", label: "系统设置", icon: navGlyph(presetIconSvg.settings) },
  ];
}
export function visibleNavItemsFor(items: AppNavItem[], isAdmin: boolean, projectSpace: boolean): AppNavItem[] {
  return items.filter(item => (!item.adminOnly || isAdmin) && (!item.projectFeature || projectSpace));
}

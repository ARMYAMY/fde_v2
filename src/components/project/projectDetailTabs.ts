import { FolderOpen, LayoutDashboard, ListChecks, ListTree, ShieldAlert, Sparkles } from "lucide-react";

export const projectDetailTabs = [
  { id: "overview", label: "项目概览", icon: LayoutDashboard, aliases: [] },
  { id: "plan", label: "项目计划", icon: ListTree, aliases: ["timeline"] },
  { id: "requirements", label: "需求", icon: ListChecks, aliases: ["facts", "tasks", "legacy"] },
  { id: "risks", label: "风险", icon: ShieldAlert, aliases: [] },
  { id: "sources", label: "资料库", icon: FolderOpen, aliases: ["decisions", "delivery", "repository"] },
  { id: "ai", label: "AI整理", icon: Sparkles, aliases: ["ai-inbox"] },
];

export function findProjectDetailTab(value: string, tabs = projectDetailTabs) {
  return tabs.find(tab => tab.id === value || tab.aliases.includes(value));
}

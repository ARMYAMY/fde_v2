export type Diagram = { id: string; name: string };
export type DiagramSection = "system" | "business";
export type Architecture = Record<DiagramSection, Diagram[]> & {
  stack?: string | Diagram[];
  stackText?: string;
  images?: { stack?: Diagram[] };
};
export type StackRow = {
  id: string;
  item: string;
  selection: string;
  version: string;
  purpose: string;
};
export type ReviewSnapshot = {
  id: string;
  time: string;
  mode: "manual" | "server";
  sources: string[];
  uploads?: { id: string; name: string; previewContent?: string }[];
  items: {
    candidateId?: number;
    label: string;
    content: string;
    note: string;
    accepted: boolean;
    fields?: [string, string][];
    sourceName?: string;
    excerpt?: string;
  }[];
};
export type OverviewExtras = {
  acceptance: string;
  keyItems: { id: string; text: string }[];
  architecture: Architecture;
  stack: StackRow[];
  reviews?: ReviewSnapshot[];
};
export const emptyOverview: OverviewExtras = {
  acceptance: "",
  keyItems: [],
  architecture: { system: [], business: [] },
  stack: [],
};
export const stackColumns = [
  ["item", "技术项"],
  ["selection", "选型"],
  ["version", "版本"],
  ["purpose", "用途"],
] as const;
export const diagramSections = [
  ["system", "总体系统架构图"],
  ["business", "核心业务流程图"],
] as const;

export const issuableScopes = ["quote", "project:read"] as const;
export type IssuableScope = typeof issuableScopes[number];
export type AgentScope = IssuableScope | "project:write";

export const scopeLabels: Record<AgentScope, string> = {
  quote: "报价管理",
  "project:read": "项目查询",
  "project:write": "项目编辑（预留）",
};

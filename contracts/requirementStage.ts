export const REQUIREMENT_STAGES = [
  "产品定位",
  "需求分析",
  "原型设计",
  "程序开发",
  "软件测试",
  "部署上线",
  "持续迭代",
] as const;

export type RequirementStage = (typeof REQUIREMENT_STAGES)[number];

import {
  BuilderItemsSchema,
  CopilotParseResultSchema,
  KIND_LABEL,
  applyCopilotActions,
  computeBuilderQuote,
  type BuilderItem,
  type BuilderRole,
  type BuilderTaxConfig,
  type CopilotAction,
} from "@contracts/builder";
import { formatCents } from "@/lib/quote";

export type CopilotSnapshot = {
  items: BuilderItem[];
  roles: BuilderRole[];
  discountPct: number;
  taxConfig: BuilderTaxConfig;
};

export type CopilotChange = {
  key: string;
  label: string;
  before: string;
  after: string;
};

export type CopilotPreview = {
  actions: CopilotAction[];
  changes: CopilotChange[];
  beforeTotalCents: number;
  afterTotalCents: number;
  requiresConfirmation: boolean;
};

const ITEM_FIELDS = [
  "name", "note", "kind", "roleId", "taxCategory", "days", "factor",
  "headcount", "months", "extraCost", "discountPct", "priceOverride",
] as const satisfies readonly (keyof BuilderItem)[];
type ItemField = typeof ITEM_FIELDS[number];

const FIELD_LABELS: Record<ItemField, string> = {
  name: "工作内容", note: "交付说明", kind: "服务类型", roleId: "负责角色",
  taxCategory: "税目", days: "人天", factor: "工作量系数", headcount: "驻场人数",
  months: "驻场月数", extraCost: "附加金额", discountPct: "本项应付比例",
  priceOverride: "对外未税原价（折前）",
};
const HIGH_IMPACT_FIELDS = new Set<ItemField>([
  "kind", "roleId", "taxCategory", "factor", "extraCost", "discountPct", "priceOverride",
]);

function fieldValue(field: ItemField, item: BuilderItem, snapshot: CopilotSnapshot): string {
  switch (field) {
    case "name": return item.name;
    case "note": return item.note || "无";
    case "kind": return KIND_LABEL[item.kind];
    case "roleId": return snapshot.roles.find(role => role.id === item.roleId)?.name ?? "未选择角色";
    case "taxCategory": return item.taxCategory === "hardware_13"
      ? `硬件代采（${snapshot.taxConfig.hardwareTaxPct}%）`
      : item.taxCategory === "software_license_13"
        ? `自研软件（${snapshot.taxConfig.softwareLicenseTaxPct}%）`
        : item.taxCategory === "tech_dev_0"
          ? "技术开发（0% 免税）"
          : `服务（${snapshot.taxConfig.serviceTaxPct}%）`;
    case "days": return `${item.days} 人天`;
    case "factor": return `${item.factor}`;
    case "headcount": return `${item.headcount} 人`;
    case "months": return `${item.months} 个月`;
    case "extraCost": return formatCents(Math.round(item.extraCost * 100));
    case "discountPct": return item.discountPct == null ? "跟随整单" : `${item.discountPct}%`;
    case "priceOverride": return item.priceOverride == null ? "按价目表计算" : formatCents(Math.round(item.priceOverride * 100));
  }
}

function describeItem(item: BuilderItem, snapshot: CopilotSnapshot): string {
  const workload: ItemField[] = item.kind === "outsourcing"
    ? ["headcount", "months"] : item.kind === "hardware" ? [] : ["days", "factor"];
  const fields: ItemField[] = ["kind", "note", "roleId", "taxCategory", ...workload, "extraCost", "discountPct", "priceOverride"];
  return fields.map(field => `${FIELD_LABELS[field]}：${fieldValue(field, item, snapshot)}`).join("；");
}

/** 预览与最终应用共用确定性 reducer；展示净变更，不使用模型生成的金额或差异。 */
export function previewCopilotActions(snapshot: CopilotSnapshot, actions: CopilotAction[]): CopilotPreview {
  const parsed = CopilotParseResultSchema.shape.actions.safeParse(actions);
  if (!parsed.success) throw new Error("AI 返回的修改不完整，请重新描述后重试。");

  let next = { items: snapshot.items, discountPct: snapshot.discountPct };
  for (const action of parsed.data) {
    if ("itemId" in action && !next.items.some(item => item.id === action.itemId)) {
      throw new Error("AI 要修改的报价项已不存在，请重新发送修改要求。");
    }
    if (action.op === "set_item_role" && !snapshot.roles.some(role => role.id === action.roleId)) {
      throw new Error("AI 返回的负责角色不在当前价目表中，请重试。");
    }
    next = applyCopilotActions(next.items, next.discountPct, [action]);
  }
  if (!BuilderItemsSchema.safeParse(next.items).success) {
    throw new Error("AI 返回的明细无法应用，请检查修改要求后重试。");
  }

  const changes: CopilotChange[] = [];
  let requiresConfirmation = false;
  if (snapshot.discountPct !== next.discountPct) {
    changes.push({ key: "discount", label: "整单应付比例", before: `${snapshot.discountPct}%`, after: `${next.discountPct}%` });
    requiresConfirmation = true;
  }

  const beforeById = new Map(snapshot.items.map(item => [item.id, item]));
  const afterById = new Map(next.items.map(item => [item.id, item]));
  for (const before of snapshot.items) {
    const after = afterById.get(before.id);
    if (!after) {
      changes.push({ key: `${before.id}:removed`, label: `删除「${before.name}」`, before: describeItem(before, snapshot), after: "已删除" });
      requiresConfirmation = true;
      continue;
    }
    for (const field of ITEM_FIELDS) {
      const beforeValue = field === "priceOverride" ? before[field] ?? null : before[field];
      const afterValue = field === "priceOverride" ? after[field] ?? null : after[field];
      if (beforeValue === afterValue) continue;
      changes.push({
        key: `${before.id}:${field}`, label: `「${before.name}」· ${FIELD_LABELS[field]}`,
        before: fieldValue(field, before, snapshot), after: fieldValue(field, after, snapshot),
      });
      if (HIGH_IMPACT_FIELDS.has(field)) requiresConfirmation = true;
    }
  }
  for (const after of next.items) {
    if (beforeById.has(after.id)) continue;
    changes.push({ key: `${after.id}:added`, label: `新增「${after.name}」`, before: "未包含", after: describeItem(after, snapshot) });
    requiresConfirmation = true;
  }
  // 删除后以同一 id 加回也可能改变交付顺序，不能当成无操作。
  if (beforeById.size === afterById.size && snapshot.items.every(item => afterById.has(item.id))) {
    next.items.forEach((item, index) => {
      const previousIndex = snapshot.items.findIndex(before => before.id === item.id);
      if (previousIndex !== index) {
        changes.push({ key: `${item.id}:position`, label: `「${item.name}」· 顺序`, before: `第 ${previousIndex + 1} 项`, after: `第 ${index + 1} 项` });
        requiresConfirmation = true;
      }
    });
  }

  return {
    actions: parsed.data,
    changes,
    beforeTotalCents: computeBuilderQuote(snapshot.items, snapshot.roles, snapshot.discountPct, snapshot.taxConfig).totals.totalCents,
    afterTotalCents: computeBuilderQuote(next.items, snapshot.roles, next.discountPct, snapshot.taxConfig).totals.totalCents,
    requiresConfirmation,
  };
}

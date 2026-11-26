/**
 * 客户分组身份规范化：seed、迁移脚本与 customerGroup 路由必须使用同一规则，
 * 否则同名客户会被拆成多个 customer_groups。
 */
export function normalizeCustomerGroupName(name: string): string {
  return name
    .trim()
    .toLowerCase()
    .replace(/[\s\u3000]+/g, "")
    .replace(/[（）]/g, m => (m === "（" ? "(" : ")"))
    .replace(/[Ａ-Ｚａ-ｚ０-９]/g, ch =>
      String.fromCharCode(ch.charCodeAt(0) - 0xfee0)
    );
}

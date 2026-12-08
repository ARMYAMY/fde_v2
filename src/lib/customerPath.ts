/**
 * 客户详情页按 `customers.name` 精确查询（customer.listByName），
 * 路由参数必须是客户名称，不能用 slug。返回 null 表示无可用名称，不渲染链接。
 */
export function customerPath(name: string | null | undefined): string | null {
  if (typeof name !== 'string' || name.trim() === '') return null;
  return `/customers/${encodeURIComponent(name)}`;
}

export function customerMasterPath(groupId: number): string {
  return `/customers/profile?groupId=${groupId}`;
}

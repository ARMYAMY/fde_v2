export interface NewVisitContext {
  customerGroupId: number;
  returnTo: string | null;
}

/** 新建身份使用独立参数，原拜访的固定材料参数继续由原协议校验。 */
export function parseNewVisitContext(search: string): NewVisitContext | null | 'invalid' {
  const params = new URLSearchParams(search);
  if (!params.has('newVisitCustomerGroupId')) return null;
  if (params.getAll('newVisitCustomerGroupId').length !== 1 || params.getAll('returnTo').length > 1) return 'invalid';
  const raw = params.get('newVisitCustomerGroupId') ?? '';
  const id = /^\d+$/.test(raw) ? Number(raw) : 0;
  if (!Number.isSafeInteger(id) || id < 1) return 'invalid';
  return { customerGroupId: id, returnTo: params.get('returnTo') };
}

export function newVisitPath(customerGroupId: number, returnTo: string) {
  return `/process-recording?${new URLSearchParams({ newVisitCustomerGroupId: String(customerGroupId), returnTo })}`;
}

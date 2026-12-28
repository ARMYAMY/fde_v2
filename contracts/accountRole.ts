export const accountRoles = ["admin", "maintainer", "user"] as const;
export type AccountRole = typeof accountRoles[number];
export function roleName(role?: string) {
  return role === "admin" ? "管理员" : role === "maintainer" ? "维护者" : "普通成员";
}

export function canManageModels(role?: string) {
  return role === "admin" || role === "maintainer";
}

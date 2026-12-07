/** Only approved accounts may receive a password-login session. */
export function loginStatusRejection(status: string): string | null {
  switch (status) {
    case "approved":
      return null;
    case "pending":
      return "账号待管理员审批，暂时无法登录";
    case "rejected":
      return "注册申请已被拒绝，请联系管理员";
    case "disabled":
      return "账号已被禁用，请联系管理员";
    default:
      return "账号当前不可登录，请联系管理员";
  }
}

export const PASSWORD_HINT = "6～100 位，只能用英文字母和数字，两者都要有。";

const commonPasswords = new Set([
  "abc123", "abc12345", "abc123456", "123abc", "qwerty123", "admin123",
  "password1", "password123", "password123456789", "qwertyuiop123456",
  "iloveyou123456789", "123456789abcdef", "administrator123", "password12345678",
]);

export function passwordProblem(value: string): string | null {
  if (value.length < 6) return "至少输入 6 位";
  if (value.length > 100) return "最多输入 100 位";
  if (/[^a-zA-Z0-9]/.test(value)) return "只能使用英文字母和数字";
  if (!/[a-zA-Z]/.test(value) || !/[0-9]/.test(value)) return "需要同时包含英文字母和数字";
  const pattern = value.toLowerCase();
  if (commonPasswords.has(pattern) || /^(.{1,6})\1+$/.test(pattern)) return "这个密码太容易猜到，请换一个";
  return null;
}

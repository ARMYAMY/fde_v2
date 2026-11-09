export const PASSWORD_HINT = "使用 15～100 个字符，可以用中文、空格或一句容易记住的话。";
const commonPasswords = new Set([
  "password123456789", "123456789012345", "12345678901234567890",
  "qwertyuiopasdfghjkl", "qwertyuiop123456", "iloveyou123456789",
  "123456789abcdef", "administrator123", "passwordpassword", "password12345678",
]);

// Inspect a copy for predictable patterns; keep the user's original password intact.
export function passwordProblem(value: string): string | null {
  const length = Array.from(value).length;
  if (length < 15 || length > 100) return "密码需要 15～100 个字符";
  const pattern = value.trim().toLowerCase();
  if (!pattern || commonPasswords.has(pattern) || /^(.{1,6})\1+$/su.test(pattern))
    return "这个密码太容易猜到，请换一句更独特的话";
  return null;
}

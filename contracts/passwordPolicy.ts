export const PASSWORD_HINT = "至少 8 个字符，需包含大写字母、小写字母、数字、符号中的至少 3 类。";
const MAX_LENGTH = 100;
const commonPasswords = new Set([
  "password", "password1", "password123", "password1234", "password12345",
  "password123!", "password1234!", "p@ssw0rd", "p@ssw0rd123", "admin@123",
  "qwe123!@#", "12345678", "123456789", "1234567890", "11111111", "88888888",
  "qwerty123", "qwerty1234", "abc12345", "admin123", "iloveyou", "woaini520",
  "password123456789", "123456789012345", "12345678901234567890",
  "qwertyuiopasdfghjkl", "qwertyuiop123456", "iloveyou123456789",
  "123456789abcdef", "administrator123", "passwordpassword", "password12345678",
]);

// Count the mainstream strength classes: upper, lower, digit, symbol.
// Non-ASCII letters (e.g. Chinese) count as letters, not as symbols.
function strengthClasses(value: string): number {
  const letters = value.match(/\p{L}/gu) ?? [];
  const hasUpper = /[A-Z]/.test(value);
  const hasLower = letters.some(ch => !/[A-Z]/.test(ch));
  const hasDigit = /\p{Nd}/u.test(value);
  const hasSymbol = /[^\p{L}\p{Nd}]/u.test(value);
  return [hasUpper, hasLower, hasDigit, hasSymbol].filter(Boolean).length;
}

// Inspect a copy for predictable patterns; keep the user's original password intact.
export function passwordProblem(value: string): string | null {
  const length = Array.from(value).length;
  if (length < 8) return "密码至少需要 8 个字符";
  if (length > MAX_LENGTH) return "密码过长，请缩短";
  if (strengthClasses(value) < 3)
    return "密码需包含大写字母、小写字母、数字、符号中的至少 3 类，当前不足 3 类";
  const pattern = value.trim().toLowerCase();
  if (!pattern || commonPasswords.has(pattern) || /^(.{1,6})\1+$/su.test(pattern))
    return "这个密码太容易猜到，请换一个更独特的密码";
  return null;
}

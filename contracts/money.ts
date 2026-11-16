/** 金额以整数分存储；小数先按十进制展开，最后一次执行半入舍入。 */
export class MoneyRangeError extends RangeError {
  constructor(message = "金额超出可精确计价范围") {
    super(message);
    this.name = "MoneyRangeError";
  }
}

const MAX_SAFE_CENTS = BigInt(Number.MAX_SAFE_INTEGER);

type Decimal = { coefficient: bigint; scale: number };

function decimal(value: number): Decimal {
  if (!Number.isFinite(value) || (Number.isInteger(value) && !Number.isSafeInteger(value))) {
    throw new MoneyRangeError();
  }
  const [mantissa, exponent = "0"] = String(value).toLowerCase().split("e");
  const [integer, fraction = ""] = mantissa.split(".");
  let coefficient = BigInt(integer + fraction);
  let scale = fraction.length - Number(exponent);
  if (scale < 0) {
    coefficient *= 10n ** BigInt(-scale);
    scale = 0;
  }
  return { coefficient, scale };
}

function checkedBigInt(value: bigint): number {
  if (value > MAX_SAFE_CENTS || value < -MAX_SAFE_CENTS) throw new MoneyRangeError();
  return Number(value);
}

/** 只接收已经精确的整数分；负数用于折扣、毛利与差额。 */
export function safeCents(value: number): number {
  if (!Number.isSafeInteger(value)) throw new MoneyRangeError();
  return value;
}

function roundFraction(numerator: bigint, denominator: bigint): number {
  if (denominator === 0n) throw new MoneyRangeError("计价除数不能为零");
  if (denominator < 0n) return roundFraction(-numerator, -denominator);
  const magnitude = numerator < 0n ? -numerator : numerator;
  const rounded = (magnitude + denominator / 2n) / denominator;
  return checkedBigInt(numerator < 0n ? -rounded : rounded);
}

/** 十进制乘除后取整，正负半值均远离零；中间值不经过浮点乘法。 */
export function roundDecimalProduct(factors: readonly number[], divisors: readonly number[] = []): number {
  let numerator = 1n;
  let denominator = 1n;
  for (const value of factors) {
    const part = decimal(value);
    numerator *= part.coefficient;
    denominator *= 10n ** BigInt(part.scale);
  }
  for (const value of divisors) {
    const part = decimal(value);
    numerator *= 10n ** BigInt(part.scale);
    denominator *= part.coefficient;
  }
  return roundFraction(numerator, denominator);
}

/** 工作量等十进制乘积的展示值；金额须使用 roundDecimalProduct 单独结算。 */
export function decimalProduct(...factors: number[]): number {
  let coefficient = 1n;
  let scale = 0;
  for (const value of factors) {
    const part = decimal(value);
    coefficient *= part.coefficient;
    scale += part.scale;
  }
  const result = Number(`${coefficient}e-${scale}`);
  if (!Number.isFinite(result) || (Number.isInteger(result) && !Number.isSafeInteger(result))) throw new MoneyRangeError();
  return result;
}

/** 百分比取补数等操作也避免 100 - 80.1 的浮点尾数。 */
export function decimalSum(...values: number[]): number {
  const parts = values.map(decimal);
  const scale = Math.max(0, ...parts.map(part => part.scale));
  const coefficient = parts.reduce((sum, part) => sum + part.coefficient * 10n ** BigInt(scale - part.scale), 0n);
  const result = Number(`${coefficient}e-${scale}`);
  if (!Number.isFinite(result) || (Number.isInteger(result) && !Number.isSafeInteger(result))) throw new MoneyRangeError();
  return result;
}

export function yuanToCents(yuan: number): number {
  return roundDecimalProduct([yuan, 100]);
}

/** 用 BigInt 累加，先发生精度丢失再检查安全整数会漏报。 */
export function sumCents(values: Iterable<number>): number {
  let total = 0n;
  for (const value of values) total += BigInt(safeCents(value));
  return checkedBigInt(total);
}

/** 精确的元字符串，安全整数分的最大值附近也不会因除以 100 丢分。 */
export function formatCentsDecimal(cents: number): string {
  const value = BigInt(safeCents(cents));
  const absolute = value < 0n ? -value : value;
  return `${value < 0n ? "-" : ""}${absolute / 100n}.${String(absolute % 100n).padStart(2, "0")}`;
}

export function percentOfCents(cents: number, percent: number): number {
  return roundDecimalProduct([safeCents(cents), percent], [100]);
}

/** rate 为 0..1 的税率；含税反算的分母 1 + rate 同样按十进制精确相加。 */
export function calculateTaxCents(amountCents: number, rate: number, inclusive = false): number {
  const part = decimal(rate);
  const unit = 10n ** BigInt(part.scale);
  return roundFraction(BigInt(safeCents(amountCents)) * part.coefficient, inclusive ? unit + part.coefficient : unit);
}

/**
 * 人民币金额大写：正式报价单、合同签署页常见写法。
 *
 * 规则遵循《正确填写票据和结算凭证的基本规定》：
 * - 数字用「壹贰叁肆伍陆柒捌玖」，单位「元角分」
 * - 到「元」为止无角分时加「整」
 * - 角位为 0 而分位不为 0 时，需补「零」
 */
const DIGITS = ["零", "壹", "贰", "叁", "肆", "伍", "陆", "柒", "捌", "玖"] as const;
const GROUP_UNITS = ["", "万", "亿", "万亿"] as const;
const PLACE_UNITS = ["仟", "佰", "拾", ""] as const;

function sectionToChinese(value: number): string {
  const digits = [
    Math.floor(value / 1000) % 10,
    Math.floor(value / 100) % 10,
    Math.floor(value / 10) % 10,
    value % 10,
  ];
  let text = "";
  let pendingZero = false;
  digits.forEach((digit, index) => {
    if (digit === 0) {
      if (text) pendingZero = true;
      return;
    }
    if (pendingZero) {
      text += "零";
      pendingZero = false;
    }
    text += DIGITS[digit] + PLACE_UNITS[index];
  });
  return text;
}

function integerToChinese(value: number): string {
  if (value === 0) return "零";
  const groups: number[] = [];
  let rest = value;
  while (rest > 0) {
    groups.push(rest % 10000);
    rest = Math.floor(rest / 10000);
  }
  if (groups.length > GROUP_UNITS.length) return "";

  let text = "";
  for (let index = groups.length - 1; index >= 0; index -= 1) {
    const group = groups[index];
    if (group === 0) continue;
    if (text && group < 1000) text += "零";
    text += sectionToChinese(group) + GROUP_UNITS[index];
  }
  return text;
}

/** 分 → 人民币大写，例如 508800 → 「伍仟零捌拾捌元整」。 */
export function formatCentsInChinese(cents: number): string {
  if (!Number.isFinite(cents)) return "";
  const negative = cents < 0;
  const absolute = Math.round(Math.abs(cents));
  if (!Number.isSafeInteger(absolute)) return "";
  const integerPart = Math.floor(absolute / 100);
  const jiao = Math.floor((absolute % 100) / 10);
  const fen = absolute % 10;

  const integerText = integerToChinese(integerPart);
  if (!integerText) return "";

  let text = negative ? `负${integerText}` : integerText;
  text += "元";
  if (jiao === 0 && fen === 0) return `${text}整`;
  if (jiao > 0) text += `${DIGITS[jiao]}角`;
  else if (fen > 0) text += "零";
  if (fen > 0) text += `${DIGITS[fen]}分`;
  return text;
}

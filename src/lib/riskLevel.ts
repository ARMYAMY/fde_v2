/**
 * FAQ 风险等级归一化。
 * 兼容历史数据中的中文值与非字符串脏值；无法识别时返回 'unknown'，
 * 供界面显示「未知风险」，不参与 high/medium/low 筛选与计数。
 */
export type NormalizedRiskLevel = 'high' | 'medium' | 'low' | 'unknown';

const RISK_ALIASES: Record<string, NormalizedRiskLevel> = {
  high: 'high',
  medium: 'medium',
  low: 'low',
  '高风险': 'high',
  '中风险': 'medium',
  '低风险': 'low',
};

export function normalizeRiskLevel(value: unknown): NormalizedRiskLevel {
  if (typeof value !== 'string') return 'unknown';
  const key = value.trim().toLowerCase();
  return RISK_ALIASES[key] ?? 'unknown';
}

/**
 * QuoteKpiGlyphs — 报价列表顶部四张指标卡右侧的微型语义图形。
 * 只做「指标是什么」的轻量视觉提示（单据堆 / 草稿 / 红线刻度 / 毛利率环），
 * 不虚构趋势数据、不引入红白灰以外的颜色；小屏隐藏，避免挤压数字。
 */
type KpiGlyphVariant = "total" | "draft" | "redline" | "margin";

export function QuoteKpiGlyph({
  variant,
  percent,
  className,
}: {
  variant: KpiGlyphVariant;
  percent?: number | null;
  className?: string;
}) {
  const safePercent = typeof percent === "number" && Number.isFinite(percent) ? Math.max(0, Math.min(100, percent)) : null;
  const arcLength = 2 * Math.PI * 22;
  const dash = safePercent == null ? 0 : (arcLength * safePercent) / 100;

  return (
    <svg viewBox="0 0 80 80" fill="none" aria-hidden className={className}>
      <circle cx="40" cy="40" r="34" fill="#FEF2F2" opacity="0.45" />

      {variant === "total" && (
        <>
          <g transform="rotate(-6 40 40)">
            <rect x="20" y="18" width="34" height="44" rx="7" fill="#FAFAFA" stroke="#E4E4E7" />
          </g>
          <g transform="rotate(6 40 40)">
            <rect x="26" y="16" width="34" height="44" rx="7" fill="#FFFFFF" stroke="#D4D4D8" />
            <rect x="33" y="24" width="16" height="4" rx="2" fill="#ed1c24" opacity="0.8" />
            <rect x="33" y="34" width="20" height="3" rx="1.5" fill="#E4E4E7" />
            <rect x="33" y="42" width="15" height="3" rx="1.5" fill="#E4E4E7" />
            <rect x="33" y="50" width="18" height="3" rx="1.5" fill="#E4E4E7" />
          </g>
          <circle cx="59" cy="57" r="4" fill="#FCA5A5" />
        </>
      )}

      {variant === "draft" && (
        <>
          <rect x="22" y="16" width="38" height="48" rx="8" fill="#FFFFFF" stroke="#D4D4D8" />
          <rect x="30" y="24" width="18" height="4" rx="2" fill="#ed1c24" opacity="0.8" />
          <rect x="30" y="34" width="22" height="3" rx="1.5" fill="#E4E4E7" />
          <rect x="30" y="42" width="16" height="3" rx="1.5" fill="#E4E4E7" />
          <g transform="rotate(42 56 52)">
            <rect x="52" y="42" width="7" height="22" rx="2" fill="#ed1c24" />
            <path d="M52 64 L55.5 72 L59 64 Z" fill="#FCA5A5" />
          </g>
          <path d="M64 20 L65.6 25.4 L71 27 L65.6 28.6 L64 34 L62.4 28.6 L57 27 L62.4 25.4 Z" fill="#F87171" opacity="0.85" />
        </>
      )}

      {variant === "redline" && (
        <>
          <path d="M16 56 A24 24 0 0 1 64 56" stroke="#E4E4E7" strokeWidth="5" strokeLinecap="round" />
          <path d="M48 36.5 L52 31.5" stroke="#F87171" strokeWidth="2.5" strokeLinecap="round" />
          <path d="M40 56 L52 38" stroke="#ed1c24" strokeWidth="2.5" strokeLinecap="round" />
          <circle cx="40" cy="56" r="4" fill="#ed1c24" />
          <circle cx="40" cy="56" r="1.5" fill="#FFFFFF" />
          <path d="M62 60 L63.4 64.4 L68 65.8 L63.4 67.2 L62 72 L60.6 67.2 L56 65.8 L60.6 64.4 Z" fill="#FCA5A5" opacity="0.8" />
        </>
      )}

      {variant === "margin" && (
        <>
          <circle cx="40" cy="40" r="22" stroke="#F4F4F5" strokeWidth="6" />
          {safePercent != null && (
            <circle
              cx="40"
              cy="40"
              r="22"
              stroke="#ed1c24"
              strokeWidth="6"
              strokeLinecap="round"
              strokeDasharray={`${dash} ${arcLength}`}
              transform="rotate(-90 40 40)"
            />
          )}
          {safePercent == null && <circle cx="40" cy="40" r="22" stroke="#D4D4D8" strokeWidth="2" strokeDasharray="4 5" />}
          <circle cx="40" cy="40" r="12" stroke="#FCA5A5" strokeWidth="1.5" strokeDasharray="3 3" />
          <circle cx="40" cy="40" r="3" fill="#F87171" opacity="0.8" />
          <path d="M64 18 L65.4 22.4 L70 23.8 L65.4 25.2 L64 30 L62.6 25.2 L58 23.8 L62.6 22.4 Z" fill="#FCA5A5" opacity="0.8" />
        </>
      )}
    </svg>
  );
}

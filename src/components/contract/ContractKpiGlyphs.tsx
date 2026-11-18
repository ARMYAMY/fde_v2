/**
 * ContractKpiGlyphs — 合同列表顶部指标卡右侧的微型语义图形（与 QuoteKpiGlyphs 同族）。
 * 只做「指标是什么」的轻量提示（合同纸堆 / 草稿签字笔 / 已签章 / 累计金额条），
 * 不虚构趋势、不引入红白灰以外的颜色；小屏隐藏，避免挤压数字。
 */
type ContractKpiGlyphVariant = "total" | "draft" | "signed" | "amount";

export function ContractKpiGlyph({
  variant,
  className,
}: {
  variant: ContractKpiGlyphVariant;
  className?: string;
}) {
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
            <rect x="33" y="24" width="16" height="4" rx="2" fill="#DC2626" opacity="0.8" />
            <rect x="33" y="34" width="20" height="3" rx="1.5" fill="#E4E4E7" />
            <rect x="33" y="42" width="15" height="3" rx="1.5" fill="#E4E4E7" />
            <rect x="33" y="50" width="18" height="3" rx="1.5" fill="#E4E4E7" />
          </g>
          {/* 小章：合同语义 */}
          <circle cx="60" cy="58" r="6" fill="#FFF1F2" stroke="#FCA5A5" strokeWidth="1.25" />
          <path d="M60 54.6 L61 57 L63.4 57.2 L61.6 58.8 L62.2 61.2 L60 59.8 L57.8 61.2 L58.4 58.8 L56.6 57.2 L59 57 Z" fill="#F87171" opacity="0.85" />
        </>
      )}

      {variant === "draft" && (
        <>
          <rect x="22" y="16" width="38" height="48" rx="8" fill="#FFFFFF" stroke="#D4D4D8" />
          <rect x="30" y="24" width="18" height="4" rx="2" fill="#DC2626" opacity="0.8" />
          <rect x="30" y="34" width="22" height="3" rx="1.5" fill="#E4E4E7" />
          <rect x="30" y="42" width="16" height="3" rx="1.5" fill="#E4E4E7" />
          <path d="M30 54 L46 54" stroke="#A1A1AA" strokeWidth="1.25" strokeDasharray="3 3" strokeLinecap="round" />
          {/* 签字笔：指向签字线（合同草稿语义） */}
          <g transform="rotate(40 56 52)">
            <rect x="52" y="40" width="7" height="24" rx="2" fill="#FFFFFF" stroke="#D4D4D8" />
            <rect x="52" y="40" width="7" height="6" rx="2" fill="#DC2626" opacity="0.8" />
            <path d="M55.5 67 L52.5 63 L58.5 63 Z" fill="#71717A" />
          </g>
          <path d="M64 20 L65.6 25.4 L71 27 L65.6 28.6 L64 34 L62.4 28.6 L57 27 L62.4 25.4 Z" fill="#F87171" opacity="0.85" />
        </>
      )}

      {variant === "signed" && (
        <>
          <rect x="22" y="18" width="36" height="44" rx="8" fill="#FFFFFF" stroke="#D4D4D8" />
          <rect x="30" y="26" width="16" height="4" rx="2" fill="#DC2626" opacity="0.8" />
          <rect x="30" y="36" width="20" height="3" rx="1.5" fill="#E4E4E7" />
          <rect x="30" y="44" width="14" height="3" rx="1.5" fill="#E4E4E7" />
          {/* 已签章：轻描红双圈 + 五角星 */}
          <circle cx="55" cy="56" r="12" fill="#FFF1F2" fillOpacity="0.7" stroke="#FCA5A5" strokeWidth="1.75" />
          <circle cx="55" cy="56" r="8.5" stroke="#FCA5A5" strokeWidth="1" strokeDasharray="2.5 2.5" />
          <path d="M55 51.5 L56.2 54.6 L59.5 54.8 L57 56.9 L57.7 60 L55 58.3 L52.3 60 L53 56.9 L50.5 54.8 L53.8 54.6 Z" fill="#F87171" opacity="0.9" />
          <path d="M64 22 L65.4 26.6 L70 28 L65.4 29.4 L64 34 L62.6 29.4 L58 28 L62.6 26.6 Z" fill="#FCA5A5" opacity="0.8" />
        </>
      )}

      {variant === "amount" && (
        <>
          <rect x="20" y="22" width="40" height="40" rx="8" fill="#FFFFFF" stroke="#D4D4D8" />
          <rect x="27" y="30" width="16" height="4" rx="2" fill="#DC2626" opacity="0.8" />
          <rect x="27" y="40" width="24" height="3" rx="1.5" fill="#E4E4E7" />
          <rect x="27" y="48" width="18" height="3" rx="1.5" fill="#E4E4E7" />
          {/* 合计条：价税合计的视觉锚点 */}
          <rect x="27" y="54" width="26" height="7" rx="3" fill="#FEF2F2" stroke="#FECACA" />
          <rect x="31" y="56.5" width="10" height="2.5" rx="1.25" fill="#F87171" />
          <circle cx="58" cy="58" r="7" fill="#FEF2F2" stroke="#FCA5A5" />
          <text x="58" y="62" textAnchor="middle" fill="#D00018" fontSize="10" fontWeight="700">¥</text>
          <path d="M62 24 L63.6 29.4 L69 31 L63.6 32.6 L62 38 L60.4 32.6 L55 31 L60.4 29.4 Z" fill="#FCA5A5" opacity="0.8" />
        </>
      )}
    </svg>
  );
}

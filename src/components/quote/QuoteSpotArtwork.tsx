/**
 * QuoteSpotArtwork — 报价模块紧凑空状态用的小幅插画（搜索无结果、团队记忆为空）。
 * 与页面级插画同一套红白灰语言，但尺寸更小、信息更少，避免在抽屉/筛选态里喧宾夺主。
 */
type SpotVariant = "search" | "memory";

export function QuoteSpotArtwork({ variant, className }: { variant: SpotVariant; className?: string }) {
  return (
    <svg viewBox="0 0 240 120" fill="none" aria-hidden className={className}>
      <defs>
        <radialGradient id={`quote-spot-glow-${variant}`} cx="0" cy="0" r="1" gradientUnits="userSpaceOnUse" gradientTransform="translate(120 60) scale(100 52)">
          <stop stopColor="#FEF2F2" />
          <stop offset="1" stopColor="#FEF2F2" stopOpacity="0" />
        </radialGradient>
        <filter id={`quote-spot-shadow-${variant}`} x="40" y="16" width="160" height="100" filterUnits="userSpaceOnUse" colorInterpolationFilters="sRGB">
          <feDropShadow dx="0" dy="4" stdDeviation="4" floodColor="#18181B" floodOpacity="0.06" />
        </filter>
      </defs>

      <ellipse cx="120" cy="60" rx="100" ry="52" fill={`url(#quote-spot-glow-${variant})`} />

      {variant === "search" ? (
        <g>
          <rect x="58" y="24" width="78" height="76" rx="10" fill="#FFFFFF" stroke="#E4E4E7" filter={`url(#quote-spot-shadow-${variant})`} />
          <rect x="72" y="38" width="34" height="6" rx="3" fill="#ed1c24" opacity="0.8" />
          <rect x="72" y="54" width="46" height="4" rx="2" fill="#E4E4E7" />
          <rect x="72" y="66" width="38" height="4" rx="2" fill="#F1F1F3" />
          <rect x="72" y="78" width="44" height="4" rx="2" fill="#F1F1F3" />
          <circle cx="148" cy="78" r="20" fill="#FFFFFF" fillOpacity="0.7" stroke="#ed1c24" strokeWidth="2.5" />
          <circle cx="148" cy="78" r="12" stroke="#FCA5A5" strokeWidth="1.5" />
          <path d="M162 92 L174 104" stroke="#ed1c24" strokeWidth="3" strokeLinecap="round" />
          <path d="M118 28 L119.4 33 L124 34.4 L119.4 35.8 L118 41 L116.6 35.8 L112 34.4 L116.6 33 Z" fill="#FCA5A5" />
        </g>
      ) : (
        <g>
          <rect x="44" y="30" width="104" height="58" rx="14" fill="#FFFFFF" stroke="#E4E4E7" filter={`url(#quote-spot-shadow-${variant})`} />
          <path d="M70 88 L78 98 L86 88" fill="#FFFFFF" stroke="#E4E4E7" strokeWidth="1.5" strokeLinejoin="round" />
          <circle cx="62" cy="48" r="4" fill="#FEF2F2" stroke="#FCA5A5" />
          <rect x="72" y="45" width="48" height="5" rx="2.5" fill="#E4E4E7" />
          <rect x="62" y="60" width="64" height="4" rx="2" fill="#F1F1F3" />
          <rect x="62" y="71" width="50" height="4" rx="2" fill="#F1F1F3" />

          <rect x="132" y="44" width="64" height="42" rx="12" fill="#FEF2F2" stroke="#FECACA" />
          <circle cx="148" cy="62" r="3" fill="#ed1c24" opacity="0.8" />
          <rect x="156" y="59" width="28" height="5" rx="2.5" fill="#FCA5A5" />
          <rect x="146" y="72" width="38" height="4" rx="2" fill="#FECACA" />

          <path d="M160 30 L161.6 35.4 L167 37 L161.6 38.6 L160 44 L158.4 38.6 L153 37 L158.4 35.4 Z" fill="#F87171" opacity="0.85" />
          <circle cx="196" cy="94" r="2" fill="#E4E4E7" />
        </g>
      )}
    </svg>
  );
}

/**
 * QuoteGuideArtwork — 「报价系统怎么用」弹窗顶部的三步流程插画。
 * 用「需求 → 估算 → 报价单」三站式构图，与操作指引的三步一一对应；
 * 纯 SVG，与报价列表空状态同一套红白灰视觉语言。
 */
export function QuoteGuideArtwork({ className }: { className?: string }) {
  return (
    <svg viewBox="0 0 960 180" fill="none" aria-hidden className={className}>
      <defs>
        <radialGradient id="quote-guide-glow" cx="0" cy="0" r="1" gradientUnits="userSpaceOnUse" gradientTransform="translate(480 92) scale(380 100)">
          <stop stopColor="#FEF2F2" />
          <stop offset="1" stopColor="#FEF2F2" stopOpacity="0" />
        </radialGradient>
        <radialGradient id="quote-guide-fade" cx="0" cy="0" r="1" gradientUnits="userSpaceOnUse" gradientTransform="translate(480 92) scale(470 110)">
          <stop stopColor="#FFFFFF" />
          <stop offset="0.7" stopColor="#FFFFFF" />
          <stop offset="1" stopColor="#FFFFFF" stopOpacity="0" />
        </radialGradient>
        <pattern id="quote-guide-grid" width="20" height="20" patternUnits="userSpaceOnUse">
          <circle cx="1" cy="1" r="1" fill="#E4E4E7" />
        </pattern>
        <mask id="quote-guide-grid-mask">
          <rect width="960" height="180" fill="url(#quote-guide-fade)" />
        </mask>
        <filter id="quote-guide-shadow" x="380" y="24" width="260" height="150" filterUnits="userSpaceOnUse" colorInterpolationFilters="sRGB">
          <feDropShadow dx="0" dy="6" stdDeviation="7" floodColor="#18181B" floodOpacity="0.06" />
        </filter>
      </defs>

      <ellipse cx="480" cy="92" rx="380" ry="100" fill="url(#quote-guide-glow)" />
      <rect width="960" height="180" fill="url(#quote-guide-grid)" mask="url(#quote-guide-grid-mask)" opacity="0.7" />

      {/* 站点 1：客户需求 */}
      <g>
        <path d="M132 130 L144 144 L156 130" fill="#FFFFFF" stroke="#E4E4E7" strokeWidth="1.5" strokeLinejoin="round" />
        <rect x="96" y="48" width="112" height="82" rx="12" fill="#FFFFFF" stroke="#E4E4E7" />
        <circle cx="116" cy="68" r="4.5" fill="#FEF2F2" stroke="#FCA5A5" />
        <rect x="128" y="65" width="52" height="5" rx="2.5" fill="#E4E4E7" />
        <rect x="116" y="82" width="70" height="4" rx="2" fill="#F1F1F3" />
        <rect x="116" y="94" width="56" height="4" rx="2" fill="#F1F1F3" />
        <rect x="116" y="106" width="64" height="4" rx="2" fill="#F1F1F3" />
        <circle cx="96" cy="48" r="12" fill="#DC2626" />
        <text x="96" y="52" textAnchor="middle" fill="#FFFFFF" fontSize="11" fontWeight="700">1</text>
      </g>

      {/* 站点 2：AI 估算 */}
      <g filter="url(#quote-guide-shadow)">
        <rect x="410" y="40" width="190" height="112" rx="14" fill="#FFFFFF" stroke="#D4D4D8" />
        <rect x="432" y="60" width="52" height="7" rx="3.5" fill="#DC2626" opacity="0.85" />
        <rect x="494" y="60" width="64" height="7" rx="3.5" fill="#E4E4E7" />
        <line x1="432" y1="80" x2="578" y2="80" stroke="#F4F4F5" strokeWidth="1.5" />
        <rect x="432" y="92" width="58" height="4" rx="2" fill="#E4E4E7" />
        <rect x="540" y="92" width="38" height="4" rx="2" fill="#E4E4E7" />
        <rect x="432" y="104" width="72" height="4" rx="2" fill="#E4E4E7" />
        <rect x="540" y="104" width="38" height="4" rx="2" fill="#E4E4E7" />
        <rect x="432" y="120" width="146" height="16" rx="6" fill="#FEF2F2" stroke="#FECACA" />
        <rect x="440" y="126" width="40" height="4" rx="2" fill="#F87171" />
        <rect x="546" y="125" width="26" height="6" rx="3" fill="#DC2626" />
        <circle cx="410" cy="48" r="12" fill="#DC2626" />
        <text x="410" y="52" textAnchor="middle" fill="#FFFFFF" fontSize="11" fontWeight="700">2</text>
      </g>

      {/* 站点 3：报价单 */}
      <g transform="rotate(2 790 100)">
        <rect x="722" y="42" width="136" height="122" rx="12" fill="#FFFFFF" stroke="#D4D4D8" />
        <rect x="742" y="60" width="40" height="6" rx="3" fill="#DC2626" opacity="0.85" />
        <rect x="790" y="60" width="48" height="6" rx="3" fill="#E4E4E7" />
        <line x1="742" y1="78" x2="838" y2="78" stroke="#F4F4F5" strokeWidth="1.5" />
        <rect x="742" y="88" width="36" height="4" rx="2" fill="#E4E4E7" />
        <rect x="802" y="88" width="30" height="4" rx="2" fill="#E4E4E7" />
        <rect x="742" y="100" width="44" height="4" rx="2" fill="#E4E4E7" />
        <rect x="802" y="100" width="30" height="4" rx="2" fill="#E4E4E7" />
        <rect x="742" y="116" width="96" height="18" rx="6" fill="#FEF2F2" stroke="#FECACA" />
        <rect x="750" y="123" width="30" height="4" rx="2" fill="#F87171" />
        <rect x="810" y="122" width="22" height="6" rx="3" fill="#DC2626" />
        <circle cx="838" cy="148" r="12" fill="#FFF1F2" stroke="#FCA5A5" strokeWidth="1.5" />
        <path d="M838 142 L839.5 146 L843.5 148 L839.5 150 L838 154 L836.5 150 L832.5 148 L836.5 146 Z" fill="#F87171" opacity="0.85" />
        <circle cx="722" cy="48" r="12" fill="#DC2626" />
        <text x="722" y="52" textAnchor="middle" fill="#FFFFFF" fontSize="11" fontWeight="700">3</text>
      </g>

      {/* 站点之间的虚线路径 */}
      <path d="M212 92 C 260 92 300 92 340 92 L 386 92" stroke="#FCA5A5" strokeWidth="1.5" strokeDasharray="4 5" strokeLinecap="round" />
      <path d="M386 88 L394 92 L386 96" stroke="#F87171" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" />
      <path d="M606 92 C 650 92 680 92 710 92" stroke="#FCA5A5" strokeWidth="1.5" strokeDasharray="4 5" strokeLinecap="round" />
      <path d="M710 88 L718 92 L710 96" stroke="#F87171" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" />

      {/* 点缀 */}
      <path d="M286 44 L287.4 49 L292 50.4 L287.4 51.8 L286 57 L284.6 51.8 L280 50.4 L284.6 49 Z" fill="#FCA5A5" opacity="0.9" />
      <path d="M666 142 L667.4 147 L672 148.4 L667.4 149.8 L666 155 L664.6 149.8 L660 148.4 L664.6 147 Z" fill="#FCA5A5" opacity="0.8" />
      <circle cx="250" cy="132" r="2" fill="#E4E4E7" />
      <circle cx="690" cy="36" r="2" fill="#E4E4E7" />
    </svg>
  );
}

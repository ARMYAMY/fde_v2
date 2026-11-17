/**
 * QuotePriceBookArtwork — 价目表页「还没有启用中的价目表」空状态插画。
 * 左侧计算器 + 中间四类费率表 + 右侧费率浮签，表达「一份可计算的费率基线」；
 * 纯 SVG，沿用报价模块的红白灰视觉语言。
 */
export function QuotePriceBookArtwork({ className }: { className?: string }) {
  return (
    <svg viewBox="0 0 1000 280" fill="none" aria-hidden className={className}>
      <defs>
        <radialGradient id="quote-rate-glow" cx="0" cy="0" r="1" gradientUnits="userSpaceOnUse" gradientTransform="translate(500 140) scale(400 130)">
          <stop stopColor="#FEF2F2" />
          <stop offset="1" stopColor="#FEF2F2" stopOpacity="0" />
        </radialGradient>
        <radialGradient id="quote-rate-fade" cx="0" cy="0" r="1" gradientUnits="userSpaceOnUse" gradientTransform="translate(500 140) scale(490 150)">
          <stop stopColor="#FFFFFF" />
          <stop offset="0.7" stopColor="#FFFFFF" />
          <stop offset="1" stopColor="#FFFFFF" stopOpacity="0" />
        </radialGradient>
        <pattern id="quote-rate-grid" width="22" height="22" patternUnits="userSpaceOnUse">
          <circle cx="1" cy="1" r="1" fill="#E4E4E7" />
        </pattern>
        <mask id="quote-rate-grid-mask">
          <rect width="1000" height="280" fill="url(#quote-rate-fade)" />
        </mask>
        <filter id="quote-rate-shadow" x="290" y="20" width="390" height="250" filterUnits="userSpaceOnUse" colorInterpolationFilters="sRGB">
          <feDropShadow dx="0" dy="8" stdDeviation="9" floodColor="#18181B" floodOpacity="0.07" />
        </filter>
      </defs>

      <ellipse cx="500" cy="140" rx="400" ry="130" fill="url(#quote-rate-glow)" />
      <rect width="1000" height="280" fill="url(#quote-rate-grid)" mask="url(#quote-rate-grid-mask)" opacity="0.75" />

      {/* 左侧：计算器 */}
      <g>
        <rect x="126" y="84" width="126" height="150" rx="16" fill="#FFFFFF" stroke="#E4E4E7" />
        <rect x="144" y="102" width="90" height="30" rx="7" fill="#FEF2F2" stroke="#FECACA" />
        <rect x="152" y="113" width="34" height="7" rx="3.5" fill="#F87171" />
        <rect x="144" y="144" width="22" height="16" rx="4" fill="#FAFAFA" stroke="#E4E4E7" />
        <rect x="178" y="144" width="22" height="16" rx="4" fill="#FAFAFA" stroke="#E4E4E7" />
        <rect x="212" y="144" width="22" height="16" rx="4" fill="#FAFAFA" stroke="#E4E4E7" />
        <rect x="144" y="168" width="22" height="16" rx="4" fill="#FAFAFA" stroke="#E4E4E7" />
        <rect x="178" y="168" width="22" height="16" rx="4" fill="#FAFAFA" stroke="#E4E4E7" />
        <rect x="212" y="168" width="22" height="16" rx="4" fill="#FAFAFA" stroke="#E4E4E7" />
        <rect x="144" y="192" width="22" height="16" rx="4" fill="#FAFAFA" stroke="#E4E4E7" />
        <rect x="178" y="192" width="22" height="16" rx="4" fill="#FAFAFA" stroke="#E4E4E7" />
        <rect x="212" y="192" width="22" height="16" rx="4" fill="#DC2626" opacity="0.85" />
      </g>

      {/* 计算器到费率表的虚线路径 */}
      <path d="M258 158 C 280 158 300 158 316 158" stroke="#FCA5A5" strokeWidth="1.5" strokeDasharray="4 5" strokeLinecap="round" />
      <path d="M316 154 L324 158 L316 162" stroke="#F87171" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" />

      {/* 中间：四类费率表 */}
      <g transform="rotate(-2 480 140)" filter="url(#quote-rate-shadow)">
        <rect x="326" y="36" width="310" height="208" rx="16" fill="#FFFFFF" stroke="#D4D4D8" />
        <rect x="348" y="58" width="62" height="8" rx="4" fill="#DC2626" opacity="0.85" />
        <rect x="420" y="58" width="96" height="8" rx="4" fill="#E4E4E7" />
        <line x1="348" y1="80" x2="614" y2="80" stroke="#F4F4F5" strokeWidth="1.5" />

        <circle cx="352" cy="98" r="3" fill="#DC2626" opacity="0.8" />
        <text x="364" y="102" fill="#71717A" fontSize="11" fontWeight="500">人力与专家</text>
        <rect x="470" y="96" width="62" height="5" rx="2.5" fill="#E4E4E7" />
        <rect x="552" y="96" width="34" height="5" rx="2.5" fill="#E4E4E7" />
        <rect x="600" y="95" width="14" height="7" rx="3.5" fill="#F87171" />

        <circle cx="352" cy="126" r="3" fill="#DC2626" opacity="0.6" />
        <text x="364" y="130" fill="#71717A" fontSize="11" fontWeight="500">算力硬件</text>
        <rect x="470" y="124" width="74" height="5" rx="2.5" fill="#E4E4E7" />
        <rect x="552" y="124" width="34" height="5" rx="2.5" fill="#E4E4E7" />
        <rect x="600" y="123" width="14" height="7" rx="3.5" fill="#E4E4E7" />

        <circle cx="352" cy="154" r="3" fill="#DC2626" opacity="0.6" />
        <text x="364" y="158" fill="#71717A" fontSize="11" fontWeight="500">云与 Token</text>
        <rect x="470" y="152" width="56" height="5" rx="2.5" fill="#E4E4E7" />
        <rect x="552" y="152" width="34" height="5" rx="2.5" fill="#E4E4E7" />
        <rect x="600" y="151" width="14" height="7" rx="3.5" fill="#E4E4E7" />

        <circle cx="352" cy="182" r="3" fill="#DC2626" opacity="0.6" />
        <text x="364" y="186" fill="#71717A" fontSize="11" fontWeight="500">软件与差旅</text>
        <rect x="470" y="180" width="68" height="5" rx="2.5" fill="#E4E4E7" />
        <rect x="552" y="180" width="34" height="5" rx="2.5" fill="#E4E4E7" />
        <rect x="600" y="179" width="14" height="7" rx="3.5" fill="#E4E4E7" />

        <line x1="348" y1="200" x2="614" y2="200" stroke="#F4F4F5" strokeWidth="1.5" />
        <rect x="348" y="210" width="92" height="16" rx="6" fill="#FEF2F2" stroke="#FECACA" />
        <rect x="356" y="216" width="38" height="4" rx="2" fill="#F87171" />
        <rect x="566" y="212" width="48" height="12" rx="5" fill="#DC2626" opacity="0.9" />

        <circle cx="612" cy="214" r="14" fill="#FFF1F2" stroke="#FCA5A5" strokeWidth="1.5" />
        <circle cx="612" cy="214" r="9" stroke="#FCA5A5" strokeDasharray="3 3" />
        <path d="M612 207 L613.8 211.8 L618.6 213.6 L613.8 215.4 L612 220.2 L610.2 215.4 L605.4 213.6 L610.2 211.8 Z" fill="#F87171" opacity="0.85" />
      </g>

      {/* 右侧：费率浮签 */}
      <g>
        <rect x="700" y="72" width="112" height="26" rx="13" fill="#FFFFFF" stroke="#E4E4E7" />
        <circle cx="714" cy="85" r="3" fill="#DC2626" opacity="0.7" />
        <text x="726" y="89" fill="#71717A" fontSize="10" fontWeight="500">人天单价</text>

        <rect x="724" y="110" width="100" height="26" rx="13" fill="#FFFFFF" stroke="#E4E4E7" />
        <circle cx="738" cy="123" r="3" fill="#F87171" opacity="0.8" />
        <text x="750" y="127" fill="#71717A" fontSize="10" fontWeight="500">硬件成本</text>

        <rect x="700" y="148" width="106" height="26" rx="13" fill="#FFFFFF" stroke="#E4E4E7" />
        <circle cx="714" cy="161" r="3" fill="#DC2626" opacity="0.7" />
        <text x="726" y="165" fill="#71717A" fontSize="10" fontWeight="500">税率红线</text>
      </g>

      {/* 点缀 */}
      <path d="M292 62 L293.6 67.4 L299 69 L293.6 70.6 L292 76 L290.4 70.6 L285 69 L290.4 67.4 Z" fill="#FCA5A5" />
      <path d="M662 230 L663.6 235.4 L669 237 L663.6 238.6 L662 244 L660.4 238.6 L655 237 L660.4 235.4 Z" fill="#FCA5A5" opacity="0.8" />
      <circle cx="226" cy="52" r="2.5" fill="#E4E4E7" />
      <circle cx="862" cy="204" r="2.5" fill="#E4E4E7" />
    </svg>
  );
}

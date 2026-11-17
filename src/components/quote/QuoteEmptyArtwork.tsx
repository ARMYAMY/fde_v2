/**
 * QuoteEmptyArtwork — 报价列表空状态的背景插画。
 * 纯 SVG 轻量实现（无位图、无第三方图库），用「客户需求 → AI 估算 → 报价单」的意象填充留白；
 * 颜色严格取自红白灰主题，低对比度，保证正文与模板卡仍是第一视觉层级。
 */
export function QuoteEmptyArtwork({ className }: { className?: string }) {
  return (
    <svg viewBox="248 6 732 280" fill="none" aria-hidden className={className}>
      <defs>
        <radialGradient id="quote-empty-glow" cx="0" cy="0" r="1" gradientUnits="userSpaceOnUse" gradientTransform="translate(600 150) scale(430 150)">
          <stop stopColor="#FEF2F2" />
          <stop offset="1" stopColor="#FEF2F2" stopOpacity="0" />
        </radialGradient>
        <radialGradient id="quote-empty-fade" cx="0" cy="0" r="1" gradientUnits="userSpaceOnUse" gradientTransform="translate(600 150) scale(560 180)">
          <stop stopColor="#FFFFFF" />
          <stop offset="0.7" stopColor="#FFFFFF" />
          <stop offset="1" stopColor="#FFFFFF" stopOpacity="0" />
        </radialGradient>
        <pattern id="quote-empty-grid" width="22" height="22" patternUnits="userSpaceOnUse">
          <circle cx="1" cy="1" r="1" fill="#E4E4E7" />
        </pattern>
        <mask id="quote-empty-grid-mask">
          <rect width="1200" height="300" fill="url(#quote-empty-fade)" />
        </mask>
        <filter id="quote-empty-shadow" x="480" y="30" width="340" height="250" filterUnits="userSpaceOnUse" colorInterpolationFilters="sRGB">
          <feDropShadow dx="0" dy="8" stdDeviation="10" floodColor="#18181B" floodOpacity="0.07" />
        </filter>
      </defs>

      <ellipse cx="600" cy="150" rx="430" ry="150" fill="url(#quote-empty-glow)" />
      <rect width="1200" height="300" fill="url(#quote-empty-grid)" mask="url(#quote-empty-grid-mask)" opacity="0.75" />

      {/* 背景层：第二张报价单，制造层次 */}
      <g transform="rotate(5 760 150)" opacity="0.9">
        <rect x="660" y="50" width="230" height="176" rx="16" fill="#FCFCFD" stroke="#E4E4E7" />
        <rect x="684" y="74" width="62" height="7" rx="3.5" fill="#E4E4E7" />
        <rect x="684" y="96" width="150" height="5" rx="2.5" fill="#F1F1F3" />
        <rect x="684" y="110" width="120" height="5" rx="2.5" fill="#F1F1F3" />
        <rect x="684" y="124" width="138" height="5" rx="2.5" fill="#F1F1F3" />
      </g>

      {/* 左侧：客户需求卡片 */}
      <g>
        <text x="330" y="96" fill="#A1A1AA" fontSize="11" fontWeight="500">客户需求</text>
        <path d="M372 198 L386 214 L400 198" fill="#FFFFFF" stroke="#E4E4E7" strokeWidth="1.5" strokeLinejoin="round" />
        <rect x="330" y="106" width="120" height="92" rx="14" fill="#FFFFFF" stroke="#E4E4E7" />
        <circle cx="352" cy="126" r="5" fill="#FEF2F2" stroke="#FCA5A5" />
        <rect x="366" y="123" width="58" height="5" rx="2.5" fill="#E4E4E7" />
        <rect x="350" y="142" width="76" height="5" rx="2.5" fill="#F1F1F3" />
        <rect x="350" y="156" width="62" height="5" rx="2.5" fill="#F1F1F3" />
        <rect x="350" y="170" width="70" height="5" rx="2.5" fill="#F1F1F3" />
      </g>

      {/* 中间：需求流向报价单的虚线路径 + AI 节点 */}
      <path d="M456 152 C 472 152 484 152 498 152" stroke="#FCA5A5" strokeWidth="1.5" strokeDasharray="4 5" strokeLinecap="round" />
      <path d="M498 148 L506 152 L498 156" stroke="#F87171" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" />
      <path d="M492 126 L494.4 132.6 L501 135 L494.4 137.4 L492 144 L489.6 137.4 L483 135 L489.6 132.6 Z" fill="#DC2626" opacity="0.82" />

      {/* 主报价单：抬头、明细行、合计条与印章 */}
      <text x="520" y="48" fill="#A1A1AA" fontSize="11" fontWeight="500">报价单</text>
      <g transform="rotate(-3 645 150)" filter="url(#quote-empty-shadow)">
        <rect x="520" y="58" width="250" height="180" rx="16" fill="#FFFFFF" stroke="#D4D4D8" />
        <rect x="546" y="80" width="64" height="8" rx="4" fill="#DC2626" opacity="0.85" />
        <rect x="622" y="80" width="92" height="8" rx="4" fill="#E4E4E7" />
        <line x1="546" y1="102" x2="744" y2="102" stroke="#F4F4F5" strokeWidth="1.5" />

        <rect x="546" y="116" width="66" height="5" rx="2.5" fill="#E4E4E7" />
        <rect x="700" y="116" width="44" height="5" rx="2.5" fill="#E4E4E7" />
        <rect x="546" y="130" width="84" height="5" rx="2.5" fill="#E4E4E7" />
        <rect x="700" y="130" width="44" height="5" rx="2.5" fill="#E4E4E7" />
        <rect x="546" y="144" width="58" height="5" rx="2.5" fill="#E4E4E7" />
        <rect x="700" y="144" width="44" height="5" rx="2.5" fill="#E4E4E7" />

        <rect x="546" y="166" width="198" height="26" rx="7" fill="#FEF2F2" stroke="#FECACA" />
        <rect x="558" y="177" width="44" height="5" rx="2.5" fill="#F87171" />
        <rect x="690" y="176" width="42" height="7" rx="3.5" fill="#DC2626" />

        <circle cx="738" cy="208" r="17" fill="#FFF1F2" stroke="#FCA5A5" strokeWidth="1.5" />
        <circle cx="738" cy="208" r="11" stroke="#FCA5A5" strokeDasharray="3 3" />
        <path d="M738 200 L740.2 205.8 L746 208 L740.2 210.2 L738 216 L735.8 210.2 L730 208 L735.8 205.8 Z" fill="#F87171" opacity="0.85" />
      </g>

      {/* 右侧：三条估算指标卡，暗示 AI 拆解结果 */}
      <g>
        <path d="M790 140 C 816 118 820 96 838 95" stroke="#E4E4E7" strokeDasharray="3 5" strokeLinecap="round" />
        <rect x="838" y="82" width="104" height="26" rx="13" fill="#FFFFFF" stroke="#E4E4E7" />
        <circle cx="852" cy="95" r="3" fill="#DC2626" opacity="0.7" />
        <text x="862" y="99" fill="#71717A" fontSize="10" fontWeight="500">人天</text>

        <rect x="862" y="120" width="92" height="26" rx="13" fill="#FFFFFF" stroke="#E4E4E7" />
        <circle cx="876" cy="133" r="3" fill="#F87171" opacity="0.8" />
        <text x="886" y="137" fill="#71717A" fontSize="10" fontWeight="500">税率</text>

        <rect x="838" y="158" width="112" height="26" rx="13" fill="#FFFFFF" stroke="#E4E4E7" />
        <circle cx="852" cy="171" r="3" fill="#DC2626" opacity="0.7" />
        <text x="862" y="175" fill="#71717A" fontSize="10" fontWeight="500">毛利</text>
      </g>

      {/* 点缀：星芒与漂浮点 */}
      <path d="M312 62 L313.8 68.2 L320 70 L313.8 71.8 L312 78 L310.2 71.8 L304 70 L310.2 68.2 Z" fill="#FCA5A5" />
      <path d="M806 38 L807.6 43.4 L813 45 L807.6 46.6 L806 52 L804.4 46.6 L799 45 L804.4 43.4 Z" fill="#FCA5A5" opacity="0.8" />
      <path d="M940 204 L941.6 209.4 L947 211 L941.6 212.6 L940 218 L938.4 212.6 L933 211 L938.4 209.4 Z" fill="#FCA5A5" opacity="0.7" />
      <circle cx="284" cy="186" r="2.5" fill="#E4E4E7" />
      <circle cx="818" cy="242" r="2.5" fill="#E4E4E7" />
      <circle cx="930" cy="66" r="2.5" fill="#E4E4E7" />
    </svg>
  );
}

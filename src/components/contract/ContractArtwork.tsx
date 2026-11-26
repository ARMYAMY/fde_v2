/**
 * ContractArtwork — 合同模块轻量 SVG 插画（纯 SVG，无位图）。
 * 2026-11-17 起与报价模块同一套红白灰视觉语言：点阵网格 + 淡红光晕 + 白纸柔影 + 星芒点缀；
 * 颜色严格取自报价主题（zinc / #ed1c24 / 单据红 #d00018）。
 * 动画沿用 contract-* CSS 类（页面动效体系）：reduced-motion 与打印下自动关闭（见 index.css）。
 */

/** 详情页头右侧氛围装饰：带印章的合同纸在点阵光晕中，宽 120 高 96。 */
export function ContractHeaderArt({ className }: { className?: string }) {
  return (
    <svg viewBox="0 0 120 96" fill="none" aria-hidden className={className}>
      <defs>
        <radialGradient id="contract-head-glow" cx="0" cy="0" r="1" gradientUnits="userSpaceOnUse" gradientTransform="translate(64 48) scale(52 38)">
          <stop stopColor="#FEF2F2" />
          <stop offset="1" stopColor="#FEF2F2" stopOpacity="0" />
        </radialGradient>
        <pattern id="contract-head-grid" width="18" height="18" patternUnits="userSpaceOnUse">
          <circle cx="1" cy="1" r="1" fill="#E4E4E7" />
        </pattern>
        <mask id="contract-head-grid-mask">
          <rect x="0" y="0" width="120" height="96" fill="white" />
        </mask>
        <filter id="contract-head-shadow" x="24" y="8" width="74" height="86" filterUnits="userSpaceOnUse" colorInterpolationFilters="sRGB">
          <feDropShadow dx="0" dy="5" stdDeviation="5" floodColor="#18181B" floodOpacity="0.07" />
        </filter>
      </defs>

      <ellipse cx="64" cy="48" rx="52" ry="38" fill="url(#contract-head-glow)" />
      <rect x="0" y="0" width="120" height="96" fill="url(#contract-head-grid)" mask="url(#contract-head-grid-mask)" opacity="0.5" />

      {/* 纸张：白纸 + 柔影 + 红色抬头线 */}
      <g className="contract-rise" filter="url(#contract-head-shadow)">
        <rect x="32" y="12" width="60" height="74" rx="7" fill="#FFFFFF" stroke="#D4D4D8" />
        <rect x="42" y="24" width="26" height="3.5" rx="1.75" fill="#ed1c24" opacity="0.85" />
        <rect x="42" y="34" width="40" height="2.5" rx="1.25" fill="#F1F1F3" />
        <rect x="42" y="42" width="34" height="2.5" rx="1.25" fill="#F1F1F3" />
        <rect x="42" y="50" width="38" height="2.5" rx="1.25" fill="#F1F1F3" />
        <rect x="42" y="58" width="30" height="2.5" rx="1.25" fill="#F1F1F3" />
        {/* 合计行 */}
        <rect x="42" y="66" width="18" height="2.5" rx="1.25" fill="#A1A1AA" />
        <rect x="64" y="65.5" width="14" height="3" rx="1.5" fill="#D00018" opacity="0.7" />
      </g>

      {/* 印章：轻描红双圈 + 五角星，呼吸发光 */}
      <g className="contract-glow" style={{ transformOrigin: "84px 70px" }}>
        <circle cx="84" cy="70" r="12" fill="#FFF1F2" fillOpacity="0.55" stroke="#FCA5A5" strokeWidth="2" />
        <circle cx="84" cy="70" r="8.5" stroke="#FCA5A5" strokeWidth="1" strokeDasharray="2.5 2.5" />
        <path
          d="M84 64.5 L85.4 68.1 L89.2 68.3 L86.3 70.7 L87.3 74.4 L84 72.3 L80.7 74.4 L81.7 70.7 L78.8 68.3 L82.6 68.1 Z"
          fill="#F87171"
          opacity="0.85"
        />
      </g>

      {/* 左侧流动虚线：报价 → 合同 */}
      <path
        className="contract-dash"
        d="M8 50 C 14 50 18 50 26 50"
        stroke="#FCA5A5"
        strokeWidth="1.5"
        strokeDasharray="4 4"
        strokeLinecap="round"
      />
      <circle cx="8" cy="50" r="2.5" fill="#FCA5A5" />

      {/* 星芒点缀 */}
      <path d="M22 22 L22.9 24.9 L25.8 25.8 L22.9 26.7 L22 29.6 L21.1 26.7 L18.2 25.8 L21.1 24.9 Z" fill="#FCA5A5" opacity="0.8" />
      <circle cx="14" cy="76" r="2" fill="#E4E4E7" />
    </svg>
  );
}

/** 空状态插画：前景合同 + 背景纸 + 签字笔 + 引导箭头，宽 320 高 140（报价 QuoteEmptyArtwork 同族构图）。 */
export function ContractEmptyArt({ className }: { className?: string }) {
  return (
    <svg viewBox="0 0 320 140" fill="none" aria-hidden className={className}>
      <defs>
        <radialGradient id="contract-empty-glow" cx="0" cy="0" r="1" gradientUnits="userSpaceOnUse" gradientTransform="translate(160 74) scale(130 52)">
          <stop stopColor="#FEF2F2" />
          <stop offset="1" stopColor="#FEF2F2" stopOpacity="0" />
        </radialGradient>
        <pattern id="contract-empty-grid" width="20" height="20" patternUnits="userSpaceOnUse">
          <circle cx="1" cy="1" r="1" fill="#E4E4E7" />
        </pattern>
        <mask id="contract-empty-grid-mask">
          <rect width="320" height="140" fill="white" />
        </mask>
        <filter id="contract-empty-shadow" x="60" y="20" width="140" height="110" filterUnits="userSpaceOnUse" colorInterpolationFilters="sRGB">
          <feDropShadow dx="0" dy="7" stdDeviation="8" floodColor="#18181B" floodOpacity="0.07" />
        </filter>
      </defs>

      <ellipse cx="160" cy="74" rx="130" ry="52" fill="url(#contract-empty-glow)" />
      <rect width="320" height="140" fill="url(#contract-empty-grid)" mask="url(#contract-empty-grid-mask)" opacity="0.55" />

      {/* 背景纸：微旋转制造层次 */}
      <g transform="rotate(5 220 74)" opacity="0.7">
        <rect x="180" y="30" width="110" height="88" rx="12" fill="#FCFCFD" stroke="#E4E4E7" />
        <rect x="198" y="46" width="40" height="4" rx="2" fill="#E4E4E7" />
        <rect x="198" y="58" width="70" height="3" rx="1.5" fill="#F1F1F3" />
        <rect x="198" y="68" width="56" height="3" rx="1.5" fill="#F1F1F3" />
        <rect x="198" y="78" width="64" height="3" rx="1.5" fill="#F1F1F3" />
      </g>

      {/* 前景主合同：白纸 + 柔影 + 抬头红线（进入动效） */}
      <g className="contract-rise" filter="url(#contract-empty-shadow)">
        <rect x="70" y="26" width="118" height="96" rx="12" fill="#FFFFFF" stroke="#D4D4D8" />
        <rect x="86" y="42" width="30" height="4" rx="2" fill="#ed1c24" opacity="0.85" />
        <rect x="86" y="54" width="78" height="3" rx="1.5" fill="#F1F1F3" />
        <rect x="86" y="63" width="64" height="3" rx="1.5" fill="#F1F1F3" />
        <rect x="86" y="72" width="72" height="3" rx="1.5" fill="#F1F1F3" />
        <rect x="86" y="81" width="52" height="3" rx="1.5" fill="#F1F1F3" />
        {/* 合计行 */}
        <rect x="86" y="90" width="22" height="2.5" rx="1.25" fill="#A1A1AA" />
        <rect x="112" y="89.5" width="18" height="3" rx="1.5" fill="#D00018" opacity="0.7" />
        {/* 签字线 */}
        <path d="M86 112 L124 112" stroke="#A1A1AA" strokeWidth="1.25" strokeDasharray="3 3" strokeLinecap="round" />
        <rect x="128" y="109" width="26" height="4" rx="2" fill="#D00018" opacity="0.35" />
      </g>

      {/* 签字笔：笔尖指向签字线 */}
      <g className="contract-rise" transform="rotate(38 176 96)">
        <rect x="170" y="70" width="7" height="30" rx="2.5" fill="#FFFFFF" stroke="#D4D4D8" />
        <rect x="170" y="70" width="7" height="8" rx="2.5" fill="#ed1c24" opacity="0.8" />
        <path d="M173.5 104 L171 99 L176 99 Z" fill="#71717A" />
      </g>

      {/* 印章：轻描红 */}
      <g className="contract-glow" style={{ transformOrigin: "152px 108px" }}>
        <circle cx="152" cy="108" r="11" fill="#FFF1F2" fillOpacity="0.55" stroke="#FCA5A5" strokeWidth="1.75" />
        <path d="M152 103 L153.2 106.2 L156.6 106.4 L154 108.6 L154.9 111.9 L152 110 L149.1 111.9 L150 108.6 L147.4 106.4 L150.8 106.2 Z" fill="#F87171" opacity="0.85" />
      </g>

      {/* 引导箭头：报价单流向合同（虚线流动） */}
      <path
        className="contract-dash"
        d="M8 74 C 30 74 44 74 60 74"
        stroke="#FCA5A5"
        strokeWidth="1.5"
        strokeDasharray="4 5"
        strokeLinecap="round"
      />
      <path d="M58 70 L64 74 L58 78" stroke="#F87171" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" />
      <rect x="6" y="60" width="4" height="28" rx="2" fill="#E4E4E7" />

      {/* 星芒点缀 */}
      <path d="M262 34 L263 36.9 L265.9 37.8 L263 38.7 L262 41.6 L261 38.7 L258.1 37.8 L261 36.9 Z" fill="#FCA5A5" opacity="0.8" />
      <path d="M40 108 L40.8 110.6 L43.4 111.4 L40.8 112.2 L40 114.8 L39.2 112.2 L36.6 111.4 L39.2 110.6 Z" fill="#FCA5A5" opacity="0.7" />
      <circle cx="298" cy="94" r="2" fill="#E4E4E7" />
    </svg>
  );
}

/** 搜索无结果的紧凑小画：放大镜扫过合同纸（报价 QuoteSpotArtwork search 同族），宽 240 高 120。 */
export function ContractSearchSpotArt({ className }: { className?: string }) {
  return (
    <svg viewBox="0 0 240 120" fill="none" aria-hidden className={className}>
      <defs>
        <radialGradient id="contract-spot-glow" cx="0" cy="0" r="1" gradientUnits="userSpaceOnUse" gradientTransform="translate(120 60) scale(100 52)">
          <stop stopColor="#FEF2F2" />
          <stop offset="1" stopColor="#FEF2F2" stopOpacity="0" />
        </radialGradient>
        <filter id="contract-spot-shadow" x="40" y="16" width="160" height="100" filterUnits="userSpaceOnUse" colorInterpolationFilters="sRGB">
          <feDropShadow dx="0" dy="4" stdDeviation="4" floodColor="#18181B" floodOpacity="0.06" />
        </filter>
      </defs>

      <ellipse cx="120" cy="60" rx="100" ry="52" fill="url(#contract-spot-glow)" />

      {/* 合同纸 + 红抬头 */}
      <rect x="58" y="24" width="78" height="76" rx="10" fill="#FFFFFF" stroke="#E4E4E7" filter="url(#contract-spot-shadow)" />
      <rect x="72" y="38" width="34" height="6" rx="3" fill="#ed1c24" opacity="0.8" />
      <rect x="72" y="54" width="46" height="4" rx="2" fill="#E4E4E7" />
      <rect x="72" y="66" width="38" height="4" rx="2" fill="#F1F1F3" />
      <rect x="72" y="78" width="44" height="4" rx="2" fill="#F1F1F3" />

      {/* 放大镜：品牌红 */}
      <circle cx="148" cy="78" r="20" fill="#FFFFFF" fillOpacity="0.7" stroke="#ed1c24" strokeWidth="2.5" />
      <circle cx="148" cy="78" r="12" stroke="#FCA5A5" strokeWidth="1.5" />
      <path d="M162 92 L174 104" stroke="#ed1c24" strokeWidth="3" strokeLinecap="round" />

      {/* 星芒 */}
      <path d="M118 28 L119.4 33 L124 34.4 L119.4 35.8 L118 41 L116.6 35.8 L112 34.4 L116.6 33 Z" fill="#FCA5A5" />
    </svg>
  );
}

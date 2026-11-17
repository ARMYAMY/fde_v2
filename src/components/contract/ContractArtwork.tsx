/**
 * ContractArtwork — 合同模块轻量 SVG 插画（纯 SVG，无位图）。
 * 颜色严格取自红白灰主题（zinc / #dc2626 / 单据红 #d00018）。
 * 动画走 contract-* CSS 类：reduced-motion 与打印下自动关闭（见 index.css）。
 */

/** 详情页头右侧氛围装饰：一份带印章弧线的合同纸 + 流动虚线，宽 120 高 96。 */
export function ContractHeaderArt({ className }: { className?: string }) {
  return (
    <svg viewBox="0 0 120 96" fill="none" aria-hidden className={className}>
      <defs>
        <linearGradient id="contract-art-glow" x1="0" y1="0" x2="1" y2="1">
          <stop stopColor="#FEF2F2" />
          <stop offset="1" stopColor="#FEF2F2" stopOpacity="0" />
        </linearGradient>
      </defs>
      <ellipse cx="60" cy="52" rx="56" ry="40" fill="url(#contract-art-glow)" />

      {/* 纸张 */}
      <g className="contract-rise">
        <rect x="30" y="12" width="60" height="74" rx="6" fill="#FFFFFF" stroke="#E4E4E7" />
        {/* 抬头红线 */}
        <rect x="40" y="24" width="26" height="3.5" rx="1.75" fill="#DC2626" opacity="0.85" />
        <rect x="40" y="34" width="40" height="2.5" rx="1.25" fill="#F1F1F3" />
        <rect x="40" y="42" width="34" height="2.5" rx="1.25" fill="#F1F1F3" />
        <rect x="40" y="50" width="38" height="2.5" rx="1.25" fill="#F1F1F3" />
        <rect x="40" y="58" width="30" height="2.5" rx="1.25" fill="#F1F1F3" />
        {/* 合计行 */}
        <rect x="40" y="66" width="18" height="2.5" rx="1.25" fill="#A1A1AA" />
        <rect x="62" y="66" width="14" height="2.5" rx="1.25" fill="#D00018" opacity="0.7" />
      </g>

      {/* 印章：红色双圈 + 五角星，轻微呼吸 */}
      <g className="contract-glow" style={{ transformOrigin: "82px 70px" }}>
        <circle cx="82" cy="70" r="12" stroke="#D00018" strokeWidth="2" opacity="0.8" />
        <circle cx="82" cy="70" r="9" stroke="#D00018" strokeWidth="1" opacity="0.45" />
        <path
          d="M82 64.5 L83.4 68.1 L87.2 68.3 L84.3 70.7 L85.3 74.4 L82 72.3 L78.7 74.4 L79.7 70.7 L76.8 68.3 L80.6 68.1 Z"
          fill="#D00018"
          opacity="0.8"
        />
      </g>

      {/* 左侧流动虚线：需求 → 合同 */}
      <path
        className="contract-dash"
        d="M6 50 C 14 50 18 50 24 50"
        stroke="#FCA5A5"
        strokeWidth="1.5"
        strokeDasharray="4 4"
        strokeLinecap="round"
      />
      <circle cx="8" cy="50" r="2.5" fill="#FCA5A5" />
    </svg>
  );
}

/** 空状态插画：一份「待生成的合同」+ 签字笔 + 引导箭头，宽 320 高 140。 */
export function ContractEmptyArt({ className }: { className?: string }) {
  return (
    <svg viewBox="0 0 320 140" fill="none" aria-hidden className={className}>
      <ellipse cx="160" cy="74" rx="130" ry="52" fill="#FEF2F2" opacity="0.55" />

      {/* 背景纸 */}
      <g transform="rotate(-4 160 74)" opacity="0.55">
        <rect x="150" y="30" width="110" height="88" rx="8" fill="#FCFCFD" stroke="#E4E4E7" />
        <rect x="166" y="46" width="40" height="4" rx="2" fill="#E4E4E7" />
        <rect x="166" y="58" width="70" height="3" rx="1.5" fill="#F1F1F3" />
        <rect x="166" y="68" width="56" height="3" rx="1.5" fill="#F1F1F3" />
        <rect x="166" y="78" width="64" height="3" rx="1.5" fill="#F1F1F3" />
      </g>

      {/* 前景主合同（进入动效） */}
      <g className="contract-rise">
        <rect x="70" y="26" width="118" height="96" rx="10" fill="#FFFFFF" stroke="#E4E4E7" />
        <rect x="86" y="42" width="30" height="4" rx="2" fill="#DC2626" opacity="0.85" />
        <rect x="86" y="54" width="78" height="3" rx="1.5" fill="#F1F1F3" />
        <rect x="86" y="63" width="64" height="3" rx="1.5" fill="#F1F1F3" />
        <rect x="86" y="72" width="72" height="3" rx="1.5" fill="#F1F1F3" />
        <rect x="86" y="81" width="52" height="3" rx="1.5" fill="#F1F1F3" />
        {/* 签字线 */}
        <path d="M86 104 L128 104" stroke="#A1A1AA" strokeWidth="1.25" strokeDasharray="3 3" strokeLinecap="round" />
        <rect x="132" y="101" width="26" height="4" rx="2" fill="#D00018" opacity="0.35" />
      </g>

      {/* 签字笔：笔尖指向签字线 */}
      <g className="contract-rise" transform="rotate(38 176 96)">
        <rect x="170" y="70" width="7" height="30" rx="2.5" fill="#FFFFFF" stroke="#D4D4D8" />
        <rect x="170" y="70" width="7" height="8" rx="2.5" fill="#DC2626" opacity="0.8" />
        <path d="M173.5 104 L171 99 L176 99 Z" fill="#71717A" />
      </g>

      {/* 印章 */}
      <g className="contract-glow" style={{ transformOrigin: "150px 106px" }}>
        <circle cx="150" cy="106" r="11" stroke="#D00018" strokeWidth="1.75" opacity="0.75" />
        <path d="M150 101 L151.2 104.2 L154.6 104.4 L152 106.6 L152.9 109.9 L150 108 L147.1 109.9 L148 106.6 L145.4 104.4 L148.8 104.2 Z" fill="#D00018" opacity="0.75" />
      </g>

      {/* 引导箭头：从报价单流向合同（虚线流动） */}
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
    </svg>
  );
}

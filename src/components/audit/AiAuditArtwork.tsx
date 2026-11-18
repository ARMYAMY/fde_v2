/** AI 审计插画与统计微图形：统一红白灰 SVG 语言（点阵 + 淡红光晕 + 白色记录单 + 品牌红点缀）。 */

/** 页面级空状态：一份调用日志 + 放大镜 + 红色脉冲线，宽 320 高 140。 */
export function AiAuditEmptyArt({ className }: { className?: string }) {
  return (
    <svg viewBox="0 0 320 140" fill="none" aria-hidden className={className}>
      <defs>
        <radialGradient id="ai-audit-glow" cx="0" cy="0" r="1" gradientUnits="userSpaceOnUse" gradientTransform="translate(160 70) scale(140 54)">
          <stop stopColor="#FEF2F2" />
          <stop offset="1" stopColor="#FEF2F2" stopOpacity="0" />
        </radialGradient>
        <pattern id="ai-audit-grid" width="22" height="22" patternUnits="userSpaceOnUse">
          <circle cx="1" cy="1" r="1" fill="#E4E4E7" />
        </pattern>
      </defs>
      <ellipse cx="160" cy="70" rx="140" ry="54" fill="url(#ai-audit-glow)" />
      <rect x="20" y="14" width="280" height="112" fill="url(#ai-audit-grid)" opacity="0.55" />

      {/* 背景记录单 */}
      <g transform="rotate(-4 150 70)" opacity="0.6">
        <rect x="150" y="30" width="112" height="80" rx="8" fill="#FCFCFD" stroke="#E4E4E7" />
        <rect x="166" y="46" width="36" height="4" rx="2" fill="#E4E4E7" />
        <rect x="166" y="58" width="72" height="3" rx="1.5" fill="#F1F1F3" />
        <rect x="166" y="67" width="56" height="3" rx="1.5" fill="#F1F1F3" />
        <rect x="166" y="76" width="64" height="3" rx="1.5" fill="#F1F1F3" />
      </g>

      {/* 前景记录单 */}
      <g className="quote-v3-rise">
        <rect x="66" y="26" width="120" height="92" rx="10" fill="#FFFFFF" stroke="#E4E4E7" />
        <rect x="82" y="40" width="28" height="4" rx="2" fill="#DC2626" opacity="0.85" />
        <rect x="82" y="52" width="80" height="3" rx="1.5" fill="#F1F1F3" />
        <rect x="82" y="61" width="62" height="3" rx="1.5" fill="#F1F1F3" />
        <rect x="82" y="70" width="74" height="3" rx="1.5" fill="#F1F1F3" />
        <rect x="82" y="79" width="54" height="3" rx="1.5" fill="#F1F1F3" />
        {/* 红色脉冲折线：代表调用链 */}
        <path d="M82 102 L96 94 L106 100 L118 88 L130 96 L142 90" stroke="#DC2626" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" opacity="0.8" />
        <circle cx="142" cy="90" r="2.5" fill="#DC2626" />
      </g>

      {/* 放大镜 */}
      <g className="quote-art-float" transform="translate(196 78)">
        <circle cx="0" cy="0" r="14" fill="#FFFFFF" stroke="#D00018" strokeWidth="2" opacity="0.9" />
        <circle cx="0" cy="0" r="9" fill="#FEF2F2" opacity="0.8" />
        <path d="M10 10 L20 20" stroke="#D00018" strokeWidth="3.2" strokeLinecap="round" opacity="0.85" />
        <path d="M-5 0 L-1 -3 L2 1 L5 -4" stroke="#DC2626" strokeWidth="1.4" strokeLinecap="round" strokeLinejoin="round" />
      </g>

      {/* 左侧引导箭头（虚线流动） */}
      <path className="quote-dash" d="M8 70 C 24 70 36 70 50 70" stroke="#FCA5A5" strokeWidth="1.5" strokeDasharray="4 5" strokeLinecap="round" />
      <path d="M48 66 L54 70 L48 74" stroke="#F87171" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" />
    </svg>
  );
}

/** 统计卡右侧微型语义图形：28×28，只用红/灰。 */
export function AuditStatGlyph({ kind, className }: { kind: "calls" | "fallback" | "rate" | "latency"; className?: string }) {
  if (kind === "calls") {
    return (
      <svg viewBox="0 0 28 28" fill="none" aria-hidden className={className}>
        <rect x="4" y="15" width="5" height="9" rx="1.5" fill="#E4E4E7" />
        <rect x="11" y="10" width="5" height="14" rx="1.5" fill="#FCA5A5" />
        <rect x="18" y="5" width="5" height="19" rx="1.5" fill="#DC2626" opacity="0.85" />
      </svg>
    );
  }
  if (kind === "fallback") {
    return (
      <svg viewBox="0 0 28 28" fill="none" aria-hidden className={className}>
        <path d="M14 4 V20" stroke="#A1A1AA" strokeWidth="2" strokeLinecap="round" />
        <path d="M8 15 L14 22 L20 15" stroke="#DC2626" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" />
      </svg>
    );
  }
  if (kind === "rate") {
    return (
      <svg viewBox="0 0 28 28" fill="none" aria-hidden className={className}>
        <circle cx="14" cy="14" r="9" stroke="#E4E4E7" strokeWidth="3.5" />
        <path d="M14 5 A9 9 0 0 1 21.4 10.2" stroke="#DC2626" strokeWidth="3.5" strokeLinecap="round" />
        <circle cx="14" cy="14" r="2.2" fill="#DC2626" />
      </svg>
    );
  }
  return (
    <svg viewBox="0 0 28 28" fill="none" aria-hidden className={className}>
      <circle cx="14" cy="14" r="9.5" stroke="#A1A1AA" strokeWidth="1.8" />
      <path d="M14 14 V7.5" stroke="#DC2626" strokeWidth="2" strokeLinecap="round" />
      <path d="M14 14 L18.5 17" stroke="#A1A1AA" strokeWidth="1.8" strokeLinecap="round" />
      <circle cx="14" cy="14" r="1.6" fill="#DC2626" />
    </svg>
  );
}

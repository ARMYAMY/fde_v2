import { useId } from "react";

/**
 * FDE 报价专家的品牌 SVG 资产：头像标记、引导插画、弹窗抬头底纹、发送/终止字形。
 * 只用红白灰主题色，不引位图、不用 emoji；所有装饰元素对读屏隐藏。
 */

/** 报价单 + 对话尾 + 星火：用于抬头与消息头像。currentColor 适配红底/浅底。 */
export function FdeAssistantMark({ className }: { className?: string }) {
  return (
    <svg viewBox="0 0 32 32" fill="none" aria-hidden className={className}>
      <path
        d="M11.2 5.8h9.7a2.6 2.6 0 0 1 2.6 2.6v9.4a2.6 2.6 0 0 1-2.6 2.6H13.1l-3.1 2.8v-3.1A2.6 2.6 0 0 1 7.4 17.6V8.9a2.6 2.6 0 0 1 2.6-2.6Z"
        stroke="currentColor"
        strokeWidth="1.75"
        strokeLinejoin="round"
      />
      <path d="M11.5 10.4h8.4M11.5 14h5.9" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" />
      <path d="M11.5 17.5h3.5" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" opacity="0.45" />
      <path
        d="M25.2 3.1l.85 2.15 2.15.85-2.15.85-.85 2.15-.85-2.15-2.15-.85 2.15-.85Z"
        fill="currentColor"
      />
    </svg>
  );
}

/** 弹窗抬头的点阵 + 虚线轨迹；低透明度铺在红色渐变上。 */
export function FdeAssistantHeaderPattern({ className }: { className?: string }) {
  const rawId = useId().replace(/[^a-zA-Z0-9_-]/g, "");
  return (
    <svg viewBox="0 0 560 96" fill="none" aria-hidden preserveAspectRatio="xMidYMid slice" className={className}>
      <defs>
        <pattern id={`fde-head-dots-${rawId}`} width="18" height="18" patternUnits="userSpaceOnUse">
          <circle cx="1.5" cy="1.5" r="1.1" fill="#FFFFFF" fillOpacity="0.2" />
        </pattern>
        <radialGradient
          id={`fde-head-fade-${rawId}`}
          cx="0"
          cy="0"
          r="1"
          gradientUnits="userSpaceOnUse"
          gradientTransform="translate(468 18) scale(160 120)"
        >
          <stop stopColor="#FFFFFF" />
          <stop offset="0.62" stopColor="#FFFFFF" stopOpacity="0.45" />
          <stop offset="1" stopColor="#FFFFFF" stopOpacity="0" />
        </radialGradient>
        <mask id={`fde-head-mask-${rawId}`}>
          <rect width="560" height="96" fill={`url(#fde-head-fade-${rawId})`} />
        </mask>
      </defs>
      <rect width="560" height="96" fill={`url(#fde-head-dots-${rawId})`} mask={`url(#fde-head-mask-${rawId})`} />
      <path
        d="M402 94C452 80 492 68 552 66"
        stroke="#FFFFFF"
        strokeOpacity="0.16"
        strokeWidth="1"
        strokeDasharray="3 6"
        strokeLinecap="round"
      />
      <path d="M492 20l1.35 4.05 4.05 1.35-4.05 1.35-1.35 4.05-1.35-4.05-4.05-1.35 4.05-1.35Z" fill="#FFFFFF" fillOpacity="0.22" />
    </svg>
  );
}

/** 引导插画：报价单 → AI 对话 → 已核对。用于欢迎卡顶部。 */
export function FdeAssistantBanner({ className }: { className?: string }) {
  const rawId = useId().replace(/[^a-zA-Z0-9_-]/g, "");
  return (
    <svg viewBox="0 0 480 88" fill="none" aria-hidden preserveAspectRatio="xMidYMid meet" className={className}>
      <defs>
        <radialGradient
          id={`fde-banner-glow-${rawId}`}
          cx="0"
          cy="0"
          r="1"
          gradientUnits="userSpaceOnUse"
          gradientTransform="translate(240 44) scale(220 46)"
        >
          <stop stopColor="#FEF2F2" />
          <stop offset="1" stopColor="#FEF2F2" stopOpacity="0" />
        </radialGradient>
        <pattern id={`fde-banner-dots-${rawId}`} width="18" height="18" patternUnits="userSpaceOnUse">
          <circle cx="1" cy="1" r="1" fill="#E4E4E7" />
        </pattern>
        <linearGradient id={`fde-banner-fade-${rawId}`} x1="0" y1="0" x2="1" y2="0">
          <stop stopColor="#FFFFFF" stopOpacity="0" />
          <stop offset="0.45" stopColor="#FFFFFF" />
          <stop offset="0.75" stopColor="#FFFFFF" />
          <stop offset="1" stopColor="#FFFFFF" stopOpacity="0" />
        </linearGradient>
        <mask id={`fde-banner-mask-${rawId}`}>
          <rect width="480" height="88" fill={`url(#fde-banner-fade-${rawId})`} />
        </mask>
        <filter
          id={`fde-banner-shadow-${rawId}`}
          x="100"
          y="0"
          width="160"
          height="96"
          filterUnits="userSpaceOnUse"
          colorInterpolationFilters="sRGB"
        >
          <feDropShadow dx="0" dy="5" stdDeviation="6" floodColor="#18181B" floodOpacity="0.08" />
        </filter>
      </defs>

      <ellipse cx="240" cy="44" rx="220" ry="46" fill={`url(#fde-banner-glow-${rawId})`} />
      <rect width="480" height="88" fill={`url(#fde-banner-dots-${rawId})`} mask={`url(#fde-banner-mask-${rawId})`} opacity="0.72" />

      <g transform="rotate(-3 177 44)" filter={`url(#fde-banner-shadow-${rawId})`}>
        <rect x="118" y="9" width="118" height="70" rx="14" fill="#FFFFFF" stroke="#E4E4E7" />
        <rect x="134" y="23" width="44" height="7" rx="3.5" fill="#ed1c24" opacity="0.85" />
        <rect x="184" y="23" width="36" height="7" rx="3.5" fill="#F4F4F5" />
        <rect x="134" y="40" width="80" height="4" rx="2" fill="#E4E4E7" />
        <rect x="134" y="49" width="64" height="4" rx="2" fill="#F1F1F3" />
        <rect x="134" y="58" width="74" height="4" rx="2" fill="#F1F1F3" />
        <rect x="134" y="67" width="56" height="5" rx="2.5" fill="#FCA5A5" />
      </g>

      <path d="M240 48C252 48 258 48 268 48" stroke="#FCA5A5" strokeWidth="1.5" strokeDasharray="4 5" strokeLinecap="round" />
      <path d="M263 44l7 4-7 4" stroke="#F87171" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" />

      <path
        d="M286 14h68a15 15 0 0 1 15 15v20a15 15 0 0 1-15 15h-38l-15 13v-13h-15a15 15 0 0 1-15-15V29a15 15 0 0 1 15-15Z"
        fill="#ed1c24"
      />
      <circle cx="306" cy="31" r="3.2" fill="#FFFFFF" />
      <circle cx="324" cy="31" r="3.2" fill="#FFFFFF" opacity="0.68" />
      <circle cx="342" cy="31" r="3.2" fill="#FFFFFF" opacity="0.42" />
      <rect x="306" y="42" width="48" height="4" rx="2" fill="#FFFFFF" opacity="0.36" />
      <rect x="306" y="50" width="32" height="4" rx="2" fill="#FFFFFF" opacity="0.22" />

      <g transform="translate(402 26)">
        <rect width="54" height="30" rx="15" fill="#FFFFFF" stroke="#FECACA" />
        <path d="M17 15.5l4 4 8-9" stroke="#ed1c24" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" />
        <circle cx="40" cy="15" r="3" fill="#FCA5A5" />
      </g>

      <path d="M424 4l1.15 3.45 3.45 1.15-3.45 1.15-1.15 3.45-1.15-3.45-3.45-1.15 3.45-1.15Z" fill="#F87171" opacity="0.85" />
      <path d="M84 22l.9 2.7 2.7.9-2.7.9-.9 2.7-.9-2.7-2.7-.9 2.7-.9Z" fill="#FCA5A5" opacity="0.75" />
      <circle cx="92" cy="68" r="2" fill="#E4E4E7" />
    </svg>
  );
}

/** 输入/发送字形：纸飞机，细线 + 轻填充，落在品牌红按钮上。 */
export function FdeSendGlyph({ className }: { className?: string }) {
  return (
    <svg viewBox="0 0 24 24" fill="none" aria-hidden className={className}>
      <path
        d="M20.2 3.8 3.9 10.1c-.8.3-.8 1.4 0 1.7l4.9 1.8 1.8 4.9c.3.8 1.4.8 1.7 0l6.3-16.3c.3-.8-.5-1.5-1.3-1.2Z"
        fill="currentColor"
        fillOpacity="0.16"
        stroke="currentColor"
        strokeWidth="1.75"
        strokeLinejoin="round"
      />
      <path d="M9.3 13.9 19.7 4.2" stroke="currentColor" strokeWidth="1.75" strokeLinecap="round" />
    </svg>
  );
}

/** 终止字形：实心圆角方块，与发送键共用同一按钮位，避免和录音/单选符号混淆。 */
export function FdeStopGlyph({ className }: { className?: string }) {
  return (
    <svg viewBox="0 0 24 24" fill="none" aria-hidden className={className}>
      <rect x="6.8" y="6.8" width="10.4" height="10.4" rx="2.6" fill="currentColor" />
    </svg>
  );
}

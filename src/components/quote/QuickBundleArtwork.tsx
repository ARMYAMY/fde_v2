/**
 * QuickBundleArtwork — 常用服务快捷模板的语义 SVG 图形（2026-11-17 颜值增补）。
 * 与报价模块插画同一套红白灰语言：品牌红主线 + 浅红填充 + 白底，不用 emoji、不引位图。
 * 三个模板各对应一件事：
 *   poc        试管 + 上升气泡 = 快速验证
 *   prod       盾牌 + 服务条带 = 私有化生产交付
 *   enablement 学士帽 + 人物 = 培训与驻场
 *   blank      虚线单据 + 加号 = 空白条目（兜底）
 */
export type BundleGlyphVariant = "poc" | "prod" | "enablement" | string;

const RED = "#DC2626";
const RED_SOFT = "#FCA5A5";
const RED_TINT = "#FEF2F2";

export function BundleGlyph({ variant, className }: { variant: BundleGlyphVariant; className?: string }) {
  return (
    <svg viewBox="0 0 32 32" fill="none" aria-hidden className={className}>
      {variant === "poc" && (
        <>
          {/* 锥形瓶：宽底轮廓 + 液面 + 上升气泡，24px 下也能认清 */}
          <path
            d="M12.5 5.5h7v6l6 7.6v5.9a2 2 0 0 1-2 2h-15a2 2 0 0 1-2-2v-5.9l6-7.6v-6Z"
            fill="#FFFFFF"
            stroke={RED}
            strokeWidth="1.4"
            strokeLinejoin="round"
          />
          <path d="M6.6 20.5h18.8v4.5a2 2 0 0 1-2 2H8.6a2 2 0 0 1-2-2Z" fill={RED_SOFT} opacity="0.55" />
          <circle cx="12.4" cy="24" r="1.1" fill="#FFFFFF" opacity="0.9" />
          <circle cx="16.4" cy="22.6" r="1.5" fill="#FFFFFF" opacity="0.85" />
          <circle cx="20.6" cy="24.4" r="0.9" fill="#FFFFFF" opacity="0.85" />
          <path d="M16 2.4v1.3M11.6 3.1l.6.9M20.4 3.1l-.6.9" stroke={RED} strokeWidth="1.2" strokeLinecap="round" />
          {/* 右侧上升微光 */}
          <path d="M26.5 6.2l1 2.3 2.3 1-2.3 1-1 2.3-1-2.3-2.3-1 2.3-1Z" fill={RED_SOFT} opacity="0.8" />
        </>
      )}

      {variant === "prod" && (
        <>
          {/* 盾牌 + 三层服务条带 + 校验点 */}
          <path
            d="M16 4.8l10.5 3.8v8.2c0 7.2-4.3 11.6-10.5 14.2C9.8 28.4 5.5 24 5.5 16.8V8.6L16 4.8Z"
            fill={RED_TINT}
            stroke={RED}
            strokeWidth="1.4"
            strokeLinejoin="round"
          />
          <rect x="11" y="12" width="10" height="2.4" rx="1.2" fill="#FFFFFF" stroke={RED} strokeWidth="1.1" />
          <rect x="11" y="17" width="10" height="2.4" rx="1.2" fill="#FFFFFF" stroke={RED_SOFT} strokeWidth="1.1" />
          <rect x="11" y="22" width="6.4" height="2.4" rx="1.2" fill="#FFFFFF" stroke={RED_SOFT} strokeWidth="1.1" />
          <path d="M18.6 23.2l1.9 1.9 3.2-3.4" stroke={RED} strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" />
        </>
      )}

      {variant === "enablement" && (
        <>
          {/* 学士帽 + 流苏 */}
          <path d="M16 5.5 26 10.2l-10 4.7-10-4.7Z" fill={RED_TINT} stroke={RED} strokeWidth="1.4" strokeLinejoin="round" />
          <path d="M26 10.2v5.1" stroke={RED} strokeWidth="1.3" strokeLinecap="round" />
          <circle cx="26" cy="17.1" r="1.6" fill={RED} />
          {/* 人物剪影 */}
          <circle cx="16" cy="21.4" r="3.1" stroke={RED} strokeWidth="1.4" />
          <path d="M9 28.6c0-4 3.1-7 7-7s7 3 7 7" stroke={RED_SOFT} strokeWidth="1.5" strokeLinecap="round" />
          <circle cx="8.2" cy="14.2" r="1" fill={RED_SOFT} opacity="0.6" />
        </>
      )}

      {variant !== "poc" && variant !== "prod" && variant !== "enablement" && (
        <>
          <rect x="7.5" y="7.5" width="17" height="17" rx="5" fill={RED_TINT} stroke={RED} strokeWidth="1.4" strokeDasharray="3.4 2.6" />
          <path d="M16 11.5v9M11.5 16h9" stroke={RED} strokeWidth="1.6" strokeLinecap="round" />
        </>
      )}
    </svg>
  );
}

/** 快捷模板行首的小图形：三层服务卡片 + 品牌红上浮块，与 BundleGlyph 同源。 */
export function QuickStackGlyph({ className }: { className?: string }) {
  return (
    <svg viewBox="0 0 20 20" fill="none" aria-hidden className={className}>
      <rect x="3.2" y="7.4" width="13.6" height="8.4" rx="2.4" fill="#FFFFFF" stroke="#D4D4D8" strokeWidth="1.2" />
      <rect x="4.9" y="4.6" width="10.2" height="3.6" rx="1.8" fill="#FFFFFF" stroke="#E4E4E7" strokeWidth="1.1" />
      <rect x="6.6" y="7.9" width="2.8" height="2.2" rx="1.1" fill="#DC2626" opacity="0.85" />
      <path d="M11.4 9h3.4M6.6 12.6h8.2" stroke="#E4E4E7" strokeWidth="1.2" strokeLinecap="round" />
      <circle cx="15.9" cy="4.4" r="1.7" fill="#FCA5A5" />
    </svg>
  );
}

/** 小号「交付明细」条带：用于卡片副行的项数提示，避免纯文字副行过于平。 */
export function ItemCountGlyph({ className }: { className?: string }) {
  return (
    <svg viewBox="0 0 12 12" fill="none" aria-hidden className={className}>
      <path d="M2 3.2h8M2 6h8M2 8.8h4.6" stroke="currentColor" strokeWidth="1.2" strokeLinecap="round" />
    </svg>
  );
}

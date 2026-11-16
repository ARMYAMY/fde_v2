import { cn } from "@/lib/utils";
import { useId } from "react";

/**
 * 逼真电子公章（北京神州鲲泰信息技术有限公司 · 报价专用章）；报价单呈现页已按公司要求不再使用印花，本组件保留供将来明确启用时参考。
 *
 * 视觉特征参照国内企业圆形公章的通行样式：
 * - 圆形边框 + 内圈细线
 * - 环形单位名称沿圆周排布（北京神州鲲泰信息技术有限公司）
 * - 五角星居中
 * - 下方「报价专用章」字样
 * - 油墨质感：径向渐变镂空 + 细噪点，模拟印章按压不均
 *
 * 屏幕预览时淡化显示，打印时全色输出。
 */

type SealProps = {
  /** 屏幕上是否淡化（默认是，模拟水印） */
  faded?: boolean;
  className?: string;
  /** 印章单位名称 */
  companyName?: string;
  sealName?: string;
};

function ArcText({
  text,
  pathId,
  startOffset,
  fontSize,
  letterSpacing,
}: {
  text: string;
  pathId: string;
  startOffset: string;
  fontSize: number;
  letterSpacing: number;
}) {
  return (
    <text
      fill="currentColor"
      fontSize={fontSize}
      fontWeight="700"
      letterSpacing={letterSpacing}
      style={{ fontFamily: '"Songti SC", "SimSun", "Noto Serif SC", serif' }}
    >
      <textPath href={`#${pathId}`} startOffset={startOffset}>
        {text}
      </textPath>
    </text>
  );
}

export function QuoteOfficialSeal({
  faded = true,
  className,
  companyName = "北京神州鲲泰信息技术有限公司",
  sealName = "报价专用章",
}: SealProps) {
  const grainId = useId().replace(/[:]/g, "");

  return (
    <span
      aria-hidden="true"
      className={cn(
        "quote-seal pointer-events-none relative inline-block select-none text-[#dc2626]",
        faded
          ? "opacity-60 print:opacity-100"
          : "opacity-100",
        className
      )}
    >
      <svg viewBox="0 0 200 200" className="h-full w-full">
        <defs>
          {/* 油墨不均匀：径向渐变，边缘略淡 + 中心局部镂空 */}
          <radialGradient id={`ink-${grainId}`} cx="50%" cy="46%" r="62%">
            <stop offset="0%" stopColor="currentColor" stopOpacity="0.92" />
            <stop offset="55%" stopColor="currentColor" stopOpacity="1" />
            <stop offset="82%" stopColor="currentColor" stopOpacity="0.95" />
            <stop offset="100%" stopColor="currentColor" stopOpacity="0.85" />
          </radialGradient>
          {/* 噪点滤镜：模拟印泥颗粒 */}
          <filter id={`grain-${grainId}`} x="-5%" y="-5%" width="110%" height="110%">
            <feTurbulence type="fractalNoise" baseFrequency="0.9" numOctaves="2" result="noise" seed="7" />
            <feDisplacementMap in="SourceGraphic" in2="noise" scale="1.6" />
            <feComponentTransfer in="noise" result="softNoise">
              <feFuncA type="linear" slope="0.12" intercept="0" />
            </feComponentTransfer>
            <feMerge>
              <feMergeNode in="SourceGraphic" />
              <feMergeNode in="softNoise" />
            </feMerge>
          </filter>
          {/* 名称环形路径（上半圆） */}
          <path id={`arc-top-${grainId}`} d="M 100,100 m -72,0 a 72,72 0 1,1 144,0 a 72,72 0 1,1 -144,0" />
          {/* 报价专用章下方弧线（下半圆） */}
          <path id={`arc-bottom-${grainId}`} d="M 100,100 m -62,0 a 62,62 0 1,0 124,0 a 62,62 0 1,0 -124,0" />
        </defs>

        {/* 主体油墨层统一加噪点 */}
        <g fill={`url(#ink-${grainId})`} filter={`url(#grain-${grainId})`}>
          {/* 外圆（公章边框） */}
          <circle cx="100" cy="100" r="92" fill="none" stroke="currentColor" strokeWidth="4.5" />
          {/* 内圈细线 */}
          <circle cx="100" cy="100" r="84" fill="none" stroke="currentColor" strokeWidth="1.2" />
          {/* 中央五角星 */}
          <polygon
            points="100,58 106.9,80.8 130.9,80.8 111.5,94.9 118.4,117.7 100,103.6 81.6,117.7 88.5,94.9 69.1,80.8 93.1,80.8"
          />
          {/* 环形单位名称 */}
          <ArcText text={companyName} pathId={`arc-top-${grainId}`} startOffset="25%" fontSize={17.5} letterSpacing={3.5} />
          {/* 下方章名 */}
          <text
            x="100"
            y="168"
            textAnchor="middle"
            fontSize="16"
            fontWeight="700"
            fill="currentColor"
            letterSpacing="4"
            style={{ fontFamily: '"Songti SC", "SimSun", "Noto Serif SC", serif' }}
          >
            {sealName}
          </text>
          {/* 下方细弧线装饰 */}
          <path d="M 52,146 A 62,62 0 0,0 148,146" fill="none" stroke="currentColor" strokeWidth="1.6" />
        </g>
      </svg>
    </span>
  );
}

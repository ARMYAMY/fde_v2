import { cn } from "@/lib/utils";
import { normalizeIconSvg } from "./gameIconData";

type GameIconProps = {
  /** 原始 SVG 字符串（来自图标库数据） */
  svg: string;
  /** 像素尺寸，默认 20（与 lucide 默认一致） */
  size?: number;
  /** 覆盖尺寸/边距等，颜色请通过外层 text-* 或 style.color 指定 */
  className?: string;
  /** 无障碍名称，省略时视为纯装饰 */
  title?: string;
};

/** 单色游戏图标：颜色继承 currentColor，用法与 lucide 图标一致。 */
export function GameIcon({ svg, size = 20, className, title }: GameIconProps) {
  return (
    <span
      role={title ? "img" : undefined}
      aria-label={title}
      aria-hidden={title ? undefined : true}
      className={cn("inline-flex shrink-0 items-center justify-center [&_svg]:h-full [&_svg]:w-full", className)}
      style={{ width: size, height: size }}
      dangerouslySetInnerHTML={{ __html: normalizeIconSvg(svg) }}
    />
  );
}

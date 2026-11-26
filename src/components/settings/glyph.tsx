import { GameIcon } from "@/components/icons/GameIcon";

/** 把 game-icons 预设/自绘 SVG 包成 SettingsSectionTitle 可用的图标组件（红白灰，currentColor）。 */
export function iconGlyph(svg: string) {
  return function Glyph({ className }: { className?: string }) {
    return <GameIcon svg={svg} size={16} className={className} />;
  };
}

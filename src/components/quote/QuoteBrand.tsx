import { cn } from "@/lib/utils";

/**
 * 报价模块品牌标识组件。
 *
 * logo 素材取自两家公司官网（digitalchina.com / shenzhoukuntai.com），
 * 均为透明底 PNG，可直接放在白底或浅灰底上。
 * KUNTAI 字标与「神州鲲泰」中文字分别独立成图，便于按场合组合。
 */

type MarkProps = { className?: string };

/** 神州鲲泰完整品牌标识：KUNTAI 字标 + 神州鲲泰中文字，横向排列。 */
export function KuntaiBrandMark({ className }: MarkProps) {
  return (
    <span className={cn("inline-flex items-end gap-2", className)}>
      <img src="/brand/kuntai-wordmark.png" alt="KUNTAI" className="h-6 w-auto object-contain" />
      <img src="/brand/kuntai-chinese.png" alt="神州鲲泰" className="h-4 w-auto object-contain" />
    </span>
  );
}

/** 神州数码品牌标识（品牌红版，官方 logo 的红色字标）。 */
export function DigitalChinaBrandMark({ className }: MarkProps) {
  return (
    <span className={cn("inline-flex items-center", className)}>
      <img src="/brand/digital-china.png" alt="神州数码 Digital China" className="h-7 w-auto object-contain" />
    </span>
  );
}

/** 双品牌组合：神州数码 + 分隔线 + 神州鲲泰。用于报价单抬头等正式场合。 */
export function DualBrandMark({ className }: MarkProps) {
  return (
    <span className={cn("inline-flex items-center gap-3", className)}>
      <img src="/brand/digital-china.png" alt="神州数码 Digital China" className="h-7 w-auto object-contain" />
      <span aria-hidden className="h-6 w-px bg-zinc-300 print:bg-zinc-400" />
      <KuntaiBrandMark />
    </span>
  );
}

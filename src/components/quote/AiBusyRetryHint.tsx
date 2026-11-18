import { Loader2 } from "lucide-react";
import type { AiRetryInfo } from "@/lib/aiBusyRetry";

/**
 * 「AI 服务繁忙，正在自动重试…」提示：重试期间给用户可见反馈，
 * 避免点一次没反应就以为卡死。
 */
export function AiBusyRetryHint({ label, info }: { label: string; info: AiRetryInfo }) {
  const seconds = Math.max(1, Math.round(info.delayMs / 1000));
  return (
    <p role="status" className="flex items-center gap-1.5 text-[11px] leading-5 text-amber-700">
      <Loader2 className="size-3 shrink-0 animate-spin" aria-hidden />
      AI 服务繁忙，{label}正在自动重试（第 {info.retry}/{info.maxRetries} 次，约 {seconds} 秒后发起）…
    </p>
  );
}

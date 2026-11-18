/**
 * ContractGuide — 合同模块新手引导横幅（与报价 QuoteGuideBanner 同族样式）。
 * 文案按合同实际流程：从报价生成 → 核对条款定稿 → 签署归档；关闭状态记在 localStorage。
 */
import { ArrowRight, BookOpen, Sparkles, X } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Card, CardContent } from "@/components/ui/card";

export function ContractGuideBanner({
  onOpenGuide,
  onDismiss,
}: {
  onOpenGuide: () => void;
  onDismiss: () => void;
}) {
  return (
    <Card className="quote-v3-rise border-[#dc2626]/20 bg-gradient-to-br from-white to-[#fff5f5]">
      <CardContent className="p-4 sm:p-5">
        <div className="flex items-start gap-3">
          <span className="quote-icon-glow mt-0.5 flex h-9 w-9 shrink-0 items-center justify-center rounded-full bg-[#dc2626]/10">
            <Sparkles className="h-4 w-4 text-[#dc2626]" />
          </span>
          <div className="min-w-0 flex-1">
            <p className="text-sm font-medium text-zinc-900">第一次用？三步就能出一份合同</p>
            <p className="mt-1 text-xs leading-relaxed text-zinc-500">
              打开报价单点「生成服务销售合同」，条款按模板带出；核对后定稿，签署即可导出 Word / PDF 存档。
            </p>
            <div className="mt-3 flex flex-wrap gap-2">
              <Button size="sm" onClick={onOpenGuide}>
                了解合同流程
                <ArrowRight />
              </Button>
              <Button size="sm" variant="outline" onClick={onDismiss}>
                <BookOpen />
                知道了
              </Button>
            </div>
          </div>
          <button
            type="button"
            aria-label="关闭指引"
            onClick={onDismiss}
            className="rounded p-1 text-zinc-500 hover:bg-zinc-100 hover:text-zinc-600"
          >
            <X className="h-4 w-4" />
          </button>
        </div>
      </CardContent>
    </Card>
  );
}

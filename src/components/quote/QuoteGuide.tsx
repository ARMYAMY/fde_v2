import {
  ArrowRight,
  BookOpen,
  Calculator,
  CheckCircle2,
  ClipboardList,
  Lightbulb,
  Sparkles,
  X,
} from "lucide-react";
import { Button } from "@/components/ui/button";
import { Card, CardContent } from "@/components/ui/card";
import { QuoteGuideArtwork } from "@/components/quote/QuoteGuideArtwork";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";

const steps = [
  {
    icon: ClipboardList,
    title: "提供客户需求",
    description:
      "点「新建报价」，上传文档或粘贴客户对话。AI 自动拆出工作量和报价。",
  },
  {
    icon: Calculator,
    title: "核对工作量与报价",
    description:
      "直接修改每项的角色和人天，价格自动更新；改错可撤销。",
  },
  {
    icon: CheckCircle2,
    title: "保存为报价单",
    description:
      "点「保存报价单」，补充客户和标题后确认保存。保存后可以预览、导出或打印，后续修改会保留历史版本。",
  },
];

const guideRules = [
  { label: "折扣", text: "不超过公司规定的上限" },
  { label: "修订", text: "生成新版本，旧版与原金额保留" },
  { label: "成交/丢单", text: "原因记在详情页，下次搜索可查" },
  { label: "价目表", text: "管理员维护，改价不影响历史报价单" },
];

export function QuoteGuideBanner({
  onCreate,
  onOpenGuide,
  onDismiss,
}: {
  onCreate: () => void;
  onOpenGuide: () => void;
  onDismiss: () => void;
}) {
  return (
    <Card className="quote-v3-rise border-[#ed1c24]/20 bg-gradient-to-br from-white to-[#fff5f5]">
      <CardContent className="p-4 sm:p-5">
        <div className="flex items-start gap-3">
          <span className="quote-icon-glow mt-0.5 flex h-9 w-9 shrink-0 items-center justify-center rounded-full bg-[#ed1c24]/10">
            <Sparkles className="h-4 w-4 text-[#ed1c24]" />
          </span>
          <div className="min-w-0 flex-1">
            <p className="text-sm font-medium text-zinc-900">第一次用？三步就能出一份报价</p>
            <p className="mt-1 text-xs leading-relaxed text-zinc-500">
              上传客户需求或粘贴对话，AI 估算工作量并生成明细。直接调整角色和人天，确认价格后保存。
            </p>
            <div className="mt-3 flex flex-wrap gap-2">
              <Button size="sm" onClick={onCreate}>
                开始第一份报价
                <ArrowRight />
              </Button>
              <Button size="sm" variant="outline" onClick={onOpenGuide}>
                <BookOpen />
                查看操作指引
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

export function QuoteGuideDialog({
  open,
  onOpenChange,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
}) {
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="sm:max-w-2xl">
        <DialogHeader>
          <DialogTitle>报价系统怎么用</DialogTitle>
          <DialogDescription>
            AI 帮你拆工作和估算投入，价格按公司价目表计算；保存前请核对工作范围与人天。
          </DialogDescription>
        </DialogHeader>

        <div className="overflow-hidden rounded-xl border border-zinc-100 bg-gradient-to-br from-zinc-50/70 via-white to-red-50/30">
          <QuoteGuideArtwork className="mx-auto w-full max-w-xl" />
        </div>

        <div className="space-y-4">
          {/* 3-step handbook */}
          <div className="space-y-3">
            {steps.map((step, index) => (
              <div key={step.title} className="flex gap-3">
                <span className="mt-0.5 flex h-8 w-8 shrink-0 items-center justify-center rounded-full bg-red-600 text-xs font-semibold text-white" aria-hidden>
                  {index + 1}
                </span>
                <div>
                  <p className="text-sm font-medium text-zinc-800">{step.title}</p>
                  <p className="mt-0.5 text-xs leading-relaxed text-zinc-500">{step.description}</p>
                </div>
              </div>
            ))}
          </div>

          {/* tips */}
          <div className="rounded-lg bg-zinc-50 px-3.5 py-3">
            <p className="flex items-center gap-2 text-xs font-medium text-zinc-700">
              <span className="flex size-5 shrink-0 items-center justify-center rounded-md bg-zinc-100 text-zinc-500 ring-1 ring-zinc-200" aria-hidden>
                <Lightbulb className="size-3" />
              </span>
              几条固定规则
            </p>
            <dl className="mt-2.5 grid grid-cols-1 gap-x-8 gap-y-1.5 sm:grid-cols-2">
              {guideRules.map((rule) => (
                <div key={rule.label} className="text-xs leading-relaxed">
                  <dt className="inline font-medium text-zinc-600">{rule.label}：</dt>
                  <dd className="inline text-zinc-500">{rule.text}</dd>
                </div>
              ))}
            </dl>
          </div>
        </div>

        <DialogFooter>
          <Button variant="outline" onClick={() => onOpenChange(false)}>
            知道了
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

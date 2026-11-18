import { AlertTriangle } from "lucide-react";
import { Dialog } from "@/components/ui/dialog";
import { Button } from "@/components/ui/button";
import { QuoteDialogContent, QuoteDialogFooter, QuoteDialogHeader, type QuoteDialogTone } from "./QuoteDialog";

/**
 * 统一确认弹窗：替代浏览器原生 confirm。
 * 白底圆角、品牌红图标底盒、16px 标题、12px 说明（与合同/审批/报价弹窗同一套规范）。
 */
export function QuoteConfirmDialog({
  open,
  onOpenChange,
  title,
  description,
  confirmLabel = "确定",
  cancelLabel = "取消",
  tone = "brand",
  onConfirm,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  title: string;
  description?: string;
  confirmLabel?: string;
  cancelLabel?: string;
  tone?: QuoteDialogTone;
  onConfirm: () => void;
}) {
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <QuoteDialogContent className="sm:max-w-[420px]" showCloseButton={false} style={{ zIndex: 60 }} onOpenAutoFocus={event => event.preventDefault()}>
        <QuoteDialogHeader
          icon={AlertTriangle}
          tone={tone}
          title={title}
          description={description}
        />
        <QuoteDialogFooter>
          <Button type="button" variant="outline" size="sm" onClick={() => onOpenChange(false)}>{cancelLabel}</Button>
          <Button
            type="button"
            size="sm"
            className="bg-red-600 text-white hover:bg-red-700 focus-visible:ring-red-300"
            onClick={onConfirm}
          >
            {confirmLabel}
          </Button>
        </QuoteDialogFooter>
      </QuoteDialogContent>
    </Dialog>
  );
}

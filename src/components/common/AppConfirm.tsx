import {
  createContext,
  useCallback,
  useContext,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from "react";
import { CircleHelp, TriangleAlert, type LucideIcon } from "lucide-react";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { cn } from "@/lib/utils";

export type ConfirmOptions = {
  title: ReactNode;
  description?: ReactNode;
  /** 补充内容，例如要删除的对象名称或影响范围。 */
  details?: ReactNode;
  confirmLabel?: string;
  cancelLabel?: string;
  tone?: "brand" | "danger";
  icon?: LucideIcon;
};

type ConfirmFn = (options: ConfirmOptions) => Promise<boolean>;

type PendingConfirm = ConfirmOptions & {
  resolve: (confirmed: boolean) => void;
};

const ConfirmContext = createContext<ConfirmFn | null>(null);

/**
 * 全站统一确认弹窗：替换浏览器原生 window.confirm。
 * 外观沿用报价模块弹窗规范：白底 16px 圆角、28px 图标底盒、16px 标题、12px 说明、
 * 细分隔线底部按钮；破坏性操作使用品牌红主按钮。
 */
export function ConfirmProvider({ children }: { children: ReactNode }) {
  const [request, setRequest] = useState<PendingConfirm | null>(null);
  const requestRef = useRef<PendingConfirm | null>(null);

  const settle = useCallback((confirmed: boolean) => {
    const current = requestRef.current;
    requestRef.current = null;
    setRequest(null);
    current?.resolve(confirmed);
  }, []);

  const confirm = useCallback<ConfirmFn>(options => {
    return new Promise<boolean>(resolve => {
      // 新的确认请求会先结束上一条，避免 Promise 悬挂。
      requestRef.current?.resolve(false);
      const next = { ...options, resolve };
      requestRef.current = next;
      setRequest(next);
    });
  }, []);

  const content = useMemo(() => {
    if (!request) return null;
    const danger = request.tone === "danger";
    const Icon = request.icon ?? (danger ? TriangleAlert : CircleHelp);
    return (
      <Dialog open onOpenChange={(open: boolean) => { if (!open) settle(false); }}>
        <DialogContent
          className={cn(
            "gap-5 rounded-2xl border-zinc-200 bg-white p-5 shadow-[0_24px_64px_-32px_rgba(24,24,27,0.45)] sm:max-w-md sm:p-6",
            "[&>button[data-slot=dialog-close]]:right-5 [&>button[data-slot=dialog-close]]:top-5 [&>button[data-slot=dialog-close]]:rounded-lg [&>button[data-slot=dialog-close]]:p-1.5 [&>button[data-slot=dialog-close]]:opacity-100 [&>button[data-slot=dialog-close]]:text-zinc-400 [&>button[data-slot=dialog-close]]:transition-colors [&>button[data-slot=dialog-close]]:hover:bg-zinc-100 [&>button[data-slot=dialog-close]]:hover:text-zinc-700",
          )}
        >
          <DialogHeader className="gap-2">
            <DialogTitle className="flex flex-wrap items-center gap-2.5 text-[16px] font-semibold leading-6 tracking-[-0.01em] text-zinc-900">
              <span
                aria-hidden
                className={cn(
                  "flex size-7 shrink-0 items-center justify-center rounded-lg ring-1",
                  danger ? "bg-rose-50 text-rose-600 ring-rose-100" : "bg-red-50 text-red-600 ring-red-100",
                )}
              >
                <Icon className="size-3.5" strokeWidth={1.75} />
              </span>
              {request.title}
            </DialogTitle>
            {request.description && (
              <DialogDescription className="text-[12px] leading-5 text-zinc-500 sm:pl-[38px]">
                {request.description}
              </DialogDescription>
            )}
          </DialogHeader>
          {request.details}
          <DialogFooter className="mt-1 flex-col gap-2 border-t border-zinc-100 pt-4 sm:flex-row sm:justify-end">
            <Button
              autoFocus={danger}
              variant="outline"
              className="w-full sm:w-auto"
              onClick={() => settle(false)}
            >
              {request.cancelLabel ?? "取消"}
            </Button>
            <Button
              autoFocus={!danger}
              variant={danger ? "destructive" : "default"}
              className={cn("w-full sm:w-auto", danger && "bg-red-600 hover:bg-red-700")}
              onClick={() => settle(true)}
            >
              {request.confirmLabel ?? "确认"}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    );
  }, [request, settle]);

  return (
    <ConfirmContext.Provider value={confirm}>
      {children}
      {content}
    </ConfirmContext.Provider>
  );
}

export function useConfirm() {
  const confirm = useContext(ConfirmContext);
  if (!confirm) throw new Error("useConfirm 必须在 ConfirmProvider 内使用");
  return confirm;
}

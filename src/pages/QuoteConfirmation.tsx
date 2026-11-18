import { useCallback, useState } from "react";
import { useNavigate, useParams } from "react-router";
import {
  ArrowLeft,
  CheckCircle2,
  ClipboardCopy,
  Download,
  FileText,
  Loader2,
  Mail,
  RotateCcw,
  Save,
  Send,
} from "lucide-react";
import type { ConfirmationItem } from "@contracts/quoteConfirmation";
import { Button } from "@/components/ui/button";
import { Card, CardContent } from "@/components/ui/card";
import { Dialog } from "@/components/ui/dialog";
import { QuoteDialogContent, QuoteDialogFooter, QuoteDialogHeader } from "@/components/quote/QuoteDialog";
import { Textarea } from "@/components/ui/textarea";
import { ConfirmationItemsEditor } from "@/components/quote/confirmation/ConfirmationItemsEditor";
import { ConfirmationSendDialog } from "@/components/quote/confirmation/ConfirmationSendDialog";
import { getToken } from "@/hooks/useAuth";
import { trpc } from "@/providers/trpc";
import { cn } from "@/lib/utils";

const QUOTE_STATUS_CLASS = "bg-zinc-100 text-zinc-600";

async function copyText(text: string): Promise<boolean> {
  try {
    if (navigator.clipboard && window.isSecureContext) {
      await navigator.clipboard.writeText(text);
      return true;
    }
  } catch {
    // 继续走 execCommand 兼容路径（http 部署下 clipboard API 不可用）。
  }
  try {
    const area = document.createElement("textarea");
    area.value = text;
    area.setAttribute("readonly", "");
    area.style.position = "fixed";
    area.style.top = "-9999px";
    document.body.appendChild(area);
    area.select();
    const ok = document.execCommand("copy");
    document.body.removeChild(area);
    return ok;
  } catch {
    return false;
  }
}

async function downloadFile(quoteId: number, format: "docx" | "pdf") {
  const response = await fetch(`/api/quote-confirmation/${quoteId}/${format}`, {
    headers: { Authorization: `Bearer ${getToken()}` },
  });
  if (!response.ok) {
    let message = `下载失败（HTTP ${response.status}）`;
    try {
      const payload = (await response.json()) as { error?: string };
      if (payload.error) message = payload.error;
    } catch {
      // 保留默认提示。
    }
    throw new Error(message);
  }
  const blob = await response.blob();
  const disposition = response.headers.get("content-disposition") ?? "";
  const utf8 = /filename\*=UTF-8''([^;]+)/i.exec(disposition);
  const fallback = /filename="([^"]+)"/i.exec(disposition);
  const filename = utf8 ? decodeURIComponent(utf8[1]) : fallback?.[1] ?? `客户需求与报价确认单.${format}`;
  const url = URL.createObjectURL(blob);
  const anchor = document.createElement("a");
  anchor.href = url;
  anchor.download = filename;
  document.body.appendChild(anchor);
  anchor.click();
  anchor.remove();
  setTimeout(() => URL.revokeObjectURL(url), 2_000);
}

function SummaryRow({ label, value }: { label: string; value: string }) {
  return (
    <div className="flex items-baseline justify-between gap-4 border-b border-zinc-100 py-1.5 last:border-b-0">
      <span className="text-[11px] tracking-[0.06em] text-zinc-500">{label}</span>
      <span className="text-right text-[12.5px] leading-5 text-zinc-800">{value || "-"}</span>
    </div>
  );
}

export default function QuoteConfirmation() {
  const { quoteId } = useParams();
  const id = Number(quoteId);
  const navigate = useNavigate();
  const utils = trpc.useUtils();

  const detail = trpc.quoteConfirmation.get.useQuery({ quoteId: id }, { enabled: Number.isFinite(id), retry: false });
  const sends = trpc.quoteConfirmation.sends.useQuery({ quoteId: id }, { enabled: Number.isFinite(id), retry: false });
  const saveItems = trpc.quoteConfirmation.saveItems.useMutation();
  const regenerate = trpc.quoteConfirmation.regenerate.useMutation();
  const mailStatus = trpc.quoteConfirmation.mailStatus.useQuery(undefined, { retry: false });

  const [draftItems, setDraftItems] = useState<ConfirmationItem[] | null>(null);
  // 未编辑时直接展示服务器数据；编辑后以本地草稿为准（等价于原「数据到达时同步」）
  const items = draftItems ?? detail.data?.items ?? [];
  const [dirty, setDirty] = useState(false);
  const [message, setMessage] = useState<{ tone: "ok" | "error"; text: string } | null>(null);
  const [busy, setBusy] = useState<"" | "word" | "pdf" | "im" | "email" | "regenerate">("");
  const [sendOpen, setSendOpen] = useState(false);
  const [manualCopy, setManualCopy] = useState<{ open: boolean; text: string; kind: string }>({ open: false, text: "", kind: "" });

  const doc = detail.data;

  const copy = useCallback(
    async (kind: "im" | "email") => {
      setMessage(null);
      setBusy(kind);
      try {
        const output = await utils.quoteConfirmation.copyText.fetch({ quoteId: id, kind });
        const ok = await copyText(output.text);
        if (ok) {
          setMessage({ tone: "ok", text: kind === "im" ? "IM 精简版已复制到剪贴板" : "邮件正文版已复制到剪贴板" });
        } else {
          setManualCopy({ open: true, text: output.text, kind: kind === "im" ? "IM 精简版" : "邮件正文版" });
          setMessage({ tone: "error", text: "浏览器拒绝了剪贴板访问，请在弹窗中手动复制" });
        }
      } catch (error) {
        setMessage({ tone: "error", text: (error as Error).message || "复制失败" });
      } finally {
        setBusy("");
      }
    },
    [id, utils],
  );

  const download = useCallback(
    async (format: "docx" | "pdf") => {
      setMessage(null);
      setBusy(format === "docx" ? "word" : "pdf");
      try {
        await downloadFile(id, format);
        setMessage({ tone: "ok", text: `已下载 ${format === "docx" ? "Word" : "PDF"} 确认单` });
      } catch (error) {
        setMessage({ tone: "error", text: (error as Error).message || "下载失败" });
      } finally {
        setBusy("");
      }
    },
    [id],
  );

  const save = async () => {
    setMessage(null);
    try {
      await saveItems.mutateAsync({ quoteId: id, items });
      setDirty(false);
      await utils.quoteConfirmation.get.invalidate({ quoteId: id });
      setMessage({ tone: "ok", text: "确认事项已保存" });
    } catch (error) {
      setMessage({ tone: "error", text: (error as Error).message || "保存失败" });
    }
  };

  const reset = async () => {
    setMessage(null);
    setBusy("regenerate");
    try {
      const next = await regenerate.mutateAsync({ quoteId: id });
      setDraftItems(next.items);
      setDirty(false);
      await utils.quoteConfirmation.get.invalidate({ quoteId: id });
      setMessage({ tone: "ok", text: "已按当前报价内容重新生成确认事项" });
    } catch (error) {
      setMessage({ tone: "error", text: (error as Error).message || "重新生成失败" });
    } finally {
      setBusy("");
    }
  };

  const canSend = Boolean(mailStatus.data?.configured);
  const itemCount = items.length;

  if (detail.isLoading) {
    return (
      <div className="flex min-h-[50vh] items-center justify-center">
        <Loader2 className="h-7 w-7 animate-spin text-red-600" />
      </div>
    );
  }
  if (detail.error || !doc) {
    return (
      <Card className="mx-auto mt-16 max-w-xl">
        <CardContent className="space-y-3 p-8 text-center">
          <p className="text-lg font-semibold text-zinc-800">客户确认单无法打开</p>
          <p className="text-sm text-zinc-500">{detail.error?.message ?? "报价不存在"}</p>
          <Button variant="outline" onClick={() => navigate("/quotes")}>
            <ArrowLeft />
            返回报价列表
          </Button>
        </CardContent>
      </Card>
    );
  }

  const summary = doc.summary;

  return (
    <div className="quote-theme mx-auto w-full max-w-4xl space-y-5 pb-10">
      <div className="flex flex-col gap-3 sm:flex-row sm:items-start sm:justify-between">
        <div className="min-w-0">
          <button
            type="button"
            onClick={() => navigate(`/quotes/${id}`)}
            className="mb-2 inline-flex items-center gap-1 text-xs text-zinc-500 hover:text-zinc-800"
          >
            <ArrowLeft className="h-3.5 w-3.5" /> 返回报价单
          </button>
          <p className="flex items-center gap-2.5 text-[10px] font-medium uppercase tracking-[0.2em] text-zinc-500">
            <img src="/brand/kuntai-wordmark.png" alt="" aria-hidden className="h-4 w-auto object-contain opacity-90" />
            FDE · 客户确认单
          </p>
          <div className="mt-2 flex flex-wrap items-center gap-2.5">
            <h1 className="text-[24px] font-semibold leading-tight tracking-[-0.02em] text-zinc-900 sm:text-[28px]">
              客户需求与报价确认单
            </h1>
            <span className={cn("rounded-full px-2.5 py-1 text-xs", QUOTE_STATUS_CLASS)}>{doc.statusLabel}</span>
          </div>
          <p className="mt-2 text-sm text-zinc-500">
            <span className="font-mono text-xs">{doc.quoteNo}</span>
            <span aria-hidden className="mx-2 text-zinc-300">·</span>
            v{summary.revisionNo}
            <span aria-hidden className="mx-2 text-zinc-300">·</span>
            {doc.customerName}
            <span aria-hidden className="mx-2 text-zinc-300">·</span>
            负责人 {doc.ownerName}
          </p>
        </div>
      </div>

      <div className="rounded-2xl border border-zinc-200 bg-white px-4 py-4 shadow-[0_1px_2px_rgba(24,24,27,0.04)] sm:px-5">
        <div className="flex flex-wrap items-end justify-between gap-3">
          <div>
            <p className="text-[10px] font-medium tracking-[0.16em] text-zinc-500">价税合计</p>
            <p className="mt-1 text-[26px] font-semibold leading-none tracking-[-0.02em] tabular-nums text-zinc-900">{summary.totalText}</p>
            <p className="mt-1.5 text-[11px] text-zinc-500">
              {summary.priceModeLabel}
              <span aria-hidden className="mx-1.5 text-zinc-300">·</span>
              {summary.totalChinese}
            </p>
          </div>
          <p className="text-[11px] leading-5 text-zinc-500 sm:text-right">
            出具日期 {doc.issuedOn}
            <br />
            回复期限 {doc.replyDeadline}
          </p>
        </div>
        <div className="mt-3 grid gap-x-8 gap-y-1 border-t border-zinc-100 pt-3 sm:grid-cols-2">
          <SummaryRow label="未税小计" value={summary.subtotalText} />
          <SummaryRow label="折扣" value={summary.discountText} />
          <SummaryRow label="增值税" value={summary.taxText} />
          <SummaryRow label="报价有效期" value={summary.validUntil ?? "待确认"} />
          <SummaryRow label="工作量口径" value={summary.workloadText} />
          <SummaryRow label="价目表版本" value={`v${summary.priceBookVersion}`} />
          <SummaryRow label="交付范围" value={summary.deliveryText} />
          <SummaryRow label="报价类型" value={summary.modeLabel} />
        </div>
        {summary.highlights.length > 0 && (
          <div className="mt-3 flex flex-wrap gap-1.5">
            {summary.highlights.map(highlight => (
              <span key={highlight} className="rounded-full border border-zinc-200 bg-zinc-50 px-2 py-0.5 text-[11px] text-zinc-600">
                {highlight}
              </span>
            ))}
          </div>
        )}
      </div>

      <div className="grid grid-cols-2 gap-2 sm:flex sm:flex-wrap">
        <Button variant="outline" className="w-full sm:w-auto" disabled={busy !== ""} onClick={() => copy("im")}>
          {busy === "im" ? <Loader2 className="animate-spin" /> : <ClipboardCopy />}
          复制 IM 版
        </Button>
        <Button variant="outline" className="w-full sm:w-auto" disabled={busy !== ""} onClick={() => copy("email")}>
          {busy === "email" ? <Loader2 className="animate-spin" /> : <FileText />}
          复制邮件正文
        </Button>
        <Button variant="outline" className="w-full sm:w-auto" disabled={busy !== ""} onClick={() => download("docx")}>
          {busy === "word" ? <Loader2 className="animate-spin" /> : <Download />}
          下载 Word
        </Button>
        <Button variant="outline" className="w-full sm:w-auto" disabled={busy !== ""} onClick={() => download("pdf")}>
          {busy === "pdf" ? <Loader2 className="animate-spin" /> : <Download />}
          下载 PDF
        </Button>
        <Button className="col-span-2 w-full sm:col-span-1 sm:w-auto" disabled={!canSend} title={canSend ? "通过邮件把确认单正文发给客户" : "邮件直发未启用（SMTP 未配置）"} onClick={() => setSendOpen(true)}>
          <Send />
          发送给客户{!canSend && <span className="font-normal opacity-80">（SMTP 未配置）</span>}
        </Button>
      </div>

      {!canSend && (
        <p className="rounded-lg border border-zinc-200 bg-zinc-50 px-3 py-2 text-[12px] leading-5 text-zinc-600">
          邮件直发未启用（SMTP 未配置）：复制文本与导出 Word / PDF 仍可正常使用；管理员配置 SMTP 后即可直接发送。
        </p>
      )}

      {message && (
        <p
          className={cn(
            "flex items-center gap-1.5 rounded-lg border px-3 py-2 text-[12px] leading-5",
            message.tone === "ok" ? "border-emerald-200 bg-emerald-50 text-emerald-800" : "border-red-200 bg-red-50 text-red-800",
          )}
        >
          {message.tone === "ok" && <CheckCircle2 className="h-3.5 w-3.5" />}
          {message.text}
        </p>
      )}

      <div className="rounded-2xl border border-zinc-200 bg-white p-4 sm:p-5">
        <div className="flex flex-wrap items-start justify-between gap-2">
          <div>
            <p className="text-[10px] font-medium tracking-[0.16em] text-zinc-500">客户待确认事项</p>
            <p className="mt-1 text-[15px] font-semibold text-zinc-900">
              {itemCount} 项
              <span className="ml-2 text-[11px] font-normal text-zinc-500">
                {doc.itemsEdited ? "已按人工编辑保存" : "按当前报价内容自动生成"}
              </span>
            </p>
          </div>
          <div className="flex flex-wrap gap-2">
            <Button variant="ghost" size="sm" className="text-zinc-500 hover:text-zinc-900" disabled={busy === "regenerate"} onClick={reset}>
              {busy === "regenerate" ? <Loader2 className="animate-spin" /> : <RotateCcw />}
              恢复自动生成
            </Button>
            <Button size="sm" disabled={!dirty || saveItems.isPending} onClick={save}>
              {saveItems.isPending ? <Loader2 className="animate-spin" /> : <Save />}
              {dirty ? "保存修改" : "已保存"}
            </Button>
          </div>
        </div>

        <p className="mt-2 text-[11px] leading-5 text-zinc-500">
          确认单只包含对客信息，订单金额以报价单当前版本为准；修改后请重新复制文本或重新导出附件。
        </p>

        <div className="mt-3">
          <ConfirmationItemsEditor
            items={items}
            disabled={saveItems.isPending}
            onChange={next => {
              setDraftItems(next);
              setDirty(true);
              setMessage(null);
            }}
          />
        </div>
      </div>

      {sends.data && sends.data.length > 0 && (
        <div className="rounded-2xl border border-zinc-200 bg-white p-4 sm:p-5">
          <p className="text-[10px] font-medium tracking-[0.16em] text-zinc-500">发送记录</p>
          <ul className="mt-2 divide-y divide-zinc-100">
            {sends.data.map(record => (
              <li key={record.id} className="flex flex-wrap items-baseline justify-between gap-2 py-2 text-[12px]">
                <span className="flex items-center gap-1.5 text-zinc-700">
                  <Mail className="h-3.5 w-3.5 text-zinc-400" />
                  {record.recipientCount} 位收件人
                  <span aria-hidden className="text-zinc-300">·</span>
                  附件 {record.attachmentKinds.join(" / ") || "-"}
                </span>
                <span className="flex items-center gap-2 text-[11px] text-zinc-500">
                  {record.status === "sent" ? (
                    <span className="text-emerald-700">发送成功</span>
                  ) : (
                    <span className="text-red-700">发送失败{record.error ? `：${record.error}` : ""}</span>
                  )}
                  <span className="tabular-nums">{new Date(record.createdAt).toLocaleString("zh-CN")}</span>
                </span>
              </li>
            ))}
          </ul>
        </div>
      )}

      <p className="px-1 text-[11px] leading-5 text-zinc-500">
        生成内容取自报价 {doc.quoteNo} v{summary.revisionNo}；如需调整报价范围或金额，请返回报价单修订后重新生成确认单。
      </p>

      <ConfirmationSendDialog open={sendOpen} onOpenChange={setSendOpen} doc={doc} />

      <Dialog open={manualCopy.open} onOpenChange={open => setManualCopy({ ...manualCopy, open })}>
        <QuoteDialogContent className="w-[calc(100vw-1.5rem)] max-w-xl">
          <QuoteDialogHeader
            icon={ClipboardCopy}
            title={`手动复制 ${manualCopy.kind}`}
            description="当前环境不允许自动写入剪贴板，请点击文本后按 Ctrl/⌘ + C 复制。"
          />
          <Textarea
            value={manualCopy.text}
            readOnly
            rows={12}
            className="w-full rounded-lg border border-zinc-200 px-3 py-2 text-[12px] leading-5 text-zinc-800"
            onFocus={event => event.currentTarget.select()}
            onClick={event => event.currentTarget.select()}
          />
          <QuoteDialogFooter>
            <Button variant="outline" className="w-full sm:w-auto" onClick={() => setManualCopy({ ...manualCopy, open: false })}>关闭</Button>
          </QuoteDialogFooter>
        </QuoteDialogContent>
      </Dialog>
    </div>
  );
}

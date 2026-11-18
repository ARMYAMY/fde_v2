import { useCallback, useState, type ReactNode } from "react";
import { useNavigate, useParams } from "react-router";
import {
  AlertTriangle,
  ArrowLeft,
  Check,
  ClipboardCopy,
  Download,
  FileSignature,
  Loader2,
  RotateCcw,
  Save,
  Send,
} from "lucide-react";
import type { ContractContent, ContractStatus } from "@contracts/quoteContract";
import { Button } from "@/components/ui/button";
import { Card, CardContent } from "@/components/ui/card";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Textarea } from "@/components/ui/textarea";
import { ContractHeaderArt } from "@/components/contract/ContractArtwork";
import { OpenjiuwenKbPanel } from "@/components/quote/OpenjiuwenKbPanel";
import { getToken } from "@/hooks/useAuth";
import { formatDateTime } from "@/lib/quote";
import { trpc } from "@/providers/trpc";
import { cn } from "@/lib/utils";

const STATUS_CLASS: Record<string, string> = {
  draft: "bg-zinc-100 text-zinc-600 ring-zinc-200",
  finalized: "bg-blue-50 text-blue-700 ring-blue-200",
  signed: "bg-emerald-50 text-emerald-700 ring-emerald-200",
  void: "bg-red-50 text-red-600 ring-red-200",
};
const STATUS_DOT: Record<string, string> = {
  draft: "bg-zinc-400",
  finalized: "bg-blue-500",
  signed: "bg-emerald-500",
  void: "bg-red-500",
};

const CLAUSE_FIELDS: Array<{ key: keyof ContractContent["template"]; label: string }> = [
  { key: "deliveryAcceptance", label: "交付物清单与交付验收方式" },
  { key: "paymentTerms", label: "付款方式与节点" },
  { key: "intellectualProperty", label: "知识产权" },
  { key: "confidentiality", label: "保密条款" },
  { key: "warranty", label: "质保与售后" },
  { key: "liability", label: "违约责任" },
  { key: "disputeResolution", label: "争议解决" },
];

const STATUS_STEPS: Array<{ key: ContractStatus; label: string }> = [
  { key: "draft", label: "草稿" },
  { key: "finalized", label: "已定稿" },
  { key: "signed", label: "已签署" },
];

/** 条款目录：与正文 12 个 Section 的 index 一一对应。 */
const TOC_ITEMS: Array<{ index: string; label: string }> = [
  { index: "一", label: "双方" },
  { index: "二", label: "背景" },
  { index: "三", label: "范围" },
  { index: "四", label: "价款" },
  { index: "五", label: "交付验收" },
  { index: "六", label: "付款" },
  { index: "七", label: "知识产权" },
  { index: "八", label: "保密" },
  { index: "九", label: "质保" },
  { index: "十", label: "违约" },
  { index: "十一", label: "争议" },
  { index: "十二", label: "签署" },
];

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

async function downloadFile(contractId: number, format: "docx" | "pdf") {
  const response = await fetch(`/api/quote-contract/${contractId}/${format}`, {
    headers: { Authorization: `Bearer ${getToken()}` },
  });
  if (!response.ok) {
    let message = `下载失败（${response.status}）`;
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
  const fallback = /filename="([^"]+)"/.exec(disposition);
  const filename = utf8 ? decodeURIComponent(utf8[1]) : fallback?.[1] ?? `技术开发与服务合同初稿.${format}`;
  const url = URL.createObjectURL(blob);
  const anchor = document.createElement("a");
  anchor.href = url;
  anchor.download = filename;
  document.body.appendChild(anchor);
  anchor.click();
  anchor.remove();
  setTimeout(() => URL.revokeObjectURL(url), 2_000);
}

function InfoRow({ label, value }: { label: string; value: string }) {
  return (
    <div className="flex items-baseline justify-between gap-4 border-b border-zinc-100 py-1.5 last:border-b-0">
      <span className="text-[11px] tracking-[0.06em] text-zinc-500">{label}</span>
      <span className="text-right text-[12.5px] leading-5 text-zinc-800">{value || "-"}</span>
    </div>
  );
}

/** 合同正文区块：序号 + 标题 + 细分隔线；带 scroll-margin 供目录跳转，打印时保持层级。 */
function Section({ index, title, hint, children }: { index: string; title: string; hint?: string; children: ReactNode }) {
  return (
    <section id={`contract-section-${index}`} className="scroll-mt-24">
      <div className="flex flex-wrap items-center gap-x-2.5 gap-y-1 border-b border-zinc-100 pb-2">
        <span className="flex h-[18px] min-w-[18px] shrink-0 items-center justify-center rounded-[5px] bg-red-50 px-1 text-[10px] font-semibold text-red-600">{index}</span>
        <h2 className="text-[13px] font-semibold tracking-[0.01em] text-zinc-900">{title}</h2>
        {hint && <span className="ml-auto text-[10px] uppercase tracking-[0.14em] text-zinc-400">{hint}</span>}
      </div>
      <div className="mt-3">{children}</div>
    </section>
  );
}

/** 条款正文：按换行拆段，编号行做悬挂缩进，长文更好读。 */
function ClauseBody({ text }: { text: string }) {
  const paragraphs = text.split(/\n+/).map(line => line.trim()).filter(Boolean);
  return (
    <div className="space-y-1.5 text-[13px] leading-7 text-zinc-700">
      {paragraphs.map((line, index) => (
        // 仅编号条款做悬挂缩进；普通段落保持自然换行
        <p key={index} className={/^\d+[.、)）]/.test(line) ? "pl-5 -indent-5" : undefined}>{line}</p>
      ))}
    </div>
  );
}

/** 状态轨迹：草稿 → 已定稿 → 已签署；已作废单独红色提示，不进入轨迹。 */
function StatusTrail({ status }: { status: ContractStatus }) {
  if (status === "void") {
    return (
      <span className="inline-flex items-center gap-2 rounded-lg border border-red-200 bg-red-50/70 px-3 py-1.5 text-xs text-red-700">
        <span aria-hidden className="size-1.5 rounded-full bg-red-500" />
        合同已作废，正文锁定为只读
      </span>
    );
  }
  const currentIndex = status === "draft" ? 0 : status === "finalized" ? 1 : 2;
  return (
    <ol aria-label="合同状态进度" className="flex flex-wrap items-center gap-1.5">
      {STATUS_STEPS.map((step, index) => {
        const done = index < currentIndex || (status === "signed" && index === currentIndex);
        const active = index === currentIndex && status !== "signed";
        return (
          <li key={step.key} className="flex items-center gap-1.5" aria-current={active ? "step" : undefined}>
            {index > 0 && <span aria-hidden className={cn("h-px w-4", done ? "bg-zinc-300" : "bg-zinc-200")} />}
            <span
              className={cn(
                "flex size-5 items-center justify-center rounded-full text-[10px] font-semibold tabular-nums transition-colors",
                done && (status === "signed" ? "bg-emerald-600 text-white" : "bg-zinc-900 text-white"),
                active && "bg-red-600 text-white ring-4 ring-red-50",
                !done && !active && "border border-dashed border-zinc-300 bg-white text-zinc-400",
              )}
            >
              {done ? <Check className="size-3" aria-hidden /> : index + 1}
            </span>
            <span className={cn("text-xs", active ? "font-medium text-zinc-900" : done ? "text-zinc-600" : "text-zinc-400")}>
              {step.label}
            </span>
          </li>
        );
      })}
    </ol>
  );
}

function StatusBadge({ status, label }: { status: string; label: string }) {
  return (
    <span className={cn("inline-flex items-center gap-1.5 rounded-full px-2.5 py-1 text-xs font-medium ring-1 ring-inset", STATUS_CLASS[status] ?? "bg-zinc-100 text-zinc-600 ring-zinc-200")}>
      <span aria-hidden className={cn("size-1.5 rounded-full", STATUS_DOT[status] ?? "bg-zinc-400")} />
      {label}
    </span>
  );
}

export default function QuoteContract() {
  const { contractId } = useParams();
  const id = Number(contractId);
  const navigate = useNavigate();
  const utils = trpc.useUtils();

  const detail = trpc.quoteContract.get.useQuery({ contractId: id }, { enabled: Number.isFinite(id), retry: false });
  const saveDraft = trpc.quoteContract.saveDraft.useMutation();
  const changeStatus = trpc.quoteContract.changeStatus.useMutation();
  const regenerate = trpc.quoteContract.regenerate.useMutation();
  const copyTextQuery = trpc.quoteContract.copyText.useQuery({ contractId: id }, { enabled: false });

  const [draftContent, setDraftContent] = useState<ContractContent | null>(null);
  const [dirty, setDirty] = useState(false);
  const [message, setMessage] = useState<{ tone: "ok" | "error"; text: string } | null>(null);
  const [busy, setBusy] = useState<"" | "word" | "pdf" | "copy" | "regenerate">("");
  const [manualCopy, setManualCopy] = useState<{ open: boolean; text: string }>({ open: false, text: "" });
  const [confirmAction, setConfirmAction] = useState<null | "void" | "regenerate">(null);

  const doc = detail.data;

  // 未编辑时直接用服务器正文；编辑后以本地草稿为准（等价于原「数据到达时同步」）
  const content = draftContent ?? detail.data?.content ?? null;

  const copy = useCallback(async () => {
    setMessage(null);
    setBusy("copy");
    try {
      const output = (await copyTextQuery.refetch()).data;
      if (!output) throw new Error("合同正文获取失败");
      const ok = await copyText(output.text);
      if (ok) {
        setMessage({ tone: "ok", text: "合同正文已复制到剪贴板" });
      } else {
        setManualCopy({ open: true, text: output.text });
        setMessage({ tone: "error", text: "浏览器拒绝了剪贴板访问，请在弹窗中手动复制" });
      }
    } catch (error) {
      setMessage({ tone: "error", text: (error as Error).message || "复制失败" });
    } finally {
      setBusy("");
    }
  }, [copyTextQuery]);

  const download = useCallback(
    async (format: "docx" | "pdf") => {
      setMessage(null);
      setBusy(format === "docx" ? "word" : "pdf");
      try {
        await downloadFile(id, format);
        setMessage({ tone: "ok", text: `已下载 ${format === "docx" ? "Word" : "PDF"} 合同初稿` });
      } catch (error) {
        setMessage({ tone: "error", text: (error as Error).message || "下载失败" });
      } finally {
        setBusy("");
      }
    },
    [id],
  );

  const save = async () => {
    if (!content) return;
    setMessage(null);
    try {
      await saveDraft.mutateAsync({ contractId: id, content });
      setDirty(false);
      await utils.quoteContract.get.invalidate({ contractId: id });
      setMessage({ tone: "ok", text: "合同正文已保存" });
    } catch (error) {
      setMessage({ tone: "error", text: (error as Error).message || "保存失败" });
    }
  };

  const setStatus = async (status: ContractStatus, note?: string) => {
    setMessage(null);
    try {
      await changeStatus.mutateAsync({ contractId: id, status, note });
      await utils.quoteContract.get.invalidate({ contractId: id });
      setMessage({ tone: "ok", text: "合同状态已更新" });
    } catch (error) {
      setMessage({ tone: "error", text: (error as Error).message || "状态更新失败" });
    }
  };

  const regen = async () => {
    if (!doc) return;
    setMessage(null);
    setBusy("regenerate");
    try {
      const result = await regenerate.mutateAsync({ quoteId: doc.quoteId });
      setDirty(false);
      navigate(`/contracts/${result.contractId}`);
      setMessage({ tone: "ok", text: `已从报价 ${doc.quoteNo} 重新生成新版本 ${result.contractNo}` });
    } catch (error) {
      setMessage({ tone: "error", text: (error as Error).message || "重新生成失败" });
    } finally {
      setBusy("");
    }
  };

  const runConfirmed = async () => {
    const action = confirmAction;
    setConfirmAction(null);
    if (action === "void") await setStatus("void", "作废");
    if (action === "regenerate") await regen();
  };

  if (detail.isError) {
    return (
      <div className="mx-auto max-w-4xl space-y-4 p-4 sm:p-6">
        <button
          type="button"
          onClick={() => navigate("/contracts")}
          className="-ml-1 inline-flex items-center gap-1.5 rounded-md px-1 py-1 text-xs text-zinc-500 transition-colors hover:text-zinc-900 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-red-200"
        >
          <ArrowLeft className="size-3.5" aria-hidden /> 返回合同列表
        </button>
        <div role="alert" className="rounded-xl border border-red-200 bg-red-50 px-4 py-3 text-sm text-red-700">
          <p className="flex items-center gap-2 font-medium">
            <AlertTriangle className="size-4" aria-hidden /> 合同加载失败
          </p>
          <p className="mt-1 text-[13px]">{(detail.error as unknown as Error)?.message || "请稍后重试"}</p>
          <div className="mt-3 flex flex-wrap gap-2">
            <Button size="sm" variant="outline" onClick={() => navigate("/quotes")}>打开报价列表</Button>
            <Button size="sm" variant="ghost" onClick={() => void detail.refetch()}>重试</Button>
          </div>
        </div>
      </div>
    );
  }

  if (!doc) {
    return (
      <div className="mx-auto max-w-4xl space-y-4 p-4 sm:p-6" aria-busy="true">
        <div className="h-3 w-24 rounded bg-zinc-100" />
        <div className="space-y-2">
          <div className="h-7 w-2/3 rounded bg-zinc-100" />
          <div className="h-3 w-1/2 rounded bg-zinc-100" />
        </div>
        <div className="h-72 rounded-xl border border-zinc-200 bg-white" />
        <p role="status" className="flex items-center gap-2 text-xs text-zinc-500">
          <Loader2 className="size-3.5 animate-spin" aria-hidden /> 合同加载中…
        </p>
      </div>
    );
  }

  const editing = doc.editable && dirty;

  return (
    <div className="mx-auto max-w-5xl space-y-4 p-4 sm:p-6">
      {/* 返回 + 页头 + 动作 */}
      <button
        type="button"
        onClick={() => navigate("/contracts")}
        className="-ml-1 inline-flex items-center gap-1.5 rounded-md px-1 py-1 text-xs text-zinc-500 transition-colors hover:text-zinc-900 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-red-200 print:hidden"
      >
        <ArrowLeft className="size-3.5" aria-hidden /> 返回合同列表
      </button>

      <header className="flex flex-col gap-4 lg:flex-row lg:items-start lg:justify-between">
        <div className="min-w-0">
          <span aria-hidden className="mb-3 block h-[2px] w-8 rounded-full bg-red-600" />
          <p className="flex items-center gap-2.5 text-[10px] font-medium uppercase tracking-[0.2em] text-zinc-500">
            <FileSignature className="size-4" aria-hidden />
            CONTRACT DRAFT
          </p>
          <div className="mt-2 flex flex-wrap items-center gap-2.5">
            <h1 className="text-[24px] font-semibold leading-tight tracking-[-0.02em] text-zinc-900 sm:text-[28px]">
              技术开发与服务合同
            </h1>
            <StatusBadge status={doc.status} label={doc.statusLabel} />
          </div>
          {/* 元信息：桌面全量一行；手机只留 3 项（合同号 / 报价号 / 客户），其余收进 title */}
          <div
            className="mt-2 flex flex-wrap items-center gap-x-2 gap-y-1 text-xs text-zinc-500"
            title={`负责人 ${doc.ownerName}\n出具日期 ${doc.issuedOn}\n最后更新 ${formatDateTime(doc.updatedAt)}`}
          >
            <span className="font-mono tabular-nums text-zinc-500">{doc.contractNo}</span>
            <span aria-hidden className="text-zinc-300 hidden sm:inline">·</span>
            <span className="hidden sm:inline">
              依据报价{" "}
              <button
                type="button"
                onClick={() => navigate(`/quotes/${doc.quoteId}`)}
                className="font-mono underline underline-offset-4 transition-colors hover:text-zinc-700 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-red-200"
              >
                {doc.quoteNo}
              </button>
              （v{doc.revisionNo}）
            </span>
            <span className="sm:hidden">
              报价{" "}
              <button
                type="button"
                onClick={() => navigate(`/quotes/${doc.quoteId}`)}
                className="font-mono underline underline-offset-4 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-red-200"
              >
                {doc.quoteNo}
              </button>
            </span>
            <span aria-hidden className="text-zinc-300">·</span>
            <span>{doc.customerName}</span>
            <span aria-hidden className="text-zinc-300 hidden lg:inline">·</span>
            <span className="hidden lg:inline">负责人 {doc.ownerName}</span>
            <span aria-hidden className="text-zinc-300 hidden lg:inline">·</span>
            <span className="hidden lg:inline tabular-nums">出具 {doc.issuedOn}</span>
            <span aria-hidden className="text-zinc-300 hidden lg:inline">·</span>
            <span className="hidden lg:inline tabular-nums">更新 {formatDateTime(doc.updatedAt)}</span>
          </div>
        </div>
        <div className="flex flex-col items-end gap-2 print:hidden lg:items-end">
          {/* 主操作一行：导出 Word 为主按钮 */}
          <div className="flex items-center gap-2">
            <Button onClick={() => download("docx")} disabled={busy !== ""}>
              {busy === "word" ? <Loader2 className="animate-spin" aria-hidden /> : <Download aria-hidden />}
              导出 Word
            </Button>
            <Button variant="outline" onClick={() => download("pdf")} disabled={busy !== ""}>
              {busy === "pdf" ? <Loader2 className="animate-spin" aria-hidden /> : <Download aria-hidden />}
              导出 PDF
            </Button>
            <Button variant="outline" onClick={copy} disabled={busy !== ""}>
              {busy === "copy" ? <Loader2 className="animate-spin" aria-hidden /> : <ClipboardCopy aria-hidden />}
              复制正文
            </Button>
          </div>
          <button
            type="button"
            onClick={() => setConfirmAction("regenerate")}
            disabled={busy !== ""}
            className="inline-flex items-center gap-1.5 text-xs text-zinc-500 transition-colors hover:text-zinc-900 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-red-200 disabled:opacity-50"
          >
            {busy === "regenerate" ? <Loader2 className="size-3.5 animate-spin" aria-hidden /> : <RotateCcw className="size-3.5" aria-hidden />}
            从报价重新生成
          </button>
        </div>
      </header>

      {/* 历史报价参考（openJiuwen 自建知识库召回）：打开合同页即自动展示该客户历史与相近配置 */}
      <OpenjiuwenKbPanel quoteId={doc.quoteId} contractId={doc.id} />

      {message && (
        <p role={message.tone === "ok" ? "status" : "alert"} className={cn(
          "rounded-lg border px-3 py-2 text-xs print:hidden",
          message.tone === "ok" ? "border-emerald-100 bg-emerald-50 text-emerald-700" : "border-red-200 bg-red-50 text-red-700",
        )}>
          {message.text}
        </p>
      )}

      {/* 状态轨迹 + 状态操作 */}
      <section className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-zinc-200 bg-white px-4 py-2.5 shadow-[0_1px_2px_rgba(24,24,27,0.04)] print:hidden">
        <div className="relative flex flex-wrap items-center gap-3">
          {/* 页头氛围插画：合同纸 + 印章，lg 起展示 */}
          <ContractHeaderArt className="absolute right-full top-1/2 mr-4 hidden w-[104px] -translate-y-1/2 xl:block" />
          <StatusTrail status={doc.status} />
          <StatusTrail status={doc.status} />
          {doc.statusNote && <span className="text-xs text-zinc-500">备注：{doc.statusNote}</span>}
        </div>
        <div className="flex flex-wrap items-center gap-2">
          {doc.status === "draft" && (
            <Button size="sm" onClick={() => setStatus("finalized")} disabled={changeStatus.isPending}>
              <Send aria-hidden /> 定稿
            </Button>
          )}
          {doc.status === "finalized" && (
            <>
              <Button size="sm" onClick={() => setStatus("signed")} disabled={changeStatus.isPending}>
                <FileSignature aria-hidden /> 标记已签署
              </Button>
              <Button size="sm" variant="ghost" onClick={() => setStatus("draft")} disabled={changeStatus.isPending} className="text-zinc-500">
                退回草稿
              </Button>
            </>
          )}
          {doc.status !== "void" && doc.status !== "signed" && (
            <Button
              size="sm"
              variant="ghost"
              onClick={() => setConfirmAction("void")}
              disabled={changeStatus.isPending}
              className="text-red-600 hover:text-red-700"
            >
              作废
            </Button>
          )}
          {doc.status === "signed" && <span className="text-xs text-zinc-500">已签署，正文只读</span>}
        </div>
      </section>

      {/* 合同正文（纸张观感） */}
      <Card className="contract-rise overflow-hidden border-zinc-200 bg-white shadow-[0_2px_8px_rgba(24,24,27,0.05)] print:border-0 print:shadow-none">
        <CardContent className="mx-auto w-full max-w-[880px] space-y-7 px-5 py-7 sm:px-10 sm:py-9">
          {/* 条款目录：12 节快捷跳转（可横向滚动），打印隐藏 */}
          <nav aria-label="合同章节目录" className="scrollbar-none -mx-1 flex gap-1.5 overflow-x-auto px-1 pb-1 print:hidden">
            {TOC_ITEMS.map(item => (
              <button
                key={item.index}
                type="button"
                onClick={() => document.getElementById(`contract-section-${item.index}`)?.scrollIntoView({ behavior: "smooth", block: "start" })}
                className="shrink-0 rounded-full border border-zinc-200 bg-white px-2.5 py-1 text-[11px] text-zinc-600 transition-colors hover:border-red-200 hover:bg-red-50 hover:text-red-700 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-red-200"
              >
                <span className="tabular-nums text-red-500">{item.index}</span>
                <span className="ml-1">{item.label}</span>
              </button>
            ))}
          </nav>

          <Section index="一" title="甲乙双方信息">
            <div className="grid gap-3 sm:grid-cols-2">
              <div className="rounded-lg border border-zinc-200 bg-zinc-50/50 px-4 py-3">
                <p className="text-[10px] uppercase tracking-[0.16em] text-zinc-400">甲方 / PARTY A</p>
                <p className="mt-1.5 text-[13px] font-medium text-zinc-900">{doc.customer.name}</p>
                <p className="mt-1 text-[11.5px] leading-5 text-zinc-500">
                  联系人 {[doc.customer.contactName, doc.customer.contactPhone, doc.customer.contactEmail].filter(Boolean).join(" · ") || "以签署页为准"}
                </p>
              </div>
              <div className="rounded-lg border border-zinc-200 bg-zinc-50/50 px-4 py-3">
                <p className="text-[10px] uppercase tracking-[0.16em] text-zinc-400">乙方 / PARTY B</p>
                <p className="mt-1.5 text-[13px] font-medium text-zinc-900">{doc.vendor.name}</p>
                <p className="mt-1 line-clamp-2 text-[11.5px] leading-5 text-zinc-500">
                  项目 {doc.title} · 负责人 {doc.ownerName}
                </p>
              </div>
            </div>
          </Section>

          <Section index="二" title="项目背景">
            {doc.editable ? (
              <Textarea
                value={content?.background ?? ""}
                onChange={event => {
                  setDraftContent(prev => (prev ? { ...prev, background: event.target.value } : prev));
                  setDirty(true);
                }}
                className="mt-0 min-h-[96px] border-zinc-200 bg-white text-[13px] leading-7"
                aria-label="项目背景"
                maxLength={2000}
              />
            ) : (
              <ClauseBody text={doc.content.background} />
            )}
          </Section>

          <Section index="三" title="服务 / 货物范围" hint="按报价明细展开">
            {/* 桌面表格 */}
            <div className="hidden overflow-x-auto sm:block">
              <table className="w-full border-collapse text-[12.5px]">
                <thead>
                  <tr className="border-b-[1.5px] border-zinc-300 bg-zinc-50 text-left text-[10px] font-medium tracking-[0.12em] text-zinc-500">
                    <th className="w-10 py-2 pl-2 font-medium">NO.</th>
                    <th className="py-2 font-medium">交付内容</th>
                    <th className="w-36 py-2 font-medium">数量 / 工作量</th>
                    <th className="w-32 py-2 pr-2 text-right font-medium">金额</th>
                  </tr>
                </thead>
                <tbody>
                  {doc.lines.map((line, index) => (
                    <tr key={line.key} className="border-b border-zinc-200 align-top">
                      <td className="py-2.5 pl-2 text-[11px] tabular-nums text-zinc-400">{String(index + 1).padStart(2, "0")}</td>
                      <td className="break-words py-2.5 pr-4 font-medium leading-5 text-zinc-900">{line.label}</td>
                      <td className="py-2.5 text-[11.5px] leading-5 text-zinc-600">{line.workload}</td>
                      <td className="py-2.5 pr-2 text-right font-mono font-medium tabular-nums leading-5 text-zinc-900">{line.amountText}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
            {/* 手机：卡片列表，避免固定表格把中文压成逐字竖排 */}
            <ul className="space-y-2 sm:hidden">
              {doc.lines.map((line, index) => (
                <li key={line.key} className="rounded-lg border border-zinc-200 px-3.5 py-2.5">
                  <div className="flex items-baseline justify-between gap-3">
                    <span className="text-[10px] tabular-nums text-zinc-400">{String(index + 1).padStart(2, "0")}</span>
                    <span className="min-w-0 flex-1 font-medium leading-5 text-zinc-900">{line.label}</span>
                    <span className="shrink-0 font-mono text-[12.5px] font-medium tabular-nums text-zinc-900">{line.amountText}</span>
                  </div>
                  <p className="mt-1 text-[11px] leading-5 text-zinc-500">{line.workload}</p>
                </li>
              ))}
            </ul>
            <p className="mt-2.5 text-[11px] leading-5 text-zinc-500">交付范围：{doc.deliveryText}</p>
          </Section>

          <Section index="四" title="合同价款">
            <div className="grid gap-4 rounded-xl border border-zinc-200 bg-zinc-50/50 p-4 sm:grid-cols-[minmax(0,1fr)_auto] sm:items-end">
              <div className="space-y-1">
                <InfoRow label="计价口径" value={doc.priceModeLabel} />
                <InfoRow label="未税小计" value={doc.amounts.subtotalText} />
                <InfoRow label="增值税" value={doc.amounts.taxText} />
                <InfoRow label="折扣" value={doc.amounts.discountText} />
              </div>
              <div className="contract-rise border-t border-zinc-200 pt-3 text-right sm:border-l sm:border-t-0 sm:pl-6 sm:pt-0">
                <p className="text-[10px] uppercase tracking-[0.16em] text-zinc-500">价税合计 / TOTAL</p>
                <p className="mt-1.5 font-mono text-[28px] font-semibold leading-none tabular-nums text-[#d00018]">
                  {doc.amounts.totalText}
                </p>
                <p className="mt-2 text-[11px] text-zinc-500">大写：{doc.amounts.totalChinese || "以签署文本为准"}</p>
              </div>
            </div>
            <p className="mt-2.5 text-[11px] leading-5 text-zinc-500">
              金额以报价系统对应版本计算，合同本身不改变任何金额；最终以双方签署文本为准。报价有效期：{doc.validUntil ?? "以报价单约定为准"}。
            </p>
          </Section>

          {/* 法务条款（可编辑） */}
          {CLAUSE_FIELDS.map((field, index) => (
            <Section key={field.key} index={["五", "六", "七", "八", "九", "十", "十一"][index]} title={field.label}>
              {doc.editable ? (
                <Textarea
                  value={content?.template[field.key] ?? ""}
                  onChange={event => {
                    setDraftContent(prev => (prev ? { ...prev, template: { ...prev.template, [field.key]: event.target.value } } : prev));
                    setDirty(true);
                  }}
                  className="min-h-[132px] border-zinc-200 bg-white text-[13px] leading-7"
                  aria-label={field.label}
                  maxLength={4000}
                />
              ) : (
                <ClauseBody text={doc.content.template[field.key]} />
              )}
            </Section>
          ))}

          <Section index="十二" title="签署页">
            <div className="grid gap-4 sm:grid-cols-2">
              {[
                { title: "甲方（盖章）", name: doc.customer.name },
                { title: "乙方（盖章）", name: doc.vendor.name },
              ].map(party => (
                <div key={party.title} className="rounded-lg border border-zinc-200 bg-zinc-50/50 px-4 py-3.5 text-[12.5px] leading-7 text-zinc-700">
                  <p className="font-medium text-zinc-900">{party.title}</p>
                  <p className="mt-2">单位名称：{party.name}</p>
                  <p className="mt-4 flex items-center">
                    授权代表（签字）：
                    <span aria-hidden className="ml-1 inline-block h-4 w-32 border-b border-dashed border-zinc-300" />
                  </p>
                  <p className="mt-1.5 flex flex-wrap items-center">
                    日期：
                    <span aria-hidden className="mx-1 inline-block h-4 w-14 border-b border-dashed border-zinc-300" />年
                    <span aria-hidden className="mx-1 inline-block h-4 w-8 border-b border-dashed border-zinc-300" />月
                    <span aria-hidden className="mx-1 inline-block h-4 w-8 border-b border-dashed border-zinc-300" />日
                  </p>
                </div>
              ))}
            </div>
          </Section>
        </CardContent>
      </Card>

      {/* 保存条 */}
      {doc.editable && (
        <div className="sticky bottom-0 z-10 flex items-center justify-between gap-3 rounded-xl border border-zinc-200 bg-white/95 px-4 py-2.5 shadow-[0_-4px_12px_rgba(24,24,27,0.06)] backdrop-blur print:hidden">
          <span className={cn("flex items-center gap-1.5 text-xs", dirty ? "text-amber-700" : "text-zinc-500")}>
            <span aria-hidden className={cn("size-1.5 rounded-full", dirty ? "bg-amber-500" : "bg-emerald-500")} />
            {dirty ? "有未保存的修改" : "正文与保存版本一致"}
          </span>
          <div className="flex items-center gap-2">
            {dirty && (
              <Button
                variant="ghost"
                size="sm"
                onClick={() => {
                  setDraftContent(doc.content);
                  setDirty(false);
                }}
              >
                放弃修改
              </Button>
            )}
            <Button size="sm" onClick={save} disabled={!editing || saveDraft.isPending}>
              {saveDraft.isPending ? <Loader2 className="animate-spin" aria-hidden /> : <Save aria-hidden />}
              保存正文
            </Button>
          </div>
        </div>
      )}

      <Dialog open={manualCopy.open} onOpenChange={open => setManualCopy(prev => ({ ...prev, open }))}>
        <DialogContent className="max-w-xl">
          <DialogHeader>
            <DialogTitle>手动复制合同正文</DialogTitle>
            <DialogDescription>浏览器拒绝了剪贴板访问，请在下方文本框中手动复制。</DialogDescription>
          </DialogHeader>
          <Textarea readOnly value={manualCopy.text} className="min-h-[240px] font-mono text-xs" onFocus={event => event.currentTarget.select()} />
        </DialogContent>
      </Dialog>

      <Dialog open={confirmAction !== null} onOpenChange={open => { if (!open) setConfirmAction(null); }}>
        <DialogContent className="max-w-md">
          <DialogHeader>
            <DialogTitle>{confirmAction === "void" ? "确认作废这份合同？" : "从报价重新生成新版本？"}</DialogTitle>
            <DialogDescription>
              {confirmAction === "void"
                ? "作废后合同正文锁定为只读，且无法恢复为草稿或定稿；历史记录仍会保留。"
                : "将基于当前报价的最新内容生成一份新的合同初稿，现有合同保留不变。"}
            </DialogDescription>
          </DialogHeader>
          <DialogFooter>
            <Button variant="ghost" onClick={() => setConfirmAction(null)}>取消</Button>
            <Button variant={confirmAction === "void" ? "destructive" : "default"} onClick={() => void runConfirmed()}>
              {confirmAction === "void" ? "确认作废" : "生成新版本"}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  );
}

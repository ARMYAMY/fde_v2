import { useCallback, useState } from "react";
import { useNavigate, useParams } from "react-router";
import {
  ArrowLeft,
  ClipboardCopy,
  Download,
  FileSignature,
  Loader2,
  RotateCcw,
  Save,
  Send,
} from "lucide-react";
import type { ContractContent } from "@contracts/quoteContract";
import { Button } from "@/components/ui/button";
import { Card, CardContent } from "@/components/ui/card";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Textarea } from "@/components/ui/textarea";
import { getToken } from "@/hooks/useAuth";
import { trpc } from "@/providers/trpc";
import { cn } from "@/lib/utils";

const STATUS_CLASS: Record<string, string> = {
  draft: "bg-zinc-100 text-zinc-600",
  finalized: "bg-blue-50 text-blue-700",
  signed: "bg-emerald-50 text-emerald-700",
  void: "bg-red-50 text-red-600",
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

  const setStatus = async (status: "draft" | "finalized" | "signed" | "void", note?: string) => {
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

  if (detail.isError) {
    return (
      <div className="mx-auto max-w-4xl space-y-4 p-6">
        <Button variant="ghost" size="sm" onClick={() => navigate(-1)} className="text-zinc-500 hover:text-zinc-900">
          <ArrowLeft /> 返回
        </Button>
        <p role="alert" className="rounded-lg border border-red-200 bg-red-50 px-4 py-3 text-sm text-red-700">
          {(detail.error as unknown as Error)?.message || "合同加载失败"}
        </p>
      </div>
    );
  }

  if (!doc) {
    return (
      <div className="flex h-64 items-center justify-center text-sm text-zinc-500">
        <Loader2 className="mr-2 h-4 w-4 animate-spin" /> 合同加载中…
      </div>
    );
  }

  const editing = doc.editable && dirty;

  return (
    <div className="mx-auto max-w-5xl space-y-4 p-4 sm:p-6">
      {/* 头部：标题 + 状态 + 动作 */}
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="min-w-0">
          <p className="flex items-center gap-2.5 text-[10px] font-medium uppercase tracking-[0.2em] text-zinc-500">
            <FileSignature className="h-4 w-4" aria-hidden />
            CONTRACT DRAFT
          </p>
          <div className="mt-2 flex flex-wrap items-center gap-2.5">
            <h1 className="text-[24px] font-semibold leading-tight tracking-[-0.02em] text-zinc-900 sm:text-[28px]">
              技术开发与服务合同（初稿）
            </h1>
            <span className={cn("rounded-full px-2.5 py-1 text-xs", STATUS_CLASS[doc.status] ?? "bg-zinc-100 text-zinc-600")}>
              {doc.statusLabel}
            </span>
          </div>
          <p className="mt-2 text-sm text-zinc-500">
            <span className="font-mono text-xs text-zinc-500">{doc.contractNo}</span>
            <span aria-hidden className="mx-2 text-zinc-300">·</span>依据报价 <button type="button" className="font-mono text-xs underline underline-offset-4 hover:text-zinc-700" onClick={() => navigate(`/quotes/${doc.quoteId}`)}>{doc.quoteNo}</button>（v{doc.revisionNo}）
            <span aria-hidden className="mx-2 text-zinc-300">·</span>{doc.customerName}
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <Button variant="outline" onClick={copy} disabled={busy !== ""}>
            {busy === "copy" ? <Loader2 className="animate-spin" /> : <ClipboardCopy />}
            复制纯文本
          </Button>
          <Button variant="outline" onClick={() => download("docx")} disabled={busy !== ""}>
            {busy === "word" ? <Loader2 className="animate-spin" /> : <Download />}
            导出 Word
          </Button>
          <Button variant="outline" onClick={() => download("pdf")} disabled={busy !== ""}>
            {busy === "pdf" ? <Loader2 className="animate-spin" /> : <Download />}
            导出 PDF
          </Button>
          <Button variant="ghost" size="sm" onClick={regen} disabled={busy !== ""} className="text-zinc-500 hover:text-zinc-900">
            {busy === "regenerate" ? <Loader2 className="animate-spin" /> : <RotateCcw />}
            从报价重新生成
          </Button>
        </div>
      </div>

      {message && (
        <p role={message.tone === "ok" ? "status" : "alert"} className={cn(
          "rounded-lg border px-3 py-2 text-xs print:hidden",
          message.tone === "ok" ? "border-emerald-100 bg-emerald-50 text-emerald-700" : "border-red-200 bg-red-50 text-red-700",
        )}>
          {message.text}
        </p>
      )}

      {/* 状态操作条 */}
      <div className="flex flex-wrap items-center gap-2 rounded-lg border border-zinc-200 bg-zinc-50/60 px-3 py-2 print:hidden">
        {doc.status === "draft" && (
          <Button size="sm" variant="outline" onClick={() => setStatus("finalized")} disabled={changeStatus.isPending}>
            <Send /> 定稿
          </Button>
        )}
        {doc.status === "finalized" && (
          <>
            <Button size="sm" variant="outline" onClick={() => setStatus("signed")} disabled={changeStatus.isPending}>
              <FileSignature /> 标记已签署
            </Button>
            <Button size="sm" variant="ghost" onClick={() => setStatus("draft")} disabled={changeStatus.isPending} className="text-zinc-500">
              退回草稿
            </Button>
          </>
        )}
        {doc.status !== "void" && doc.status !== "signed" && (
          <Button size="sm" variant="ghost" onClick={() => setStatus("void", "作废")} disabled={changeStatus.isPending} className="text-red-600 hover:text-red-700">
            作废
          </Button>
        )}
        {doc.statusNote && <span className="text-xs text-zinc-500">备注：{doc.statusNote}</span>}
        {!doc.editable && <span className="text-xs text-zinc-500">合同已{doc.statusLabel}，正文只读</span>}
      </div>

      {/* 合同正文预览/编辑 */}
      <Card className="overflow-hidden border-zinc-200">
        <CardContent className="space-y-5 p-5 sm:p-6">
          {/* 双方信息（只读） */}
          <section>
            <h2 className="text-[13px] font-semibold text-zinc-900">一、甲乙双方信息</h2>
            <div className="mt-2 grid gap-x-8 sm:grid-cols-2">
              <div className="space-y-1.5">
                <InfoRow label="甲方（客户）" value={doc.customer.name} />
                <InfoRow label="甲方联系人" value={[doc.customer.contactName, doc.customer.contactPhone, doc.customer.contactEmail].filter(Boolean).join(" · ") || "以签署页为准"} />
              </div>
              <div className="space-y-1.5">
                <InfoRow label="乙方（服务提供方）" value={doc.vendor.name} />
                <InfoRow label="项目名称" value={doc.title} />
                <InfoRow label="我方负责人" value={doc.ownerName} />
              </div>
            </div>
          </section>

          {/* 项目背景（可编辑） */}
          <section>
            <h2 className="text-[13px] font-semibold text-zinc-900">二、项目背景</h2>
            {doc.editable ? (
              <Textarea
                value={content?.background ?? ""}
                onChange={event => {
                  setDraftContent(prev => (prev ? { ...prev, background: event.target.value } : prev));
                  setDirty(true);
                }}
                className="mt-2 min-h-[80px] text-[13px] leading-6"
                aria-label="项目背景"
                maxLength={2000}
              />
            ) : (
              <p className="mt-2 whitespace-pre-wrap text-[13px] leading-6 text-zinc-700">{doc.content.background}</p>
            )}
          </section>

          {/* 明细（只读，派生） */}
          <section>
            <h2 className="text-[13px] font-semibold text-zinc-900">三、服务 / 货物范围（按报价明细展开）</h2>
            <div className="mt-2 overflow-x-auto">
              <table className="w-full table-fixed border-collapse text-[12.5px]">
                <thead>
                  <tr className="border-b-[1.5px] border-zinc-300 bg-zinc-50 text-left text-[10px] font-medium tracking-[0.12em] text-zinc-500">
                    <th className="w-10 py-2 pl-1 font-medium">No.</th>
                    <th className="py-2 font-medium">交付内容</th>
                    <th className="w-32 py-2 font-medium">数量 / 工作量</th>
                    <th className="w-28 py-2 pr-1 text-right font-medium">金额</th>
                  </tr>
                </thead>
                <tbody>
                  {doc.lines.map((line, index) => (
                    <tr key={line.key} className="border-b border-zinc-200 align-top">
                      <td className="py-2.5 pl-1 text-[11px] tabular-nums text-zinc-400">{String(index + 1).padStart(2, "0")}</td>
                      <td className="break-words py-2.5 pr-4 font-medium leading-5 text-zinc-900">{line.label}</td>
                      <td className="py-2.5 text-[11.5px] leading-5 text-zinc-600">{line.workload}</td>
                      <td className="py-2.5 pr-1 text-right font-medium tabular-nums leading-5 text-zinc-900">{line.amountText}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </section>

          {/* 价款（只读，派生） */}
          <section>
            <h2 className="text-[13px] font-semibold text-zinc-900">四、合同价款</h2>
            <div className="mt-2 rounded-lg border border-zinc-200 px-4 py-3">
              <div className="grid gap-x-8 sm:grid-cols-2">
                <div className="space-y-1.5">
                  <InfoRow label="计价口径" value={doc.priceModeLabel} />
                  <InfoRow label="未税小计" value={doc.amounts.subtotalText} />
                  <InfoRow label="折扣" value={doc.amounts.discountText} />
                </div>
                <div className="space-y-1.5">
                  <InfoRow label="增值税" value={doc.amounts.taxText} />
                  <InfoRow label="价税合计" value={doc.amounts.totalText} />
                  <InfoRow label="价税合计（大写）" value={doc.amounts.totalChinese || "-"} />
                </div>
              </div>
              <p className="mt-2 border-t border-zinc-100 pt-2 text-[11px] leading-5 text-zinc-500">
                金额以报价系统对应版本计算，合同本身不改变任何金额；最终以双方签署文本为准。报价有效期：{doc.validUntil ?? "以报价单约定为准"}。
              </p>
            </div>
          </section>

          {/* 法务条款（可编辑） */}
          {CLAUSE_FIELDS.map((field, index) => (
            <section key={field.key}>
              <h2 className="text-[13px] font-semibold text-zinc-900">{["五", "六", "七", "八", "九", "十", "十一"][index]}、{field.label}</h2>
              {doc.editable ? (
                <Textarea
                  value={content?.template[field.key] ?? ""}
                  onChange={event => {
                    setDraftContent(prev => (prev ? { ...prev, template: { ...prev.template, [field.key]: event.target.value } } : prev));
                    setDirty(true);
                  }}
                  className="mt-2 min-h-[120px] text-[13px] leading-6"
                  aria-label={field.label}
                  maxLength={4000}
                />
              ) : (
                <p className="mt-2 whitespace-pre-wrap text-[13px] leading-6 text-zinc-700">{doc.content.template[field.key]}</p>
              )}
            </section>
          ))}

          {/* 签署区（只读） */}
          <section>
            <h2 className="text-[13px] font-semibold text-zinc-900">十二、签署页</h2>
            <div className="mt-2 grid gap-4 sm:grid-cols-2">
              {[
                { title: "甲方（盖章）", name: doc.customer.name },
                { title: "乙方（盖章）", name: doc.vendor.name },
              ].map(party => (
                <div key={party.title} className="rounded-lg border border-zinc-200 bg-zinc-50/60 px-4 py-3 text-[12.5px] leading-7 text-zinc-700">
                  <p className="font-medium text-zinc-900">{party.title}</p>
                  <p className="mt-2">单位名称：{party.name}</p>
                  <p>授权代表（签字）：</p>
                  <p>日期：\u3000\u3000年\u3000\u3000月\u3000\u3000日</p>
                </div>
              ))}
            </div>
          </section>
        </CardContent>
      </Card>

      {/* 保存条 */}
      {doc.editable && (
        <div className="sticky bottom-0 z-10 flex items-center justify-between gap-3 rounded-lg border border-zinc-200 bg-white/95 px-4 py-2.5 backdrop-blur print:hidden">
          <span className={cn("text-xs", dirty ? "text-amber-700" : "text-zinc-500")}>
            {dirty ? "正文有未保存修改" : "正文与保存版本一致"}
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
              {saveDraft.isPending ? <Loader2 className="animate-spin" /> : <Save />}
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
    </div>
  );
}

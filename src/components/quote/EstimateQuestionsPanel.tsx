/**
 * 估算「保存前建议确认」就地操作面板（2026-11-16）：
 * - 默认收起一行摘要「N 项待确认 · 已确认 0」+ 复制 / 导出 / 发送三个动作。
 * - 展开后：短问句一问一答（单条复制按钮、已确认开关、一句答复）。
 * - 主路径（复制 IM 纯文本）不依赖任何凭据；飞书未配置时按钮禁用并给去设置说明。
 * - 答复可一键带入需求文本重新估算（不改金额算法，只补充材料）。
 * 注意：草稿态（无 quoteId）导出走前端生成；已保存报价走 /api/quote-confirmation/:id/:format。
 */
import { useMemo, useState } from "react";
import { useNavigate } from "react-router";
import { Check, ChevronDown, Copy, Download, FileText, Loader2, Send, CheckCircle2 } from "lucide-react";
import { trpc } from "@/providers/trpc";
import { Button } from "@/components/ui/button";
import { getToken } from "@/hooks/useAuth";
import { cn } from "@/lib/utils";

type Props = {
  questions: string[];
  /** 项目/报价单号 + 日期（复制文本头部）；草稿态给占位。 */
  quoteLabel: { quoteNo: string; title: string; customerName?: string; issuedOn: string };
  /** 已保存报价 id：有值时导出走后端既有接口。 */
  quoteId?: number;
  disabled?: boolean;
  /** 把已确认答复一键带入需求文本并聚焦需求输入。 */
  onBackfillRequirement?: (appendix: string) => void;
};

type Answer = { confirmed: boolean; reply: string };

async function copyText(text: string): Promise<boolean> {
  try {
    if (navigator.clipboard && window.isSecureContext) {
      await navigator.clipboard.writeText(text);
      return true;
    }
  } catch {
    // http 部署下 clipboard API 不可用，走 execCommand 兼容路径。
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

/** 单条问句压成 ≤20 字短句：取第一个分句（通常是主干问句）。 */
function shortQuestion(question: string): string {
  const first = question.split(/[。；;]/)[0]?.trim() ?? question;
  return first.length > 24 ? `${first.slice(0, 24)}…` : first || question;
}

function buildImText(questions: string[], label: Props["quoteLabel"]): string {
  const lines = [
    `【报价待确认事项】${label.title}`,
    label.customerName ? `客户：${label.customerName}` : "",
    `报价单号 ${label.quoteNo || "草稿（未保存）"} · ${label.issuedOn}`,
    "",
    `以下 ${questions.length} 项需要您确认（可直接逐条回复「同意 / 修改：…」）：`,
    ...questions.map((question, index) => `${index + 1}. ${question}`),
  ].filter(Boolean);
  return lines.join("\n");
}

function buildFeishuMarkdown(questions: string[], label: Props["quoteLabel"]): string {
  const lines = [
    `**【报价待确认事项】**${label.title}`,
    label.customerName ? `客户：${label.customerName}` : "",
    `报价单号 ${label.quoteNo || "草稿（未保存）"} · ${label.issuedOn}`,
    "",
    `以下 **${questions.length}** 项需要您确认（可逐条回复「同意 / 修改：…」）：`,
    ...questions.map((question, index) => `${index + 1}. ${question}`),
  ].filter(Boolean);
  return lines.join("\n");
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

/** 草稿态（无 quoteId）前端直接导出 Word：仅 OOXML 必需件，Word/WPS 可打开。 */
function draftDocx(questions: string[], label: Props["quoteLabel"]): Blob {
  const esc = (text: string) => text.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
  const rows = questions
    .map(
      (question, index) =>
        `<w:tr><w:tc><w:p><w:r><w:t xml:space="preserve">${String(index + 1).padStart(2, "0")}</w:t></w:r></w:p></w:tc><w:tc><w:p><w:r><w:t xml:space="preserve">${esc(question)}</w:t></w:r></w:p></w:tc><w:tc><w:p><w:r><w:t xml:space="preserve">\u3000</w:t></w:r></w:p></w:tc></w:tr>`,
    )
    .join("");
  const document = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body>
<w:p><w:pPr><w:jc w:val="center"/></w:pPr><w:r><w:rPr><w:b/><w:sz w:val="32"/></w:rPr><w:t>客户需求与报价确认单</w:t></w:r></w:p>
<w:p><w:pPr><w:jc w:val="center"/></w:pPr><w:r><w:t xml:space="preserve">${esc(label.title)}</w:t></w:r></w:p>
<w:p><w:r><w:t xml:space="preserve">客户：${esc(label.customerName ?? "-")}\u3000报价单号：${esc(label.quoteNo || "草稿（未保存）")}\u3000日期：${esc(label.issuedOn)}</w:t></w:r></w:p>
<w:tbl><w:tblPr><w:tblBorders><w:top w:val="single" w:sz="4"/><w:left w:val="single" w:sz="4"/><w:bottom w:val="single" w:sz="4"/><w:right w:val="single" w:sz="4"/><w:insideH w:val="single" w:sz="4"/><w:insideV w:val="single" w:sz="4"/></w:tblBorders></w:tblPr>
<w:tr><w:trPr><w:tblHeader/></w:trPr><w:tc><w:p><w:r><w:t>编号</w:t></w:r></w:p></w:tc><w:tc><w:p><w:r><w:t>待确认事项</w:t></w:r></w:p></w:tc><w:tc><w:p><w:r><w:t>客户答复</w:t></w:r></w:p></w:tc></w:tr>${rows}</w:tbl>
<w:p><w:r><w:t xml:space="preserve">请在客户答复栏逐项填写「同意」或「修改：具体意见」，确认后我方按此口径继续报价与交付。</w:t></w:r></w:p>
</w:body></w:document>`;
  const contentTypes = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/></Types>`;
  const rels = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/></Relationships>`;
  const zip = createZip([
    { name: "[Content_Types].xml", data: contentTypes },
    { name: "_rels/.rels", data: rels },
    { name: "word/document.xml", data: document },
  ]);
  return new Blob([zip.buffer as ArrayBuffer], { type: "application/vnd.openxmlformats-officedocument.wordprocessingml.document" });
}

/** 最小 ZIP 写入器（store 不压缩，Word/WPS 兼容）。 */
function createZip(entries: Array<{ name: string; data: string }>): Uint8Array {
  const encoder = new TextEncoder();
  const files = entries.map(entry => ({ name: encoder.encode(entry.name), data: encoder.encode(entry.data) }));
  const chunks: Uint8Array[] = [];
  const central: Uint8Array[] = [];
  let offset = 0;
  const crcTable = (() => {
    const table = new Uint32Array(256);
    for (let index = 0; index < 256; index += 1) {
      let value = index;
      for (let bit = 0; bit < 8; bit += 1) value = value & 1 ? 0xedb88320 ^ (value >>> 1) : value >>> 1;
      table[index] = value >>> 0;
    }
    return table;
  })();
  const crc32 = (bytes: Uint8Array) => {
    let crc = 0xffffffff;
    for (let index = 0; index < bytes.length; index += 1) crc = crcTable[(crc ^ bytes[index]) & 0xff] ^ (crc >>> 8);
    return (crc ^ 0xffffffff) >>> 0;
  };
  const u16 = (value: number) => new Uint8Array([value & 0xff, (value >> 8) & 0xff]);
  const u32 = (value: number) => new Uint8Array([value & 0xff, (value >> 8) & 0xff, (value >> 16) & 0xff, (value >> 24) & 0xff]);
  for (const file of files) {
    const local = [u32(0x04034b50), u16(20), u16(0), u16(0), u16(0), u16(0), u32(crc32(file.data)), u32(file.data.length), u32(file.data.length), u16(file.name.length), u16(0)];
    chunks.push(...local, file.name, file.data);
    central.push(...[u32(0x02014b50), u16(20), u16(20), u16(0), u16(0), u16(0), u16(0), u32(crc32(file.data)), u32(file.data.length), u32(file.data.length), u16(file.name.length), u16(0), u16(0), u16(0), u16(0), u32(0), u32(offset)], file.name);
    offset += local.reduce((sum, part) => sum + part.length, 0) + file.name.length + file.data.length;
  }
  const centralSize = central.reduce((sum, part) => sum + part.length, 0);
  chunks.push(...[u32(0x06054b50), u16(0), u16(0), u16(files.length), u16(files.length), u32(centralSize), u32(offset), u16(0)]);
  const total = chunks.reduce((sum, part) => sum + part.length, 0);
  const out = new Uint8Array(total);
  let cursor = 0;
  for (const part of chunks) {
    out.set(part, cursor);
    cursor += part.length;
  }
  return out;
}

export function EstimateQuestionsPanel({ questions, quoteLabel, quoteId, disabled = false, onBackfillRequirement }: Props) {
  const [open, setOpen] = useState(false);
  const [answers, setAnswers] = useState<Record<number, Answer>>({});
  const [notice, setNotice] = useState<{ tone: "ok" | "error"; text: string } | null>(null);
  const [busy, setBusy] = useState<"" | "im" | "markdown" | "single" | "docx" | "pdf" | "feishu" | "backfill">("");
  const navigate = useNavigate();
  const feishu = trpc.quoteConfirmation.feishuStatus.useQuery(undefined, { retry: false });
  const sendFeishu = trpc.quoteConfirmation.sendFeishu.useMutation();

  const answeredCount = useMemo(
    () => Object.values(answers).filter(answer => answer.confirmed || answer.reply.trim()).length,
    [answers],
  );
  const imText = useMemo(() => buildImText(questions, quoteLabel), [questions, quoteLabel]);
  const markdownText = useMemo(() => buildFeishuMarkdown(questions, quoteLabel), [questions, quoteLabel]);

  if (questions.length === 0) return null;

  async function copy(kind: "im" | "markdown" | "single", text: string) {
    setNotice(null);
    setBusy(kind);
    try {
      const ok = await copyText(text);
      setNotice(ok ? { tone: "ok", text: kind === "markdown" ? "飞书 Markdown 已复制" : "确认清单已复制，可直接粘贴给客户" } : { tone: "error", text: "浏览器拒绝了剪贴板访问，请选中文本后手动复制" });
    } finally {
      setBusy("");
    }
  }

  async function download(format: "docx" | "pdf") {
    setNotice(null);
    setBusy(format);
    try {
      if (quoteId != null && quoteId > 0) {
        await downloadFile(quoteId, format);
        setNotice({ tone: "ok", text: `${format === "docx" ? "Word" : "PDF"} 已开始下载` });
      } else if (format === "docx") {
        const blob = draftDocx(questions, quoteLabel);
        const url = URL.createObjectURL(blob);
        const anchor = document.createElement("a");
        anchor.href = url;
        anchor.download = `报价待确认事项-${quoteLabel.title.slice(0, 20) || "草稿"}.docx`;
        document.body.appendChild(anchor);
        anchor.click();
        anchor.remove();
        setTimeout(() => URL.revokeObjectURL(url), 2_000);
        setNotice({ tone: "ok", text: "Word 已开始下载（草稿版，保存报价后可导出完整确认单）" });
      } else {
        // 草稿态 PDF：打开打印视图（浏览器打印为 A4 PDF），零依赖。
        const printWindow = window.open("", "_blank", "width=900,height=700");
        if (!printWindow) {
          setNotice({ tone: "error", text: "浏览器拦截了打印窗口，请允许弹窗后重试；或先保存报价再导出 PDF" });
          return;
        }
        const rows = questions
          .map((question, index) => `<tr><td>${String(index + 1).padStart(2, "0")}</td><td>${question.replace(/</g, "&lt;")}</td><td style="height:2em"></td></tr>`)
          .join("");
        printWindow.document.write(`<!doctype html><html><head><meta charset="utf-8"><title>报价待确认事项</title><style>
          @page { size: A4; margin: 18mm; } body { font-family: "Songti SC","SimSun",serif; color:#18181b; }
          h1 { font-size: 18pt; text-align: center; margin: 0 0 4mm; } .meta { text-align: center; color:#71717a; font-size: 9pt; margin-bottom: 6mm; }
          table { width: 100%; border-collapse: collapse; font-size: 10.5pt; } th, td { border: 1px solid #d4d4d8; padding: 2.5mm 3mm; text-align: left; vertical-align: top; }
          th { background: #f4f4f5; } tr { page-break-inside: avoid; } .note { margin-top: 5mm; font-size: 9pt; color:#52525b; }
        </style></head><body><h1>客户需求与报价确认单</h1><p class="meta">${quoteLabel.title.replace(/</g, "&lt;")} · 客户 ${(quoteLabel.customerName ?? "-").replace(/</g, "&lt;")} · 报价单号 ${quoteLabel.quoteNo || "草稿（未保存）"} · ${quoteLabel.issuedOn}</p>
        <table><thead><tr><th style="width:12mm">编号</th><th>待确认事项</th><th style="width:45mm">客户答复</th></tr></thead><tbody>${rows}</tbody></table>
        <p class="note">请在客户答复栏逐项填写「同意」或「修改：具体意见」，确认后我方按此口径继续报价与交付。</p>
        <script>window.onload = () => window.print()</script></body></html>`);
        printWindow.document.close();
        setNotice({ tone: "ok", text: "已打开打印视图，选择「另存为 PDF」即可（草稿版）" });
      }
    } catch (error) {
      setNotice({ tone: "error", text: (error as Error).message || "导出失败" });
    } finally {
      setBusy("");
    }
  }

  async function pushFeishu() {
    setNotice(null);
    setBusy("feishu");
    try {
      const result = await sendFeishu.mutateAsync({ quoteId: quoteId!, markdown: markdownText });
      setNotice({ tone: "ok", text: result.message });
    } catch (error) {
      setNotice({ tone: "error", text: (error as Error).message || "飞书推送失败" });
    } finally {
      setBusy("");
    }
  }

  function backfill() {
    if (!onBackfillRequirement) return;
    const replies = Object.entries(answers)
      .filter(([, answer]) => answer.reply.trim() || answer.confirmed)
      .map(([index, answer]) => `待确认事项 ${questions[Number(index)] ? "" : ""}${Number(index) + 1}（${shortQuestion(questions[Number(index)])}）：${answer.confirmed && !answer.reply.trim() ? "客户已确认同意" : answer.reply.trim()}`)
      .join("\n");
    const appendix = `【客户确认回填 ${new Date().toLocaleDateString("zh-CN")}】\n${replies || "（尚未填写答复）"}`;
    onBackfillRequirement(appendix);
    setNotice({ tone: "ok", text: "答复已带入需求补充，请在需求框检查后点「重新估算」" });
  }

  const rowAnswer = (index: number): Answer => answers[index] ?? { confirmed: false, reply: "" };
  const patchAnswer = (index: number, changes: Partial<Answer>) => setAnswers(current => ({ ...current, [index]: { ...rowAnswer(index), ...changes } }));

  return (
    <div className="rounded-xl border border-amber-200/70 bg-amber-50/30">
      <div className="flex flex-wrap items-center justify-between gap-2 px-4 py-2.5">
        <button
          type="button"
          onClick={() => setOpen(value => !value)}
          className="flex min-w-0 items-center gap-2 text-left text-xs font-medium text-amber-800 transition-colors hover:text-amber-900"
          aria-expanded={open}
        >
          <ChevronDown className={cn("size-3.5 shrink-0 transition-transform", open && "rotate-180")} aria-hidden />
          <span className="truncate">
            {questions.length} 项待客户确认{answeredCount > 0 ? ` · 已确认 ${answeredCount}` : ""}
          </span>
          <span className="hidden text-[10px] font-normal text-amber-600 sm:inline">复制 / 导出 / 发送，一步给客户</span>
        </button>
        <div className="flex shrink-0 items-center gap-1">
          <Button variant="ghost" size="sm" className="h-7 px-2 text-xs text-amber-800 hover:bg-amber-100/60 hover:text-amber-900" disabled={disabled || busy !== ""} onClick={() => void copy("im", imText)}>
            {busy === "im" ? <Loader2 className="size-3.5 animate-spin" /> : <Copy className="size-3.5" />}复制清单
          </Button>
          <Button variant="ghost" size="sm" className="h-7 px-2 text-xs text-amber-800 hover:bg-amber-100/60 hover:text-amber-900" disabled={disabled || busy !== ""} onClick={() => void download("docx")}>
            {busy === "docx" ? <Loader2 className="size-3.5 animate-spin" /> : <Download className="size-3.5" />}导出
          </Button>
          {quoteId != null && quoteId > 0 ? (
            <Button
              variant="ghost"
              size="sm"
              className="h-7 px-2 text-xs text-amber-800 hover:bg-amber-100/60 hover:text-amber-900"
              disabled={disabled || busy !== "" || !feishu.data?.configured}
              title={feishu.data?.configured ? "推送到飞书群" : "飞书未配置：可先复制清单粘贴到飞书"}
              onClick={() => void pushFeishu()}
            >
              {busy === "feishu" ? <Loader2 className="size-3.5 animate-spin" /> : <Send className="size-3.5" />}发飞书
            </Button>
          ) : (
            <Button variant="ghost" size="sm" className="h-7 px-2 text-xs text-amber-800 hover:bg-amber-100/60 hover:text-amber-900" disabled={disabled || busy !== ""} onClick={() => void copy("markdown", markdownText)}>
              {busy === "markdown" ? <Loader2 className="size-3.5 animate-spin" /> : <FileText className="size-3.5" />}飞书格式
            </Button>
          )}
        </div>
      </div>

      {open && (
        <div className="border-t border-amber-200/70 px-4 py-3">
          <ul className="space-y-2">
            {questions.map((question, index) => {
              const answer = rowAnswer(index);
              return (
                <li key={index} className="flex flex-col gap-1.5 rounded-lg border border-zinc-200/80 bg-white px-3 py-2.5 sm:flex-row sm:items-start">
                  <div className="min-w-0 flex-1">
                    <p className="text-[13px] leading-6 text-zinc-800">{shortQuestion(question)}</p>
                    <div className="mt-1 flex flex-wrap items-center gap-1.5">
                      <button
                        type="button"
                        disabled={disabled}
                        onClick={() => patchAnswer(index, { confirmed: !answer.confirmed })}
                        className={cn(
                          "inline-flex items-center gap-1 rounded-full px-2 py-0.5 text-[11px] font-medium transition-colors",
                          answer.confirmed ? "bg-emerald-50 text-emerald-700 ring-1 ring-emerald-200" : "bg-zinc-50 text-zinc-500 ring-1 ring-zinc-200 hover:bg-zinc-100",
                        )}
                      >
                        <CheckCircle2 className={cn("size-3", answer.confirmed ? "text-emerald-600" : "text-zinc-400")} aria-hidden />
                        {answer.confirmed ? "已确认" : "待确认"}
                      </button>
                      <input
                        aria-label={`第 ${index + 1} 项客户答复`}
                        value={answer.reply}
                        disabled={disabled}
                        maxLength={200}
                        placeholder="客户答复（一句）"
                        onChange={event => patchAnswer(index, { reply: event.target.value })}
                        className="min-w-0 flex-1 rounded-md border border-zinc-200 bg-white px-2 py-1 text-[12px] leading-5 text-zinc-700 outline-none placeholder:text-zinc-400 focus:border-amber-400 focus:ring-2 focus:ring-amber-100 disabled:bg-zinc-50 sm:max-w-[38ch]"
                      />
                    </div>
                  </div>
                  <button
                    type="button"
                    aria-label={`复制第 ${index + 1} 项`}
                    disabled={disabled || busy !== ""}
                    onClick={() => void copy("single", `${index + 1}. ${question}`)}
                    className="shrink-0 self-start rounded-md p-1.5 text-zinc-400 transition-colors hover:bg-zinc-100 hover:text-zinc-700 disabled:opacity-30"
                  >
                    {busy === "single" ? <Loader2 className="size-3.5 animate-spin" /> : <Copy className="size-3.5" />}
                  </button>
                </li>
              );
            })}
          </ul>
          <div className="mt-3 flex flex-wrap items-center justify-between gap-2">
            <p className="text-[11px] leading-4 text-amber-700">
              {quoteId != null && quoteId > 0 && feishu.data && !feishu.data.configured
                ? "飞书未配置：复制清单即可粘贴到飞书；管理员可在系统设置里配置群机器人 webhook。"
                : "客户答复后可一键带回需求，重新估算报价。"}
            </p>
            {onBackfillRequirement && (
              <Button variant="outline" size="sm" className="h-7 rounded-lg border-amber-200 bg-white px-3 text-xs text-amber-800 hover:bg-amber-50" disabled={disabled || busy !== "" || answeredCount === 0} onClick={backfill}>
                {busy === "backfill" ? <Loader2 className="size-3.5 animate-spin" /> : <Check className="size-3.5" />}
                答复带回需求 · 重新估算
              </Button>
            )}
            {quoteId != null && quoteId > 0 && (
              <Button variant="ghost" size="sm" className="h-7 px-2 text-[11px] text-zinc-500 hover:text-zinc-800" onClick={() => navigate(`/quotes/${quoteId}/confirmation`)} disabled={disabled}>
                完整确认单 <span aria-hidden>→</span>
              </Button>
            )}
          </div>
        </div>
      )}

      {notice && (
        <p role="status" className={cn("border-t px-4 py-2 text-[11px] leading-5", notice.tone === "ok" ? "border-emerald-200/60 bg-emerald-50/60 text-emerald-800" : "border-red-200/60 bg-red-50/60 text-red-700")}>
          {notice.text}
        </p>
      )}
    </div>
  );
}

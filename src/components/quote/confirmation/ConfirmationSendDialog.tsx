import { useEffect, useState } from "react";
import { Loader2, MailCheck, Send, ShieldAlert, Wrench } from "lucide-react";
import type { QuoteConfirmationDocument, SendConfirmationResult } from "@contracts/quoteConfirmation";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { useAuth } from "@/hooks/useAuth";
import { trpc } from "@/providers/trpc";

type Props = {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  doc: QuoteConfirmationDocument;
};

const fieldClass =
  "w-full rounded-lg border border-zinc-200 bg-white px-3 py-2 text-[13px] leading-6 text-zinc-800 outline-none transition-colors placeholder:text-zinc-400 focus:border-red-600 focus:ring-2 focus:ring-red-600/10 disabled:bg-zinc-50 disabled:text-zinc-500";

function splitEmails(value: string): string[] {
  return value
    .split(/[,;\s]+/)
    .map(entry => entry.trim())
    .filter(Boolean);
}

export function ConfirmationSendDialog({ open, onOpenChange, doc }: Props) {
  const { isAdmin } = useAuth();
  const utils = trpc.useUtils();
  const draft = trpc.quoteConfirmation.mailDraft.useQuery({ quoteId: doc.quoteId }, { enabled: open, retry: false });
  const status = trpc.quoteConfirmation.mailStatus.useQuery(undefined, { enabled: open, retry: false });
  const send = trpc.quoteConfirmation.send.useMutation();
  const saveSettings = trpc.quoteConfirmation.saveMailSettings.useMutation();
  const testMail = trpc.quoteConfirmation.testMail.useMutation();
  const clearPassword = trpc.quoteConfirmation.clearMailPassword.useMutation();

  const [to, setTo] = useState("");
  const [cc, setCc] = useState("");
  const [subject, setSubject] = useState("");
  const [body, setBody] = useState("");
  const [attachments, setAttachments] = useState<Array<"pdf" | "docx">>(["pdf", "docx"]);
  const [result, setResult] = useState<SendConfirmationResult | null>(null);
  const [error, setError] = useState("");
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [testMessage, setTestMessage] = useState("");
  const [form, setForm] = useState({ host: "", port: "465", secure: true, user: "", from: "", fromName: "", password: "" });

  useEffect(() => {
    if (!open || !draft.data) return;
    const draftValue = draft.data;
    // 延后到微任务：避免 effect 同步 setState 的级联渲染提示（填充语义不变）
    queueMicrotask(() => {
      setTo(draftValue.to);
      setSubject(draftValue.subject);
      setBody(draftValue.body);
      setResult(null);
      setError("");
    });
  }, [open, draft.data]);

  useEffect(() => {
    const smtp = status.data;
    if (!smtp) return;
    queueMicrotask(() => setForm(current => ({
      ...current,
      host: smtp.host,
      port: String(smtp.port),
      secure: smtp.secure,
      user: smtp.user,
      from: smtp.from,
      fromName: smtp.fromName,
    })));
  }, [status.data]);

  const configured = Boolean(status.data?.configured);
  const pending = send.isPending;

  const submit = async () => {
    setError("");
    setResult(null);
    try {
      const payload = {
        quoteId: doc.quoteId,
        to: splitEmails(to),
        cc: splitEmails(cc),
        subject: subject.trim(),
        body: body.trim(),
        attachments: attachments.length ? attachments : (["pdf"] as Array<"pdf" | "docx">),
      };
      const output = await send.mutateAsync(payload);
      setResult(output);
      utils.quoteConfirmation.sends.invalidate({ quoteId: doc.quoteId });
    } catch (cause) {
      setError((cause as Error).message || "发送失败");
    }
  };

  const saveSmtp = async () => {
    setTestMessage("");
    try {
      await saveSettings.mutateAsync({
        host: form.host.trim(),
        port: Number.parseInt(form.port, 10) || 465,
        secure: form.secure,
        requireTls: true,
        user: form.user.trim(),
        from: form.from.trim(),
        fromName: form.fromName.trim(),
        ...(form.password ? { password: form.password } : {}),
      });
      setForm(current => ({ ...current, password: "" }));
      await status.refetch();
      setTestMessage("配置已保存");
    } catch (cause) {
      setTestMessage((cause as Error).message || "保存失败");
    }
  };

  const runTest = async () => {
    setTestMessage("正在测试连接…");
    try {
      const output = await testMail.mutateAsync();
      setTestMessage(`${output.ok ? "✓ " : "✗ "}${output.message}${output.detail ? `（${output.detail}）` : ""}`);
    } catch (cause) {
      setTestMessage((cause as Error).message || "测试失败");
    }
  };

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-h-[90vh] w-[calc(100vw-1.5rem)] max-w-2xl overflow-y-auto sm:w-full">
        <DialogHeader>
          <DialogTitle className="flex items-center gap-2 text-[17px]">
            <Send className="h-4 w-4 text-red-700" />
            发送客户确认单
          </DialogTitle>
          <DialogDescription className="text-[12px] leading-5">
            以当前报价 v{doc.summary.revisionNo} 生成附件并直接发送给客户；发送记录会写入报价追溯。
          </DialogDescription>
        </DialogHeader>

        {status.data && !configured && (
          <div className="rounded-xl border border-amber-200 bg-amber-50 px-3 py-2.5 text-[12px] leading-5 text-amber-900">
            <p className="flex items-center gap-1.5 font-medium">
              <ShieldAlert className="h-3.5 w-3.5" />
              邮件服务尚未配置，暂不能直接发送
            </p>
            <p className="mt-1">
              可先使用「复制文本」或「下载 Word / PDF」后手动发送给客户。
              {isAdmin ? "管理员可在下方填写 SMTP 配置并测试连接。" : "如需启用直发，请联系管理员配置 SMTP_HOST / SMTP_FROM（或设置页保存）。"}
            </p>
            {isAdmin && (
              <p className="mt-1 text-amber-800">缺少：{status.data.missing.join("、") || "SMTP_HOST、SMTP_FROM"}</p>
            )}
          </div>
        )}

        {isAdmin && (
          <div className="rounded-xl border border-zinc-200 bg-zinc-50/60 px-3 py-2">
            <button
              type="button"
              className="flex w-full items-center justify-between text-[12px] font-medium text-zinc-700"
              onClick={() => setSettingsOpen(value => !value)}
            >
              <span className="flex items-center gap-1.5">
                <Wrench className="h-3.5 w-3.5" />
                SMTP 配置（管理员）
              </span>
              <span className="text-zinc-400">{settingsOpen ? "收起" : "展开"}</span>
            </button>
            {settingsOpen && (
              <div className="mt-2.5 space-y-2">
                <div className="grid gap-2 sm:grid-cols-[1fr_100px]">
                  <Input placeholder="SMTP_HOST（如 smtp.exmail.qq.com）" value={form.host} onChange={event => setForm({ ...form, host: event.target.value })} />
                  <Input placeholder="端口" value={form.port} onChange={event => setForm({ ...form, port: event.target.value })} />
                </div>
                <div className="grid gap-2 sm:grid-cols-2">
                  <Input placeholder="SMTP_USER" value={form.user} onChange={event => setForm({ ...form, user: event.target.value })} />
                  <Input
                    placeholder="SMTP_PASS（留空表示不修改）"
                    type="password"
                    autoComplete="new-password"
                    value={form.password}
                    onChange={event => setForm({ ...form, password: event.target.value })}
                  />
                </div>
                <div className="grid gap-2 sm:grid-cols-2">
                  <Input placeholder="发件地址 SMTP_FROM" value={form.from} onChange={event => setForm({ ...form, from: event.target.value })} />
                  <Input placeholder="发件人显示名" value={form.fromName} onChange={event => setForm({ ...form, fromName: event.target.value })} />
                </div>
                <label className="flex items-center gap-2 text-[12px] text-zinc-600">
                  <input type="checkbox" checked={form.secure} onChange={event => setForm({ ...form, secure: event.target.checked })} />
                  使用 SSL/TLS 直连（465 端口通常勾选；587 端口请取消勾选并使用 STARTTLS）
                </label>
                <div className="flex flex-wrap gap-2 pt-1">
                  <Button type="button" size="sm" variant="outline" disabled={saveSettings.isPending} onClick={saveSmtp}>
                    保存配置
                  </Button>
                  <Button type="button" size="sm" variant="outline" disabled={testMail.isPending} onClick={runTest}>
                    {testMail.isPending ? <Loader2 className="animate-spin" /> : null}
                    测试连接
                  </Button>
                  {status.data?.passwordSaved && (
                    <Button
                      type="button"
                      size="sm"
                      variant="ghost"
                      className="text-zinc-500"
                      disabled={clearPassword.isPending}
                      onClick={async () => {
                        await clearPassword.mutateAsync();
                        await status.refetch();
                        setTestMessage("已清除保存的密码");
                      }}
                    >
                      清除密码
                    </Button>
                  )}
                  {status.data && (
                    <span className="self-center text-[11px] text-zinc-500">
                      当前来源：{status.data.source === "env" ? "环境变量" : status.data.source === "settings" ? "设置页" : "未配置"}
                    </span>
                  )}
                </div>
                {testMessage && <p className="text-[11px] leading-5 text-zinc-600">{testMessage}</p>}
              </div>
            )}
          </div>
        )}

        <div className="space-y-2.5">
          <label className="block space-y-1">
            <span className="text-[11px] font-medium tracking-[0.08em] text-zinc-500">收件人（多个用逗号分隔，最多 5 个）</span>
            <Input placeholder="customer@example.com" value={to} onChange={event => setTo(event.target.value)} />
          </label>
          <label className="block space-y-1">
            <span className="text-[11px] font-medium tracking-[0.08em] text-zinc-500">抄送（可选）</span>
            <Input placeholder="cc@example.com" value={cc} onChange={event => setCc(event.target.value)} />
          </label>
          <label className="block space-y-1">
            <span className="text-[11px] font-medium tracking-[0.08em] text-zinc-500">主题</span>
            <Input value={subject} maxLength={200} onChange={event => setSubject(event.target.value)} />
          </label>
          <label className="block space-y-1">
            <span className="text-[11px] font-medium tracking-[0.08em] text-zinc-500">正文（可编辑）</span>
            <Textarea value={body} rows={10} maxLength={8000} className={fieldClass} onChange={event => setBody(event.target.value)} />
          </label>
          <div className="flex flex-wrap items-center gap-3">
            <span className="text-[11px] font-medium tracking-[0.08em] text-zinc-500">附件</span>
            {(["pdf", "docx"] as const).map(kind => (
              <label key={kind} className="flex items-center gap-1.5 text-[12px] text-zinc-700">
                <input
                  type="checkbox"
                  checked={attachments.includes(kind)}
                  onChange={event =>
                    setAttachments(current => (event.target.checked ? [...current, kind] : current.filter(entry => entry !== kind)))
                  }
                />
                {kind === "pdf" ? "PDF 确认单" : "Word 确认单"}
              </label>
            ))}
          </div>
        </div>

        {error && <p className="rounded-lg border border-red-200 bg-red-50 px-3 py-2 text-[12px] leading-5 text-red-800">{error}</p>}
        {result && (
          <p className="flex items-start gap-1.5 rounded-lg border border-emerald-200 bg-emerald-50 px-3 py-2 text-[12px] leading-5 text-emerald-800">
            <MailCheck className="mt-0.5 h-3.5 w-3.5 shrink-0" />
            {result.message}（附件：{result.attachments.join(" / ")}，用时 {Math.round(result.durationMs / 1000)} 秒）
          </p>
        )}

        <DialogFooter className="flex-col gap-2 sm:flex-row">
          <Button variant="outline" className="w-full sm:w-auto" onClick={() => onOpenChange(false)}>
            关闭
          </Button>
          <Button
            className="w-full sm:w-auto"
            disabled={!configured || pending || !subject.trim() || !body.trim() || splitEmails(to).length === 0}
            onClick={submit}
          >
            {pending ? <Loader2 className="animate-spin" /> : <Send />}
            {pending ? "正在发送" : "发送给客户"}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

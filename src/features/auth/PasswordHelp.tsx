import { useRef, useState } from "react";
import { Copy, KeyRound } from "lucide-react";
import { RedeemCode } from "./RecoveryCode";

export function PasswordHelp({ initialName, onBack }: {
  initialName: string;
  onBack: (name: string, changed?: boolean) => void;
}) {
  const [name, setName] = useState(initialName);
  const [self, setSelf] = useState(false);
  const [pending, setPending] = useState(false);
  const [copy, setCopy] = useState<"idle" | "done" | "manual">("idle");
  const copyRevision = useRef(0);
  const clean = name.trim();
  const valid = !!clean && clean.length <= 50 && !/[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/u.test(clean);
  const request = valid ? "你好，我忘记了知行汇本地登录密码，工作台用户名为「" + clean +
    "」。请核实我的身份后协助重置，通过私密渠道单独交付临时密码。谢谢！" : "";
  return <section aria-labelledby="recovery-title" className="space-y-4 text-sm text-zinc-700">
    <h2 id="recovery-title" className="flex items-center gap-2 text-lg font-semibold text-zinc-900">
      <KeyRound className="size-5 text-red-600" />找回密码
    </h2>
    {!self && <button type="button" className="w-full rounded-lg border border-red-200 p-3 text-red-700 hover:bg-red-50"
      onClick={() => { copyRevision.current++; setCopy("idle"); setSelf(true); }}>使用已保存的恢复码</button>}
    {!self && <p>没有恢复码时，请把申请私发给工作台管理员。管理员核实身份后会单独提供临时密码。</p>}
    <label className="block text-xs font-medium">工作台用户名
      <input autoComplete="username" autoFocus maxLength={50} placeholder={self ? "输入工作台用户名" : "输入用户名以生成申请说明"}
        className="mt-2 w-full rounded-lg border border-zinc-300 px-3 py-2 text-sm focus:ring-2 focus:ring-red-100"
        disabled={pending} value={name} onChange={e => { copyRevision.current++; setName(e.target.value); setCopy("idle"); }} />
    </label>
    {clean && !valid && <p role="alert">请检查用户名，不能包含控制字符、换行或超过 50 个字符。</p>}
    {self ? <RedeemCode username={valid ? clean : ""} onDone={() => onBack(clean, true)}
      pending={pending} setPending={setPending} onCancel={() => setSelf(false)} /> : <>
    {request && <p className="select-all whitespace-pre-wrap break-all rounded-lg bg-zinc-50 p-3 text-xs leading-5">{request}</p>}
    <button type="button" disabled={!request} className="flex w-full items-center justify-center gap-2 rounded-lg bg-[#ed1c24] px-3 py-2 font-medium text-white hover:bg-red-700 disabled:opacity-50"
      onClick={async () => {
        const revision = ++copyRevision.current;
        setCopy("idle");
        try {
          await navigator.clipboard.writeText(request);
          if (copyRevision.current === revision) setCopy("done");
        } catch {
          if (copyRevision.current === revision) setCopy("manual");
        }
      }}><Copy className="size-4" />复制申请说明</button>
    <p role="status" className="text-xs text-zinc-600">{copy === "done" ? "已复制，请私发给管理员。系统不会自动发送。" :
      copy === "manual" ? "复制失败，请手动选中上面的说明并私发给管理员。" : "申请说明仅在此设备生成。请勿发送原密码或验证码。"}</p>
    <p className="text-xs leading-5">拿到临时密码后，用它登录并在「原密码」处再次输入，然后设置新密码。管理员账号请联系系统运维核实处理。</p>
    </>}
    <p className="text-xs">仅使用 GitHub 登录时，请前往
      <a className="ml-1 font-medium text-red-700 underline" href="https://github.com/password_reset" target="_blank" rel="noopener noreferrer">GitHub 找回密码</a>。
    </p>
    <button type="button" disabled={pending} onClick={() => onBack(valid ? clean : "")} className="w-full rounded-lg border border-zinc-200 py-2 hover:bg-zinc-50">返回登录</button>
  </section>;
}

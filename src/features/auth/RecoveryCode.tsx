import { useState, type FormEvent } from "react";
import { PASSWORD_HINT, passwordProblem } from "@contracts/passwordPolicy";
import { trpc, trpcClient } from "@/providers/trpc";

const field = "mt-1 block w-full rounded-lg border border-zinc-300 px-3 py-2 text-sm";
const primary = "rounded-lg bg-red-600 px-3 py-2 text-sm font-medium text-white hover:bg-red-700 disabled:opacity-50";

export function RecoveryCodeSettings() {
  const [password, setPassword] = useState("");
  const [shown, setShown] = useState<string | null>(null);
  const [message, setMessage] = useState("");
  const [busy, setBusy] = useState(false);
  const status = trpc.auth.recoveryStatus.useQuery(undefined, { retry: false, staleTime: 0 });
  async function update(action: "issue" | "revoke") {
    if (!password || busy) return;
    setBusy(true);
    setMessage("");
    try {
      // Invoke directly. Never put plaintext codes or passwords in a mutation cache.
      const result = await trpcClient.auth.manageRecovery.mutate({ action, password });
      setShown(result.code);
      if (!result.code) setMessage("恢复码已撤销。");
    } catch {
      setMessage("操作未确认，请检查当前密码与账号状态。如未收到新码，请重新生成。");
    } finally {
      setPassword("");
      await status.refetch();
      setBusy(false);
    }
  }
  return <section className="min-w-0 space-y-3 rounded-xl border border-zinc-200 bg-white p-5 text-sm md:col-span-2">
    <h2 className="font-semibold">一次性恢复码</h2>
    {shown ? <>
      <p>仅展示这一次，请立即保存到个人密码管理器。请勿发送给他人。</p>
      <code className="block select-all break-all rounded-lg bg-zinc-100 p-3">{shown}</code>
      <button type="button" className={primary} onClick={() => setShown(null)}>我已保存，隐藏恢复码</button>
    </> : status.isError ? <button type="button" onClick={() => void status.refetch()}>读取失败，重试</button>
      : status.isPending ? <p>正在读取状态…</p> : !status.data.available ? <p>暂未开通，忘记密码时请联系管理员。</p> : <>
        <p>{status.data.active ? "已生成。换发后旧码立即失效。" : "尚未生成。"}忘记密码时可凭此码重设一次。改密、停用或角色变动后需重新生成。</p>
        <label className="block max-w-md">输入当前密码确认身份
          <input type="password" autoComplete="current-password" value={password} className={field}
            disabled={busy} onChange={e => setPassword(e.target.value)} />
        </label>
        <div className="flex flex-wrap gap-3">
          <button type="button" className={primary} disabled={!password || busy} onClick={() => void update("issue")}>
            {status.data.active ? "换发恢复码" : "生成恢复码"}</button>
          {status.data.active && <button type="button" className="text-red-700" disabled={!password || busy}
            onClick={() => void update("revoke")}>撤销恢复码</button>}
        </div>
      </>}
    {message && <p role="status">{message}</p>}
  </section>;
}

export function RedeemCode({ username, onDone, onCancel, pending, setPending }: {
  pending: boolean; setPending: (value: boolean) => void;
  username: string; onDone: () => void; onCancel: () => void;
}) {
  const [code, setCode] = useState("");
  const [password, setPassword] = useState("");
  const [again, setAgain] = useState("");
  const [error, setError] = useState("");
  async function submit(event: FormEvent) {
    event.preventDefault();
    if (pending) return;
    const problem = passwordProblem(password) || (password !== again && "两次新密码输入不一致");
    if (problem) return setError(problem);
    setPending(true);
    setError("");
    try {
      await trpcClient.auth.recoverPassword.mutate({ username, code: code.trim(), newPassword: password });
      onDone();
    } catch (err) {
      const reason = (err as { data?: { code?: string } }).data?.code;
      setError(reason === "TOO_MANY_REQUESTS" ? "尝试过于频繁，请五分钟后再试。" :
        reason === "BAD_REQUEST" ? "请核对用户名、恢复码，使用与原密码不同的新密码。" :
          "重置结果未确认，请尝试用新密码登录，或联系管理员。");
      setPending(false);
    }
  }
  return <form onSubmit={submit}><fieldset disabled={pending} className="min-w-0 space-y-3">
    <label className="block">一次性恢复码<input className={field} type="password" autoComplete="off" maxLength={128}
      required value={code} onChange={e => setCode(e.target.value)} /></label>
    <label className="block">新密码<input className={field} type="password" autoComplete="new-password"
      required value={password} onChange={e => setPassword(e.target.value)} /></label>
    <label className="block">确认新密码<input className={field} type="password" autoComplete="new-password"
      required value={again} onChange={e => setAgain(e.target.value)} /></label>
    <p className="text-xs text-zinc-600">{PASSWORD_HINT} 重置后旧登录和个人令牌失效。</p>
    {error && <p role="alert" className="text-red-700">{error}</p>}
    <button type="submit" className={primary} disabled={!username || pending}>重置并返回登录</button>
    <button type="button" className="ml-3 text-sm underline" disabled={pending} onClick={onCancel}>改用管理员协助</button>
  </fieldset></form>;
}

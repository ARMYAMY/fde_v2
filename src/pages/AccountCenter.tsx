import { useRef, useState, type FormEvent } from 'react';
import { LockKeyhole } from 'lucide-react';
import { Dialog, DialogContent, DialogTitle, DialogDescription } from '@/components/ui/dialog';
import { Navigate, useNavigate } from 'react-router';
import { useQueryClient } from '@tanstack/react-query';
import { Card, CardContent } from '@/components/ui/card';
import { Input } from '@/components/ui/input';
import { Button } from '@/components/ui/button';
import { useAuth, clearSession } from '@/hooks/useAuth';
import { trpc } from '@/providers/trpc';
import { PASSWORD_HINT, passwordProblem } from '@contracts/passwordPolicy';

const fields = [
  { name: 'current', label: '当前密码', autoComplete: 'current-password' },
  { name: 'next', label: '新密码', autoComplete: 'new-password' },
  { name: 'confirm', label: '确认新密码', autoComplete: 'new-password' },
] as const;
type Field = typeof fields[number]['name'];

export default function AccountCenter() {
  const { user, logout } = useAuth();
  const navigate = useNavigate();
  const cache = useQueryClient();
  const form = useRef<HTMLFormElement>(null);
  const [values, setValues] = useState({ current: '', next: '', confirm: '' });
  const [error, setError] = useState<{ field?: Field; message: string } | null>(null);
  function report(message: string, field?: Field) {
    setError({ field, message });
    if (field) {
      const input = form.current?.elements.namedItem(field);
      if (input instanceof HTMLInputElement) input.focus();
    }
  }
  const change = trpc.auth.changePassword.useMutation({
    onSuccess: () => {
      clearSession();
      cache.clear();
      navigate('/login', { replace: true, state: { passwordChanged: true } });
    },
    onError: e => {
      if (e.message === '原密码错误') report('当前密码不正确', 'current');
      else if (e.message === '新密码不能与原密码相同') report(e.message, 'next');
      else report(e.message);
    },
  });
  if (!user) return <Navigate to="/login" replace />;

  function submit(event: FormEvent) {
    event.preventDefault();
    if (change.isPending) return;
    const problem = passwordProblem(values.next);
    if (problem) return report(problem, 'next');
    if (values.current === values.next) return report('新密码不能与当前密码相同', 'next');
    if (values.next !== values.confirm) return report('两次输入的新密码不一致', 'confirm');
    setError(null);
    change.mutate({ oldPassword: values.current, newPassword: values.next });
  }

  const requiredChange = !!user.passwordChangeOnly;
  const submitLabel = requiredChange ? '保存并重新登录' : '保存新密码';
  const passwordForm = (
    <form ref={form} onSubmit={submit} className="space-y-4">
      {fields.map(({ name, label, autoComplete }) => {
        const invalid = error?.field === name;
        return <div key={name} className={requiredChange ? "grid gap-1.5" : "grid gap-1.5 sm:grid-cols-[6rem_minmax(0,30rem)] sm:gap-4"}>
          <label htmlFor={'account-' + name} className={requiredChange ? "text-sm font-medium" : "text-sm font-medium sm:pt-2"}>{label}</label>
          <div className="space-y-1.5">
            <Input id={'account-' + name} name={name} type="password" required autoComplete={autoComplete}
              placeholder={requiredChange && name === 'current' ? '输入刚才登录时使用的密码' : undefined}
              readOnly={change.isPending} value={values[name]} aria-invalid={invalid}
              aria-describedby={[name === 'next' && 'password-hint', invalid && 'password-error'].filter(Boolean).join(' ') || undefined}
              onChange={e => { setValues({ ...values, [name]: e.target.value }); setError(null); }} />
            {name === 'next' && <p id="password-hint" className="text-xs text-slate-500">{PASSWORD_HINT}</p>}
            {invalid && <p id="password-error" role="alert" className="text-sm text-red-700">{error.message}</p>}
          </div>
        </div>;
      })}
      {!error?.field && error && <p role="alert" className="text-sm text-red-700">{error.message}</p>}
      {!requiredChange && <p className="text-xs text-slate-500 sm:pl-28">保存后，请用新密码重新登录。</p>}
      <div className={requiredChange ? 'flex items-center justify-between pt-2' : undefined}>
        {requiredChange && <Button type="button" variant="ghost" disabled={change.isPending} onClick={logout}>退出登录</Button>}
        <Button type="submit" disabled={change.isPending}>{change.isPending ? '正在保存…' : submitLabel}</Button>
      </div>
    </form>
  );

  if (requiredChange) {
    return <main className="min-h-screen bg-[#f5f6fa] px-10 py-7">
      <div className="flex items-center gap-3 text-xl font-semibold text-slate-800">
        <img src="/logo.png" alt="" className="h-8 w-auto" />AI FDE 工作台
      </div>
      <Dialog open>
        <DialogContent showCloseButton={false} overlayClassName="bg-slate-400/10"
          className="max-h-[calc(100dvh-3rem)] overflow-y-auto rounded-xl border-slate-200 p-8 sm:max-w-[460px]"
          onEscapeKeyDown={event => event.preventDefault()} onInteractOutside={event => event.preventDefault()}>
          <header className="space-y-2 pb-2 text-center">
            <LockKeyhole aria-hidden="true" className="mx-auto mb-3 h-8 w-8 text-primary" />
            <DialogTitle className="text-2xl text-slate-900">请先设置个人密码</DialogTitle>
            <DialogDescription>首次登录或密码被重置后，需要先修改密码。</DialogDescription>
          </header>
          {passwordForm}
        </DialogContent>
      </Dialog>
    </main>;
  }

  return <div className="mx-auto max-w-4xl space-y-5">
    <h1 className="text-2xl font-bold text-[#1a2332]">个人中心</h1>
    <Card><CardContent className="space-y-4">
      <h2 className="font-semibold">账号信息</h2>
      <dl className="grid gap-4 text-sm sm:grid-cols-2">
        <div><dt className="text-slate-500">姓名</dt><dd className="mt-1 break-words font-medium">{user.displayName || user.username}</dd></div>
        <div><dt className="text-slate-500">账号角色</dt><dd className="mt-1 font-medium">{user.role === 'admin' ? '管理员' : '成员'}</dd></div>
      </dl>
    </CardContent></Card>
    <Card><CardContent className="space-y-5">
      <h2 className="font-semibold">修改密码</h2>
      {passwordForm}
    </CardContent></Card>
  </div>;
}

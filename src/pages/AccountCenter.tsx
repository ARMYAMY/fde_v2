import { useState, type FormEvent } from 'react';
import { Link, Navigate, useNavigate } from 'react-router';
import { useQueryClient } from '@tanstack/react-query';
import { useAuth, clearSession } from '@/hooks/useAuth';
import { trpc } from '@/providers/trpc';
import { PASSWORD_HINT, passwordProblem } from '@contracts/passwordPolicy';

import { Eye, EyeOff } from 'lucide-react';
import { ProfileAvatar } from '@/features/auth/ProfileAvatar';
import { RecoveryCodeSettings } from '@/features/auth/RecoveryCode';

export default function AccountCenter() {
  const { user, logout } = useAuth();
  if (!user) return <Navigate to="/login" replace />;
  return <main className="mx-auto max-w-4xl space-y-5 p-4 sm:p-8">
    <div className="flex items-center justify-between text-sm">
      {user.passwordChangeOnly ? <span>知行汇</span> : <Link to="/dashboard">返回工作台</Link>}
      <button type="button" onClick={logout}>退出登录</button>
    </div>
    <h1 className="text-xl font-semibold">个人中心</h1>
    <PersonalSettings key={user.id} />
  </main>;
}

export function PersonalSettings() {
  const { user } = useAuth();
  const [visible, setVisible] = useState<Record<string, boolean>>({});
  const route = trpc.auth.passwordRoute.useQuery(undefined, { enabled: !!user && !user.passwordChangeOnly, retry: false });
  const navigate = useNavigate();
  const cache = useQueryClient();
  const [original, setOriginal] = useState('');
  const [password, setPassword] = useState('');
  const [confirmation, setConfirmation] = useState('');
  const [message, setMessage] = useState('');
  const change = trpc.auth.changePassword.useMutation({
    onSuccess: () => {
      clearSession();
      cache.clear();
      navigate('/login', { replace: true, state: { passwordChanged: true } });
    },
    onError: error => setMessage(error.message),
  });
  if (!user) return <Navigate to="/login" replace />;
  function submit(event: FormEvent) {
    event.preventDefault();
    if (change.isPending) return;
    const problem = passwordProblem(password)
      || (password === original && '新密码不能与原密码相同')
      || (password !== confirmation && '两次输入的新密码不一致');
    setMessage(problem || '');
    if (!problem) change.mutate({ oldPassword: original, newPassword: password });
  }
  const name = user.displayName || user.username;
  const local = user.passwordChangeOnly || route.data === 'local';
  return <div className={user.passwordChangeOnly ? 'mx-auto max-w-lg' : 'grid min-w-0 gap-4 md:grid-cols-[minmax(0,2fr)_minmax(0,3fr)]'}>
    {!user.passwordChangeOnly && <section className="min-w-0 space-y-4 rounded-xl border border-zinc-200 bg-white p-5">
      <h2 className="font-semibold">个人资料</h2>
      <ProfileAvatar key={user.id} name={name} id={user.id} />
      <div className="break-all text-center text-sm"><p className="font-medium">{name}</p>
        <p className="mt-1 text-zinc-500">{user.username} · {user.role === 'admin' ? '管理员' : user.role === 'maintainer' ? '维护者' : '普通成员'}</p></div>
    </section>}
    <section className="min-w-0 space-y-4 rounded-xl border border-zinc-200 bg-white p-5">
      <h2 className="font-semibold">修改密码</h2>
      {!local && (route.isError ? <button type="button" onClick={() => void route.refetch()}>登录方式读取失败，点击重试</button>
        : route.isPending ? <p role="status">正在核对登录方式…</p>
        : route.data === 'github' ? <a className="text-sm text-red-700 underline" href="https://github.com/password_reset" target="_blank" rel="noopener noreferrer">前往 GitHub 管理登录密码</a>
        : <p className="text-sm">请联系管理员核实登录方式。</p>)}
      {user.passwordChangeOnly && <p role="status" className="rounded bg-amber-50 p-3 text-sm">当前使用的是初始或临时密码。请先设置自己的密码，再进入工作台。</p>}
      {local && <form className="space-y-4" onSubmit={submit}>
        {([
          ['原密码', original, setOriginal, 'current-password'],
          ['新密码', password, setPassword, 'new-password'],
          ['确认新密码', confirmation, setConfirmation, 'new-password'],
        ] as const).map(([label, value, setValue, autoComplete]) =>
          <div key={label} className="text-sm">
            <label htmlFor={label}>{label}</label>
            <div className="relative mt-1">
              <input id={label} type={visible[label] ? 'text' : 'password'} required autoComplete={autoComplete}
                value={value} onChange={event => { setMessage(''); setValue(event.target.value); }}
                className="block w-full rounded-lg border px-3 py-2 pr-11 focus:ring-2 focus:ring-red-100" />
              <button type="button" aria-label={(visible[label] ? '隐藏' : '显示') + label}
                className="absolute inset-y-0 right-0 px-3 text-zinc-500" onClick={() => setVisible(v => ({ ...v, [label]: !v[label] }))}>
                {visible[label] ? <EyeOff className="size-4" /> : <Eye className="size-4" />}
              </button>
            </div>
          </div>)}
        <p className="text-xs text-zinc-600">{PASSWORD_HINT} 修改后请在所有设备上重新登录。</p>
        {message && <p role="alert" className="text-sm text-red-700">{message}</p>}
        <button disabled={change.isPending} className="rounded-lg bg-[#ed1c24] hover:bg-red-700 px-4 py-2 text-sm text-white disabled:opacity-50">
          {change.isPending ? '正在保存…' : '保存新密码'}
        </button>
      </form>}
    </section>
    {!user.passwordChangeOnly && local && <RecoveryCodeSettings key={user.id} />}
  </div>;
}

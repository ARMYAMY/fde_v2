import { useState, type FormEvent } from 'react';
import { Link, Navigate, useNavigate } from 'react-router';
import { useQueryClient } from '@tanstack/react-query';
import { useAuth, clearSession } from '@/hooks/useAuth';
import { trpc } from '@/providers/trpc';
import { PASSWORD_HINT, passwordProblem } from '@contracts/passwordPolicy';

export default function AccountCenter() {
  const { user, logout } = useAuth();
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
    const problem = passwordProblem(password)
      || (password === original && '新密码不能与原密码相同')
      || (password !== confirmation && '两次输入的新密码不一致');
    setMessage(problem || '');
    if (!problem) change.mutate({ oldPassword: original, newPassword: password });
  }
  return <main className="mx-auto max-w-lg p-6">
    <div className="mb-5 flex items-center justify-between">
      {user.passwordChangeOnly ? <span>FDE 工作台</span> : <Link to="/customers">返回工作台</Link>}
      <button type="button" onClick={logout}>退出登录</button>
    </div>
    <section className="space-y-4 rounded-xl border bg-white p-6">
      <h1 className="text-xl font-semibold">个人中心</h1>
      <p>{user.displayName || user.username} · {user.role === 'admin' ? '管理员' : '成员'}</p>
      <h2 className="font-semibold">修改密码</h2>
      {user.passwordChangeOnly && <p role="status" className="rounded bg-amber-50 p-3 text-sm">当前使用的是初始或临时密码。请先设置自己的密码，再进入工作台。</p>}
      <form className="space-y-4" onSubmit={submit}>
        {([
          ['原密码', original, setOriginal, 'current-password'],
          ['新密码', password, setPassword, 'new-password'],
          ['确认新密码', confirmation, setConfirmation, 'new-password'],
        ] as const).map(([label, value, setValue, autoComplete]) =>
          <label key={label} className="block text-sm">{label}
            <input type="password" required autoComplete={autoComplete} value={value}
              onChange={event => setValue(event.target.value)} className="mt-1 block w-full rounded border px-3 py-2" />
          </label>)}
        <p className="text-xs text-slate-600">{PASSWORD_HINT} 修改后请在所有设备上重新登录。</p>
        {message && <p role="alert" className="text-sm text-red-700">{message}</p>}
        <button disabled={change.isPending} className="rounded bg-slate-900 px-4 py-2 text-sm text-white disabled:opacity-50">
          {change.isPending ? '正在保存…' : '保存新密码'}
        </button>
      </form>
    </section>
  </main>;
}

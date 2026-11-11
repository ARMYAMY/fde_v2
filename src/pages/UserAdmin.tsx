import { PASSWORD_HINT, passwordProblem } from '@contracts/passwordPolicy';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Dialog, DialogContent, DialogTitle, DialogDescription } from '@/components/ui/dialog';
import { useRef, useState, type FormEvent } from 'react';
import { ShieldCheck, Check, X, Users, KeyRound, Ban, RotateCcw, Loader2 } from 'lucide-react';
import { trpc } from '@/providers/trpc';
import { useAuth } from '@/hooks/useAuth';
import { Card, CardContent } from '@/components/ui/card';

interface UserRow {
  id: number;
  username: string;
  displayName: string | null;
  role?: string;
  status?: string;
  createdAt: Date | string;
}

export default function UserAdmin() {
  const { user: me } = useAuth();
  const utils = trpc.useUtils();
  const [tab, setTab] = useState<'pending' | 'all'>('pending');
  const [resetTarget, setResetTarget] = useState<UserRow | null>(null);
  const [message, setMessage] = useState('');

  const pendingQuery = trpc.userAdmin.pendingList.useQuery(undefined, { retry: false });
  const allQuery = trpc.userAdmin.list.useQuery(undefined, { retry: false });

  const invalidate = () => {
    utils.userAdmin.pendingList.invalidate();
    utils.userAdmin.pendingCount.invalidate();
    utils.userAdmin.list.invalidate();
  };

  const onError = (msg: string) => setMessage(msg);
  const ok = (msg: string) => { setMessage(msg); setTimeout(() => setMessage(''), 3000); };

  const approveMut = trpc.userAdmin.approve.useMutation({
    onSuccess: () => { invalidate(); ok('已批准'); },
    onError: (e) => onError(e.message),
  });
  const rejectMut = trpc.userAdmin.reject.useMutation({
    onSuccess: () => { invalidate(); ok('已拒绝'); },
    onError: (e) => onError(e.message),
  });
  const disableMut = trpc.userAdmin.disable.useMutation({
    onSuccess: () => { invalidate(); ok('已禁用，该用户已强制下线'); },
    onError: (e) => onError(e.message),
  });
  const enableMut = trpc.userAdmin.enable.useMutation({
    onSuccess: () => { invalidate(); ok('已启用'); },
    onError: (e) => onError(e.message),
  });
  const setRoleMut = trpc.userAdmin.setRole.useMutation({
    onSuccess: () => { invalidate(); ok('角色已更新'); },
    onError: (e) => onError(e.message),
  });
  const pending = (pendingQuery.data || []) as UserRow[];
  const all = (allQuery.data || []) as UserRow[];
  const busy = approveMut.isPending || rejectMut.isPending || disableMut.isPending ||
    enableMut.isPending || setRoleMut.isPending;

  const statusBadge = (status?: string) => {
    const map: Record<string, { text: string; cls: string }> = {
      approved: { text: '正常', cls: 'bg-green-50 text-green-600' },
      pending: { text: '待审批', cls: 'bg-orange-50 text-orange-600' },
      rejected: { text: '注册已拒绝', cls: 'bg-red-50 text-red-500' },
      disabled: { text: '已禁用', cls: 'bg-gray-100 text-gray-600' },
    };
    const s = map[status || ''] || { text: status || '-', cls: 'bg-gray-100 text-gray-500' };
    return <span className={`px-2 py-0.5 rounded-full text-xs ${s.cls}`}>{s.text}</span>;
  };

  return (
    <div className="space-y-5 max-w-4xl mx-auto">
      <div>
        <h1 className="text-2xl font-bold text-[#1a2332] flex items-center gap-2">
          <ShieldCheck className="w-6 h-6 text-[#3b82f6]" />
          用户管理
        </h1>
        <p className="text-sm text-[#6b7280] mt-1">审批新注册账号、管理成员权限与状态</p>
      </div>

      {message && (
        <div className="p-3 bg-blue-50 border border-blue-200 rounded-lg text-sm text-blue-700">
          {message}
        </div>
      )}

      {/* Tabs */}
      <div className="flex rounded-lg bg-[#f5f5f0] p-1 w-fit">
        <button
          onClick={() => setTab('pending')}
          className={`px-4 py-2 text-sm font-medium rounded-md transition-colors flex items-center gap-2 ${
            tab === 'pending' ? 'bg-white text-[#1a2332] shadow-sm' : 'text-[#6b7280]'
          }`}
        >
          待审批
          {pending.length > 0 && (
            <span className="min-w-[18px] h-[18px] px-1 rounded-full bg-red-500 text-white text-[10px] flex items-center justify-center">
              {pending.length}
            </span>
          )}
        </button>
        <button
          onClick={() => setTab('all')}
          className={`px-4 py-2 text-sm font-medium rounded-md transition-colors ${
            tab === 'all' ? 'bg-white text-[#1a2332] shadow-sm' : 'text-[#6b7280]'
          }`}
        >
          全部用户
        </button>
      </div>

      {/* Pending Tab */}
      {tab === 'pending' && (
        <Card>
          <CardContent className="p-5">
            {pendingQuery.isLoading ? (
              <div className="py-8 text-center"><Loader2 className="w-6 h-6 animate-spin mx-auto text-[#3b82f6]" /></div>
            ) : pending.length === 0 ? (
              <p className="py-8 text-center text-sm text-[#9ca3af]">暂无待审批的注册申请</p>
            ) : (
              <div className="divide-y divide-[#f0f0ec]">
                {pending.map(u => (
                  <div key={u.id} className="py-3.5 flex items-center gap-4">
                    <div className="flex-1 min-w-0">
                      <p className="text-sm font-medium text-[#1a2332]">{u.displayName || u.username}</p>
                      <p className="text-xs text-[#9ca3af]">@{u.username} · 注册于 {new Date(u.createdAt).toLocaleString('zh-CN')}</p>
                    </div>
                    <button
                      onClick={() => approveMut.mutate({ id: u.id })}
                      disabled={busy}
                      className="inline-flex items-center gap-1 px-3 py-1.5 bg-green-500 text-white text-xs rounded-lg hover:bg-green-600 disabled:opacity-50"
                    >
                      <Check className="w-3.5 h-3.5" /> 批准
                    </button>
                    <button
                      onClick={() => rejectMut.mutate({ id: u.id })}
                      disabled={busy}
                      className="inline-flex items-center gap-1 px-3 py-1.5 bg-white border border-red-200 text-red-500 text-xs rounded-lg hover:bg-red-50 disabled:opacity-50"
                    >
                      <X className="w-3.5 h-3.5" /> 拒绝
                    </button>
                  </div>
                ))}
              </div>
            )}
          </CardContent>
        </Card>
      )}

      {/* All Users Tab */}
      {tab === 'all' && (
        <Card>
          <CardContent className="p-5">
            {allQuery.isLoading ? (
              <div className="py-8 text-center"><Loader2 className="w-6 h-6 animate-spin mx-auto text-[#3b82f6]" /></div>
            ) : (
              <div className="divide-y divide-[#f0f0ec]">
                <div className="pb-2 flex items-center gap-4 text-xs text-[#9ca3af] font-medium">
                  <span className="flex-1">用户</span>
                  <span className="w-16 text-center">角色</span>
                  <span className="w-16 text-center">状态</span>
                  <span className="w-56 text-right">操作</span>
                </div>
                {all.map(u => (
                  <div key={u.id} className="py-3 flex items-center gap-4">
                    <div className="flex-1 min-w-0">
                      <p className="text-sm font-medium text-[#1a2332]">
                        {u.displayName || u.username}
                        {u.id === me?.id && <span className="ml-1.5 text-xs text-[#3b82f6]">（我）</span>}
                      </p>
                      <p className="text-xs text-[#9ca3af]">@{u.username}</p>
                    </div>
                    <span className="w-16 text-center">
                      <span className={`px-2 py-0.5 rounded-full text-xs ${u.role === 'admin' ? 'bg-purple-50 text-purple-600' : 'bg-gray-100 text-gray-500'}`}>
                        {u.role === 'admin' ? '管理员' : '成员'}
                      </span>
                    </span>
                    <span className="w-16 text-center">{statusBadge(u.status)}</span>
                    <span className="w-56 flex items-center justify-end gap-1.5 flex-wrap">
                      {u.role === 'admin' ? (
                        <button
                          onClick={() => {
                            if (window.confirm(`确认取消「${u.displayName || u.username}」的管理员权限？该用户需要重新登录。`)) {
                              setRoleMut.mutate({ id: u.id, role: 'user' });
                            }
                          }}
                          disabled={busy || u.id === me?.id || u.status !== 'approved'}
                          className="px-2 py-1 text-xs text-[#6b7280] hover:text-[#1a2332] hover:bg-gray-100 rounded disabled:opacity-40"
                          title="取消管理员"
                        >
                          <Users className="w-3.5 h-3.5 inline mr-0.5" />设为成员
                        </button>
                      ) : (
                        <button
                          onClick={() => {
                            if (window.confirm(`确认将「${u.displayName || u.username}」设为管理员？该用户需要重新登录。`)) {
                              setRoleMut.mutate({ id: u.id, role: 'admin' });
                            }
                          }}
                          disabled={busy || u.status !== 'approved'}
                          className="px-2 py-1 text-xs text-[#6b7280] hover:text-purple-600 hover:bg-purple-50 rounded disabled:opacity-40"
                          title="设为管理员"
                        >
                          <ShieldCheck className="w-3.5 h-3.5 inline mr-0.5" />设为管理员
                        </button>
                      )}
                      <button
                        onClick={() => setResetTarget(u)}
                        disabled={busy}
                        className="px-2 py-1 text-xs text-[#6b7280] hover:text-[#3b82f6] hover:bg-blue-50 rounded disabled:opacity-40"
                        title="重置密码"
                      >
                        <KeyRound className="w-3.5 h-3.5 inline mr-0.5" />重置密码
                      </button>
                      {u.status === 'approved' ? (
                        <button
                          onClick={() => {
                            if (window.confirm(`确认禁用「${u.displayName || u.username}」？其现有登录会立即失效。`)) {
                              disableMut.mutate({ id: u.id });
                            }
                          }}
                          disabled={busy || u.id === me?.id}
                          className="px-2 py-1 text-xs text-[#6b7280] hover:text-red-500 hover:bg-red-50 rounded disabled:opacity-40"
                          title="禁用并强制下线"
                        >
                          <Ban className="w-3.5 h-3.5 inline mr-0.5" />禁用
                        </button>
                      ) : u.status === 'disabled' ? (
                        <button
                          onClick={() => {
                            if (window.confirm(`确认重新启用「${u.displayName || u.username}」？启用后仍需重新登录。`)) {
                              enableMut.mutate({ id: u.id });
                            }
                          }}
                          disabled={busy}
                          className="px-2 py-1 text-xs text-[#6b7280] hover:text-green-600 hover:bg-green-50 rounded disabled:opacity-40"
                          title="恢复启用"
                        >
                          <RotateCcw className="w-3.5 h-3.5 inline mr-0.5" />启用
                        </button>
                      ) : u.status === 'rejected' ? (
                        <button
                          onClick={() => {
                            if (window.confirm(`确认重新批准「${u.displayName || u.username}」的注册申请？`)) {
                              approveMut.mutate({ id: u.id });
                            }
                          }}
                          disabled={busy}
                          className="px-2 py-1 text-xs text-[#6b7280] hover:text-green-600 hover:bg-green-50 rounded disabled:opacity-40"
                          title="重新批准注册"
                        >
                          <Check className="w-3.5 h-3.5 inline mr-0.5" />重新批准
                        </button>
                      ) : (
                        <span className="px-2 py-1 text-xs text-[#9ca3af]">等待审批</span>
                      )}
                    </span>
                  </div>
                ))}
              </div>
            )}
          </CardContent>
        </Card>
      )}

      {resetTarget && <ResetPasswordDialog key={resetTarget.id} member={resetTarget}
        onClose={() => setResetTarget(null)} onSuccess={() => {
          invalidate();
          ok(`已为「${resetTarget.displayName || resetTarget.username}」重置密码，对方下次登录时需要修改。`);
          setResetTarget(null);
        }} />}
    </div>
  );
}

function ResetPasswordDialog({ member, onClose, onSuccess }: {
  member: UserRow; onClose: () => void; onSuccess: () => void;
}) {
  const [password, setPassword] = useState('');
  const [feedback, setFeedback] = useState('');
  const submitting = useRef(false);
  const reset = trpc.userAdmin.resetPassword.useMutation({ retry: false, gcTime: 0 });
  const problem = passwordProblem(password);
  const close = () => { if (!submitting.current) onClose(); };

  function submit(event: FormEvent) {
    event.preventDefault();
    if (submitting.current || problem) return;
    submitting.current = true;
    setFeedback('');
    reset.mutate({ id: member.id, newPassword: password }, {
      onSuccess,
      onError: error => {
        const reasons: Record<string, string> = {
          FORBIDDEN: '当前账号没有重置密码的权限。',
          NOT_FOUND: '该成员已不存在，请刷新成员列表。',
          CONFLICT: '该成员的登录信息已变化，请刷新后核实。',
          BAD_REQUEST: '请检查临时密码是否符合要求。',
          TOO_MANY_REQUESTS: '操作过于频繁，请稍后再试。',
        };
        setFeedback(reasons[error.data?.code ?? ''] ?? '未收到重置结果，请先核实，再决定是否重新提交。');
      },
      onSettled: () => { submitting.current = false; },
    });
  }
  return <Dialog open onOpenChange={open => { if (!open) close(); }}>
    <DialogContent showCloseButton={false} className="sm:max-w-sm">
      <DialogTitle>重置密码</DialogTitle>
      <DialogDescription>为「{member.displayName || member.username}」设置临时密码，对方下次登录时必须修改。</DialogDescription>
      <form onSubmit={submit} className="space-y-3">
        <label htmlFor="reset-password" className="text-sm font-medium">临时密码</label>
        <Input id="reset-password" type="password" autoComplete="new-password" value={password}
          disabled={reset.isPending} onChange={event => { setPassword(event.target.value); setFeedback(''); }}
          aria-describedby="reset-hint" />
        <p id="reset-hint" className="text-xs text-slate-600">{PASSWORD_HINT}</p>
        {password && problem && <p className="text-xs text-red-600">{problem}</p>}
        {feedback && <p role="alert" className="text-sm text-red-700">{feedback}</p>}
        <div className="flex justify-end gap-2">
          <Button type="button" variant="ghost" onClick={close} disabled={reset.isPending}>取消</Button>
          <Button type="submit" disabled={reset.isPending || !!problem}>{reset.isPending ? '正在重置…' : '确认重置'}</Button>
        </div>
      </form>
    </DialogContent>
  </Dialog>;
}

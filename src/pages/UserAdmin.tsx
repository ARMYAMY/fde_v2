import { PASSWORD_HINT, passwordProblem } from '@contracts/passwordPolicy';
import { useState } from 'react';
import { ShieldCheck, Check, X, Users, KeyRound, Ban, RotateCcw, Loader2 } from 'lucide-react';
import { trpc } from '@/providers/trpc';
import { useAuth } from '@/hooks/useAuth';
import { useConfirm } from '@/components/common/AppConfirm';
import { Card, CardContent } from '@/components/ui/card';
import { GameIcon } from '@/components/icons/GameIcon';
import { presetIconSvg } from '@/components/icons/presetIcons';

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
  const confirmDialog = useConfirm();
  const [tab, setTab] = useState<'pending' | 'all'>('pending');
  const [resetTarget, setResetTarget] = useState<UserRow | null>(null);
  const [newPassword, setNewPassword] = useState('');
  const [message, setMessage] = useState('');

  const pendingQuery = trpc.userAdmin.pendingList.useQuery(undefined, { retry: false });
  const allQuery = trpc.userAdmin.list.useQuery(undefined, { retry: false });
  const grantsQuery = trpc.userAdmin.grants.useQuery(undefined, { retry: false });

  const invalidate = () => {
    utils.userAdmin.pendingList.invalidate();
    utils.userAdmin.pendingCount.invalidate();
    utils.userAdmin.list.invalidate();
    utils.userAdmin.grants.invalidate();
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
  const resetPwMut = trpc.userAdmin.resetPassword.useMutation({
    onSuccess: () => { invalidate(); setResetTarget(null); setNewPassword(''); ok('密码已重置，该用户需重新登录'); },
    onError: (e) => onError(e.message),
  });
  const grantMut = trpc.userAdmin.grantPermission.useMutation({
    onSuccess: () => { invalidate(); ok('业务授权已更新'); },
    onError: (e) => onError(e.message),
  });
  const revokeMut = trpc.userAdmin.revokePermission.useMutation({
    onSuccess: () => { invalidate(); ok('业务授权已更新'); },
    onError: (e) => onError(e.message),
  });

  const pending = (pendingQuery.data || []) as UserRow[];
  const all = (allQuery.data || []) as UserRow[];
  const busy = approveMut.isPending || rejectMut.isPending || disableMut.isPending ||
    enableMut.isPending || setRoleMut.isPending || resetPwMut.isPending || grantMut.isPending || revokeMut.isPending;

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
        <h1 className="flex items-center gap-2.5 text-2xl font-bold text-[#1a2332]">
          <span aria-hidden className="flex h-9 w-9 shrink-0 items-center justify-center rounded-lg bg-[#ed1c24]/10 text-[#ed1c24]"><GameIcon svg={presetIconSvg.userAdmin} size={20} /></span>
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
                  <span className="w-36 text-center">业务授权</span>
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
                    <span className="w-36 flex items-center justify-center gap-1">
                      {([['quote:approve', '批报价'], ['contract:finalize', '定稿合同']] as const).map(([permission, label]) => {
                        const granted = grantsQuery.data?.some(grant => grant.userId === u.id && grant.permission === permission) ?? false;
                        return (
                          <button
                            key={permission}
                            onClick={() => granted
                              ? revokeMut.mutate({ userId: u.id, permission })
                              : grantMut.mutate({ userId: u.id, permission })}
                            disabled={busy || u.role === 'admin' || u.status !== 'approved'}
                            className={`px-1.5 py-1 text-[11px] rounded border disabled:opacity-40 ${granted ? 'border-blue-200 bg-blue-50 text-blue-600' : 'border-[#e5e5e0] text-[#9ca3af] hover:text-[#1a2332]'}`}
                            title={granted ? `撤销${label}授权` : `授予${label}权限`}
                          >
                            {granted ? '✓' : '+'} {label}
                          </button>
                        );
                      })}
                    </span>
                    <span className="w-16 text-center">{statusBadge(u.status)}</span>
                    <span className="w-56 flex items-center justify-end gap-1.5 flex-wrap">
                      {u.role === 'admin' ? (
                        <button
                          onClick={async () => {
                            const confirmed = await confirmDialog({
                              title: `取消「${u.displayName || u.username}」的管理员权限？`,
                              description: '该用户需要重新登录。',
                              confirmLabel: '设为成员',
                              tone: 'danger',
                            });
                            if (confirmed) setRoleMut.mutate({ id: u.id, role: 'user' });
                          }}
                          disabled={busy || u.id === me?.id || u.status !== 'approved'}
                          className="px-2 py-1 text-xs text-[#6b7280] hover:text-[#1a2332] hover:bg-gray-100 rounded disabled:opacity-40"
                          title="取消管理员"
                        >
                          <Users className="w-3.5 h-3.5 inline mr-0.5" />设为成员
                        </button>
                      ) : (
                        <button
                          onClick={async () => {
                            const confirmed = await confirmDialog({
                              title: `将「${u.displayName || u.username}」设为管理员？`,
                              description: '该用户需要重新登录。',
                              confirmLabel: '设为管理员',
                            });
                            if (confirmed) setRoleMut.mutate({ id: u.id, role: 'admin' });
                          }}
                          disabled={busy || u.status !== 'approved'}
                          className="px-2 py-1 text-xs text-[#6b7280] hover:text-purple-600 hover:bg-purple-50 rounded disabled:opacity-40"
                          title="设为管理员"
                        >
                          <ShieldCheck className="w-3.5 h-3.5 inline mr-0.5" />设为管理员
                        </button>
                      )}
                      <button
                        onClick={() => { setResetTarget(u); setNewPassword(''); }}
                        disabled={busy}
                        className="px-2 py-1 text-xs text-[#6b7280] hover:text-[#3b82f6] hover:bg-blue-50 rounded disabled:opacity-40"
                        title="重置密码"
                      >
                        <KeyRound className="w-3.5 h-3.5 inline mr-0.5" />重置密码
                      </button>
                      {u.status === 'approved' ? (
                        <button
                          onClick={async () => {
                            const confirmed = await confirmDialog({
                              title: `禁用「${u.displayName || u.username}」？`,
                              description: '其现有登录会立即失效。',
                              confirmLabel: '确认禁用',
                              tone: 'danger',
                            });
                            if (confirmed) disableMut.mutate({ id: u.id });
                          }}
                          disabled={busy || u.id === me?.id}
                          className="px-2 py-1 text-xs text-[#6b7280] hover:text-red-500 hover:bg-red-50 rounded disabled:opacity-40"
                          title="禁用并强制下线"
                        >
                          <Ban className="w-3.5 h-3.5 inline mr-0.5" />禁用
                        </button>
                      ) : u.status === 'disabled' ? (
                        <button
                          onClick={async () => {
                            const confirmed = await confirmDialog({
                              title: `重新启用「${u.displayName || u.username}」？`,
                              description: '启用后仍需重新登录。',
                              confirmLabel: '确认启用',
                            });
                            if (confirmed) enableMut.mutate({ id: u.id });
                          }}
                          disabled={busy}
                          className="px-2 py-1 text-xs text-[#6b7280] hover:text-green-600 hover:bg-green-50 rounded disabled:opacity-40"
                          title="恢复启用"
                        >
                          <RotateCcw className="w-3.5 h-3.5 inline mr-0.5" />启用
                        </button>
                      ) : u.status === 'rejected' ? (
                        <button
                          onClick={async () => {
                            const confirmed = await confirmDialog({
                              title: `重新批准「${u.displayName || u.username}」的注册申请？`,
                              description: '批准后该用户可立即登录。',
                              confirmLabel: '确认批准',
                            });
                            if (confirmed) approveMut.mutate({ id: u.id });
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

      {/* Reset Password Modal */}
      {resetTarget && (
        <div className="fixed inset-0 bg-black/30 flex items-center justify-center z-50 p-4" onClick={() => setResetTarget(null)}>
          <div className="bg-white rounded-xl p-6 w-full max-w-sm shadow-xl" onClick={e => e.stopPropagation()}>
            <h3 className="text-sm font-semibold text-[#1a2332] mb-1">重置密码</h3>
            <p className="text-xs text-[#6b7280] mb-4">
              为「{resetTarget.displayName || resetTarget.username}」设置临时密码，对方下次登录时必须修改。{PASSWORD_HINT}
            </p>
            <input
              type="password"
              value={newPassword}
              onChange={e => setNewPassword(e.target.value)}
              autoComplete="new-password"
              placeholder="输入临时密码"
              className="w-full px-3 py-2.5 text-sm rounded-lg border border-[#e5e5e0] focus:outline-none focus:ring-2 focus:ring-[#3b82f6] mb-4"
            />
            {newPassword && <p className="mb-2 text-xs text-red-600">{passwordProblem(newPassword)}</p>}
            <div className="flex gap-2 justify-end">
              <button
                onClick={() => setResetTarget(null)}
                className="px-4 py-2 text-xs text-[#6b7280] hover:bg-gray-100 rounded-lg"
              >
                取消
              </button>
              <button
                onClick={() => resetPwMut.mutate({ id: resetTarget.id, newPassword })}
                disabled={busy || !!passwordProblem(newPassword)}
                className="px-4 py-2 text-xs bg-[#3b82f6] text-white rounded-lg hover:bg-[#2563eb] disabled:opacity-50"
              >
                确认重置
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}

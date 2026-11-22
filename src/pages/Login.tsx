import { useState } from 'react';
import { useLocation, useNavigate } from 'react-router';
import { LogIn, UserPlus } from 'lucide-react';
import { passwordProblem, PASSWORD_HINT } from '@contracts/passwordPolicy';
import { useAuth } from '@/hooks/useAuth';
import { Card, CardContent } from '@/components/ui/card';

export default function Login() {
  const [mode, setMode] = useState<'login' | 'register'>('login');
  const [username, setUsername] = useState('');
  const [password, setPassword] = useState('');
  const [displayName, setDisplayName] = useState('');
  const [registerDone, setRegisterDone] = useState(false);
  const { login, register, error, isLoading } = useAuth();
  const navigate = useNavigate();
  const location = useLocation();
  const [validation, setValidation] = useState('');

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setValidation('');
    if (!username.trim() || !password) return;

    try {
      if (mode === 'login') {
        const session = await login(username.trim(), password);
        navigate(session.user.passwordChangeOnly ? '/account' : '/customers', { replace: true });
      } else {
        const problem = passwordProblem(password);
        if (problem) { setValidation(problem); return; }
        await register(username.trim(), password, displayName.trim() || undefined);
        setRegisterDone(true);
      }
    } catch {
      // Error is handled by the hook
    }
  };

  return (
    <div className="min-h-screen flex items-center justify-center p-4"
      style={{
        background: 'radial-gradient(circle at 12% 8%, rgba(220,38,38,0.05), transparent 30%), #f4f4f5',
      }}
    >
      <div className="w-full max-w-sm">
        {/* Logo */}
        <div className="flex items-center justify-center gap-3 mb-8">
          <div
            className="relative flex-shrink-0"
            style={{
              width: 40,
              height: 40,
              borderRadius: 12,
              background: '#ed1c24',
            }}
          >
            <div
              className="absolute"
              style={{
                right: 8,
                bottom: 8,
                width: 10,
                height: 10,
                borderRadius: '50%',
                background: '#10b981',
                boxShadow: '0 0 0 3px rgba(255,255,255,0.8)',
              }}
            />
          </div>
          <div>
            <h1 className="text-lg font-bold text-[#18181b]">AI FDE Intelligence</h1>
            <p className="text-xs text-[#71717a]">客户培训作战台</p>
          </div>
        </div>

        <Card>
          <CardContent className="p-6">
            {/* Mode Toggle */}
            <div className="flex rounded-lg bg-[#fafafa] p-1 mb-5">
              <button
                onClick={() => { setMode('login'); setValidation(''); }}
                className={`flex-1 flex items-center justify-center gap-1.5 py-2 text-xs font-medium rounded-md transition-colors ${
                  mode === 'login' ? 'bg-white text-[#18181b] shadow-sm' : 'text-[#71717a]'
                }`}
              >
                <LogIn className="w-3.5 h-3.5" />
                登录
              </button>
              <button
                onClick={() => { setMode('register'); setValidation(''); }}
                className={`flex-1 flex items-center justify-center gap-1.5 py-2 text-xs font-medium rounded-md transition-colors ${
                  mode === 'register' ? 'bg-white text-[#18181b] shadow-sm' : 'text-[#71717a]'
                }`}
              >
                <UserPlus className="w-3.5 h-3.5" />
                注册
              </button>
            </div>

            <form onSubmit={handleSubmit} className="space-y-4">
              <div>
                <label className="block text-xs font-medium text-zinc-600 mb-1.5">用户名</label>
                <input
                  type="text"
                  value={username}
                  onChange={e => setUsername(e.target.value)}
                  placeholder="输入用户名"
                  minLength={mode === 'register' ? 2 : undefined}
                  aria-describedby={mode === 'register' ? 'username-hint' : undefined}
                  className="w-full px-3 py-2.5 text-sm rounded-lg border border-zinc-300 bg-white focus:outline-none focus:ring-2 focus:ring-red-600"
                  required
                />
                {mode === 'register' && (
                  <p id="username-hint" className="mt-1 text-xs text-zinc-500">请输入2—50个字符，支持中文。</p>
                )}
              </div>

              {mode === 'register' && (
                <div>
                  <label className="block text-xs font-medium text-zinc-600 mb-1.5">显示名称</label>
                  <input
                    type="text"
                    value={displayName}
                    onChange={e => setDisplayName(e.target.value)}
                    placeholder="可选"
                    className="w-full px-3 py-2.5 text-sm rounded-lg border border-zinc-300 bg-white focus:outline-none focus:ring-2 focus:ring-red-600"
                  />
                </div>
              )}

              <div>
                <label className="block text-xs font-medium text-zinc-600 mb-1.5">密码</label>
                <input
                  type="password"
                  autoComplete={mode === 'register' ? 'new-password' : 'current-password'}
                  value={password}
                  onChange={e => setPassword(e.target.value)}
                  placeholder="输入密码"
                  className="w-full px-3 py-2.5 text-sm rounded-lg border border-zinc-300 bg-white focus:outline-none focus:ring-2 focus:ring-red-600"
                  required
                />
              </div>

              {mode === 'register' && <p className="text-xs text-zinc-600">{PASSWORD_HINT}</p>}
              {mode === 'login' && location.state?.passwordChanged && <p role="status" className="text-sm text-emerald-700">密码已修改，请用新密码重新登录。</p>}
              {(error || validation) && (
                <div className="p-2.5 bg-red-50 rounded-lg border border-red-100">
                  <p className="text-xs text-red-600">{validation || error}</p>
                </div>
              )}

              {registerDone && mode === 'register' && (
                <div className="p-3 bg-green-50 rounded-lg border border-green-200">
                  <p className="text-xs text-emerald-700 font-medium">注册申请已提交</p>
                  <p className="text-xs text-green-600 mt-1">若用户名可用，待管理员审批通过后即可登录。</p>
                </div>
              )}

              <button
                type="submit"
                disabled={isLoading}
                className="w-full py-2.5 bg-red-600 text-white text-sm font-medium rounded-lg hover:bg-red-700 transition-colors disabled:opacity-50"
              >
                {isLoading ? '处理中...' : mode === 'login' ? '登录' : '提交注册'}
              </button>
            </form>
          </CardContent>
        </Card>

        <p className="text-center text-[10px] text-[#a1a1aa] mt-4">
          内部资料，请勿外传
        </p>
      </div>
    </div>
  );
}

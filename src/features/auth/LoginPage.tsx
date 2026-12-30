import { useState } from 'react';
import { useLocation, useNavigate } from 'react-router';
import {
  LogIn,
  UserPlus,
  Github,
  Loader2,
  ShieldCheck,
  Cpu,
  FileText,
  KeyRound,
  CheckCircle2,
  AlertCircle,
  Eye,
  EyeOff,
  User,
  Lock,
  ArrowRight,
  Sparkles,
} from 'lucide-react';
import { passwordProblem, PASSWORD_HINT } from '@contracts/passwordPolicy';
import { useAuth } from '@/hooks/useAuth';
import { PasswordHelp } from './PasswordHelp';

export default function Login() {
  const [mode, setMode] = useState<'login' | 'register'>('login');
  const [username, setUsername] = useState('');
  const [password, setPassword] = useState('');
  const [displayName, setDisplayName] = useState('');
  const [showPassword, setShowPassword] = useState(false);
  const [registerDone, setRegisterDone] = useState(false);
  const { login, register, error, isLoading } = useAuth();
  const navigate = useNavigate();
  const location = useLocation();
  const [validation, setValidation] = useState('');
  const [githubLoading, setGithubLoading] = useState(false);
  const [recovering, setRecovering] = useState(false);

  const handleGithubLogin = async () => {
    setValidation('');
    setGithubLoading(true);
    try {
      // 服务端签发 state（HMAC + 单次消费），前端不再自造 state
      const res = await fetch('/api/auth/github/begin');
      if (!res.ok) {
        setValidation('登录初始化失败，请联系系统管理员检查 GitHub 登录配置');
        setGithubLoading(false);
        return;
      }
      const begin = (await res.json()) as { authorizeUrl?: string; state?: string };
      if (!begin.authorizeUrl || !begin.state) {
        setValidation('未检测到有效 GITHUB_CLIENT_ID 配置，请联系系统管理员检查环境变量');
        setGithubLoading(false);
        return;
      }
      window.location.href = begin.authorizeUrl;
    } catch {
      setValidation('发起 GitHub 登录异常，请稍后重试');
      setGithubLoading(false);
    }
  };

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
        if (problem) {
          setValidation(problem);
          return;
        }
        await register(username.trim(), password, displayName.trim() || undefined);
        setRegisterDone(true);
      }
    } catch (err) {
      // 登录/注册失败原因直接落到表单横幅：全局 401 处理会跳过 auth 接口，且 hook 的 onError 不可靠。
      setValidation((err as Error)?.message || '登录失败，请稍后重试');
    }
  };

  return (
    <div
      className="min-h-screen flex items-center justify-center p-4 sm:p-6 lg:p-10 relative overflow-hidden bg-zinc-50"
      style={{
        backgroundImage: `
          radial-gradient(ellipse 65% 55% at 12% 10%, rgba(237, 28, 36, 0.08), transparent 60%),
          radial-gradient(ellipse 50% 40% at 88% 85%, rgba(24, 24, 27, 0.04), transparent 60%),
          radial-gradient(#e4e4e7 1px, transparent 1px)
        `,
        backgroundSize: '100% 100%, 100% 100%, 24px 24px',
      }}
    >
      {/* Decorative top ambient light bar */}
      <div
        aria-hidden
        className="pointer-events-none absolute top-0 inset-x-0 h-1 bg-gradient-to-r from-transparent via-[#ed1c24] to-transparent opacity-85"
      />

      <div className="w-full max-w-5xl mx-auto">
        <div className="grid grid-cols-1 lg:grid-cols-12 gap-8 lg:gap-12 items-center">
          {/* Left Column: Brand Showcase & Narrative (Desktop only to keep mobile fast & focused) */}
          <section className="hidden lg:block lg:col-span-7 space-y-6">
            <div>
              <span aria-hidden className="mb-3 block h-[2px] w-8 rounded-full bg-[#ed1c24]" />
              <p className="text-[11px] font-semibold tracking-[0.2em] uppercase text-zinc-500">
                FDE · ENTERPRISE ACCESS
              </p>
              <h1 className="mt-2 text-2xl sm:text-3xl lg:text-4xl font-bold tracking-tight text-zinc-900 leading-tight">
                AI FDE Intelligence
              </h1>
              <p className="mt-2 text-sm sm:text-base text-zinc-600 leading-relaxed max-w-xl">
                客户培训交付作战台与企业级智能决策中枢。汇聚多智能体协同、精密风控报价与标准化合同流，实现端到端高可靠履约。
              </p>
            </div>

            {/* Feature Cards Grid */}
            <div className="grid grid-cols-1 sm:grid-cols-3 gap-3.5 pt-1">
              <div className="rounded-xl border border-zinc-200/80 bg-white/90 p-3.5 shadow-xs backdrop-blur-xs transition-all hover:border-zinc-300">
                <div className="w-8 h-8 rounded-lg bg-red-50 text-[#ed1c24] flex items-center justify-center mb-2.5">
                  <Cpu className="w-4 h-4" />
                </div>
                <h3 className="text-xs font-semibold text-zinc-900">openJiuwen AI</h3>
                <p className="mt-1 text-[11px] leading-4 text-zinc-500">
                  多智能体编排与工作流审计追溯
                </p>
              </div>

              <div className="rounded-xl border border-zinc-200/80 bg-white/90 p-3.5 shadow-xs backdrop-blur-xs transition-all hover:border-zinc-300">
                <div className="w-8 h-8 rounded-lg bg-red-50 text-[#ed1c24] flex items-center justify-center mb-2.5">
                  <FileText className="w-4 h-4" />
                </div>
                <h3 className="text-xs font-semibold text-zinc-900">报价与合同闭环</h3>
                <p className="mt-1 text-[11px] leading-4 text-zinc-500">
                  基线工时分解与多档毛利合规校验
                </p>
              </div>

              <div className="rounded-xl border border-zinc-200/80 bg-white/90 p-3.5 shadow-xs backdrop-blur-xs transition-all hover:border-zinc-300">
                <div className="w-8 h-8 rounded-lg bg-red-50 text-[#ed1c24] flex items-center justify-center mb-2.5">
                  <ShieldCheck className="w-4 h-4" />
                </div>
                <h3 className="text-xs font-semibold text-zinc-900">企业级凭据保护</h3>
                <p className="mt-1 text-[11px] leading-4 text-zinc-500">
                  GitHub OAuth 2.0 授权与密钥隔离
                </p>
              </div>
            </div>

            {/* Bottom System Status Bar */}
            <div className="flex flex-wrap items-center gap-4 pt-2 text-xs text-zinc-500">
              <span className="inline-flex items-center gap-1.5">
                <span className="relative flex h-2 w-2">
                  <span className="animate-ping absolute inline-flex h-full w-full rounded-full bg-emerald-400 opacity-75" />
                  <span className="relative inline-flex rounded-full h-2 w-2 bg-emerald-500" />
                </span>
                服务运行就绪
              </span>
              <span className="text-zinc-300">|</span>
              <span className="inline-flex items-center gap-1">
                <Sparkles className="w-3.5 h-3.5 text-zinc-400" />
                OAuth 2.0 &amp; JWT 鉴权
              </span>
              <span className="text-zinc-300">|</span>
              <span>版本 v2.4 (2026)</span>
            </div>
          </section>

          {/* Right Column: Authentication Card */}
          <section className="w-full lg:col-span-5 max-w-md mx-auto lg:max-w-none">
            <div className="rounded-2xl border border-zinc-200/90 bg-white p-6 sm:p-7 shadow-[0_8px_30px_rgb(0,0,0,0.06)] relative">
              {/* Card top accent line */}
              <div
                aria-hidden
                className="absolute top-0 inset-x-0 h-1 bg-gradient-to-r from-[#ed1c24] via-rose-500 to-[#ed1c24] rounded-t-2xl"
              />

              {/* Mobile Brand Header */}
              <div className="lg:hidden mb-6 text-center">
                <span aria-hidden className="mx-auto mb-2.5 block h-[2px] w-8 rounded-full bg-[#ed1c24]" />
                <p className="text-[10px] font-semibold tracking-[0.2em] uppercase text-zinc-500">
                  FDE · ENTERPRISE ACCESS
                </p>
                <h2 className="mt-1 text-xl font-bold text-zinc-900 tracking-tight">AI FDE Intelligence</h2>
                <p className="mt-1 text-xs text-zinc-500">客户培训交付作战台 · 企业级智能中枢</p>
              </div>

              {recovering ? <PasswordHelp initialName={username} onBack={(name, changed) => {
                if (changed) navigate('/login', { replace: true, state: { passwordChanged: true } });
                setUsername(name);
                setRecovering(false);
                requestAnimationFrame(() => document.getElementById(name ? 'auth-password' : 'auth-username')?.focus());
              }} /> : <>
              {/* Mode Toggle (Segmented Control) */}
              <div
                role="tablist"
                aria-label="登录模式切换"
                className="flex rounded-xl bg-zinc-100 p-1 mb-5 border border-zinc-200/60"
              >
                <button
                  type="button"
                  role="tab"
                  aria-selected={mode === 'login'}
                  onClick={() => {
                    setMode('login');
                    setValidation('');
                  }}
                  className={`flex-1 flex items-center justify-center gap-1.5 py-2 text-xs font-semibold rounded-lg transition-all ${
                    mode === 'login'
                      ? 'bg-white text-zinc-900 shadow-xs'
                      : 'text-zinc-600 hover:text-zinc-900'
                  }`}
                >
                  <LogIn className="w-3.5 h-3.5 text-zinc-500" />
                  账号登录
                </button>
                <button
                  type="button"
                  role="tab"
                  aria-selected={mode === 'register'}
                  onClick={() => {
                    setMode('register');
                    setValidation('');
                  }}
                  className={`flex-1 flex items-center justify-center gap-1.5 py-2 text-xs font-semibold rounded-lg transition-all ${
                    mode === 'register'
                      ? 'bg-white text-zinc-900 shadow-xs'
                      : 'text-zinc-600 hover:text-zinc-900'
                  }`}
                >
                  <UserPlus className="w-3.5 h-3.5 text-zinc-500" />
                  注册申请
                </button>
              </div>

              {/* GitHub OAuth Fast Access Button */}
              {mode === 'login' && (
                <div className="mb-5 space-y-4">
                  <button
                    type="button"
                    onClick={handleGithubLogin}
                    disabled={githubLoading || isLoading}
                    className="group relative flex w-full items-center justify-center gap-2.5 rounded-lg border border-zinc-200 bg-white py-2.5 px-4 text-xs sm:text-sm font-semibold text-zinc-800 shadow-xs transition-all hover:bg-zinc-50 hover:border-zinc-300 hover:shadow-sm active:translate-y-[1px] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-zinc-400 disabled:cursor-not-allowed disabled:opacity-50"
                  >
                    {githubLoading ? (
                      <Loader2 className="w-4 h-4 animate-spin text-zinc-500" aria-hidden />
                    ) : (
                      <Github className="w-4 h-4 text-zinc-900 group-hover:scale-105 transition-transform" aria-hidden />
                    )}
                    <span>使用 GitHub 授权登录</span>
                    <span className="ml-auto text-[10px] uppercase font-medium tracking-wide px-1.5 py-0.5 rounded bg-zinc-100 text-zinc-600 border border-zinc-200/60">
                      OAuth 2.0
                    </span>
                  </button>

                  <div className="relative flex items-center justify-center">
                    <div className="w-full border-t border-zinc-200" />
                    <span className="absolute bg-white px-3 text-[11px] text-zinc-400 font-medium">
                      或使用企业凭据验证
                    </span>
                  </div>
                </div>
              )}

              {/* Main Form */}
              <form onSubmit={handleSubmit} className="space-y-4">
                {/* Username Input */}
                <div>
                  <label htmlFor="auth-username" className="block text-xs font-medium text-zinc-700 mb-1.5">
                    用户名
                  </label>
                  <div className="relative rounded-lg group">
                    <div className="pointer-events-none absolute inset-y-0 left-0 flex items-center pl-3">
                      <User className="h-4 w-4 text-zinc-400 group-focus-within:text-[#ed1c24] transition-colors" />
                    </div>
                    <input
                      id="auth-username"
                      type="text"
                      value={username}
                      onChange={(e) => setUsername(e.target.value)}
                      placeholder={mode === 'login' ? '请输入登录用户名' : '设置用户名（2-50字符）'}
                      minLength={mode === 'register' ? 2 : undefined}
                      aria-describedby={mode === 'register' ? 'username-hint' : undefined}
                      className="w-full pl-9 pr-3 py-2 text-sm rounded-lg border border-zinc-300 bg-white text-zinc-900 placeholder:text-zinc-400 focus:outline-none focus:border-[#ed1c24] focus:ring-2 focus:ring-red-100 transition-all"
                      required
                    />
                  </div>
                  {mode === 'register' && (
                    <p id="username-hint" className="mt-1 text-[11px] text-zinc-500">
                      支持中文、英文、数字与下划线，2—50个字符。
                    </p>
                  )}
                </div>

                {/* Display Name Input (Register Only) */}
                {mode === 'register' && (
                  <div>
                    <label htmlFor="auth-display-name" className="block text-xs font-medium text-zinc-700 mb-1.5">
                      显示名称（姓名）
                    </label>
                    <div className="relative rounded-lg group">
                      <div className="pointer-events-none absolute inset-y-0 left-0 flex items-center pl-3">
                        <UserPlus className="h-4 w-4 text-zinc-400 group-focus-within:text-[#ed1c24] transition-colors" />
                      </div>
                      <input
                        id="auth-display-name"
                        type="text"
                        value={displayName}
                        onChange={(e) => setDisplayName(e.target.value)}
                        placeholder="例如：张工 / FDE工程师"
                        className="w-full pl-9 pr-3 py-2 text-sm rounded-lg border border-zinc-300 bg-white text-zinc-900 placeholder:text-zinc-400 focus:outline-none focus:border-[#ed1c24] focus:ring-2 focus:ring-red-100 transition-all"
                      />
                    </div>
                  </div>
                )}

                {/* Password Input */}
                <div>
                  <div className="flex items-center justify-between mb-1.5">
                    <label htmlFor="auth-password" className="block text-xs font-medium text-zinc-700">
                      密码
                    </label>
                    {mode === 'login' && <button type="button" disabled={isLoading || githubLoading}
                      className="text-xs font-medium text-red-700 hover:underline"
                      onClick={() => { setPassword(''); setShowPassword(false); setValidation(''); setRecovering(true); }}>
                      忘记密码？
                    </button>}
                  </div>
                  <div className="relative rounded-lg group">
                    <div className="pointer-events-none absolute inset-y-0 left-0 flex items-center pl-3">
                      <Lock className="h-4 w-4 text-zinc-400 group-focus-within:text-[#ed1c24] transition-colors" />
                    </div>
                    <input
                      id="auth-password"
                      type={showPassword ? 'text' : 'password'}
                      autoComplete={mode === 'register' ? 'new-password' : 'current-password'}
                      value={password}
                      onChange={(e) => setPassword(e.target.value)}
                      placeholder="请输入密码"
                      className="w-full pl-9 pr-10 py-2 text-sm rounded-lg border border-zinc-300 bg-white text-zinc-900 placeholder:text-zinc-400 focus:outline-none focus:border-[#ed1c24] focus:ring-2 focus:ring-red-100 transition-all"
                      required
                    />
                    <button
                      type="button"
                      aria-label={showPassword ? '隐藏密码' : '显示密码'}
                      onClick={() => setShowPassword((prev) => !prev)}
                      className="absolute inset-y-0 right-0 flex items-center pr-3 text-zinc-400 hover:text-zinc-600 focus:outline-none"
                    >
                      {showPassword ? <EyeOff className="h-4 w-4" /> : <Eye className="h-4 w-4" />}
                    </button>
                  </div>
                </div>

                {/* Password Hint on Register */}
                {mode === 'register' && (
                  <div className="rounded-lg bg-zinc-50 border border-zinc-200/80 p-2.5 text-[11px] text-zinc-600 flex items-start gap-2">
                    <KeyRound className="w-3.5 h-3.5 text-zinc-500 mt-0.5 shrink-0" />
                    <span>{PASSWORD_HINT}</span>
                  </div>
                )}

                {/* Password Changed Status */}
                {mode === 'login' && location.state?.passwordChanged && (
                  <div role="status" className="p-3 bg-emerald-50 rounded-lg border border-emerald-200 flex items-start gap-2 text-xs text-emerald-800">
                    <CheckCircle2 className="w-4 h-4 text-emerald-600 mt-0.5 shrink-0" />
                    <span>密码已修改成功，请使用新密码重新登录。</span>
                  </div>
                )}

                {/* Error / Validation Banner */}
                {(validation || (error && !location.state?.passwordChanged)) && (
                  <div role="alert" className="p-3 bg-red-50 rounded-lg border border-red-200 flex items-start gap-2.5 text-xs text-red-700">
                    <AlertCircle className="w-4 h-4 text-[#ed1c24] mt-0.5 shrink-0" />
                    <span className="leading-5">{validation || error}</span>
                  </div>
                )}

                {/* Register Success Banner */}
                {registerDone && mode === 'register' && (
                  <div role="status" className="p-3 bg-emerald-50 rounded-lg border border-emerald-200 flex items-start gap-2.5 text-xs text-emerald-800">
                    <CheckCircle2 className="w-4 h-4 text-emerald-600 mt-0.5 shrink-0" />
                    <div>
                      <p className="font-semibold text-emerald-900">注册申请已提交</p>
                      <p className="text-[11px] text-emerald-700 mt-0.5">
                        若用户名可用，将进入管理员审批队列，审核通过后即可登录使用。
                      </p>
                    </div>
                  </div>
                )}

                {/* Submit Action Button */}
                <button
                  type="submit"
                  disabled={isLoading}
                  className="w-full py-2.5 px-4 bg-[#ed1c24] hover:bg-[#d0151c] text-white text-sm font-semibold rounded-lg shadow-[0_2px_8px_rgba(237,28,36,0.25)] hover:shadow-[0_4px_12px_rgba(237,28,36,0.35)] transition-all active:translate-y-[1px] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-red-600 focus-visible:ring-offset-2 disabled:opacity-50 disabled:cursor-not-allowed flex items-center justify-center gap-2"
                >
                  {isLoading ? (
                    <>
                      <Loader2 className="w-4 h-4 animate-spin" />
                      <span>正在处理中...</span>
                    </>
                  ) : mode === 'login' ? (
                    <>
                      <span>进入系统</span>
                      <ArrowRight className="w-4 h-4" />
                    </>
                  ) : (
                    <>
                      <span>提交注册审批</span>
                      <ArrowRight className="w-4 h-4" />
                    </>
                  )}
                </button>
              </form>

              </>}
              {/* Card Footer Security Text */}
              <div className="mt-5 pt-4 border-t border-zinc-100 flex items-center justify-between text-[11px] text-zinc-400">
                <span className="flex items-center gap-1">
                  <ShieldCheck className="w-3.5 h-3.5 text-zinc-400" />
                  RBAC 权限隔离 &amp; 操作审计
                </span>
                <span>内部受控系统</span>
              </div>
            </div>
          </section>
        </div>
      </div>
    </div>
  );
}

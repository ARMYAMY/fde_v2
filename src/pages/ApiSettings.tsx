import { useState, useEffect } from 'react';
import { Link, Navigate } from 'react-router';
import { ArrowLeft, Key, Check, AlertTriangle, ExternalLink } from 'lucide-react';
import { trpc } from '@/providers/trpc';
import { useAuth } from '@/hooks/useAuth';
import type { AiChecks } from '@contracts/aiService';
import { Card, CardContent } from '@/components/ui/card';

export default function ApiSettings() {
  const [apiKey, setApiKeyState] = useState('');
  const { isAdmin } = useAuth();
  const utils = trpc.useUtils();
  const settings = trpc.aiSettings.get.useQuery(undefined, { enabled: isAdmin, retry: false });
  const [message, setMessage] = useState('');
  const [checks, setChecks] = useState<AiChecks | null>(null);
  const onError = (error: { message: string }) => setMessage(error.message);
  const save = trpc.aiSettings.save.useMutation({ onError, onSuccess(data) {
    utils.aiSettings.get.setData(undefined, data); void utils.aiSettings.status.invalidate();
    setApiKeyState(''); setChecks(data.checks); setMessage('团队配置已保存，新的请求将使用此配置。');
  } });
  const test = trpc.aiSettings.test.useMutation({ onError, onSuccess(data) { setChecks(data); setMessage('检测完成，尚未保存。'); } });
  const disable = trpc.aiSettings.disable.useMutation({ onError, onSuccess(data) {
    utils.aiSettings.get.setData(undefined, data); void utils.aiSettings.status.invalidate();
    setMessage('团队AI已停用，已发出的请求可能继续完成。');
  } });
  const hasKey = settings.data?.state === 'configured';
  const busy = save.isPending || test.isPending || disable.isPending;
  const shownChecks = checks || (!apiKey.trim() ? settings.data?.checks : null);

  useEffect(() => {
    localStorage.removeItem('senseaudio_api_key');
  }, []);

  const handleSave = () => {
    setMessage('');
    save.mutate({ apiKey, expectedVersion: settings.data!.version });
  };

  const handleClear = () => {
    if (window.confirm('停用后禁止新的模型调用，已发出的请求可能继续完成。已保存的数据保留。确认停用团队AI？'))
      disable.mutate({ expectedVersion: settings.data!.version });
  };

  if (!isAdmin) return <Navigate to="/dashboard" replace />;

  return (
    <div className="space-y-6">
      <div className="flex items-center gap-3">
        <Link to="/customers" className="p-2 rounded-lg hover:bg-black/5 text-[#6b7280]">
          <ArrowLeft className="w-5 h-5" />
        </Link>
        <div>
          <h1 className="text-xl font-bold text-[#1a2332]">API 设置</h1>
          <p className="text-sm text-[#6b7280]">管理员统一配置 SenseAudio API 密钥，成员直接使用</p>
        </div>
      </div>

      <Card>
        <CardContent className="p-6 space-y-6">
          {/* Status */}
          <div
            className={`flex items-center gap-3 px-4 py-3 rounded-lg ${
              hasKey ? 'bg-green-50 border border-green-200' : 'bg-orange-50 border border-orange-200'
            }`}
          >
            {hasKey ? (
              <>
                <Check className="w-5 h-5 text-green-600" />
                <div>
                  <p className="text-sm font-medium text-green-800">团队 API Key 已配置</p>
                  <p className="text-xs text-green-600">成员无需填写个人 Key；文本和录音能力以检测结果为准</p>
                </div>
              </>
            ) : (
              <>
                <AlertTriangle className="w-5 h-5 text-orange-600" />
                <div>
                  <p className="text-sm font-medium text-orange-800">{settings.isLoading ? '正在读取团队配置' : settings.data?.state === 'disabled' ? '团队 AI 已停用' : settings.data?.state === 'error' || settings.error ? '团队配置读取或解密异常' : '团队 API Key 未配置'}</p>
                  <p className="text-xs text-orange-600">{settings.error ? '请确认后台版本与配置迁移，未使用浏览器个人Key回退。' : '请由管理员配置或修复；检测失败不会覆盖原配置。'}</p>
                </div>
              </>
            )}
          </div>

          {/* API Key Input */}
          <div className="space-y-3">
            <label htmlFor="team-api-key" className="block text-sm font-medium text-[#374151]">
              SenseAudio API Key
            </label>
            <div className="relative">
              <Key className="absolute left-3 top-1/2 -translate-y-1/2 w-4 h-4 text-[#9ca3af]" />
              <input
                id="team-api-key"
                type="password"
                value={apiKey}
                onChange={e => {
                  setApiKeyState(e.target.value);
                  setChecks(null); setMessage('');
                }}
                autoComplete="new-password"
                disabled={busy}
                placeholder={settings.data?.hasKey ? '已配置；留空保留当前 Key，需要更换时输入新 Key' : '请输入团队 API Key'}
                className="w-full pl-10 pr-4 py-3 rounded-lg border border-[#e5e5e0] bg-white text-sm focus:outline-none focus:ring-2 focus:ring-[#3b82f6] focus:border-transparent"
              />
            </div>
            <p className="text-xs text-[#6b7280]">
              密钥加密保存到服务器，不回显原值，统一用于知识包生成和项目资料AI整理。
            </p>
          </div>

          {/* Actions */}
          <div className="flex gap-3">
            <button
              onClick={handleSave}
              disabled={busy || !settings.data}
              className="inline-flex items-center gap-2 px-5 py-2.5 bg-[#3b82f6] text-white text-sm font-medium rounded-lg hover:bg-[#2563eb] transition-colors"
            >
              {save.isPending ? '检测并保存中…' : '检测并保存'}
            </button>
            <button disabled={busy || !settings.data} onClick={() => { setMessage(''); test.mutate({ apiKey, expectedVersion: settings.data!.version }); }} className="inline-flex items-center gap-2 px-5 py-2.5 border border-[#e5e5e0] text-[#6b7280] text-sm font-medium rounded-lg hover:bg-[#f5f5f0] transition-colors">{test.isPending ? '检测中…' : '检测连接'}</button>
            {settings.data && settings.data.state !== 'disabled' && (
              <button
                onClick={handleClear}
                disabled={busy}
                className="inline-flex items-center gap-2 px-5 py-2.5 border border-[#e5e5e0] text-[#6b7280] text-sm font-medium rounded-lg hover:bg-[#f5f5f0] transition-colors"
              >
                停用团队 AI
              </button>
            )}
          </div>
          {message && <p role="status" className="text-sm text-[#374151]">{message}</p>}
          {shownChecks && <div className="text-xs text-[#6b7280] space-y-1"><p>文本：{shownChecks.text.message}</p><p>录音：{shownChecks.audio.message}</p></div>}
          {!apiKey.trim() && settings.data?.checkedAt && <p className="text-xs text-[#6b7280]">当前配置检测时间：{new Date(settings.data.checkedAt).toLocaleString()}</p>}
          <p className="text-xs text-[#6b7280]">文本模型：{settings.data?.model || '—'} · 服务地址：{settings.data?.baseUrl || '—'}</p>
        </CardContent>
      </Card>

      {/* Help */}
      <Card>
        <CardContent className="p-6 space-y-4">
          <h3 className="text-sm font-semibold text-[#1a2332]">团队配置说明</h3>
          <ol className="space-y-3 text-sm text-[#374151]">
            <li className="flex items-start gap-2">
              <span className="w-5 h-5 bg-[#3b82f6] text-white text-xs rounded-full flex items-center justify-center flex-shrink-0 mt-0.5">1</span>
              <span>
                访问{' '}
                <a
                  href="https://senseaudio.cn/api-platform/api-key"
                  target="_blank"
                  rel="noopener noreferrer"
                  className="text-[#3b82f6] hover:underline inline-flex items-center gap-1"
                >
                  SenseAudio API 平台 <ExternalLink className="w-3 h-3" />
                </a>
              </span>
            </li>
            <li className="flex items-start gap-2">
              <span className="w-5 h-5 bg-[#3b82f6] text-white text-xs rounded-full flex items-center justify-center flex-shrink-0 mt-0.5">2</span>
              <span>由管理员维护团队 Key，普通成员不需要申请或填写。</span>
            </li>
            <li className="flex items-start gap-2">
              <span className="w-5 h-5 bg-[#3b82f6] text-white text-xs rounded-full flex items-center justify-center flex-shrink-0 mt-0.5">3</span>
              <span>文本检测通过后可保存；录音未通过或待验证会单独说明，不影响文本配置保存。</span>
            </li>
            <li className="flex items-start gap-2">
              <span className="w-5 h-5 bg-[#3b82f6] text-white text-xs rounded-full flex items-center justify-center flex-shrink-0 mt-0.5">4</span>
              <span>沿用现有模型与地址。知识包、项目和周报的原页面与业务流程保持不变。</span>
            </li>
          </ol>

          <div className="pt-3 border-t border-[#f0f0ec]">
            <p className="text-xs text-[#6b7280]">
              API 服务由 SenseAudio（商汤科技）提供。检测连接可能产生少量模型用量。
            </p>
          </div>
        </CardContent>
      </Card>
    </div>
  );
}

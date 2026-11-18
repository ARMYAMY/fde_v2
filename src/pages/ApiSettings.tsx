import { useState } from 'react';
import { Link, Navigate } from 'react-router';
import { ArrowLeft, Key, Check, AlertTriangle, ExternalLink, RefreshCw, Globe } from 'lucide-react';
import { trpc } from '@/providers/trpc';
import { useAuth } from '@/hooks/useAuth';
import { useConfirm } from '@/components/common/AppConfirm';
import type { AiChecks } from '@contracts/aiService';
import { Card, CardContent } from '@/components/ui/card';
import { OpenJiuwenSettingsCard } from '@/components/settings/OpenJiuwenSettingsCard';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';

export default function ApiSettings() {
  const [apiKey, setApiKeyState] = useState('');
  const [baseUrl, setBaseUrl] = useState('');
  const [model, setModel] = useState('');
  const [modelInput, setModelInput] = useState('');
  const { isAdmin } = useAuth();
  const utils = trpc.useUtils();
  const confirmDialog = useConfirm();
  const settings = trpc.aiSettings.get.useQuery(undefined, { enabled: isAdmin, retry: false });
  const [message, setMessage] = useState('');
  const [checks, setChecks] = useState<AiChecks | null>(null);
  const [models, setModels] = useState<string[]>([]);
  const onError = (error: { message: string }) => setMessage(error.message);
  const save = trpc.aiSettings.save.useMutation({ onError, onSuccess(data) {
    utils.aiSettings.get.setData(undefined, data); void utils.aiSettings.status.invalidate();
    setApiKeyState(''); setChecks(data.checks); setMessage('团队配置已保存，新的请求将使用此配置。');
  } });
  const test = trpc.aiSettings.test.useMutation({ onError, onSuccess(data) { setChecks(data); setMessage('检测完成，尚未保存。'); } });
  const listModels = trpc.aiSettings.listModels.useMutation({
    onError,
    onSuccess(data) {
      setModels(data.models.map(m => m.id));
      setMessage(`已获取 ${data.models.length} 个模型（来自 ${data.baseUrl}）。`);
    },
  });
  const disable = trpc.aiSettings.disable.useMutation({ onError, onSuccess(data) {
    utils.aiSettings.get.setData(undefined, data); void utils.aiSettings.status.invalidate();
    setMessage('团队AI已停用，已发出的请求可能继续完成。');
  } });
  const hasKey = settings.data?.state === 'configured';
  const busy = save.isPending || test.isPending || disable.isPending || listModels.isPending;
  const shownChecks = checks || (!apiKey.trim() ? settings.data?.checks : null);

  const handleSave = () => {
    setMessage('');
    save.mutate({
      apiKey: apiKey || undefined,
      baseUrl: baseUrl || undefined,
      model: model || undefined,
      expectedVersion: settings.data!.version,
    });
  };

  const handleTest = () => {
    setMessage('');
    test.mutate({
      apiKey: apiKey || undefined,
      baseUrl: baseUrl || undefined,
      model: model || undefined,
      expectedVersion: settings.data!.version,
    });
  };

  const handleFetchModels = () => {
    setMessage('');
    setModels([]);
    listModels.mutate({
      apiKey: apiKey || undefined,
      baseUrl: baseUrl || undefined,
      expectedVersion: settings.data!.version,
    });
  };

  const handleClear = async () => {
    const confirmed = await confirmDialog({
      title: '停用团队 AI？',
      description: '停用后禁止新的模型调用，已发出的请求可能继续完成；已保存的数据保留。',
      confirmLabel: '确认停用',
      tone: 'danger',
      icon: AlertTriangle,
    });
    if (confirmed) disable.mutate({ expectedVersion: settings.data!.version });
  };

  // The manual fallback input syncs with the dropdown selection.
  const setModelValue = (value: string) => {
    setModel(value); setModelInput(value); setMessage(''); setChecks(null);
  };

  if (!isAdmin) return <Navigate to="/dashboard" replace />;

  const savedBaseUrl = settings.data?.baseUrl || '';
  const savedModel = settings.data?.model || '';
  const effectiveBaseUrl = baseUrl || savedBaseUrl;
  const effectiveModel = model || savedModel;

  return (
    <div className="space-y-6">
      <div className="flex items-center gap-3">
        <Link to="/customers" className="p-2 rounded-lg hover:bg-black/5 text-[#6b7280]">
          <ArrowLeft className="w-5 h-5" />
        </Link>
        <div>
          <h1 className="text-xl font-bold text-[#1a2332]">API 设置</h1>
          <p className="text-sm text-[#6b7280]">管理员统一配置 API 密钥、服务地址与模型，成员直接使用</p>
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

          {/* Base URL Input */}
          <div className="space-y-3">
            <label htmlFor="team-base-url" className="block text-sm font-medium text-[#374151]">
              服务地址（Base URL）
            </label>
            <div className="relative">
              <Globe className="absolute left-3 top-1/2 -translate-y-1/2 w-4 h-4 text-[#9ca3af]" />
              <input
                id="team-base-url"
                type="text"
                value={baseUrl}
                onChange={e => { setBaseUrl(e.target.value.trim()); setModels([]); setMessage(''); }}
                disabled={busy}
                placeholder={savedBaseUrl || 'https://token.sensetime.com/api'}
                className="w-full pl-10 pr-4 py-3 rounded-lg border border-[#e5e5e0] bg-white text-sm focus:outline-none focus:ring-2 focus:ring-[#3b82f6] focus:border-transparent"
              />
            </div>
            <p className="text-xs text-[#6b7280]">
              留空沿用当前地址{savedBaseUrl ? `（${savedBaseUrl}）` : ''}；填写后与 Key 一起检测保存。需兼容 OpenAI 接口（/v1/chat/completions）。
            </p>
          </div>

          {/* API Key Input */}
          <div className="space-y-3">
            <label htmlFor="team-api-key" className="block text-sm font-medium text-[#374151]">
              API Key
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

          {/* Model Selection */}
          <div className="space-y-3">
            <label className="block text-sm font-medium text-[#374151]">
              文本模型
            </label>
            <div className="flex gap-2">
              <div className="flex-1">
                {models.length > 0 ? (
                  <Select value={model || savedModel || undefined} onValueChange={setModelValue}>
                    <SelectTrigger id="team-model-select" disabled={busy} className="w-full">
                      <SelectValue placeholder="请选择模型" />
                    </SelectTrigger>
                    <SelectContent>
                      {models.map(m => (
                        <SelectItem key={m} value={m}>{m}</SelectItem>
                      ))}
                    </SelectContent>
                  </Select>
                ) : (
                  <input
                    id="team-model"
                    type="text"
                    value={modelInput}
                    onChange={e => { setModelInput(e.target.value); setModel(e.target.value.trim()); setChecks(null); setMessage(''); }}
                    disabled={busy}
                    placeholder={savedModel || 'qwen3.8-27b'}
                    className="w-full px-4 py-3 rounded-lg border border-[#e5e5e0] bg-white text-sm focus:outline-none focus:ring-2 focus:ring-[#3b82f6] focus:border-transparent"
                  />
                )}
              </div>
              <button
                onClick={handleFetchModels}
                disabled={busy || !settings.data}
                className="inline-flex items-center gap-2 px-4 py-2.5 border border-[#e5e5e0] text-[#6b7280] text-sm font-medium rounded-lg hover:bg-[#f5f5f0] transition-colors whitespace-nowrap"
              >
                <RefreshCw className={`w-4 h-4 ${listModels.isPending ? 'animate-spin' : ''}`} />
                {listModels.isPending ? '获取中…' : '获取模型列表'}
              </button>
            </div>
            <p className="text-xs text-[#6b7280]">
              点击「获取模型列表」从服务地址拉取可用模型；拉取失败可直接输入模型名。留空沿用当前模型{savedModel ? `（${savedModel}）` : ''}。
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
            <button disabled={busy || !settings.data} onClick={handleTest} className="inline-flex items-center gap-2 px-5 py-2.5 border border-[#e5e5e0] text-[#6b7280] text-sm font-medium rounded-lg hover:bg-[#f5f5f0] transition-colors">{test.isPending ? '检测中…' : '检测连接'}</button>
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
          <p className="text-xs text-[#6b7280]">当前生效：文本模型 {effectiveModel || '—'} · 服务地址 {effectiveBaseUrl || '—'}</p>
        </CardContent>
      </Card>

      {/* AI 中台配置（库配置优先、env 兜底；secret 密文） */}
      <OpenJiuwenSettingsCard isAdmin={isAdmin} />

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
                  href="https://token.sensetime.com"
                  target="_blank"
                  rel="noopener noreferrer"
                  className="text-[#3b82f6] hover:underline inline-flex items-center gap-1"
                >
                  SenseAudio API 平台 <ExternalLink className="w-3 h-3" />
                </a>
                ，也可改用其他兼容 OpenAI 接口的服务地址与 Key
              </span>
            </li>
            <li className="flex items-start gap-2">
              <span className="w-5 h-5 bg-[#3b82f6] text-white text-xs rounded-full flex items-center justify-center flex-shrink-0 mt-0.5">2</span>
              <span>由管理员维护团队 Key、服务地址与模型，普通成员不需要申请或填写。</span>
            </li>
            <li className="flex items-start gap-2">
              <span className="w-5 h-5 bg-[#3b82f6] text-white text-xs rounded-full flex items-center justify-center flex-shrink-0 mt-0.5">3</span>
              <span>文本检测通过后可保存；录音未通过或待验证会单独说明，不影响文本配置保存。</span>
            </li>
            <li className="flex items-start gap-2">
              <span className="w-5 h-5 bg-[#3b82f6] text-white text-xs rounded-full flex items-center justify-center flex-shrink-0 mt-0.5">4</span>
              <span>知识包、项目和周报的原页面与业务流程保持不变，仅切换调用的服务地址与模型。</span>
            </li>
          </ol>

          <div className="pt-3 border-t border-[#f0f0ec]">
            <p className="text-xs text-[#6b7280]">
              API 服务由 SenseAudio（商汤科技）提供。检测连接和获取模型列表可能产生少量模型用量。
            </p>
          </div>
        </CardContent>
      </Card>
    </div>
  );
}

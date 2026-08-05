import { useState, useEffect } from 'react';
import { Link } from 'react-router';
import { ArrowLeft, Key, Check, AlertTriangle, ExternalLink } from 'lucide-react';
import { getApiKey, setApiKey } from '@/lib/senseaudio';
import { Card, CardContent } from '@/components/ui/card';

export default function ApiSettings() {
  const [apiKey, setApiKeyState] = useState('');
  const [saved, setSaved] = useState(false);
  const [hasKey, setHasKey] = useState(false);

  useEffect(() => {
    const key = getApiKey();
    setApiKeyState(key);
    setHasKey(!!key);
  }, []);

  const handleSave = () => {
    setApiKey(apiKey);
    setHasKey(!!apiKey.trim());
    setSaved(true);
    setTimeout(() => setSaved(false), 2000);
  };

  const handleClear = () => {
    setApiKey('');
    setApiKeyState('');
    setHasKey(false);
    setSaved(true);
    setTimeout(() => setSaved(false), 2000);
  };

  return (
    <div className="space-y-6">
      <div className="flex items-center gap-3">
        <Link to="/customers" className="p-2 rounded-lg hover:bg-black/5 text-[#6b7280]">
          <ArrowLeft className="w-5 h-5" />
        </Link>
        <div>
          <h1 className="text-xl font-bold text-[#1a2332]">API 设置</h1>
          <p className="text-sm text-[#6b7280]">配置 SenseAudio API 密钥</p>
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
                  <p className="text-sm font-medium text-green-800">API Key 已配置</p>
                  <p className="text-xs text-green-600">可以开始使用录音处理功能</p>
                </div>
              </>
            ) : (
              <>
                <AlertTriangle className="w-5 h-5 text-orange-600" />
                <div>
                  <p className="text-sm font-medium text-orange-800">API Key 未配置</p>
                  <p className="text-xs text-orange-600">请先配置 API Key 才能使用录音处理功能</p>
                </div>
              </>
            )}
          </div>

          {/* API Key Input */}
          <div className="space-y-3">
            <label className="block text-sm font-medium text-[#374151]">
              SenseAudio API Key
            </label>
            <div className="relative">
              <Key className="absolute left-3 top-1/2 -translate-y-1/2 w-4 h-4 text-[#9ca3af]" />
              <input
                type="password"
                value={apiKey}
                onChange={e => {
                  setApiKeyState(e.target.value);
                  setSaved(false);
                }}
                placeholder="sk-xxxxxxxxxxxxxxxx"
                className="w-full pl-10 pr-4 py-3 rounded-lg border border-[#e5e5e0] bg-white text-sm focus:outline-none focus:ring-2 focus:ring-[#3b82f6] focus:border-transparent"
              />
            </div>
            <p className="text-xs text-[#6b7280]">
              API Key 仅存储在您的浏览器本地，不会上传到任何服务器。
            </p>
          </div>

          {/* Actions */}
          <div className="flex gap-3">
            <button
              onClick={handleSave}
              className="inline-flex items-center gap-2 px-5 py-2.5 bg-[#3b82f6] text-white text-sm font-medium rounded-lg hover:bg-[#2563eb] transition-colors"
            >
              {saved ? <Check className="w-4 h-4" /> : null}
              {saved ? '已保存' : '保存'}
            </button>
            {hasKey && (
              <button
                onClick={handleClear}
                className="inline-flex items-center gap-2 px-5 py-2.5 border border-[#e5e5e0] text-[#6b7280] text-sm font-medium rounded-lg hover:bg-[#f5f5f0] transition-colors"
              >
                清除
              </button>
            )}
          </div>
        </CardContent>
      </Card>

      {/* Help */}
      <Card>
        <CardContent className="p-6 space-y-4">
          <h3 className="text-sm font-semibold text-[#1a2332]">如何获取 API Key</h3>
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
              <span>注册或登录您的账号</span>
            </li>
            <li className="flex items-start gap-2">
              <span className="w-5 h-5 bg-[#3b82f6] text-white text-xs rounded-full flex items-center justify-center flex-shrink-0 mt-0.5">3</span>
              <span>在控制台创建应用并获取 API Key</span>
            </li>
            <li className="flex items-start gap-2">
              <span className="w-5 h-5 bg-[#3b82f6] text-white text-xs rounded-full flex items-center justify-center flex-shrink-0 mt-0.5">4</span>
              <span>将 API Key 复制到上方输入框并保存</span>
            </li>
          </ol>

          <div className="pt-3 border-t border-[#f0f0ec]">
            <p className="text-xs text-[#6b7280]">
              API 服务由 SenseAudio（商汤科技）提供。使用前请确保您已了解相关计费规则。
            </p>
          </div>
        </CardContent>
      </Card>
    </div>
  );
}

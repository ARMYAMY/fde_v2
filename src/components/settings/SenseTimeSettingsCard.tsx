import { useState } from "react";
import { Cloud, Loader2, RefreshCw, ShieldCheck, Sparkles } from "lucide-react";
import type { AiChecks } from "@contracts/aiService";
import { trpc } from "@/providers/trpc";
import { cn } from "@/lib/utils";
import { presetIconSvg } from "@/components/icons/presetIcons";
import { checkIconSvg } from "@/components/icons/simpleIcons";
import { iconGlyph } from "./glyph";
import {
  AiChecksStrip,
  settingsDangerButton,
  settingsInputClass,
  settingsOutlineButton,
  settingsPrimaryButton,
  SettingsSectionTitle,
  SettingsStatusBadge,
  type SettingsBadgeTone,
} from "./settingsUi";

type Props = { isAdmin: boolean };

/**
 * AI 中台「设置」Tab 的商汤（SenseAudio）分区：
 * 知识包生成、周报与录音转写直连这套 OpenAI 兼容 API；openJiuwen 调用失败时也回落到这里。
 * Key 加密落库、不回显；检测与保存都由服务端真实调用，检测失败不覆盖原配置。
 */
export function SenseTimeSettingsCard({ isAdmin }: Props) {
  const utils = trpc.useUtils();
  const settings = trpc.aiSettings.get.useQuery(undefined, { enabled: isAdmin, retry: false });

  const [apiKey, setApiKey] = useState("");
  const [baseUrl, setBaseUrl] = useState("");
  const [model, setModel] = useState("");
  const [checks, setChecks] = useState<AiChecks | null>(null);
  const [models, setModels] = useState<string[]>([]);
  const [message, setMessage] = useState("");
  const [messageTone, setMessageTone] = useState<"ok" | "error">("ok");

  const notify = (tone: "ok" | "error", text: string) => { setMessageTone(tone); setMessage(text); };
  const onError = (error: { message: string }) => notify("error", error.message);

  const save = trpc.aiSettings.save.useMutation({
    onError,
    onSuccess(data) {
      utils.aiSettings.get.setData(undefined, data);
      void utils.aiSettings.status.invalidate();
      setApiKey(""); setBaseUrl(""); setModel(""); setChecks(data.checks);
      notify("ok", "团队配置已保存，新的请求立即使用此配置。");
    },
  });
  const test = trpc.aiSettings.test.useMutation({
    onError,
    onSuccess(data) { setChecks(data); notify("ok", "检测完成：当前填写值可用，尚未保存。"); },
  });
  const listModels = trpc.aiSettings.listModels.useMutation({
    onError,
    onSuccess(data) {
      setModels(data.models.map(m => m.id));
      notify("ok", `已获取 ${data.models.length} 个模型（来自 ${data.baseUrl}）。`);
    },
  });
  const disable = trpc.aiSettings.disable.useMutation({
    onError,
    onSuccess(data) {
      utils.aiSettings.get.setData(undefined, data);
      void utils.aiSettings.status.invalidate();
      notify("ok", "团队 AI 已停用：知识包/周报与中台兜底暂停，配置保留。");
    },
  });

  if (!isAdmin) return null;

  const data = settings.data;
  const busy = save.isPending || test.isPending || disable.isPending || listModels.isPending;
  const state = settings.error ? "error" : (data?.state ?? "unconfigured");
  const hasKey = !!data?.hasKey;
  const shownChecks = checks ?? data?.checks ?? null;

  const stateBadge: { tone: SettingsBadgeTone; text: string } =
    state === "configured"
      ? { tone: "ok", text: "已配置 · 团队共用 Key" }
      : state === "disabled"
        ? { tone: "warning", text: "已停用 · 知识包/周报不可用" }
        : state === "error"
          ? { tone: "error", text: "配置读取异常" }
          : { tone: "warning", text: "未配置 · AI 入口不可用" };

  const effectiveBaseUrl = data?.baseUrl || "";
  const effectiveModel = data?.model || "";

  const handleSave = () => {
    if (!data) return;
    if (!hasKey && !apiKey.trim()) { notify("error", "首次配置需要填写 API Key。"); return; }
    setMessage("");
    save.mutate({
      apiKey: apiKey.trim() || undefined,
      baseUrl: baseUrl.trim() || undefined,
      model: model.trim() || undefined,
      expectedVersion: data.version,
    });
  };

  const handleTest = () => {
    if (!data) return;
    if (!hasKey && !apiKey.trim()) { notify("error", "检测前需要填写 API Key（首次配置没有已保存的 Key 可用）。"); return; }
    setChecks(null); setMessage("");
    test.mutate({
      apiKey: apiKey.trim() || undefined,
      baseUrl: baseUrl.trim() || undefined,
      model: model.trim() || undefined,
      expectedVersion: data.version,
    });
  };

  const handleFetchModels = () => {
    if (!data) return;
    setModels([]); setMessage("");
    listModels.mutate({
      apiKey: apiKey.trim() || undefined,
      baseUrl: baseUrl.trim() || undefined,
      expectedVersion: data.version,
    });
  };

  const handleDisable = () => {
    if (!data) return;
    if (!window.confirm("停用后知识包、周报与录音转写不能调用，中台失败也不再回落商汤。已保存的数据保留，之后可重新检测保存启用。确认停用团队 AI？")) return;
    setMessage("");
    disable.mutate({ expectedVersion: data.version });
  };

  return (
    <div className="space-y-4">
      {/* 状态条：当前生效状态 + 保存 / 停用（与 openJiuwen 设置卡同构） */}
      <section aria-label="商汤状态" className="quote-v3-rise rounded-2xl border border-zinc-200/80 bg-white px-5 py-4 shadow-xs">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="flex items-center gap-2.5">
            <span className="flex size-9 items-center justify-center rounded-lg bg-red-50 text-red-600 ring-1 ring-red-100">
              <Cloud className="size-4.5" aria-hidden />
            </span>
            <div>
              <h3 className="text-sm font-semibold text-zinc-900">商汤 API（知识包直连 · 中台兜底）</h3>
              <p className="text-xs text-zinc-500">兼容 OpenAI 接口；团队共用一份配置，成员不需要填写 Key</p>
            </div>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <SettingsStatusBadge tone={stateBadge.tone} text={stateBadge.text} />
            <button type="button" onClick={handleSave} disabled={busy || !data} className={settingsPrimaryButton}>
              {save.isPending ? <Loader2 className="size-4 animate-spin" aria-hidden /> : <ShieldCheck className="size-4" aria-hidden />}
              检测并保存
            </button>
            {state !== "disabled" && (
              <button type="button" onClick={handleDisable} disabled={busy || !data} className={settingsDangerButton}>
                {disable.isPending ? <Loader2 className="size-4 animate-spin" aria-hidden /> : null}
                停用
              </button>
            )}
          </div>
        </div>
        {message && (
          <p role={messageTone === "ok" ? "status" : "alert"} className={cn("mt-3 text-xs leading-5", messageTone === "ok" ? "text-zinc-600" : "text-red-700")}>
            {message}
          </p>
        )}
        {settings.error && (
          <p role="alert" className="mt-3 text-xs leading-5 text-red-700">
            {settings.error.message}
          </p>
        )}
      </section>

      {/* 接入参数：团队共用一份，成员无感 */}
      <section aria-label="商汤接入参数" className="quote-v3-rise rounded-2xl border border-zinc-200/80 bg-white p-5 shadow-xs">
        <SettingsSectionTitle icon={iconGlyph(presetIconSvg.settings)} title="接入参数" note="服务地址、Key 与文本模型保存在本系统数据库；留空沿用当前值" />
        <details className="mt-3 rounded-xl border border-zinc-200 bg-zinc-50/40 px-4 py-3">
          <summary className="cursor-pointer select-none text-xs leading-5 text-zinc-600">
            当前：<span className="text-zinc-800">{effectiveBaseUrl || "未配置"}</span>
            <span className="text-zinc-400"> · {effectiveModel || "默认模型"} · Key {hasKey ? "已保存" : "未设置"}（点击展开修改）</span>
          </summary>
        <div className="mt-3 grid gap-4 sm:grid-cols-2">
          <div className="space-y-1.5">
            <label htmlFor="st-base-url" className="block text-sm font-medium text-zinc-700">服务地址（Base URL）</label>
            <input id="st-base-url" type="text" value={baseUrl} onChange={e => { setBaseUrl(e.target.value); setModels([]); setMessage(""); }}
              disabled={busy} placeholder={effectiveBaseUrl || "https://token.sensetime.com/api"} className={settingsInputClass} />
            <p className="text-[11px] leading-4 text-zinc-500">留空沿用当前地址{effectiveBaseUrl ? `（${effectiveBaseUrl}）` : ""}；需兼容 /v1/chat/completions。</p>
          </div>
          <div className="space-y-1.5">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <label htmlFor="st-api-key" className="block text-sm font-medium text-zinc-700">API Key</label>
              {hasKey && <span className="rounded bg-zinc-100 px-1.5 py-0.5 text-[10px] font-medium text-zinc-500">已保存，留空不改动</span>}
            </div>
            <input id="st-api-key" type="password" value={apiKey} onChange={e => { setApiKey(e.target.value); setChecks(null); setMessage(""); }}
              autoComplete="new-password" disabled={busy}
              placeholder={hasKey ? "填写新值即替换；留空沿用已保存的 Key" : "尚未保存，请填写团队 API Key"}
              className={settingsInputClass} />
            <p className="text-[11px] leading-4 text-zinc-500">密钥加密保存，页面与接口都不回显明文。</p>
          </div>
          <div className="space-y-1.5 sm:col-span-2">
            <label htmlFor="st-model" className="block text-sm font-medium text-zinc-700">文本模型</label>
            <div className="flex flex-wrap gap-2">
              <input id="st-model" type="text" list="st-model-options" value={model}
                onChange={e => { setModel(e.target.value); setChecks(null); setMessage(""); }}
                disabled={busy} placeholder={effectiveModel || "qwen3.8-27b"}
                className={cn(settingsInputClass, "sm:max-w-xs")} />
              <datalist id="st-model-options">
                {models.map(m => <option key={m} value={m} />)}
              </datalist>
              <button type="button" onClick={handleFetchModels} disabled={busy || !data} className={settingsOutlineButton}>
                {listModels.isPending ? <Loader2 className="size-4 animate-spin" aria-hidden /> : <RefreshCw className="size-4" aria-hidden />}
                {listModels.isPending ? "获取中…" : "获取模型列表"}
              </button>
            </div>
            <p className="text-[11px] leading-4 text-zinc-500">留空沿用当前模型{effectiveModel ? `（${effectiveModel}）` : ""}；拉取失败可直接输入模型名。</p>
          </div>
        </div>
        </details>
      </section>

      {/* 连通性检测：按当前填写值真实调用，只验证不落库 */}
      <section aria-label="商汤连通性检测" className="quote-v3-rise rounded-2xl border border-zinc-200/80 bg-white p-5 shadow-xs">
        <SettingsSectionTitle icon={iconGlyph(checkIconSvg)} title="连通性检测" note="按上方当前填写值真实调用文本与录音接口；只验证，不保存" />
        <div className="mt-4 flex flex-wrap items-center gap-2">
          <button type="button" onClick={handleTest} disabled={busy || !data} className={settingsOutlineButton}>
            {test.isPending ? <Loader2 className="size-4 animate-spin" aria-hidden /> : <Sparkles className="size-4" aria-hidden />}
            检测连接
          </button>
          {data?.checkedAt && <span className="text-[11px] text-zinc-400">上次保存时检测：{new Date(data.checkedAt).toLocaleString()}</span>}
        </div>
        {shownChecks && (
          <div className="mt-3 rounded-lg border border-zinc-200 bg-zinc-50/60 px-3 py-2.5">
            <AiChecksStrip checks={shownChecks} />
          </div>
        )}
        <div className="mt-3 flex flex-wrap items-center justify-between gap-2 border-t border-zinc-100 pt-3">
          <p className="text-[11px] leading-4 text-zinc-400">
            当前生效：文本模型 {effectiveModel || "—"} · 录音模型 {data?.audioModel || "—"}
          </p>
          <a href="https://token.sensetime.com" target="_blank" rel="noopener noreferrer" className="text-[11px] font-medium text-zinc-500 underline-offset-2 hover:text-red-600 hover:underline">
            SenseAudio API 平台 ↗
          </a>
        </div>
      </section>
    </div>
  );
}

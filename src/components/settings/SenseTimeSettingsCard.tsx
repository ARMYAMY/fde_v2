import { useState } from "react";
import { AlertTriangle, CheckCircle2, Cloud, Loader2, MoreHorizontal, Power, RefreshCw, ShieldCheck, Sparkles } from "lucide-react";
import type { AiChecks } from "@contracts/aiService";
import { trpc } from "@/providers/trpc";
import { cn } from "@/lib/utils";
import {
  AiChecksStrip,
  settingsCardClass as cardClass,
  settingsInputClass,
  settingsMoreButtonClass as moreButtonClass,
  settingsOutlineButton,
  settingsPrimaryButton,
  settingsTextActionClass as textActionClass,
  SettingsSectionHeading,
  SettingsStatusBadge,
  type SettingsBadgeTone,
} from "./settingsUi";
import { useConfirm } from "@/components/common/AppConfirm";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";

type Props = { isAdmin: boolean };

/**
 * AI 中台「设置」Tab 的商汤（SenseAudio）兜底卡：
 * 知识包生成、周报与录音转写直连这套 OpenAI 兼容 API；openJiuwen 调用失败时也回落到这里。
 * 与主链路卡同构：状态 / 健康 / 接入参数收在一张卡里，参数默认摘要、低频才展开编辑；
 * Key 加密落库、不回显；检测与保存都由服务端真实调用，检测失败不覆盖原配置。
 */
export function SenseTimeSettingsCard({ isAdmin }: Props) {
  const utils = trpc.useUtils();
  const confirmDialog = useConfirm();
  const settings = trpc.aiSettings.get.useQuery(undefined, { enabled: isAdmin, retry: false });

  const [apiKey, setApiKey] = useState("");
  const [baseUrl, setBaseUrl] = useState("");
  const [model, setModel] = useState("");
  // null = 跟随已保存配置；编辑期间用户可显式切换开启/关闭。
  const [thinking, setThinking] = useState<boolean | null>(null);
  const [checks, setChecks] = useState<AiChecks | null>(null);
  const [models, setModels] = useState<string[]>([]);
  const [message, setMessage] = useState("");
  const [messageTone, setMessageTone] = useState<"ok" | "error">("ok");
  // null = 跟随状态：首次没有 Key 时默认展开，已配置时默认收起；用户点「编辑 / 取消」后以用户选择为准。
  const [editingParams, setEditingParams] = useState<boolean | null>(null);

  const notify = (tone: "ok" | "error", text: string) => { setMessageTone(tone); setMessage(text); };
  const onError = (error: { message: string }) => notify("error", error.message);

  const save = trpc.aiSettings.save.useMutation({
    onError,
    onSuccess(data) {
      utils.aiSettings.get.setData(undefined, data);
      void utils.aiSettings.status.invalidate();
      setApiKey(""); setBaseUrl(""); setModel(""); setThinking(null); setChecks(data.checks);
      setEditingParams(false);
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
  const paramsOpen = editingParams ?? (!!data && !data.hasKey);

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
  const effectiveThinking = data?.thinkingEnabled ?? true;
  const thinkingValue = thinking ?? effectiveThinking;

  const handleSave = () => {
    if (!data) return;
    if (!hasKey && !apiKey.trim()) { notify("error", "首次配置需要填写 API Key。"); return; }
    setMessage("");
    save.mutate({
      apiKey: apiKey.trim() || undefined,
      baseUrl: baseUrl.trim() || undefined,
      model: model.trim() || undefined,
      thinkingEnabled: thinkingValue,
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
      thinkingEnabled: thinkingValue,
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

  const handleDisable = async () => {
    if (!data) return;
    const confirmed = await confirmDialog({
      title: "停用团队 AI？",
      description: "停用后知识包、周报与录音转写不能调用，中台失败也不再回落商汤；已保存的数据保留，可重新检测保存启用。",
      confirmLabel: "确认停用",
      tone: "danger",
    });
    if (!confirmed) return;
    setMessage("");
    disable.mutate({ expectedVersion: data.version });
  };

  // 取消编辑：清空未保存输入，回到服务器上的当前值。
  const resetParams = () => {
    setApiKey(""); setBaseUrl(""); setModel(""); setThinking(null); setModels([]); setChecks(null);
    setMessage("");
    setEditingParams(false);
  };

  return (
    <section aria-label="商汤 API 兜底链路" className={cardClass}>
      <header className="flex flex-col gap-3 px-5 py-4 sm:flex-row sm:items-start sm:justify-between">
        <div className="flex min-w-0 items-start gap-2.5">
          <span className="mt-0.5 flex size-9 shrink-0 items-center justify-center rounded-lg bg-red-50 text-red-600 ring-1 ring-red-100">
            <Cloud className="size-4.5" aria-hidden />
          </span>
          <div className="min-w-0">
            <div className="flex flex-wrap items-center gap-2">
              <h2 className="text-sm font-semibold text-zinc-900">商汤 API（SenseAudio）</h2>
              <SettingsStatusBadge tone={stateBadge.tone} text={stateBadge.text} />
            </div>
            <p className="mt-0.5 text-[11px] leading-4 text-zinc-500">兜底链路 · 知识包、周报与录音转写直连；openJiuwen 失败时自动回落</p>
          </div>
        </div>
        <div className="flex shrink-0 items-center gap-1.5">
          <button type="button" onClick={handleSave} disabled={busy || !data} className={settingsPrimaryButton}>
            {save.isPending ? <Loader2 className="size-4 animate-spin" aria-hidden /> : <ShieldCheck className="size-4" aria-hidden />}
            检测并保存
          </button>
          <DropdownMenu>
            <DropdownMenuTrigger asChild>
              <button type="button" aria-label="更多操作" disabled={busy || !data} className={moreButtonClass}>
                {disable.isPending ? <Loader2 className="size-4 animate-spin" aria-hidden /> : <MoreHorizontal className="size-4" aria-hidden />}
              </button>
            </DropdownMenuTrigger>
            <DropdownMenuContent align="end" className="min-w-48">
              <DropdownMenuItem onSelect={handleTest} className="gap-2 text-[13px]">
                <Sparkles className="size-4 text-zinc-400" aria-hidden />
                仅检测当前填写值
              </DropdownMenuItem>
              {state !== "disabled" && (
                <DropdownMenuItem
                  onSelect={() => { void handleDisable(); }}
                  className="gap-2 text-[13px] text-red-700 focus:bg-red-50 focus:text-red-700"
                >
                  <Power className="size-4" aria-hidden />
                  停用团队 AI
                </DropdownMenuItem>
              )}
            </DropdownMenuContent>
          </DropdownMenu>
        </div>
      </header>

      <div className="border-t border-zinc-100 px-5 py-2.5">
        {test.isPending ? (
          <p className="flex items-center gap-1.5 text-[11px] text-zinc-500">
            <Loader2 className="size-3.5 animate-spin" aria-hidden />
            正在真实调用文本与录音接口…
          </p>
        ) : shownChecks ? (
          <div className="flex flex-col gap-1 sm:flex-row sm:items-start sm:justify-between">
            <div className="min-w-0 flex-1">
              <AiChecksStrip checks={shownChecks} />
            </div>
            {data?.checkedAt && (
              <span className="text-[11px] tabular-nums text-zinc-400 sm:ml-auto sm:shrink-0">检测于 {new Date(data.checkedAt).toLocaleString()}</span>
            )}
          </div>
        ) : (
          <p className="text-[11px] leading-4 text-zinc-500">
            尚未检测：点「检测并保存」会先真实调用文本与录音接口，通过后才写入配置。
          </p>
        )}
      </div>

      {(message || settings.error) && (
        <div className="border-t border-zinc-100 px-5 py-2.5">
          <p
            role={messageTone === "ok" && !settings.error ? "status" : "alert"}
            className={cn("flex items-start gap-1.5 text-xs leading-5", messageTone === "ok" && !settings.error ? "text-zinc-600" : "text-red-700")}
          >
            {messageTone === "ok" && !settings.error
              ? <CheckCircle2 className="mt-0.5 size-3.5 shrink-0 text-zinc-500" aria-hidden />
              : <AlertTriangle className="mt-0.5 size-3.5 shrink-0 text-red-500" aria-hidden />}
            {settings.error ? settings.error.message : message}
          </p>
        </div>
      )}

      <div className="border-t border-zinc-100 px-5 py-4">
        <SettingsSectionHeading
          title="接入参数"
          note={paramsOpen ? "留空沿用已保存值，填写即覆盖；Key 加密保存、不回显" : "团队共用一份配置；修改会影响知识包、周报与中台兜底"}
          action={paramsOpen
            ? <button type="button" onClick={resetParams} className={textActionClass}>取消编辑</button>
            : <button type="button" onClick={() => setEditingParams(true)} className={textActionClass}>编辑</button>}
        />

        {paramsOpen ? (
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
            <div className="space-y-1.5 sm:col-span-2">
              <span className="block text-sm font-medium text-zinc-700">深度思考</span>
              <div role="group" aria-label="深度思考开关" className="inline-flex rounded-lg border border-zinc-200 bg-white p-0.5">
                {([["开启", true], ["关闭", false]] as const).map(([label, value]) => {
                  const active = thinkingValue === value;
                  return (
                    <button
                      key={label}
                      type="button"
                      aria-pressed={active}
                      disabled={busy}
                      onClick={() => { setThinking(value); setChecks(null); setMessage(""); }}
                      className={cn(
                        "rounded-[7px] px-4 py-1.5 text-xs font-medium transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-red-200 disabled:cursor-not-allowed disabled:opacity-60",
                        active ? "bg-red-50 text-red-700 ring-1 ring-red-200" : "text-zinc-600 hover:bg-zinc-50"
                      )}
                    >
                      {label}
                    </button>
                  );
                })}
              </div>
              <p className="text-[11px] leading-4 text-zinc-500">
                关闭后请求不再生成思考过程，首字更快、用量更省；检测与业务调用都按此开关真实下发。
                是否可关闭取决于模型本身（sensenova-6.8-flash 会忽略该参数）。
              </p>
            </div>
          </div>
        ) : (
          <dl className="mt-3 grid gap-x-8 gap-y-1.5 rounded-xl border border-zinc-200 bg-zinc-50/50 px-4 py-3 sm:grid-cols-2">
            {[
              ["服务地址", effectiveBaseUrl || "—"],
              ["API Key", hasKey ? "已保存（不回显）" : "未保存"],
              ["文本模型", effectiveModel || "—"],
              ["深度思考", effectiveThinking ? "开启" : "关闭"],
              ["录音模型", data?.audioModel || "—"],
            ].map(([label, value]) => (
              <div key={label} className="grid grid-cols-[5.5rem_minmax(0,1fr)] items-baseline gap-3">
                <dt className="text-[11px] text-zinc-500">{label}</dt>
                <dd className="truncate font-mono text-[11.5px] text-zinc-800">{value}</dd>
              </div>
            ))}
          </dl>
        )}
      </div>

      <div className="flex flex-wrap items-center justify-between gap-2 border-t border-zinc-100 px-5 py-2.5">
        <p className="text-[11px] leading-4 text-zinc-400">
          当前生效：文本模型 {effectiveModel || "—"} · 深度思考 {effectiveThinking ? "开启" : "关闭"} · 录音模型 {data?.audioModel || "—"}
        </p>
        <a href="https://token.sensetime.com" target="_blank" rel="noopener noreferrer" className="text-[11px] font-medium text-zinc-500 underline-offset-2 hover:text-red-600 hover:underline">
          SenseAudio API 平台 ↗
        </a>
      </div>
    </section>
  );
}

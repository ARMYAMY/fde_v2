import { useState } from "react";
import {
  AlertTriangle,
  ArrowDown,
  ArrowUp,
  CheckCircle2,
  ChevronRight,
  Cloud,
  Layers,
  Loader2,
  MoreHorizontal,
  Plus,
  Power,
  RefreshCw,
  ShieldCheck,
  Sparkles,
  Trash2,
} from "lucide-react";
import type { AiEndpointChecks } from "@contracts/aiService";
import { trpc } from "@/providers/trpc";
import { cn } from "@/lib/utils";
import {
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

type Props = { isAdmin: boolean; maintainer?: boolean };

/** 编辑态的一行连接：与 contracts 的 aiEndpointInputSchema 字段一一对应。 */
type EndpointRowDraft = {
  /** 行内稳定 key；服务端 ID 缺失（新连接）时用本地 key。 */
  key: string;
  id: number | null;
  label: string;
  baseUrl: string;
  apiKey: string;
  hasKey: boolean;
  model: string;
  fallbackModel: string;
  enabled: boolean;
  checks: AiEndpointChecks | null;
  checkedAt: string | null;
  models: string[];
};

type EndpointView = {
  id: number | null;
  label: string;
  baseUrl: string;
  hasKey: boolean;
  model: string;
  fallbackModel: string;
  enabled: boolean;
  checks: AiEndpointChecks | null;
  checkedAt: string | null;
};

function rowsFromServer(endpoints: EndpointView[]): EndpointRowDraft[] {
  return endpoints.map(endpoint => ({
    key: endpoint.id ? `saved-${endpoint.id}` : "legacy",
    id: endpoint.id,
    label: endpoint.label,
    baseUrl: endpoint.baseUrl,
    apiKey: "",
    hasKey: endpoint.hasKey,
    model: endpoint.model,
    fallbackModel: endpoint.fallbackModel,
    enabled: endpoint.enabled,
    checks: endpoint.checks,
    checkedAt: endpoint.checkedAt,
    models: [],
  }));
}

const MAX_ENDPOINTS = 5;

function rowRank(index: number) {
  return index === 0 ? "首选连接" : `兜底 ${index}`;
}

/** 一行检测结果：首选/兜底各一项，未通过一律品牌红。 */
function EndpointChecksLine({ checks }: { checks: AiEndpointChecks | null }) {
  if (!checks) return <span className="text-[11px] text-zinc-400">未检测</span>;
  const items = [
    { label: "首选", check: checks.primary },
    ...(checks.fallback ? [{ label: "兜底", check: checks.fallback }] : []),
  ];
  return (
    <span className="inline-flex flex-wrap items-center gap-x-3 gap-y-1">
      {items.map(({ label, check }) => {
        const passed = check.state === "passed";
        return (
          <span
            key={label}
            className={cn(
              "inline-flex items-center gap-1 text-[11px]",
              passed ? "text-zinc-600" : "text-red-600"
            )}
            title={check.message}
          >
            {passed ? (
              <CheckCircle2 className="size-3 shrink-0 text-zinc-500" aria-hidden />
            ) : (
              <AlertTriangle className="size-3 shrink-0 text-red-500" aria-hidden />
            )}
            {label}
          </span>
        );
      })}
    </span>
  );
}

/**
 * AI 中台「设置」Tab 的模型接入卡：
 * 多连接（首选连接 → 兜底连接）+ 每条连接的首选/兜底模型，调用失败按链路自动切换。
 * 同构沿用主链路卡：状态/健康/参数收在一张卡，参数默认摘要、低频才展开编辑；
 * Key 加密落库、不回显；保存由服务端真实调用验证，全部不通才拒绝覆盖原配置。
 */
export function SenseTimeSettingsCard({ isAdmin, maintainer = false }: Props) {
  const utils = trpc.useUtils();
  const confirmDialog = useConfirm();
  const settings = trpc.aiSettings.get.useQuery(undefined, { enabled: isAdmin || maintainer, retry: false });

  /**
   * 草稿只记「相对哪个服务端版本」：版本一变（保存成功/他人修改）就自动回到服务端数据，
   * 既不用在 effect 里补 setState，也不会把旧草稿盖到新配置上。
   */
  const [draft, setDraft] = useState<{ version: number; rows: EndpointRowDraft[] } | null>(null);
  const [thinkingDraft, setThinkingDraft] = useState<{ version: number; value: boolean } | null>(null);
  const [editing, setEditing] = useState(false);
  const [rowBusy, setRowBusy] = useState<string | null>(null);
  const [message, setMessage] = useState("");
  const [messageTone, setMessageTone] = useState<"ok" | "error">("ok");

  const notify = (tone: "ok" | "error", text: string) => {
    setMessageTone(tone);
    setMessage(text);
  };

  const save = trpc.aiSettings.endpointsSave.useMutation({
    onSuccess(data) {
      utils.aiSettings.get.setData(undefined, data);
      void utils.aiSettings.status.invalidate();
      setDraft(null);
      setThinkingDraft(null);
      setEditing(false);
      notify("ok", "配置已保存：新的调用立即按「首选 → 兜底」顺序生效。");
    },
    onError(error) {
      notify("error", error.message);
    },
  });
  const disable = trpc.aiSettings.disable.useMutation({
    onSuccess(data) {
      utils.aiSettings.get.setData(undefined, data);
      void utils.aiSettings.status.invalidate();
      notify("ok", "团队 AI 已停用：知识包/周报与录音转写暂停，中台不再回落到本链路；配置保留。");
    },
    onError(error) {
      notify("error", error.message);
    },
  });
  const testOne = trpc.aiSettings.endpointTest.useMutation();
  const fetchModels = trpc.aiSettings.endpointModels.useMutation();

  if (!isAdmin && !maintainer) return null;

  const data = settings.data;
  const serverRows = data ? rowsFromServer(data.endpoints) : [];
  // 草稿版本与服务端一致才用草稿，否则一律以服务端为准。
  const list = draft && data && draft.version === data.version ? draft.rows : serverRows;
  const setList = (updater: (current: EndpointRowDraft[]) => EndpointRowDraft[]) =>
    setDraft(current => ({
      version: data?.version ?? 0,
      rows: updater(current && data && current.version === data.version ? current.rows : serverRows),
    }));
  const busy = save.isPending || disable.isPending;
  const state = settings.error ? "error" : data?.state ?? "unconfigured";
  const thinkingValue =
    thinkingDraft && data && thinkingDraft.version === data.version
      ? thinkingDraft.value
      : data?.thinkingEnabled ?? true;
  const locked = maintainer && (state !== "configured" || list.some(row => row.id === null));
  const enabledCount = list.filter(row => row.enabled).length;

  const stateBadge: { tone: SettingsBadgeTone; text: string } =
    state === "configured"
      ? { tone: "ok", text: `已配置 · ${enabledCount || 1} 个连接` }
      : state === "disabled"
        ? { tone: "warning", text: "已停用 · AI 入口不可用" }
        : state === "error"
          ? { tone: "error", text: "配置读取异常" }
          : { tone: "warning", text: "未配置 · AI 入口不可用" };

  const updateRow = (key: string, patch: Partial<EndpointRowDraft>) =>
    setList(current => current.map(row => (row.key === key ? { ...row, ...patch } : row)));

  const addRow = () => {
    setEditing(true);
    setList(current => [
      ...current,
      {
        key: `new-${Date.now()}`,
        id: null,
        label: `备用连接 ${current.length + 1}`,
        baseUrl: "",
        apiKey: "",
        hasKey: false,
        model: "",
        fallbackModel: "",
        enabled: true,
        checks: null,
        checkedAt: null,
        models: [],
      },
    ]);
  };

  const removeRow = (key: string) =>
    setList(current => current.filter(row => row.key !== key));

  const moveRow = (index: number, direction: -1 | 1) =>
    setList(current => {
      const next = [...current];
      const target = index + direction;
      if (target < 0 || target >= next.length) return next;
      [next[index], next[target]] = [next[target], next[index]];
      return next;
    });

  const endpointPayload = (row: EndpointRowDraft) => ({
    ...(row.id ? { id: row.id } : {}),
    label: row.label,
    baseUrl: row.baseUrl,
    ...(row.apiKey.trim() ? { apiKey: row.apiKey.trim() } : {}),
    model: row.model,
    fallbackModel: row.fallbackModel,
    enabled: row.enabled,
  });

  const handleSave = () => {
    if (!data) return;
    if (!list.length) {
      notify("error", "至少保留一条连接。");
      return;
    }
    const missingKey = list.find(row => row.enabled && !row.hasKey && !row.apiKey.trim());
    if (missingKey) {
      notify("error", `连接「${missingKey.label || "未命名"}」需要填写 API Key。`);
      return;
    }
    if (!enabledCount) {
      notify("error", "至少保留一条启用的连接。");
      return;
    }
    setMessage("");
    save.mutate({
      expectedVersion: data.version,
      thinkingEnabled: thinkingValue,
      endpoints: list.map(endpointPayload),
    });
  };

  const applyChecks = (key: string, checks: AiEndpointChecks) =>
    setList(current =>
      current.map(row =>
        row.key === key
          ? { ...row, checks, checkedAt: new Date().toISOString() }
          : row
      )
    );

  const handleTestRow = async (row: EndpointRowDraft) => {
    if (!data) return;
    setMessage("");
    setRowBusy(row.key);
    try {
      const checks = await testOne.mutateAsync({
        endpoint: endpointPayload(row),
        thinkingEnabled: thinkingValue,
        expectedVersion: data.version,
      });
      applyChecks(row.key, checks);
      notify(
        "ok",
        checks.primary.state === "passed"
          ? `连接「${row.label || "未命名"}」检测通过${checks.fallback ? "（含兜底模型）" : ""}，尚未保存。`
          : `连接「${row.label || "未命名"}」首选模型未通过：${checks.primary.message}。`
      );
    } catch (error) {
      notify("error", (error as { message: string }).message);
    } finally {
      setRowBusy(null);
    }
  };

  const handleTestAll = async () => {
    if (!data) return;
    setMessage("");
    for (const row of list.filter(item => item.enabled)) {
      setRowBusy(row.key);
      try {
        const checks = await testOne.mutateAsync({
          endpoint: endpointPayload(row),
          thinkingEnabled: thinkingValue,
          expectedVersion: data.version,
        });
        applyChecks(row.key, checks);
      } catch (error) {
        notify("error", `连接「${row.label || "未命名"}」检测失败：${(error as { message: string }).message}`);
        setRowBusy(null);
        return;
      }
    }
    setRowBusy(null);
    notify("ok", "已逐条检测全部启用连接；结果见各连接状态，保存后才写入配置。");
  };

  const handleFetchModels = async (row: EndpointRowDraft) => {
    if (!data) return;
    if (!row.hasKey && !row.apiKey.trim()) {
      notify("error", "先填写 API Key，再获取模型列表。");
      return;
    }
    setRowBusy(row.key);
    try {
      const result = await fetchModels.mutateAsync({
        endpoint: {
          ...(row.id ? { id: row.id } : {}),
          baseUrl: row.baseUrl,
          ...(row.apiKey.trim() ? { apiKey: row.apiKey.trim() } : {}),
        },
        expectedVersion: data.version,
      });
      const ids = result.models.map(model => model.id);
      updateRow(row.key, { models: ids });
      // 首选模型为空时，顺手把目录里第一个填进去，省一次手抄。
      if (!row.model.trim() && ids[0]) updateRow(row.key, { model: ids[0] });
      notify("ok", `已获取 ${ids.length} 个模型（来自 ${result.baseUrl}）。`);
    } catch (error) {
      notify("error", (error as { message: string }).message);
    } finally {
      setRowBusy(null);
    }
  };

  const handleDisable = async () => {
    if (!data) return;
    const confirmed = await confirmDialog({
      title: "停用团队 AI？",
      description:
        "停用后知识包、周报与录音转写不能调用，中台失败也不再回落到这里；已保存的连接保留，可重新检测保存启用。",
      confirmLabel: "确认停用",
      tone: "danger",
    });
    if (!confirmed) return;
    setMessage("");
    disable.mutate({ expectedVersion: data.version });
  };

  const resetDraft = () => {
    setDraft(null);
    setThinkingDraft(null);
    setEditing(false);
    setMessage("");
  };

  return (
    <section aria-label="模型接口与兜底链路" className={cardClass}>
      <header className="flex flex-col gap-3 px-5 py-4 sm:flex-row sm:items-start sm:justify-between">
        <div className="flex min-w-0 items-start gap-2.5">
          <span className="mt-0.5 flex size-9 shrink-0 items-center justify-center rounded-lg bg-red-50 text-red-600 ring-1 ring-red-100">
            <Cloud className="size-4.5" aria-hidden />
          </span>
          <div className="min-w-0">
            <div className="flex flex-wrap items-center gap-2">
              <h2 className="text-sm font-semibold text-zinc-900">模型接口与兜底</h2>
              <SettingsStatusBadge tone={stateBadge.tone} text={stateBadge.text} />
            </div>
            <p className="mt-0.5 text-[11px] leading-4 text-zinc-500">
              可按多条接口连接配置：从左到右依次为「首选连接 → 兜底连接」，每条连接内再分「首选模型 → 兜底模型」；发起失败自动切换
            </p>
          </div>
        </div>
        <div className="flex shrink-0 items-center gap-1.5">
          <button type="button" onClick={handleSave} disabled={locked || busy || !data || !list.length} className={settingsPrimaryButton}>
            {save.isPending ? <Loader2 className="size-4 animate-spin" aria-hidden /> : <ShieldCheck className="size-4" aria-hidden />}
            检测并保存
          </button>
          <DropdownMenu>
            <DropdownMenuTrigger asChild>
              <button type="button" aria-label="更多操作" disabled={locked || busy || !data} className={moreButtonClass}>
                {disable.isPending ? <Loader2 className="size-4 animate-spin" aria-hidden /> : <MoreHorizontal className="size-4" aria-hidden />}
              </button>
            </DropdownMenuTrigger>
            <DropdownMenuContent align="end" className="min-w-56">
              <DropdownMenuItem onSelect={() => { void handleTestAll(); }} className="gap-2 text-[13px]">
                <Sparkles className="size-4 text-zinc-400" aria-hidden />
                逐条检测启用连接（不保存）
              </DropdownMenuItem>
              {isAdmin && state !== "disabled" && (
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

      {locked && data && <p className="px-5 py-2 text-xs text-zinc-600">请管理员先启用并保存公共连接。</p>}
      {settings.isLoading && !data ? (
        <div className="border-t border-zinc-100 px-5 py-2.5">
          <p role="status" className="flex items-center gap-1.5 text-xs text-zinc-500">
            <Loader2 className="size-3.5 animate-spin" aria-hidden />正在读取模型接入配置…
          </p>
        </div>
      ) : null}

      {/* 生效链路：与实际调用同一份顺序，保存后才更新 */}
      <div className="border-t border-zinc-100 px-5 py-3">
        <div className="flex flex-wrap items-center gap-x-2 gap-y-1.5">
          <span className="text-[11px] font-medium text-zinc-500">生效链路</span>
          {data?.chain?.length ? (
            data.chain.map((step, index) => (
              <span key={`${step.endpointId ?? "legacy"}-${step.model}-${index}`} className="inline-flex items-center gap-1.5">
                {index > 0 && <ChevronRight className="size-3 text-zinc-300" aria-hidden />}
                <span className="inline-flex items-center gap-1 rounded-md border border-zinc-200 bg-zinc-50/70 px-1.5 py-0.5 text-[11px] text-zinc-700">
                  <span className="tabular-nums text-zinc-400">{index + 1}</span>
                  {step.label}
                  <span className="font-mono text-[10.5px] text-zinc-800">{step.model}</span>
                  {step.role === "fallback" && <span className="text-zinc-500">兜底</span>}
                </span>
              </span>
            ))
          ) : (
            <span className="text-[11px] text-zinc-500">尚未形成可调用链路：保存至少一条通过检测的连接后生效。</span>
          )}
        </div>
      </div>

      {(message || settings.error) && (
        <div className="border-t border-zinc-100 px-5 py-2.5">
          <p
            role={messageTone === "ok" && !settings.error ? "status" : "alert"}
            className={cn(
              "flex items-start gap-1.5 text-xs leading-5",
              messageTone === "ok" && !settings.error ? "text-zinc-600" : "text-red-700"
            )}
          >
            {messageTone === "ok" && !settings.error ? (
              <CheckCircle2 className="mt-0.5 size-3.5 shrink-0 text-zinc-500" aria-hidden />
            ) : (
              <AlertTriangle className="mt-0.5 size-3.5 shrink-0 text-red-500" aria-hidden />
            )}
            {settings.error ? settings.error.message : message}
          </p>
        </div>
      )}

      <div className="border-t border-zinc-100 px-5 py-4">
        <SettingsSectionHeading
          title="接口连接"
          note={
            editing
              ? `顺序即优先级：第一条为首选连接，其余为兜底；单条连接内首选模型失败会先试它的兜底模型（最多 ${MAX_ENDPOINTS} 条）`
              : "已保存的顺序即优先级；修改需点右上「检测并保存」才生效，Key 加密保存、不回显"
          }
          action={
            <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
              <button
                type="button"
                onClick={addRow}
                disabled={maintainer || busy || list.length >= MAX_ENDPOINTS}
                className={cn(textActionClass, "inline-flex items-center gap-1")}
              >
                <Plus className="size-3" aria-hidden />添加连接
              </button>
              <button
                type="button"
                onClick={() => (editing ? resetDraft() : setEditing(true))}
                disabled={busy}
                className={textActionClass}
              >
                {editing ? "取消编辑" : "编辑"}
              </button>
            </div>
          }
        />

        <div className="mt-3 space-y-2.5">
          {list.length === 0 && (
            <div className="rounded-xl border border-dashed border-zinc-200 bg-zinc-50/60 px-4 py-5 text-center">
              <p className="text-xs text-zinc-600">还没有接口连接</p>
              <p className="mt-1 text-[11px] leading-4 text-zinc-500">
                至少添加一条连接并填写服务地址与 API Key，才能启用知识包、周报与录音转写。
              </p>
              <button type="button" onClick={addRow} disabled={maintainer} className={cn(settingsOutlineButton, "mt-3 h-8 px-3 text-xs")}>
                <Plus className="size-3.5" aria-hidden />添加首选连接
              </button>
            </div>
          )}

          {list.map((row, index) => {
            const rowTesting = rowBusy === row.key;
            const modelsId = `endpoint-models-${row.key}`;
            return (
              <div key={row.key} className="rounded-xl border border-zinc-200 bg-zinc-50/40 p-3">
                <div className="flex flex-col gap-2 sm:flex-row sm:items-center sm:justify-between">
                  <div className="flex min-w-0 flex-wrap items-center gap-2">
                    <span className="inline-flex items-center gap-1 rounded-md border border-zinc-200 bg-white px-1.5 py-0.5 text-[10.5px] font-medium text-zinc-600">
                      {index === 0 ? <Layers className="size-3 text-red-500" aria-hidden /> : null}
                      {rowRank(index)}
                    </span>
                    {editing ? (
                      <input
                        type="text"
                        value={row.label}
                        onChange={event => updateRow(row.key, { label: event.target.value })}
                        aria-label={`连接 ${index + 1} 显示名称`}
                        placeholder="连接名称（如 商汤主网关）"
                        disabled={busy}
                        className={cn(settingsInputClass, "h-8 w-full px-2.5 py-1 text-xs sm:w-52")}
                      />
                    ) : (
                      <span className="truncate text-[13px] font-medium text-zinc-800">{row.label || "未命名连接"}</span>
                    )}
                    {!row.enabled && (
                      <span className="rounded-full border border-zinc-200 bg-white px-1.5 py-0.5 text-[10px] text-zinc-500">已停用</span>
                    )}
                    <EndpointChecksLine checks={row.checks} />
                  </div>
                  <div className="flex shrink-0 items-center gap-1">
                    <button
                      type="button"
                      onClick={() => { void handleTestRow(row); }}
                      disabled={locked || busy || rowTesting}
                      className={cn(textActionClass, "inline-flex items-center gap-1 px-1")}
                    >
                      {rowTesting ? <Loader2 className="size-3 animate-spin" aria-hidden /> : <RefreshCw className="size-3" aria-hidden />}
                      检测
                    </button>
                    <button
                      type="button"
                      onClick={() => moveRow(index, -1)}
                      disabled={busy || index === 0}
                      aria-label={`上移连接 ${index + 1}`}
                      className={cn(textActionClass, "px-1 disabled:opacity-40")}
                    >
                      <ArrowUp className="size-3" aria-hidden />
                    </button>
                    <button
                      type="button"
                      onClick={() => moveRow(index, 1)}
                      disabled={busy || index === list.length - 1}
                      aria-label={`下移连接 ${index + 1}`}
                      className={cn(textActionClass, "px-1 disabled:opacity-40")}
                    >
                      <ArrowDown className="size-3" aria-hidden />
                    </button>
                    <button
                      type="button"
                      onClick={() => removeRow(row.key)}
                      disabled={maintainer || busy || list.length === 1}
                      aria-label={`移除连接 ${index + 1}`}
                      className={cn(textActionClass, "inline-flex items-center gap-1 px-1 text-red-600 hover:text-red-700 disabled:opacity-40")}
                    >
                      <Trash2 className="size-3" aria-hidden />
                    </button>
                  </div>
                </div>

                {editing ? (
                  <div className="mt-2.5 grid gap-3 sm:grid-cols-2">
                    <div className="space-y-1.5 sm:col-span-2">
                      <label htmlFor={`endpoint-base-${row.key}`} className="block text-xs font-medium text-zinc-700">
                        服务地址（Base URL）
                      </label>
                      <input
                        id={`endpoint-base-${row.key}`}
                        type="text"
                        value={row.baseUrl}
                        onChange={event => updateRow(row.key, { baseUrl: event.target.value, models: [] })}
                        disabled={busy || maintainer}
                        placeholder="https://token.sensetime.com/api"
                        className={settingsInputClass}
                      />
                      <p className="text-[11px] leading-4 text-zinc-500">留空沿用环境默认地址；需兼容 /v1/chat/completions。</p>
                    </div>
                    <div className="space-y-1.5 sm:col-span-2">
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <label htmlFor={`endpoint-key-${row.key}`} className="block text-xs font-medium text-zinc-700">API Key</label>
                        {row.hasKey && (
                          <span className="rounded bg-zinc-100 px-1.5 py-0.5 text-[10px] font-medium text-zinc-500">已保存，留空不改动</span>
                        )}
                      </div>
                      <input
                        id={`endpoint-key-${row.key}`}
                        type="password"
                        value={row.apiKey}
                        onChange={event => updateRow(row.key, { apiKey: event.target.value, checks: null })}
                        autoComplete="new-password"
                        disabled={busy || maintainer}
                        placeholder={row.hasKey ? "填写新值即替换；留空沿用已保存的 Key" : "尚未保存，请填写该连接的 API Key"}
                        className={settingsInputClass}
                      />
                    </div>
                    <div className="space-y-1.5">
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <label htmlFor={`endpoint-model-${row.key}`} className="block text-xs font-medium text-zinc-700">首选模型</label>
                        <button
                          type="button"
                          onClick={() => { void handleFetchModels(row); }}
                          disabled={locked || busy || rowTesting}
                          className={textActionClass}
                        >
                          获取模型列表
                        </button>
                      </div>
                      <input
                        id={`endpoint-model-${row.key}`}
                        type="text"
                        list={modelsId}
                        value={row.model}
                        onChange={event => updateRow(row.key, { model: event.target.value, checks: null })}
                        disabled={busy}
                        placeholder="qwen3.8-27b"
                        className={settingsInputClass}
                      />
                      <datalist id={modelsId}>
                        {row.models.map(model => <option key={model} value={model} />)}
                      </datalist>
                      <p className="text-[11px] leading-4 text-zinc-500">留空沿用默认模型；拉取失败可直接输入模型名。</p>
                    </div>
                    <div className="space-y-1.5">
                      <label htmlFor={`endpoint-fallback-${row.key}`} className="block text-xs font-medium text-zinc-700">兜底模型</label>
                      <input
                        id={`endpoint-fallback-${row.key}`}
                        type="text"
                        list={modelsId}
                        value={row.fallbackModel}
                        onChange={event => updateRow(row.key, { fallbackModel: event.target.value, checks: null })}
                        disabled={busy}
                        placeholder="可选，如 deepseek-v4.1"
                        className={settingsInputClass}
                      />
                      <p className="text-[11px] leading-4 text-zinc-500">同一连接里首选不通时改用它；留空则该连接不做模型级兜底。</p>
                    </div>
                    <div className="space-y-1.5 sm:col-span-2">
                      <span className="block text-xs font-medium text-zinc-700">这条连接是否启用</span>
                      <div role="group" aria-label={`连接 ${index + 1} 启用状态`} className="inline-flex rounded-lg border border-zinc-200 bg-white p-0.5">
                        {([[false, "停用"], [true, "启用"]] as const).map(([value, label]) => {
                          const active = row.enabled === value;
                          return (
                            <button
                              key={label}
                              type="button"
                              aria-pressed={active}
                              disabled={busy}
                              onClick={() => updateRow(row.key, { enabled: value })}
                              className={cn(
                                "rounded-[7px] px-3 py-1.5 text-xs font-medium transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-red-200 disabled:cursor-not-allowed disabled:opacity-60",
                                active ? "bg-red-50 text-red-700 ring-1 ring-red-200" : "text-zinc-600 hover:bg-zinc-50"
                              )}
                            >
                              {label}
                            </button>
                          );
                        })}
                      </div>
                      <p className="text-[11px] leading-4 text-zinc-500">停用的连接保留配置但不参与调用，适合备用网关先配好、需要时再打开。</p>
                    </div>
                  </div>
                ) : (
                  <dl className="mt-2 grid gap-x-6 gap-y-1 sm:grid-cols-2">
                    {[
                      ["服务地址", row.baseUrl || "环境默认地址"],
                      ["API Key", row.hasKey ? "已保存（不回显）" : "未保存"],
                      ["首选模型", row.model || "默认模型"],
                      ["兜底模型", row.fallbackModel || "未设置"],
                    ].map(([label, value]) => (
                      <div key={label} className="grid grid-cols-[5rem_minmax(0,1fr)] items-baseline gap-2">
                        <dt className="text-[11px] text-zinc-500">{label}</dt>
                        <dd className="truncate font-mono text-[11.5px] text-zinc-800" title={value}>{value}</dd>
                      </div>
                    ))}
                    {row.checkedAt && (
                      <div className="sm:col-span-2">
                        <dt className="text-[11px] text-zinc-400">最近检测 {new Date(row.checkedAt).toLocaleString()}</dt>
                      </div>
                    )}
                  </dl>
                )}
              </div>
            );
          })}
        </div>
      </div>

      <div className="border-t border-zinc-100 px-5 py-4">
        <SettingsSectionHeading
          title="调用参数"
          note="团队共用一份配置；修改会影响知识包、周报、录音转写与中台兜底"
        />
        <div className="mt-3 space-y-1.5">
          <span className="block text-sm font-medium text-zinc-700">深度思考</span>
          <div role="group" aria-label="深度思考开关" className="inline-flex rounded-lg border border-zinc-200 bg-white p-0.5">
            {([[true, "开启"], [false, "关闭"]] as const).map(([value, label]) => {
              const active = thinkingValue === value;
              return (
                <button
                  key={label}
                  type="button"
                  aria-pressed={active}
                  disabled={busy}
                  onClick={() => { setThinkingDraft({ version: data?.version ?? 0, value }); setMessage(""); }}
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
            关闭后请求不再生成思考过程，首字更快、用量更省；对所有连接生效。是否可关闭取决于模型本身（sensenova-6.8-flash 会忽略该参数）。
          </p>
        </div>
        <div className="mt-3 flex flex-wrap items-center justify-between gap-2 border-t border-zinc-100 pt-3">
          <p className="text-[11px] leading-4 text-zinc-500">
            保存前会逐条真实调用启用连接的首选模型与兜底模型；全部不通时保留原配置。
          </p>
          <button type="button" onClick={handleSave} disabled={locked || busy || !data || !list.length} className={cn(settingsPrimaryButton, "h-8 px-3 text-xs")}>
            {save.isPending ? <Loader2 className="size-3.5 animate-spin" aria-hidden /> : null}
            保存接口连接
          </button>
        </div>
      </div>

      <div className="flex flex-wrap items-center justify-between gap-2 border-t border-zinc-100 px-5 py-2.5">
        <p className="text-[11px] leading-4 text-zinc-400">
          当前生效：首选 {data?.chain?.[0]?.model || "—"} · 录音模型 {data?.audioModel || "—"} · 深度思考 {thinkingValue ? "开启" : "关闭"}
        </p>
        <a
          href="https://token.sensetime.com"
          target="_blank"
          rel="noopener noreferrer"
          className="text-[11px] font-medium text-zinc-500 underline-offset-2 hover:text-red-600 hover:underline"
        >
          SenseAudio API 平台 ↗
        </a>
      </div>
    </section>
  );
}

import { useEffect, useRef, useState } from "react";
import { AlertTriangle, CheckCircle2, Download, KeyRound, Loader2, MoreHorizontal, Plus, Power, RefreshCw, ShieldCheck, Trash2, Upload } from "lucide-react";
import type { OpenJiuwenBundle, OpenJiuwenChecks, OpenJiuwenDataTarget, OpenJiuwenStatus } from "@contracts/openjiuwen";
import { trpc } from "@/providers/trpc";
import { cn } from "@/lib/utils";
import { GameIcon } from "@/components/icons/GameIcon";
import { presetIconSvg } from "@/components/icons/presetIcons";
import { checkIconSvg } from "@/components/icons/simpleIcons";
import {
  settingsCardClass as cardClass,
  settingsInputClass as inputClass,
  settingsMoreButtonClass as moreButtonClass,
  settingsOutlineButton as buttonOutline,
  settingsPrimaryButton as buttonPrimary,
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
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";

type Props = { isAdmin: boolean };

const importPanelClass =
  "mt-3 rounded-xl border border-zinc-200 bg-zinc-50/40 p-3";
const importTextareaClass =
  "w-full rounded-lg border border-zinc-200 bg-white px-3 py-2 font-mono text-xs leading-5 text-zinc-700 placeholder:text-zinc-400 focus:border-red-300 focus:outline-none focus:ring-2 focus:ring-red-100";

/** 一行健康检查项：通过灰勾，失败红叹号；延迟用等宽数字（红白灰体系，不引绿色）。 */
function HealthItem({ ok, label, detail }: { ok: boolean; label: string; detail: string }) {
  return (
    <span className={cn("inline-flex items-center gap-1.5 text-[11px]", ok ? "text-zinc-600" : "text-red-600")}>
      {ok
        ? <span className="text-zinc-500"><GameIcon svg={checkIconSvg} size={14} /></span>
        : <span className="text-red-600"><GameIcon svg={presetIconSvg.highRisk} size={14} /></span>}
      {label}
      <span className={cn("font-medium tabular-nums", ok ? "text-zinc-800" : "text-red-700")}>{detail}</span>
    </span>
  );
}

/** 链路健康条：把 token / agent / 工具与检测时间收在一行，替代独立「连通性检测」卡。 */
function LinkHealth({ checks, checkedAt }: { checks: OpenJiuwenChecks | null; checkedAt: string | null }) {
  if (!checks) {
    return (
      <p className="text-[11px] leading-4 text-zinc-500">
        尚未检测：点「测试并保存」会先真实调用一次 token 与 agent ping，通过后才写入配置。
      </p>
    );
  }
  return (
    <div className="space-y-1">
      <div className="flex flex-wrap items-center gap-x-4 gap-y-1.5">
        <HealthItem
          ok={checks.tokenOk}
          label="token"
          detail={checks.tokenOk ? (checks.tokenLatencyMs != null ? `${checks.tokenLatencyMs}ms` : "通过") : "失败"}
        />
        <HealthItem
          ok={checks.agentOk}
          label="agent"
          detail={checks.agentOk ? (checks.agentLatencyMs != null ? `${(checks.agentLatencyMs / 1000).toFixed(1)}s` : "通过") : "失败"}
        />
        {checks.toolCount != null && <HealthItem ok label="工具" detail={`${checks.toolCount} 个`} />}
        {checkedAt && (
          <span className="ml-auto text-[11px] tabular-nums text-zinc-400">检测于 {new Date(checkedAt).toLocaleString()}</span>
        )}
      </div>
      {!checks.tokenOk && (
        <p className="text-[11px] leading-4 text-red-600">token 失败{checks.tokenError ? `：${checks.tokenError}` : ""}</p>
      )}
      {!checks.agentOk && (
        <p className="text-[11px] leading-4 text-red-600">
          agent 失败{checks.agentError ? `：${checks.agentError}` : ""}{checks.checkedNote ? `；${checks.checkedNote}` : ""}
        </p>
      )}
    </div>
  );
}

/** 把 Zod 的 JSON 校验错误压成一行可读文案。 */
function readableError(error: { message: string }) {
  let text = error.message;
  try {
    const issues = JSON.parse(error.message);
    if (Array.isArray(issues)) {
      const messages = issues.map(item => (item as { message?: string }).message).filter(Boolean) as string[];
      if (messages.length) text = messages.join("；");
    }
  } catch {
    /* 非 JSON 错误保持原文 */
  }
  return text;
}

/** 状态/配置包里的来源数组；旧单值字段兜底成一项，保证表单能继续编辑。 */
function targetsFromStatus(targets: OpenJiuwenDataTarget[] | undefined, legacyId: string | null, fallbackLabel: string): OpenJiuwenDataTarget[] {
  if (targets && targets.length) return targets.map(target => ({ id: target.id, label: target.label || target.id }));
  return legacyId ? [{ id: legacyId, label: fallbackLabel }] : [];
}

/** 提交前清理：去空行、去重、空名称回填 ID；重复 ID 直接报错，避免后端静默合并。 */
function cleanTargets(targets: OpenJiuwenDataTarget[]): { targets: OpenJiuwenDataTarget[]; duplicate: string | null } {
  const seen = new Set<string>();
  const result: OpenJiuwenDataTarget[] = [];
  for (const target of targets) {
    const id = target.id.trim();
    if (!id) continue;
    if (seen.has(id)) return { targets: [], duplicate: id };
    seen.add(id);
    result.push({ id, label: target.label.trim() || id });
  }
  return { targets: result, duplicate: null };
}

/** 多来源列表编辑器：显示名 + 平台稳定 ID，可增删；保存时统一交给后端校验。 */
function TargetListEditor({
  legend,
  note,
  targets,
  onChange,
  disabled,
  idPlaceholder,
  addLabel,
}: {
  legend: string;
  note: string;
  targets: OpenJiuwenDataTarget[];
  onChange: (targets: OpenJiuwenDataTarget[]) => void;
  disabled: boolean;
  idPlaceholder: string;
  addLabel: string;
}) {
  return (
    <div className="space-y-2">
      <div className="flex items-center justify-between gap-2">
        <span className="text-sm font-medium text-zinc-700">{legend}</span>
        <button
          type="button"
          onClick={() => onChange([...targets, { id: "", label: "" }])}
          disabled={disabled || targets.length >= 20}
          className={cn(textActionClass, "inline-flex items-center gap-1")}
        >
          <Plus className="size-3" aria-hidden />{addLabel}
        </button>
      </div>
      {targets.length === 0 ? (
        <div className="rounded-lg border border-dashed border-zinc-200 bg-zinc-50/60 px-3 py-3 text-[11px] leading-4 text-zinc-500">
          尚未挂载。点「{addLabel}」填写平台 ID；第一个来源为默认入口，数据目录可切换来源。
        </div>
      ) : (
        <div className="space-y-2">
          {targets.map((target, index) => (
            <div key={index} className="rounded-lg border border-zinc-200 bg-zinc-50/40 p-2.5">
              <div className="flex flex-col gap-2 sm:flex-row sm:items-center">
                <input
                  type="text"
                  value={target.label}
                  onChange={event => onChange(targets.map((item, i) => (i === index ? { ...item, label: event.target.value } : item)))}
                  disabled={disabled}
                  aria-label={`${legend} ${index + 1} 显示名称`}
                  placeholder="显示名称（如 FDE工作台）"
                  className={cn(inputClass, "sm:w-44")}
                />
                <input
                  type="text"
                  value={target.id}
                  onChange={event => onChange(targets.map((item, i) => (i === index ? { ...item, id: event.target.value.trim() } : item)))}
                  disabled={disabled}
                  aria-label={`${legend} ${index + 1} 平台 ID`}
                  placeholder={idPlaceholder}
                  className={cn(inputClass, "min-w-0 flex-1 font-mono text-[11.5px]")}
                />
                <button
                  type="button"
                  onClick={() => onChange(targets.filter((_, i) => i !== index))}
                  disabled={disabled}
                  aria-label={`移除${legend} ${index + 1}`}
                  className={cn(textActionClass, "inline-flex shrink-0 items-center gap-1 text-red-600 hover:text-red-700")}
                >
                  <Trash2 className="size-3" aria-hidden />移除
                </button>
              </div>
              {index === 0 && <p className="mt-1.5 text-[10px] text-zinc-400">默认来源</p>}
            </div>
          ))}
        </div>
      )}
      <p className="text-[11px] leading-4 text-zinc-500">{note}</p>
    </div>
  );
}

/** 平台目录项：勾选即挂载，名称与 ID 都来自 openJiuwen，不需要手抄。 */
type PlatformTargetOption = { id: string; label: string; description?: string };

function PlatformSourcePicker({
  legend,
  note,
  targets,
  options,
  loading,
  error,
  disabled,
  onChange,
}: {
  legend: string;
  note: string;
  targets: OpenJiuwenDataTarget[];
  options: PlatformTargetOption[];
  loading: boolean;
  error: string;
  disabled: boolean;
  onChange: (targets: OpenJiuwenDataTarget[]) => void;
}) {
  const selectedIds = new Set(targets.map(target => target.id.trim()).filter(Boolean));
  const merged: Array<PlatformTargetOption & { missing: boolean }> = options.map(option => ({ ...option, missing: false }));
  for (const target of targets) {
    if (!target.id.trim() || merged.some(option => option.id === target.id)) continue;
    merged.push({ id: target.id, label: target.label || target.id, missing: true });
  }

  const toggle = (option: PlatformTargetOption, checked: boolean) => {
    if (checked) {
      if (targets.some(target => target.id === option.id)) return;
      onChange([...targets, { id: option.id, label: option.label || option.id }]);
    } else {
      onChange(targets.filter(target => target.id !== option.id));
    }
  };

  const applyNames = () => onChange(targets.map(target => {
    const hit = options.find(option => option.id === target.id.trim());
    return hit ? { id: hit.id, label: hit.label || hit.id } : target;
  }));

  return (
    <div className="space-y-2">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <span className="text-sm font-medium text-zinc-700">{legend}</span>
        <div className="flex items-center gap-2">
          {options.length > 0 && (
            <button type="button" onClick={applyNames} disabled={disabled} className={cn(textActionClass, "inline-flex items-center gap-1")}>
              套用平台名称
            </button>
          )}
        </div>
      </div>
      {error && (
        <p role="alert" className="rounded-lg border border-red-100 bg-red-50/60 px-3 py-2 text-[11px] leading-4 text-red-700">
          平台目录读取失败：{error}。下方保留已挂载来源，也可手动填写 ID。
        </p>
      )}
      {!error && loading && merged.length === 0 ? (
        <p role="status" className="flex items-center gap-1.5 text-[11px] text-zinc-500">
          <Loader2 className="size-3.5 animate-spin" aria-hidden />从 openJiuwen 读取目录…
        </p>
      ) : !error && merged.length === 0 ? (
        <div className="rounded-lg border border-dashed border-zinc-200 bg-zinc-50/60 px-3 py-3 text-[11px] leading-4 text-zinc-500">
          平台目录没有返回任何{legend}。确认工作空间 ID 正确，或在下方手动填写。
        </div>
      ) : merged.length > 0 ? (
        <div className="divide-y divide-zinc-100 overflow-hidden rounded-xl border border-zinc-200">
          {merged.map(option => {
            const checked = selectedIds.has(option.id);
            return (
              <label key={option.id} className="flex cursor-pointer items-start gap-2.5 px-3 py-2.5 hover:bg-zinc-50/70">
                <input
                  type="checkbox"
                  checked={checked}
                  onChange={event => toggle(option, event.target.checked)}
                  disabled={disabled || (!checked && targets.length >= 20)}
                  className="mt-0.5 size-3.5 shrink-0 accent-red-600"
                />
                <span className="min-w-0 flex-1">
                  <span className="flex flex-wrap items-center gap-2">
                    <span className="text-xs font-medium text-zinc-800">{option.label || option.id}</span>
                    {option.description && <span className="truncate text-[10px] text-zinc-400">{option.description}</span>}
                    {option.missing && <span className="rounded-full border border-zinc-200 bg-zinc-50 px-1.5 py-0.5 text-[10px] text-zinc-500">已挂载 · 目录未返回</span>}
                  </span>
                  <span className="mt-0.5 block truncate font-mono text-[10.5px] text-zinc-500" title={option.id}>{option.id}</span>
                </span>
              </label>
            );
          })}
        </div>
      ) : null}
      <p className="text-[11px] leading-4 text-zinc-500">{note}</p>
    </div>
  );
}

/**
 * AI 中台「设置」Tab 的连接配置卡：
 * 收口「状态 + 健康 + 接入参数 + 数据连接」，参数默认摘要、低频才展开编辑；
 * 智能体/工作流目录与业务入口绑定在「智能体与工作流」Tab，知识库浏览在「知识库与记忆库」Tab。
 * 契约（R9）：库配置优先、.env 兜底；secret 只存密文、页面永不回显；
 * 测试连接（token 必过、agent ping 允许失败）只验证不落库；停用即降级商汤。
 */
export function OpenJiuwenSettingsCard({ isAdmin }: Props) {
  const utils = trpc.useUtils();
  const confirmDialog = useConfirm();
  const status = trpc.aiSettings.openjiuwenStatus.useQuery(undefined, { enabled: isAdmin, retry: false });
  // 平台目录：名称与 ID 实时从 openJiuwen 读取；未启用时不请求。
  const sourcesQuery = trpc.openjiuwenData.availableSources.useQuery(undefined, {
    enabled: isAdmin && status.data?.state === "enabled",
    retry: false,
    staleTime: 60_000,
    refetchOnMount: "always",
  });

  const [authBase, setAuthBase] = useState("");
  const [realm, setRealm] = useState("");
  const [clientId, setClientId] = useState("");
  const [clientSecret, setClientSecret] = useState("");
  const [gateway, setGateway] = useState("");
  const [workspaceId, setWorkspaceId] = useState("");
  const [agentShortCode, setAgentShortCode] = useState("");
  const [contractShortCode, setContractShortCode] = useState("");
  const [knowledgeBases, setKnowledgeBases] = useState<OpenJiuwenDataTarget[]>([]);
  const [memoryRepositories, setMemoryRepositories] = useState<OpenJiuwenDataTarget[]>([]);
  const [memoryAgentShortCode, setMemoryAgentShortCode] = useState("");
  const [memoryBridgeUrl, setMemoryBridgeUrl] = useState("");
  const [memoryBridgeToken, setMemoryBridgeToken] = useState("");
  // null = 跟随状态：未配置时默认展开，已配置时默认收起；用户点「编辑 / 取消」后以用户选择为准。
  const [editingParams, setEditingParams] = useState<boolean | null>(null);
  const [importOpen, setImportOpen] = useState(false);
  const [importText, setImportText] = useState("");
  const [bundleMode, setBundleMode] = useState<"export" | "import" | null>(null);
  const [bundlePassphrase, setBundlePassphrase] = useState("");
  const [bundleText, setBundleText] = useState("");

  // 设置卡只显示参数保存的结果；业务路由结果在「智能体与工作流」Tab。
  const [linkMessage, setLinkMessage] = useState("");
  const [linkTone, setLinkTone] = useState<"ok" | "error">("ok");

  const notifyLink = (tone: "ok" | "error", text: string) => { setLinkTone(tone); setLinkMessage(text); };
  const onLinkError = (error: { message: string }) => notifyLink("error", readableError(error));

  const save = trpc.aiSettings.openjiuwenSave.useMutation({
    onError: onLinkError,
    onSuccess(data) {
      utils.aiSettings.openjiuwenStatus.setData(undefined, data);
      utils.openjiuwenData.availableSources.invalidate();
      void utils.aiSettings.agentRoutes.invalidate();
      setAgentShortCode(data.agentShortCode ?? "");
      setContractShortCode(data.contractShortCode ?? "");
      setKnowledgeBases(targetsFromStatus(data.knowledgeBases, data.knowledgeId, "知识库 1"));
      setMemoryRepositories(targetsFromStatus(data.memoryRepositories, data.memoryRepositoryId, "记忆库 1"));
      setMemoryAgentShortCode(data.memoryAgentShortCode ?? "");
      setMemoryBridgeUrl(data.memoryBridgeUrl ?? "");
      setMemoryBridgeToken("");
      setClientSecret("");
      setEditingParams(false);
      notifyLink("ok", "已测试并保存，三个入口立即改用新配置。");
    },
  });
  const disable = trpc.aiSettings.openjiuwenDisable.useMutation({
    onError: onLinkError,
    onSuccess(data) {
      utils.aiSettings.openjiuwenStatus.setData(undefined, data);
      void utils.aiSettings.agentRoutes.invalidate();
      notifyLink("ok", "已停用：中台调用全部降级商汤/规则，配置保留，可随时再启用。");
    },
  });

  const exportBundle = trpc.aiSettings.openjiuwenExportBundle.useMutation({
    onError: onLinkError,
    onSuccess(data) {
      const blob = new Blob([JSON.stringify(data, null, 2)], { type: "application/json" });
      const url = URL.createObjectURL(blob);
      const anchor = document.createElement("a");
      anchor.href = url;
      anchor.download = `fde-openjiuwen-bundle-${new Date().toISOString().slice(0, 10)}.json`;
      anchor.click();
      URL.revokeObjectURL(url);
      setBundleMode(null);
      setBundlePassphrase("");
      notifyLink("ok", "配置包已导出（含口令加密的 Secret/桥接 Token）；口令请与文件分开传递。");
    },
  });

  const importBundle = trpc.aiSettings.openjiuwenImportBundle.useMutation({
    onError: onLinkError,
    onSuccess(data) {
      utils.aiSettings.openjiuwenStatus.setData(undefined, data);
      utils.aiSettings.agentRoutes.invalidate();
      utils.aiSettings.openjiuwenAgents.invalidate();
      utils.openjiuwenData.availableSources.invalidate();
      setAuthBase(data.authBase ?? "");
      setRealm(data.realm ?? "");
      setClientId(data.clientId ?? "");
      setGateway(data.gateway ?? "");
      setWorkspaceId(data.workspaceId ?? "");
      setAgentShortCode(data.agentShortCode ?? "");
      setContractShortCode(data.contractShortCode ?? "");
      setKnowledgeBases(targetsFromStatus(data.knowledgeBases, data.knowledgeId, "知识库 1"));
      setMemoryRepositories(targetsFromStatus(data.memoryRepositories, data.memoryRepositoryId, "记忆库 1"));
      setMemoryAgentShortCode(data.memoryAgentShortCode ?? "");
      setMemoryBridgeUrl(data.memoryBridgeUrl ?? "");
      setMemoryBridgeToken("");
      setClientSecret("");
      setEditingParams(false);
      setBundleMode(null);
      setBundlePassphrase("");
      setBundleText("");
      notifyLink("ok", "配置包已导入并完成连通测试；路由绑定已一并恢复，如目标目录不同请重新同步目录。");
    },
  });

  // 设置卡不再展示目录与绑定；这里只读路由数据用于「复制配置」导出。
  const routesQuery = trpc.aiSettings.agentRoutes.useQuery(undefined, { enabled: isAdmin, retry: false });

  // 首次拿到状态时回填非密文字段；之后保留用户正在编辑的值。
  const hydrated = useRef(false);
  useEffect(() => {
    const value = status.data;
    if (!value || hydrated.current) return;
    hydrated.current = true;
    setAuthBase(value.authBase ?? "");
    setRealm(value.realm ?? "");
    setClientId(value.clientId ?? "");
    setGateway(value.gateway ?? "");
    setWorkspaceId(value.workspaceId ?? "");
    setAgentShortCode(value.agentShortCode ?? "");
    setContractShortCode(value.contractShortCode ?? "");
    setKnowledgeBases(targetsFromStatus(value.knowledgeBases, value.knowledgeId, "知识库 1"));
    setMemoryRepositories(targetsFromStatus(value.memoryRepositories, value.memoryRepositoryId, "记忆库 1"));
    setMemoryAgentShortCode(value.memoryAgentShortCode ?? "");
    setMemoryBridgeUrl(value.memoryBridgeUrl ?? "");
  }, [status.data]);

  if (!isAdmin) return null;

  const data: OpenJiuwenStatus | undefined = status.data;
  const busy = save.isPending || disable.isPending;
  const state = status.isError ? "error" : data?.state ?? "unconfigured";
  const source = data?.source ?? "none";
  const effectiveVersion = data?.version ?? 0;
  const shownChecks = data?.checks ?? null;
  const paramsOpen = editingParams ?? (state === "unconfigured" && !!data);

  const stateBadge: { tone: SettingsBadgeTone; text: string } =
    state === "enabled"
      ? { tone: "ok", text: source === "database" ? "已启用 · 库配置" : "已启用 · 环境变量" }
      : state === "disabled"
        ? { tone: "warning", text: source === "env" ? "已停用 · 走环境变量" : "已停用" }
        : state === "error"
          ? { tone: "error", text: "配置读取异常" }
          : { tone: "neutral", text: "未配置" };

  const draft = {
    authBase: authBase.trim(), realm: realm.trim(), clientId: clientId.trim(),
    clientSecret: clientSecret.trim(), gateway: gateway.trim(),
    workspaceId: workspaceId.trim(), agentShortCode: agentShortCode.trim(),
  };
  const baseFilled = [authBase, realm, clientId, gateway, workspaceId, agentShortCode].every(value => value.trim().length > 0);

  const handleSave = () => {
    if (!baseFilled) { notifyLink("error", "接入参数与默认渠道还有必填项为空。"); return; }
    if (!clientSecret.trim() && !(data?.hasSecret)) {
      notifyLink("error", "首次保存需要填写 Client Secret；保存后就不再需要重复填写。");
      return;
    }
    const knowledge = cleanTargets(knowledgeBases);
    if (knowledge.duplicate) { notifyLink("error", `知识库 ID 重复：${knowledge.duplicate}，请合并后再保存。`); return; }
    const memory = cleanTargets(memoryRepositories);
    if (memory.duplicate) { notifyLink("error", `记忆库 ID 重复：${memory.duplicate}，请合并后再保存。`); return; }
    setLinkMessage("");
    save.mutate({
      ...draft,
      clientSecret: clientSecret.trim() || undefined,
      contractShortCode: contractShortCode.trim() || "",
      knowledgeId: knowledge.targets[0]?.id ?? "",
      knowledgeBases: knowledge.targets,
      memoryRepositoryId: memory.targets[0]?.id ?? "",
      memoryRepositories: memory.targets,
      memoryAgentShortCode: memoryAgentShortCode.trim(),
      memoryBridgeUrl: memoryBridgeUrl.trim(),
      memoryBridgeToken: memoryBridgeToken.trim() || undefined,
      expectedVersion: effectiveVersion,
    });
  };

  /** 配置导出：只含非密钥字段（Secret 永不出库），用于一键复制到其他环境。 */
  const buildConfigExport = () => {
    const routeEntries = (routesQuery.data?.routes ?? [])
      .filter(route => route.targets.length > 0)
      .map(route => [
        route.moduleKey,
        route.targets.map(target => ({ kind: target.kind, id: target.id })),
      ] as const);
    return {
      kind: "fde.openjiuwen.config",
      version: 1,
      authBase: authBase.trim(),
      realm: realm.trim(),
      clientId: clientId.trim(),
      gateway: gateway.trim(),
      workspaceId: workspaceId.trim(),
      agentShortCode: agentShortCode.trim(),
      contractShortCode: contractShortCode.trim(),
      knowledgeId: knowledgeBases[0]?.id.trim() ?? "",
      knowledgeBases: knowledgeBases.map(target => ({ id: target.id.trim(), label: target.label.trim() || target.id.trim() })).filter(target => target.id),
      memoryRepositoryId: memoryRepositories[0]?.id.trim() ?? "",
      memoryRepositories: memoryRepositories.map(target => ({ id: target.id.trim(), label: target.label.trim() || target.id.trim() })).filter(target => target.id),
      memoryAgentShortCode: memoryAgentShortCode.trim(),
      memoryBridgeUrl: memoryBridgeUrl.trim(),
      routes: Object.fromEntries(routeEntries),
    };
  };

  const handleCopyConfig = async () => {
    if (routesQuery.isLoading || routesQuery.isFetching) {
      notifyLink("error", "正在读取或刷新路由绑定，请稍后再复制，避免导出缺少或过期的绑定。");
      return;
    }
    if (routesQuery.error || !routesQuery.data) {
      notifyLink("error", "路由绑定读取失败，此时复制会丢失绑定；请刷新页面后重试。");
      return;
    }
    const text = JSON.stringify(buildConfigExport(), null, 2);
    try {
      await navigator.clipboard.writeText(text);
      notifyLink("ok", "配置已复制到剪贴板（接入参数与来源取当前表单，路由取已保存版本；不含 Secret）。");
    } catch {
      notifyLink("error", "浏览器未授予剪贴板权限，请手动复制。");
    }
  };

  const handleImportConfig = () => {
    try {
      const raw = JSON.parse(importText) as Record<string, unknown>;
      const pick = (key: string) => (typeof raw[key] === "string" ? (raw[key] as string) : "");
      const base = {
        authBase: pick("authBase"),
        realm: pick("realm"),
        clientId: pick("clientId"),
        gateway: pick("gateway"),
        workspaceId: pick("workspaceId"),
      };
      if (!Object.values(base).some(Boolean)) throw new Error("没有可识别的接入参数");
      setAuthBase(base.authBase);
      setRealm(base.realm);
      setClientId(base.clientId);
      setGateway(base.gateway);
      setWorkspaceId(base.workspaceId);
      if (pick("agentShortCode")) setAgentShortCode(pick("agentShortCode"));
      if (typeof raw.contractShortCode === "string") setContractShortCode(raw.contractShortCode);
      /** 只有 JSON 明确带来源字段时才覆盖；旧配置缺字段时保留当前表单，避免误清空挂载。 */
      const readTargets = (arrayKey: string, legacyKey: string, fallbackLabel: string): OpenJiuwenDataTarget[] | null => {
        const list = raw[arrayKey];
        if (Array.isArray(list)) {
          const parsed = list.flatMap(item => {
            if (!item || typeof item !== "object") return [];
            const id = typeof (item as { id?: unknown }).id === "string" ? (item as { id: string }).id.trim() : "";
            if (!id) return [];
            const label = typeof (item as { label?: unknown }).label === "string" ? (item as { label: string }).label.trim() : "";
            return [{ id, label: label || id }];
          });
          if (parsed.length) return parsed;
          const legacy = pick(legacyKey);
          return legacy ? [{ id: legacy, label: fallbackLabel }] : [];
        }
        if (typeof raw[legacyKey] === "string") {
          const legacy = pick(legacyKey);
          return legacy ? [{ id: legacy, label: fallbackLabel }] : [];
        }
        return null;
      };
      const importedKnowledge = readTargets("knowledgeBases", "knowledgeId", "知识库 1");
      const importedMemory = readTargets("memoryRepositories", "memoryRepositoryId", "记忆库 1");
      if (importedKnowledge) setKnowledgeBases(importedKnowledge);
      if (importedMemory) setMemoryRepositories(importedMemory);
      if (typeof raw.memoryAgentShortCode === "string") setMemoryAgentShortCode(raw.memoryAgentShortCode);
      if (typeof raw.memoryBridgeUrl === "string") setMemoryBridgeUrl(raw.memoryBridgeUrl);
      const routeCount = raw.routes && typeof raw.routes === "object" ? Object.keys(raw.routes as object).length : 0;
      const keptSources = !importedKnowledge || !importedMemory;
      setEditingParams(true);
      setImportOpen(false);
      setImportText("");
      notifyLink(
        "ok",
        `已填入接入参数${routeCount ? `；路由绑定（${routeCount} 项）需在本环境同步目录后重新选择` : ""}${keptSources ? "；配置未包含的知识库/记忆库已保留当前值" : ""}。填写 Secret 后点「测试并保存」。`,
      );
    } catch (error) {
      notifyLink("error", `导入失败：${(error as Error).message}`);
    }
  };

  const handleDisable = async () => {
    const confirmed = await confirmDialog({
      title: "停用 openJiuwen 中台？",
      description: "停用后所有中台调用立即降级商汤/规则；配置保留，可再次启用。",
      confirmLabel: "确认停用",
      tone: "danger",
    });
    if (!confirmed) return;
    setLinkMessage("");
    disable.mutate({ expectedVersion: effectiveVersion });
  };

  // 取消编辑：丢弃未保存输入，回到服务器上的当前值。
  const resetParams = () => {
    const value = status.data;
    if (value) {
      setAuthBase(value.authBase ?? "");
      setRealm(value.realm ?? "");
      setClientId(value.clientId ?? "");
      setGateway(value.gateway ?? "");
      setWorkspaceId(value.workspaceId ?? "");
      setKnowledgeBases(targetsFromStatus(value.knowledgeBases, value.knowledgeId, "知识库 1"));
      setMemoryRepositories(targetsFromStatus(value.memoryRepositories, value.memoryRepositoryId, "记忆库 1"));
      setMemoryAgentShortCode(value.memoryAgentShortCode ?? "");
      setMemoryBridgeUrl(value.memoryBridgeUrl ?? "");
      setMemoryBridgeToken("");
      setClientSecret("");
    }
    setImportOpen(false);
    setImportText("");
    setLinkMessage("");
    setEditingParams(false);
  };

  return (
    <div className="space-y-5">
      {/* 主链路：状态 + 健康 + 接入参数，一张卡收口 */}
      <section aria-label="openJiuwen 主链路" className={cardClass}>
        <header className="flex flex-col gap-3 px-5 py-4 sm:flex-row sm:items-start sm:justify-between">
          <div className="flex min-w-0 items-start gap-2.5">
            <span className="mt-0.5 flex size-9 shrink-0 items-center justify-center rounded-lg bg-red-50 text-red-600 ring-1 ring-red-100">
              <GameIcon svg={presetIconSvg.aiMiddle} size={18} />
            </span>
            <div className="min-w-0">
              <div className="flex flex-wrap items-center gap-2">
                <h2 className="text-sm font-semibold text-zinc-900">openJiuwen 智能体平台</h2>
                <SettingsStatusBadge tone={stateBadge.tone} text={stateBadge.text} />
              </div>
              <p className="mt-0.5 text-[11px] leading-4 text-zinc-500">主链路 · 报价、合同与 AI 助手共用；调用失败自动降级商汤/规则</p>
            </div>
          </div>
          <div className="flex shrink-0 items-center gap-1.5">
            <button type="button" onClick={handleSave} disabled={busy} className={buttonPrimary}>
              {save.isPending ? <Loader2 className="size-4 animate-spin" aria-hidden /> : <ShieldCheck className="size-4" aria-hidden />}
              测试并保存
            </button>
            {state === "enabled" && (
              <DropdownMenu>
                <DropdownMenuTrigger asChild>
                  <button type="button" aria-label="更多操作" disabled={busy} className={moreButtonClass}>
                    {disable.isPending ? <Loader2 className="size-4 animate-spin" aria-hidden /> : <MoreHorizontal className="size-4" aria-hidden />}
                  </button>
                </DropdownMenuTrigger>
                <DropdownMenuContent align="end" className="min-w-44">
                  <DropdownMenuItem
                    onSelect={() => { void handleDisable(); }}
                    className="gap-2 text-[13px] text-red-700 focus:bg-red-50 focus:text-red-700"
                  >
                    <Power className="size-4" aria-hidden />
                    停用 openJiuwen
                  </DropdownMenuItem>
                </DropdownMenuContent>
              </DropdownMenu>
            )}
          </div>
        </header>

        {status.isError && (
          <div className="border-t border-zinc-100 px-5 py-2.5">
            <p role="alert" className="text-xs leading-5 text-red-700">读取配置失败：{status.error.message}。可重新填写并测试保存，或刷新页面重试。</p>
          </div>
        )}
        {status.isLoading && !data && (
          <div className="border-t border-zinc-100 px-5 py-2.5">
            <p role="status" className="flex items-center gap-1.5 text-xs text-zinc-500"><Loader2 className="size-3.5 animate-spin" aria-hidden />正在读取 openJiuwen 配置…</p>
          </div>
        )}

        <div className="border-t border-zinc-100 px-5 py-2.5">
          <LinkHealth checks={shownChecks} checkedAt={data?.checkedAt ?? null} />
        </div>

        {linkMessage && (
          <div className="border-t border-zinc-100 px-5 py-2.5">
            <p
              role={linkTone === "ok" ? "status" : "alert"}
              className={cn("flex items-start gap-1.5 text-xs leading-5", linkTone === "ok" ? "text-zinc-600" : "text-red-700")}
            >
              {linkTone === "ok"
                ? <CheckCircle2 className="mt-0.5 size-3.5 shrink-0 text-zinc-500" aria-hidden />
                : <AlertTriangle className="mt-0.5 size-3.5 shrink-0 text-red-500" aria-hidden />}
              {linkMessage}
            </p>
          </div>
        )}

        <div className="border-t border-zinc-100 px-5 py-4">
          <SettingsSectionHeading
            title="接入参数"
            note={paramsOpen ? "修改后点右上「测试并保存」才生效；Secret 加密保存、不回显" : "保存在本系统数据库；复制配置取当前表单，配置包导出已保存版本"}
            action={(
              <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
                <button
                  type="button"
                  onClick={() => { setBundleMode("export"); setBundlePassphrase(""); setBundleText(""); }}
                  disabled={busy}
                  className={textActionClass}
                >
                  导出配置包
                </button>
                <button
                  type="button"
                  onClick={() => { setBundleMode("import"); setBundlePassphrase(""); setBundleText(""); }}
                  disabled={busy}
                  className={textActionClass}
                >
                  导入配置包
                </button>
                <button type="button" onClick={() => void handleCopyConfig()} disabled={busy || routesQuery.isLoading || routesQuery.isFetching} className={textActionClass}>复制配置</button>
                <button
                  type="button"
                  onClick={() => { setEditingParams(true); setImportOpen(value => !value); }}
                  disabled={busy}
                  className={textActionClass}
                >
                  粘贴导入
                </button>
                <button
                  type="button"
                  onClick={paramsOpen ? resetParams : () => setEditingParams(true)}
                  className={textActionClass}
                >
                  {paramsOpen ? "取消编辑" : "编辑"}
                </button>
              </div>
            )}
          />

          {importOpen && (
            <div className={importPanelClass}>
              <textarea
                value={importText}
                onChange={event => setImportText(event.target.value)}
                rows={6}
                placeholder="粘贴另一环境复制的配置 JSON（Secret 不会包含在内）…"
                className={importTextareaClass}
              />
              <div className="mt-2 flex flex-wrap gap-2">
                <button type="button" onClick={handleImportConfig} disabled={!importText.trim()} className={buttonPrimary}>
                  应用到表单
                </button>
                <button type="button" onClick={() => { setImportOpen(false); setImportText(""); }} className={buttonOutline}>
                  取消
                </button>
              </div>
            </div>
          )}

          {paramsOpen ? (
            <>
              <div className="mt-3 grid gap-4 sm:grid-cols-2">
                <div className="space-y-1.5">
                  <label htmlFor="oj-auth-base" className="block text-sm font-medium text-zinc-700">认证地址（Keycloak）</label>
                  <input id="oj-auth-base" type="text" value={authBase} onChange={e => setAuthBase(e.target.value.trim())} disabled={busy}
                    placeholder="http://172.16.1.17:18083" className={inputClass} />
                </div>
                <div className="space-y-1.5">
                  <label htmlFor="oj-realm" className="block text-sm font-medium text-zinc-700">Realm</label>
                  <input id="oj-realm" type="text" value={realm} onChange={e => setRealm(e.target.value.trim())} disabled={busy}
                    placeholder="jiuwen-test" className={inputClass} />
                </div>
                <div className="space-y-1.5">
                  <label htmlFor="oj-client-id" className="block text-sm font-medium text-zinc-700">Client ID（服务账号）</label>
                  <input id="oj-client-id" type="text" value={clientId} onChange={e => setClientId(e.target.value.trim())} disabled={busy}
                    placeholder="fde-integration" className={inputClass} />
                </div>
                <div className="space-y-1.5">
                  <label htmlFor="oj-secret" className="block text-sm font-medium text-zinc-700">
                    Client Secret
                    {data?.hasSecret && <span className="ml-2 rounded bg-zinc-100 px-1.5 py-0.5 text-[10px] font-medium text-zinc-500">已保存，留空不改动</span>}
                  </label>
                  <input id="oj-secret" type="password" value={clientSecret} onChange={e => setClientSecret(e.target.value)} disabled={busy} autoComplete="new-password"
                    placeholder={data?.hasSecret ? "填写新值即替换；留空沿用已保存的 Secret" : "尚未保存，请填写"}
                    className={inputClass} />
                  <p className="text-[11px] leading-4 text-zinc-500">加密存储；页面与接口不回显明文。首次保存必填，之后只有换新 Secret 才需要再填。</p>
                </div>
                <div className="space-y-1.5 sm:col-span-2">
                  <label htmlFor="oj-agent-shortcode" className="block text-sm font-medium text-zinc-700">默认智能体渠道短码</label>
                  <input id="oj-agent-shortcode" type="text" value={agentShortCode} onChange={e => setAgentShortCode(e.target.value.trim())} disabled={busy}
                    placeholder="例如 Xq2J3QLR" className={inputClass} />
                  <p className="text-[11px] leading-4 text-zinc-500">可在「智能体与工作流」Tab 的平台目录查看；首次接入没有 env 值时必须填写。</p>
                </div>
              </div>
              <details className="mt-3 rounded-xl border border-zinc-200 bg-zinc-50/40 px-4 py-3">
                <summary className="cursor-pointer select-none text-xs font-medium text-zinc-600">高级 · 网关与工作空间（通常保持已保存的值即可）</summary>
                <div className="mt-3 grid gap-4 sm:grid-cols-2">
                  <div className="space-y-1.5">
                    <label htmlFor="oj-gateway" className="block text-sm font-medium text-zinc-700">网关地址</label>
                    <input id="oj-gateway" type="text" value={gateway} onChange={e => setGateway(e.target.value.trim())} disabled={busy}
                      placeholder="http://172.16.1.17:18080" className={inputClass} />
                  </div>
                  <div className="space-y-1.5">
                    <label htmlFor="oj-workspace" className="block text-sm font-medium text-zinc-700">工作空间 ID</label>
                    <input id="oj-workspace" type="text" value={workspaceId} onChange={e => setWorkspaceId(e.target.value.trim())} disabled={busy}
                      placeholder="7cc1b890588049ef8bd48fbb9ef7ac51" className={inputClass} />
                  </div>
                </div>
              </details>
            </>
          ) : (
            <dl className="mt-3 grid gap-x-8 gap-y-1.5 rounded-xl border border-zinc-200 bg-zinc-50/50 px-4 py-3 sm:grid-cols-2">
              {[
                ["认证地址", data?.authBase ?? "—"],
                ["Realm", data?.realm ?? "—"],
                ["Client ID", data?.clientId ?? "—"],
                ["Client Secret", data?.hasSecret ? "已保存（不回显）" : "未保存"],
                ["默认智能体渠道", data?.agentShortCode ?? "未配置"],
              ].map(([label, value]) => (
                <div key={label} className="grid grid-cols-[5.5rem_minmax(0,1fr)] items-baseline gap-3">
                  <dt className="text-[11px] text-zinc-500">{label}</dt>
                  <dd className="truncate font-mono text-[11.5px] text-zinc-800" title={value}>{value}</dd>
                </div>
              ))}
            </dl>
          )}
        </div>

        <div className="border-t border-zinc-100 px-5 py-4">
          <SettingsSectionHeading
            title="数据连接"
            note={`已挂载 ${knowledgeBases.filter(item => item.id.trim()).length} 个知识库 / ${memoryRepositories.filter(item => item.id.trim()).length} 个记忆库。名称与 ID 从 openJiuwen 自动读取，勾选即可；第一个为默认来源，保存后生效。`}
            action={(
              <button
                type="button"
                onClick={() => void sourcesQuery.refetch()}
                disabled={busy || sourcesQuery.isFetching}
                className={cn(buttonOutline, "h-8 px-3 text-xs")}
              >
                {sourcesQuery.isFetching ? <Loader2 className="size-3.5 animate-spin" aria-hidden /> : <RefreshCw className="size-3.5" aria-hidden />}
                刷新平台目录
              </button>
            )}
          />
          <div className="mt-3 space-y-4">
            <PlatformSourcePicker
              legend="知识库"
              note="完整文档进知识库；勾选多个后，数据目录可按来源切换并独立分页。"
              targets={knowledgeBases}
              options={sourcesQuery.data?.knowledgeBases ?? []}
              loading={sourcesQuery.isFetching}
              error={sourcesQuery.data?.knowledgeError ?? sourcesQuery.error?.message ?? ""}
              disabled={busy}
              onChange={setKnowledgeBases}
            />
            <PlatformSourcePicker
              legend="记忆库"
              note="结构化结论进记忆库；每个记忆库需由对应沉淀智能体写入，只读桥接会按来源查询。"
              targets={memoryRepositories}
              options={sourcesQuery.data?.memoryRepositories ?? []}
              loading={sourcesQuery.isFetching}
              error={sourcesQuery.data?.memoryError ?? sourcesQuery.error?.message ?? ""}
              disabled={busy}
              onChange={setMemoryRepositories}
            />
            <details className="rounded-xl border border-zinc-200 bg-zinc-50/40 px-3 py-2.5">
              <summary className="cursor-pointer select-none text-[11px] font-medium text-zinc-600">手动填写 ID / 修改显示名称（平台目录不可用时）</summary>
              <div className="mt-3 space-y-4 pb-1">
                <TargetListEditor
                  legend="知识库"
                  note="完整文档进知识库；可同时挂载多个，数据目录按来源切换并独立分页。"
                  targets={knowledgeBases}
                  onChange={setKnowledgeBases}
                  disabled={busy}
                  idPlaceholder="3efda69913ab4f618667ca6c7d5af352"
                  addLabel="添加知识库"
                />
                <TargetListEditor
                  legend="记忆库"
                  note="结构化结论进记忆库；每个记忆库需由对应沉淀智能体写入，只读桥接会按来源查询。"
                  targets={memoryRepositories}
                  onChange={setMemoryRepositories}
                  disabled={busy}
                  idPlaceholder="61a38664-9621-4d63-b00d-c515066fce78"
                  addLabel="添加记忆库"
                />
              </div>
            </details>
            <div className="grid gap-4 sm:grid-cols-2">
              <div className="space-y-1.5 sm:col-span-2">
                <label htmlFor="oj-memory-agent" className="block text-sm font-medium text-zinc-700">记忆沉淀智能体短码</label>
                <input id="oj-memory-agent" type="text" value={memoryAgentShortCode} onChange={e => setMemoryAgentShortCode(e.target.value.trim())} disabled={busy}
                  placeholder="填写绑定「FDE工作台」记忆库的专用智能体网页渠道短码" className={inputClass} />
                <p className="text-[11px] leading-4 text-zinc-500">平台只允许通过绑定记忆库的智能体会话新增记忆；不要填 FDE报价专家，避免所有用户对话都被自动萃取。</p>
              </div>
              <div className="space-y-1.5">
                <label htmlFor="oj-memory-bridge-url" className="block text-sm font-medium text-zinc-700">记忆只读桥接地址</label>
                <input id="oj-memory-bridge-url" type="text" value={memoryBridgeUrl} onChange={e => setMemoryBridgeUrl(e.target.value.trim())} disabled={busy}
                  placeholder="http://172.16.1.17:13110" className={inputClass} />
              </div>
              <div className="space-y-1.5">
                <label htmlFor="oj-memory-bridge-token" className="block text-sm font-medium text-zinc-700">
                  桥接 Token
                  {data?.hasMemoryBridgeToken && <span className="ml-2 rounded bg-zinc-100 px-1.5 py-0.5 text-[10px] font-medium text-zinc-500">已保存，留空不改动</span>}
                </label>
                <input id="oj-memory-bridge-token" type="password" value={memoryBridgeToken} onChange={e => setMemoryBridgeToken(e.target.value)} disabled={busy} autoComplete="new-password"
                  placeholder={data?.hasMemoryBridgeToken ? "填写新值即替换；留空沿用已保存的 Token" : "未配置可留空"}
                  className={inputClass} />
              </div>
            </div>
            <div className="flex flex-wrap items-center justify-between gap-2 border-t border-zinc-100 pt-3">
              <p className="text-[11px] leading-4 text-zinc-500">勾选来源、修改短码或桥接地址后需要保存；切换 Tab 会丢弃未保存修改。</p>
              <button type="button" onClick={handleSave} disabled={busy} className={cn(buttonPrimary, "h-8 px-3 text-xs")}>
                {save.isPending ? <Loader2 className="size-3.5 animate-spin" aria-hidden /> : null}
                保存数据连接
              </button>
            </div>
          </div>
        </div>
      </section>

      <Dialog open={bundleMode !== null} onOpenChange={open => { if (!open) { setBundleMode(null); setBundlePassphrase(""); setBundleText(""); } }}>
        <DialogContent className="max-w-lg">
          <DialogHeader>
            <DialogTitle className="flex items-center gap-2 text-sm">
              <KeyRound className="size-4 text-red-600" aria-hidden />
              {bundleMode === "export" ? "导出 openJiuwen 配置包" : "导入 openJiuwen 配置包"}
            </DialogTitle>
            <DialogDescription className="text-xs leading-5">
              {bundleMode === "export"
                ? "包含认证、渠道、知识库/记忆库、桥接地址、路由，以及用口令加密的 Client Secret 与桥接 Token。口令不会保存，请与文件分开传递。"
                : "选择源环境导出的 JSON，输入同一口令；导入前会真实测试 token，通过后一次性覆盖本环境全部参数、数据来源与路由。"}
            </DialogDescription>
          </DialogHeader>
          <div className="space-y-3">
            <div className="space-y-1.5">
              <label htmlFor="bundle-passphrase" className="block text-xs font-medium text-zinc-700">
                {bundleMode === "export" ? "加密口令（至少 8 位）" : "解密口令"}
              </label>
              <input id="bundle-passphrase" type="password" value={bundlePassphrase} onChange={event => setBundlePassphrase(event.target.value)}
                autoComplete="new-password" placeholder="口令只用于本次加密/解密，不落库" className={inputClass} />
            </div>
            {bundleMode === "import" && (
              <div className="space-y-1.5">
                <label htmlFor="bundle-file" className="block text-xs font-medium text-zinc-700">配置文件</label>
                <input id="bundle-file" type="file" accept=".json,application/json"
                  className="block w-full rounded-lg border border-zinc-200 bg-white px-3 py-2 text-xs text-zinc-700 file:mr-3 file:rounded-md file:border-0 file:bg-zinc-100 file:px-2.5 file:py-1 file:text-xs file:font-medium file:text-zinc-700"
                  onChange={async event => {
                    const file = event.target.files?.[0];
                    if (!file) { setBundleText(""); return; }
                    try { setBundleText(await file.text()); } catch { notifyLink("error", "读取配置文件失败"); }
                  }} />
                {bundleText && <p className="text-[11px] text-zinc-500">已读取 {bundleText.length} 字节；点「导入」后校验并写入。</p>}
              </div>
            )}
          </div>
          <DialogFooter>
            <button type="button" onClick={() => { setBundleMode(null); setBundlePassphrase(""); setBundleText(""); }} className={buttonOutline}>取消</button>
            {bundleMode === "export" ? (
              <button type="button" disabled={bundlePassphrase.trim().length < 8 || exportBundle.isPending}
                onClick={() => exportBundle.mutate({ passphrase: bundlePassphrase.trim() })}
                className={buttonPrimary}>
                {exportBundle.isPending ? <Loader2 className="size-3.5 animate-spin" aria-hidden /> : <Download className="size-3.5" aria-hidden />}导出文件
              </button>
            ) : (
              <button type="button" disabled={bundlePassphrase.trim().length < 8 || !bundleText.trim() || importBundle.isPending}
                onClick={() => {
                  try {
                    const bundle = JSON.parse(bundleText) as OpenJiuwenBundle;
                    importBundle.mutate({ bundle, passphrase: bundlePassphrase.trim(), expectedVersion: effectiveVersion });
                  } catch {
                    notifyLink("error", "配置文件不是合法 JSON");
                  }
                }}
                className={buttonPrimary}>
                {importBundle.isPending ? <Loader2 className="size-3.5 animate-spin" aria-hidden /> : <Upload className="size-3.5" aria-hidden />}导入并保存
              </button>
            )}
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  );
}

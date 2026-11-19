import { useEffect, useRef, useState } from "react";
import { AlertTriangle, CheckCircle2, ChevronDown, Loader2, MoreHorizontal, Power, RefreshCw, ShieldCheck } from "lucide-react";
import type { OpenJiuwenAgent, OpenJiuwenChecks, OpenJiuwenStatus, OpenJiuwenWorkflow } from "@contracts/openjiuwen";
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

/** 目录行状态：可绑定=中性灰；未开通渠道/未发布=红，避免绿色胶囊刷屏。 */
function bindableStatus(status: string | null, hasChannel: boolean) {
  if (hasChannel) return { text: "可绑定", className: "text-zinc-600", dotClass: "bg-zinc-400" };
  if (status?.toLowerCase() === "published" || status === "1") {
    return { text: "未开通网页渠道", className: "text-red-600", dotClass: "bg-red-400" };
  }
  if (status) return { text: `未发布 · ${status}`, className: "text-red-600", dotClass: "bg-red-400" };
  return { text: "状态未知", className: "text-zinc-500", dotClass: "bg-zinc-300" };
}

/** 一行 Agent 目录：只读展示平台侧名称/状态/渠道；绑定统一在下方业务入口表完成。 */
function AgentRow({ agent }: { agent: OpenJiuwenAgent }) {
  const status = bindableStatus(agent.status, !!agent.shortCode);
  return (
    <div className="min-w-0 px-4 py-2">
      <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
        <p className="text-[13px] font-medium text-zinc-900">{agent.name}</p>
        <span className={cn("inline-flex items-center gap-1 text-[11px]", status.className)}>
          <span className={cn("size-1.5 rounded-full", status.dotClass)} aria-hidden />
          {status.text}
        </span>
        {agent.roles.includes("default") && (
          <span className="rounded bg-red-50 px-1.5 py-0.5 text-[10px] font-medium text-red-700">报价默认</span>
        )}
        {agent.roles.includes("contract") && (
          <span className="rounded bg-zinc-100 px-1.5 py-0.5 text-[10px] font-medium text-zinc-600">合同审查</span>
        )}
      </div>
      {agent.description && (
        <p className="mt-0.5 line-clamp-1 text-[11px] leading-4 text-zinc-500" title={agent.description}>
          {agent.description}
        </p>
      )}
      <p className="mt-1 text-[11px] leading-4 text-zinc-400">
        {agent.shortCode
          ? <>渠道 <span className="font-mono text-zinc-600">{agent.shortCode}</span>{agent.channelStatus ? ` · ${agent.channelStatus}` : ""}</>
          : "网页渠道未开通，暂时不能绑定"}
        {agent.creator ? ` · 创建人 ${agent.creator}` : ""}
      </p>
    </div>
  );
}

/** 一行工作流目录：与 Agent 同行样式，同样只读。 */
function WorkflowRow({ workflow }: { workflow: OpenJiuwenWorkflow }) {
  const status = bindableStatus(workflow.status, !!workflow.shortCode);
  return (
    <div className="min-w-0 px-4 py-2">
      <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
        <p className="text-[13px] font-medium text-zinc-900">{workflow.name}</p>
        <span className={cn("inline-flex items-center gap-1 text-[11px]", status.className)}>
          <span className={cn("size-1.5 rounded-full", status.dotClass)} aria-hidden />
          {status.text}
        </span>
      </div>
      {workflow.description && (
        <p className="mt-0.5 line-clamp-1 text-[11px] leading-4 text-zinc-500" title={workflow.description}>
          {workflow.description}
        </p>
      )}
      <p className="mt-1 text-[11px] leading-4 text-zinc-400">
        {workflow.shortCode
          ? <>渠道 <span className="font-mono text-zinc-600">{workflow.shortCode}</span>{workflow.channelStatus ? ` · ${workflow.channelStatus}` : ""}</>
          : "网页渠道未开通，暂时不能绑定"}
        {workflow.creator ? ` · 创建人 ${workflow.creator}` : ""}
      </p>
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

/**
 * AI 中台「设置」Tab 的主链路：
 * 第一张卡收口「状态 + 健康 + 接入参数」，参数默认摘要、低频才展开编辑；
 * 第二张卡收口「合同报价 AI 路由」：模块默认 + 失败兜底 + 业务入口绑定；
 * Agent / 工作流目录收进第一张卡，默认折叠、只读，绑定统一走路由表。
 * 契约（R9）：库配置优先、.env 兜底；secret 只存密文、页面永不回显；
 * 测试连接（token 必过、agent ping 允许失败）只验证不落库；停用即降级商汤。
 */
export function OpenJiuwenSettingsCard({ isAdmin }: Props) {
  const utils = trpc.useUtils();
  const confirmDialog = useConfirm();
  const status = trpc.aiSettings.openjiuwenStatus.useQuery(undefined, { enabled: isAdmin, retry: false });

  const [authBase, setAuthBase] = useState("");
  const [realm, setRealm] = useState("");
  const [clientId, setClientId] = useState("");
  const [clientSecret, setClientSecret] = useState("");
  const [gateway, setGateway] = useState("");
  const [workspaceId, setWorkspaceId] = useState("");
  const [agentShortCode, setAgentShortCode] = useState("");
  const [contractShortCode, setContractShortCode] = useState("");
  // null = 跟随状态：未配置时默认展开，已配置时默认收起；用户点「编辑 / 取消」后以用户选择为准。
  const [editingParams, setEditingParams] = useState<boolean | null>(null);
  const [importOpen, setImportOpen] = useState(false);
  const [importText, setImportText] = useState("");

  // 两张卡各自显示自己的操作结果：参数保存的错误不跑到路由卡，绑定的结果也不藏在页面顶部。
  const [linkMessage, setLinkMessage] = useState("");
  const [linkTone, setLinkTone] = useState<"ok" | "error">("ok");
  const [dirMessage, setDirMessage] = useState("");
  const [dirTone, setDirTone] = useState<"ok" | "error">("ok");
  const [routeMessage, setRouteMessage] = useState("");
  const [routeTone, setRouteTone] = useState<"ok" | "error">("ok");

  const notifyLink = (tone: "ok" | "error", text: string) => { setLinkTone(tone); setLinkMessage(text); };
  const notifyDir = (tone: "ok" | "error", text: string) => { setDirTone(tone); setDirMessage(text); };
  const notifyRoute = (tone: "ok" | "error", text: string) => { setRouteTone(tone); setRouteMessage(text); };
  const onLinkError = (error: { message: string }) => notifyLink("error", readableError(error));
  const onDirError = (error: { message: string }) => notifyDir("error", readableError(error));
  const onRouteError = (error: { message: string }) => notifyRoute("error", readableError(error));

  const save = trpc.aiSettings.openjiuwenSave.useMutation({
    onError: onLinkError,
    onSuccess(data) {
      utils.aiSettings.openjiuwenStatus.setData(undefined, data);
      setAgentShortCode(data.agentShortCode ?? "");
      setContractShortCode(data.contractShortCode ?? "");
      setClientSecret("");
      setEditingParams(false);
      notifyLink("ok", "已测试并保存，三个入口立即改用新配置。");
    },
  });
  const disable = trpc.aiSettings.openjiuwenDisable.useMutation({
    onError: onLinkError,
    onSuccess(data) {
      utils.aiSettings.openjiuwenStatus.setData(undefined, data);
      notifyLink("ok", "已停用：中台调用全部降级商汤/规则，配置保留，可随时再启用。");
    },
  });

  // Agent 中台目录：名称/状态/渠道短码以平台为准，本地只缓存。
  const agentsQuery = trpc.aiSettings.openjiuwenAgents.useQuery(undefined, { enabled: isAdmin, retry: false });
  const syncAgents = trpc.aiSettings.openjiuwenAgentsSync.useMutation({
    onError: onDirError,
    onSuccess(data) {
      utils.aiSettings.openjiuwenAgents.setData(undefined, data);
      if (data.ok) notifyDir("ok", `已同步 ${data.agents.length} 个 Agent、${data.workflows.length} 个工作流（名称与状态来自 Agent 中台）。`);
      else notifyDir("error", data.error ?? "Agent 目录同步失败");
    },
  });

  // 业务入口 × 智能体/工作流：只存平台稳定 ID，名称由目录实时解析。
  const routesQuery = trpc.aiSettings.agentRoutes.useQuery(undefined, { enabled: isAdmin, retry: false });
  // 合同报价的失败兜底：默认大语言模型（来自商汤兜底链路配置）。
  const modelSettings = trpc.aiSettings.get.useQuery(undefined, { enabled: isAdmin, retry: false });
  const bindRoute = trpc.aiSettings.agentRouteBind.useMutation({
    onError: onRouteError,
    onSuccess(data) {
      utils.aiSettings.agentRoutes.setData(undefined, data);
      notifyRoute("ok", "业务路由已更新，下一个请求立即生效。");
    },
  });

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
  }, [status.data]);

  if (!isAdmin) return null;

  const data: OpenJiuwenStatus | undefined = status.data;
  const busy = save.isPending || disable.isPending;
  const state = data?.state ?? "unconfigured";
  const source = data?.source ?? "none";
  const effectiveVersion = data?.version ?? 0;
  const shownChecks = data?.checks ?? null;
  const paramsOpen = editingParams ?? (state === "unconfigured" && !!data);

  const agentData = agentsQuery.data;
  const agents = agentData?.agents ?? [];
  const workflows = agentData?.workflows ?? [];
  const channelAgents = agents.filter(agent => !!agent.shortCode);
  const channelWorkflows = workflows.filter(workflow => !!workflow.shortCode);
  const agentError = agentsQuery.error?.message ?? agentData?.error ?? "";
  const agentsLoading = agentsQuery.isLoading || syncAgents.isPending;

  // 合同报价模块默认：绑定在 contractQuoteDefault；无显式绑定时沿用平台默认。
  const moduleDefault = routesQuery.data?.routes.find(route => route.moduleKey === "contractQuoteDefault")?.targets[0];
  const moduleDefaultName = moduleDefault?.published ? moduleDefault.name : moduleDefault ? null : routesQuery.data?.defaultAgentName;
  const defaultModelName = modelSettings.data?.state === "configured" ? modelSettings.data.model : null;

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
    setLinkMessage("");
    save.mutate({
      ...draft,
      clientSecret: clientSecret.trim() || undefined,
      contractShortCode: contractShortCode.trim() || "",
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
      routes: Object.fromEntries(routeEntries),
    };
  };

  const handleCopyConfig = async () => {
    const text = JSON.stringify(buildConfigExport(), null, 2);
    try {
      await navigator.clipboard.writeText(text);
      notifyLink("ok", "配置已复制到剪贴板（不含 Client Secret）。");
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
      const routeCount = raw.routes && typeof raw.routes === "object" ? Object.keys(raw.routes as object).length : 0;
      setEditingParams(true);
      setImportOpen(false);
      setImportText("");
      notifyLink(
        "ok",
        `已填入接入参数${routeCount ? `；路由绑定（${routeCount} 项）需在本环境同步目录后重新选择` : ""}。填写 Secret 后点「测试并保存」。`,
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
            note={paramsOpen ? "修改后点右上「测试并保存」才生效；Secret 加密保存、不回显" : "保存在本系统数据库；修改会影响所有智能体入口"}
            action={(
              <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
                <button type="button" onClick={() => void handleCopyConfig()} disabled={busy} className={textActionClass}>复制配置</button>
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
            title="Agent 与工作流目录"
            note={agentData?.syncedAt
              ? `${agentData.stale ? "使用上次同步的目录" : "最近同步"} ${new Date(agentData.syncedAt).toLocaleString()}${agentData.workspaceId ? ` · 工作空间 ${agentData.workspaceId.slice(0, 8)}…` : ""}`
              : "尚未同步；新增 Agent 或工作流发布网页渠道后点「同步」"}
            action={(
              <button type="button" onClick={() => syncAgents.mutate()} disabled={busy || agentsLoading} className={cn(buttonOutline, "h-8 px-3 text-xs")}>
                {syncAgents.isPending ? <Loader2 className="size-3.5 animate-spin" aria-hidden /> : <RefreshCw className="size-3.5" aria-hidden />}
                同步
              </button>
            )}
          />
          {dirMessage && (
            <p
              role={dirTone === "ok" ? "status" : "alert"}
              className={cn("mt-2 flex items-start gap-1.5 text-xs leading-5", dirTone === "ok" ? "text-zinc-600" : "text-red-700")}
            >
              {dirTone === "ok"
                ? <CheckCircle2 className="mt-0.5 size-3.5 shrink-0 text-zinc-500" aria-hidden />
                : <AlertTriangle className="mt-0.5 size-3.5 shrink-0 text-red-500" aria-hidden />}
              {dirMessage}
            </p>
          )}
          {agentError && (
            <p role="alert" className="mt-3 rounded-lg border border-red-100 bg-red-50/60 px-3 py-2 text-xs leading-5 text-red-700">
              {agentError}{agents.length > 0 ? "；下方为上次成功同步的目录。" : ""}
            </p>
          )}
          {agentsLoading && agents.length === 0 && workflows.length === 0 ? (
            <div role="status" className="mt-3 flex items-center gap-2 text-xs text-zinc-500">
              <Loader2 className="size-4 animate-spin" aria-hidden />正在从 Agent 中台读取目录…
            </div>
          ) : agents.length === 0 && workflows.length === 0 ? (
            <div className="mt-3 rounded-xl border border-dashed border-zinc-200 bg-zinc-50/60 px-4 py-4 text-xs leading-5 text-zinc-500">
              当前工作空间还没有可用的 Agent 或工作流。先在 openJiuwen 创建并发布网页渠道，然后点「同步」。
            </div>
          ) : (
            <details className="group mt-3 overflow-hidden rounded-xl border border-zinc-200">
              <summary className="flex cursor-pointer select-none items-center justify-between gap-3 bg-zinc-50/60 px-4 py-2.5 text-xs leading-5 text-zinc-600 [&::-webkit-details-marker]:hidden">
                <span>
                  目录：{agents.length} 个智能体 · {workflows.length} 个工作流
                  <span className="ml-1 text-zinc-400">（只读）</span>
                </span>
                <ChevronDown className="size-3.5 shrink-0 text-zinc-400 transition-transform group-open:rotate-180 motion-reduce:transition-none" aria-hidden />
              </summary>
              <div className="border-t border-zinc-200">
                {agents.length > 0 && (
                  <div className="divide-y divide-zinc-100">
                    {agents.map(agent => <AgentRow key={agent.agentId} agent={agent} />)}
                  </div>
                )}
                {workflows.length > 0 && (
                  <div className={cn("divide-y divide-zinc-100", agents.length > 0 && "border-t border-zinc-200")}>
                    <p className="px-4 pb-1 pt-2 text-[11px] font-medium text-zinc-400">工作流</p>
                    {workflows.map(workflow => <WorkflowRow key={workflow.workflowId} workflow={workflow} />)}
                  </div>
                )}
              </div>
            </details>
          )}
        </div>
      </section>

      {/* 合同报价 AI 路由：模块默认 + 失败兜底 + 业务入口绑定，一张卡内完成 */}
      <section aria-label="合同报价 AI 路由" className={cardClass}>
        <header className="px-5 py-4">
          <div className="flex min-w-0 items-start gap-2.5">
            <span className="mt-0.5 flex size-9 shrink-0 items-center justify-center rounded-lg bg-red-50 text-red-600 ring-1 ring-red-100">
              <GameIcon svg={presetIconSvg.templateAgent} size={18} />
            </span>
            <div className="min-w-0">
              <h2 className="text-sm font-semibold text-zinc-900">合同报价 AI 路由</h2>
              <p className="mt-0.5 text-[11px] leading-4 text-zinc-500">按业务入口选择智能体或工作流；失败时改用默认大语言模型</p>
            </div>
          </div>
        </header>

        {routeMessage && (
          <div className="border-t border-zinc-100 px-5 py-2.5">
            <p
              role={routeTone === "ok" ? "status" : "alert"}
              className={cn("flex items-start gap-1.5 text-xs leading-5", routeTone === "ok" ? "text-zinc-600" : "text-red-700")}
            >
              {routeTone === "ok"
                ? <CheckCircle2 className="mt-0.5 size-3.5 shrink-0 text-zinc-500" aria-hidden />
                : <AlertTriangle className="mt-0.5 size-3.5 shrink-0 text-red-500" aria-hidden />}
              {routeMessage}
            </p>
          </div>
        )}

        <div className="border-t border-zinc-100 px-5 py-4">
          {routesQuery.error && (
            <p role="alert" className="mt-3 rounded-lg border border-red-100 bg-red-50/60 px-3 py-2 text-xs leading-5 text-red-700">
              {routesQuery.error.message}
            </p>
          )}
          {state !== "enabled" && (
            <p className="mb-3 text-[11px] leading-4 text-zinc-400">保存接入参数并启用后即可绑定；在此之前各入口沿用默认降级链。</p>
          )}
          {routesQuery.data ? (
            <div className="overflow-hidden rounded-xl border border-zinc-200">
              <div className="flex flex-col gap-2 bg-zinc-50/60 px-4 py-2.5 sm:flex-row sm:items-center sm:justify-between">
                <div className="min-w-0">
                  <p className="flex flex-wrap items-center gap-2 text-[13px] font-medium text-zinc-900">
                    模块默认智能体
                    <span className="rounded bg-white px-1.5 py-0.5 text-[10px] font-medium text-zinc-500 ring-1 ring-zinc-200">合同报价</span>
                  </p>
                  <p className="mt-0.5 text-[11px] leading-4 text-zinc-500">未单独绑定的入口沿用这里的智能体</p>
                </div>
                <div className="flex items-center gap-2">
                  <select
                    value={moduleDefault?.id ?? ""}
                    onChange={event => {
                      const value = event.target.value;
                      bindRoute.mutate({ moduleKey: "contractQuoteDefault", targets: value ? [{ kind: "agent", id: value }] : [], expectedVersion: routesQuery.data!.version });
                    }}
                    disabled={busy || bindRoute.isPending || !routesQuery.data.ok}
                    aria-label="模块默认智能体"
                    className="h-8 min-w-0 flex-1 rounded-lg border border-zinc-200 bg-white px-2 text-xs text-zinc-700 focus:border-red-300 focus:outline-none focus:ring-2 focus:ring-red-100 sm:w-auto sm:flex-none sm:min-w-[190px]"
                  >
                    <option value="">{routesQuery.data.defaultAgentName ? `沿用平台默认 · ${routesQuery.data.defaultAgentName}` : "沿用平台默认"}</option>
                    {moduleDefault && !moduleDefault.published && <option value={moduleDefault.id} disabled>{moduleDefault.name ?? "目标不可用"}</option>}
                    <optgroup label="智能体">
                      {channelAgents.map(agent => (
                        <option key={agent.agentId} value={agent.agentId}>{agent.name}</option>
                      ))}
                    </optgroup>
                  </select>
                </div>
              </div>
              <div className="flex flex-wrap items-center justify-between gap-x-3 gap-y-1 border-t border-zinc-200 bg-white px-4 py-2 text-xs">
                <span className="font-medium text-zinc-800">失败兜底</span>
                <span className="text-zinc-600">
                  {modelSettings.isLoading ? "正在读取默认模型…" : defaultModelName ? `默认大语言模型 · ${defaultModelName}` : "默认大语言模型未配置"}
                </span>
              </div>
              <div className="divide-y divide-zinc-100 border-t border-zinc-200">
                {routesQuery.data.routes.filter(route => route.moduleKey !== "contractQuoteDefault").map(route => {
                  const first = route.targets[0];
                  const current = first ? (first.kind === "workflow" ? `wf:${first.id}` : first.id) : "";
                  const followedDefault = route.targets.length === 0;
                  const missing = route.targets.some(target => target.missing);
                  const unpublished = route.targets.some(target => !target.missing && !target.published);
                  return (
                    <div key={route.moduleKey} className="flex flex-wrap items-center justify-between gap-2 px-4 py-2">
                      <p className="min-w-0 truncate text-[13px] font-medium text-zinc-900">
                        {route.label}
                        <span className="ml-2 hidden text-[10px] font-normal text-zinc-400 sm:inline">{route.description}</span>
                      </p>
                      <div className="flex shrink-0 items-center gap-2">
                        {followedDefault
                          ? (route.moduleKey === "quoteEstimate" && !moduleDefault
                            ? <span className="text-[11px] text-zinc-400">默认模型</span>
                            : moduleDefaultName ? null : <span className="text-[11px] text-zinc-400">默认模型</span>)
                          : missing
                            ? <span className="text-[11px] font-medium text-red-600">目录缺失</span>
                            : unpublished
                              ? <span className="text-[11px] font-medium text-red-600">缺渠道</span>
                              : (
                                <span className="inline-flex items-center" title="已发布">
                                  <span className="size-1.5 rounded-full bg-zinc-400" aria-hidden />
                                  <span className="sr-only">已发布</span>
                                </span>
                              )}
                        <select
                          value={current}
                          onChange={event => {
                            if (!routesQuery.data) return;
                            const value = event.target.value;
                            bindRoute.mutate({
                              moduleKey: route.moduleKey,
                              targets: value
                                ? [value.startsWith("wf:")
                                  ? { kind: "workflow", id: value.slice(3) }
                                  : { kind: "agent", id: value }]
                                : [],
                              expectedVersion: routesQuery.data.version,
                            });
                          }}
                          disabled={busy || bindRoute.isPending || !routesQuery.data.ok}
                          aria-label={`${route.label} 使用智能体`}
                          className="h-8 min-w-0 flex-1 rounded-lg border border-zinc-200 bg-white px-2 text-xs text-zinc-700 focus:border-red-300 focus:outline-none focus:ring-2 focus:ring-red-100 sm:w-auto sm:flex-none sm:min-w-[190px]"
                        >
                          <option value="">
                            {route.moduleKey === "quoteEstimate" && !moduleDefault
                              ? "默认大语言模型"
                              : moduleDefaultName ? `跟随模块默认 · ${moduleDefaultName}` : "跟随模块默认"}
                          </option>
                          {first && !first.published && <option value={current} disabled>{first.name ?? "目标不可用"}</option>}
                          <optgroup label="智能体">
                            {channelAgents.map(agent => (
                              <option key={agent.agentId} value={agent.agentId}>{agent.name}</option>
                            ))}
                          </optgroup>
                          {route.kinds.includes("workflow") && (
                            <optgroup label="工作流">
                              {channelWorkflows.map(workflow => (
                                <option key={workflow.workflowId} value={`wf:${workflow.workflowId}`}>{workflow.name}</option>
                              ))}
                            </optgroup>
                          )}
                        </select>
                      </div>
                    </div>
                  );
                })}
              </div>
            </div>
          ) : (
            <p className="mt-3 text-xs text-zinc-500">正在读取业务路由…</p>
          )}
          <p className="mt-2 text-[11px] leading-4 text-zinc-400">
            中台超时、断开或结果无效时，改用默认大语言模型。主动停止会结束任务。
          </p>
        </div>
      </section>
    </div>
  );
}

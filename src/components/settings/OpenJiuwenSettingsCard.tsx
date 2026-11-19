import { useEffect, useRef, useState } from "react";
import { ClipboardPaste, Copy, Loader2, RefreshCw, ShieldCheck } from "lucide-react";
import type { OpenJiuwenAgent, OpenJiuwenChecks, OpenJiuwenStatus } from "@contracts/openjiuwen";
import { trpc } from "@/providers/trpc";
import { cn } from "@/lib/utils";
import { GameIcon } from "@/components/icons/GameIcon";
import { presetIconSvg } from "@/components/icons/presetIcons";
import { checkIconSvg } from "@/components/icons/simpleIcons";
import { iconGlyph } from "./glyph";
import {
  settingsDangerButton as buttonDanger,
  settingsInputClass as inputClass,
  settingsOutlineButton as buttonOutline,
  settingsPrimaryButton as buttonPrimary,
  SettingsSectionTitle as SectionTitle,
  SettingsStatusBadge,
  type SettingsBadgeTone,
} from "./settingsUi";
import { useConfirm } from "@/components/common/AppConfirm";

type Props = { isAdmin: boolean };

/** 检测结果行：token / agent / 工具数三段，成功绿勾、失败红叉（lucide，不用 emoji）。 */
function ChecksStrip({ checks }: { checks: OpenJiuwenChecks }) {
  const items = [
    { label: "token", ok: checks.tokenOk, okText: checks.tokenLatencyMs != null ? `${checks.tokenLatencyMs}ms` : "通过", err: checks.tokenError },
    { label: "agent", ok: checks.agentOk, okText: checks.agentLatencyMs != null ? `${checks.agentLatencyMs}ms` : "通过", err: checks.agentError },
    ...(checks.toolCount != null ? [{ label: "工具", ok: true, okText: `${checks.toolCount} 个`, err: null as string | null | undefined }] : []),
  ];
  return (
    <div className="space-y-1.5">
      <p className="flex flex-wrap items-center gap-x-4 gap-y-1 text-xs">
        {items.map(item => (
          <span key={item.label} className={cn("inline-flex items-center gap-1 tabular-nums", item.ok ? "text-zinc-700" : "text-red-700")}>
            {item.ok
              ? <span className="text-zinc-500"><GameIcon svg={checkIconSvg} size={14} /></span>
              : <span className="text-red-600"><GameIcon svg={presetIconSvg.highRisk} size={14} /></span>}
            {item.label} {item.ok ? item.okText : `失败${item.err ? `：${item.err}` : ""}`}
          </span>
        ))}
      </p>
      {checks.checkedNote && !checks.agentOk && <p className="text-[11px] leading-4 text-zinc-500">{checks.checkedNote}</p>}
    </div>
  );
}

/**
 * 一行 Agent 目录：名称/状态/渠道短码来自平台；只读展示，绑定统一在「业务入口 × 智能体」表中完成。
 */
function AgentRow({ agent }: { agent: OpenJiuwenAgent }) {
  const published = agent.status?.toLowerCase() === "published";
  const tone: SettingsBadgeTone = published ? "ok" : agent.status ? "warning" : "neutral";
  const statusText = published ? "已发布" : agent.status ? `状态：${agent.status}` : "状态未知";
  return (
    <div className="flex flex-wrap items-start justify-between gap-3 px-4 py-2">
      <div className="min-w-0 flex-1">
        <div className="flex flex-wrap items-center gap-2">
          <p className="text-sm font-semibold text-zinc-900">{agent.name}</p>
          <SettingsStatusBadge tone={tone} text={statusText} />
          {agent.roles.includes("default") && (
            <span className="rounded-full border border-red-200 bg-red-50 px-2 py-0.5 text-[10px] font-medium text-red-700">报价默认</span>
          )}
          {agent.roles.includes("contract") && (
            <span className="rounded-full border border-zinc-200 bg-zinc-50 px-2 py-0.5 text-[10px] font-medium text-zinc-600">合同审查</span>
          )}
        </div>
        {agent.description && <p className="mt-0.5 line-clamp-1 text-[11px] leading-5 text-zinc-500">{agent.description}</p>}
        <p className="mt-1 text-[11px] leading-4 text-zinc-400">
          {agent.shortCode
            ? <>渠道 <span className="font-mono text-zinc-600">{agent.shortCode}</span>{agent.channelStatus ? ` · ${agent.channelStatus}` : ""}</>
            : "未发布网页渠道，暂时不能绑定"}
          {agent.creator ? ` · 创建人 ${agent.creator}` : ""}
        </p>
      </div>
    </div>
  );
}

/**
 * AI 中台「设置」Tab：接入参数 + Agent 中台智能体目录/路由 + 连通性检测。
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
  const [message, setMessage] = useState("");
  const [messageTone, setMessageTone] = useState<"ok" | "error">("ok");
  const [importOpen, setImportOpen] = useState(false);
  const [importText, setImportText] = useState("");

  const notify = (tone: "ok" | "error", text: string) => { setMessageTone(tone); setMessage(text); };
  const onError = (error: { message: string }) => {
    // 输入校验错误是 Zod 的 JSON 数组，直接展示不可读；提取每条 message 后合并。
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
    notify("error", text);
  };

  const save = trpc.aiSettings.openjiuwenSave.useMutation({
    onError,
    onSuccess(data) {
      utils.aiSettings.openjiuwenStatus.setData(undefined, data);
      setAgentShortCode(data.agentShortCode ?? "");
      setContractShortCode(data.contractShortCode ?? "");
      setClientSecret("");
      notify("ok", "已测试并保存，三个入口立即改用新配置。");
    },
  });
  const disable = trpc.aiSettings.openjiuwenDisable.useMutation({
    onError,
    onSuccess(data) {
      utils.aiSettings.openjiuwenStatus.setData(undefined, data);
      notify("ok", "已停用：中台调用全部降级商汤/规则，配置保留，可随时再启用。");
    },
  });

  // Agent 中台目录：名称/状态/渠道短码以平台为准，本地只缓存。
  const agentsQuery = trpc.aiSettings.openjiuwenAgents.useQuery(undefined, { enabled: isAdmin, retry: false });
  const syncAgents = trpc.aiSettings.openjiuwenAgentsSync.useMutation({
    onError,
    onSuccess(data) {
      utils.aiSettings.openjiuwenAgents.setData(undefined, data);
      if (data.ok) notify("ok", `已同步 ${data.agents.length} 个 Agent（名称与状态来自 Agent 中台）。`);
      else notify("error", data.error ?? "Agent 目录同步失败");
    },
  });
  const bindAgent = trpc.aiSettings.openjiuwenBindAgent.useMutation({
    onError,
    onSuccess(data) {
      utils.aiSettings.openjiuwenStatus.setData(undefined, data);
      setAgentShortCode(data.agentShortCode ?? "");
      setContractShortCode(data.contractShortCode ?? "");
      void utils.aiSettings.openjiuwenAgents.invalidate();
      void utils.aiSettings.agentRoutes.invalidate();
      notify("ok", "智能体路由已更新，下一个请求立即生效。");
    },
  });

  // 业务入口 × 智能体：只存平台稳定 ID，名称由目录实时解析。
  const routesQuery = trpc.aiSettings.agentRoutes.useQuery(undefined, { enabled: isAdmin, retry: false });
  const bindRoute = trpc.aiSettings.agentRouteBind.useMutation({
    onError,
    onSuccess(data) {
      utils.aiSettings.agentRoutes.setData(undefined, data);
      notify("ok", "业务路由已更新，下一个请求立即生效。");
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

  const agentData = agentsQuery.data;
  const agents = agentData?.agents ?? [];
  const channelAgents = agents.filter(agent => !!agent.shortCode);
  const workflows = agentData?.workflows ?? [];
  const channelWorkflows = workflows.filter(workflow => !!workflow.shortCode);
  const agentError = agentsQuery.error?.message ?? agentData?.error ?? "";
  const agentsLoading = agentsQuery.isLoading || syncAgents.isPending;
  const canBind = state === "enabled" && effectiveVersion > 0 && !bindAgent.isPending;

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
    if (!baseFilled) { notify("error", "接入参数与默认渠道还有必填项为空。"); return; }
    if (!clientSecret.trim() && !(data?.hasSecret)) {
      notify("error", "首次保存需要填写 Client Secret；保存后就不再需要重复填写。");
      return;
    }
    setMessage("");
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
      notify("ok", "配置已复制到剪贴板（不含 Client Secret）。");
    } catch {
      notify("error", "浏览器未授予剪贴板权限，请手动复制。");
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
      notify(
        "ok",
        `已填入接入参数${routeCount ? `；路由绑定（${routeCount} 项）需在本环境同步目录后重新选择` : ""}。填写 Secret 后点「测试并保存」。`,
      );
      setImportOpen(false);
      setImportText("");
    } catch (error) {
      notify("error", `导入失败：${(error as Error).message}`);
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
    setMessage("");
    disable.mutate({ expectedVersion: effectiveVersion });
  };

  return (
    <div className="space-y-4">
      {/* 状态条：当前生效状态 + 保存 / 停用（动效与审计 Tab 同套 quote-v3-rise） */}
      <section aria-label="中台状态" className="quote-v3-rise rounded-2xl border border-zinc-200/80 bg-white px-5 py-4 shadow-xs">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="flex items-center gap-2.5">
            <span className="flex size-9 items-center justify-center rounded-lg bg-red-50 text-red-600 ring-1 ring-red-100">
              <GameIcon svg={presetIconSvg.aiMiddle} size={18} />
            </span>
            <div>
              <h3 className="text-sm font-semibold text-zinc-900">openJiuwen 智能体平台</h3>
              <p className="text-xs text-zinc-500">配置存数据库、环境变量兜底；调用失败自动降级商汤/规则</p>
              {data?.checkedAt && (
                <p className="mt-1 text-[11px] tabular-nums text-zinc-500">
                  上次检测 {new Date(data.checkedAt).toLocaleString()}
                  {data.checks ? ` · token ${data.checks.tokenOk ? "✓" : "✗"} · agent ${data.checks.agentOk ? "✓" : "✗"}` : ""}
                </p>
              )}
            </div>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <SettingsStatusBadge tone={stateBadge.tone} text={stateBadge.text} />
            <button type="button" onClick={handleSave} disabled={busy} className={buttonPrimary}>
              {save.isPending ? <Loader2 className="size-4 animate-spin" aria-hidden /> : <ShieldCheck className="size-4" aria-hidden />}
              测试并保存
            </button>
            {state === "enabled" && (
              <button type="button" onClick={handleDisable} disabled={busy} className={buttonDanger}>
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
      </section>

      {/* 接入参数：openJiuwen 平台侧一次性信息 */}
      <section aria-label="接入参数" className="quote-v3-rise rounded-2xl border border-zinc-200/80 bg-white p-5 shadow-xs">
        <SectionTitle icon={iconGlyph(presetIconSvg.connection)} title="接入参数" note="平台连接信息；改这里会同时影响下面所有智能体入口" />
        <details className="mt-3 rounded-xl border border-zinc-200 bg-zinc-50/40 px-4 py-3">
          <summary className="cursor-pointer select-none text-xs leading-5 text-zinc-600">
            当前：<span className="text-zinc-800">{data?.authBase || "未配置"}</span>
            <span className="text-zinc-400"> · {data?.realm || "—"} · Secret {data?.hasSecret ? "已保存" : "未保存"}</span>
            <span className="ml-1 text-zinc-400">（点击展开修改）</span>
          </summary>
        <div className="mt-3 flex flex-wrap items-center gap-2">
          <button type="button" onClick={() => void handleCopyConfig()} disabled={busy} className={buttonOutline}>
            <Copy className="size-3.5" aria-hidden />复制配置
          </button>
          <button type="button" onClick={() => setImportOpen(value => !value)} disabled={busy} className={buttonOutline}>
            <ClipboardPaste className="size-3.5" aria-hidden />粘贴导入
          </button>
          <span className="text-[11px] text-zinc-400">不含 Client Secret；换环境时 Secret 填一次即可</span>
        </div>
        {importOpen && (
          <div className="mt-3 rounded-xl border border-zinc-200 bg-zinc-50/40 p-3">
            <textarea
              value={importText}
              onChange={event => setImportText(event.target.value)}
              rows={6}
              placeholder="粘贴另一环境复制的配置 JSON（Secret 不会包含在内）…"
              className="w-full rounded-lg border border-zinc-200 bg-white px-3 py-2 font-mono text-xs leading-5 text-zinc-700 focus:border-red-300 focus:outline-none focus:ring-2 focus:ring-red-100"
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
        <div className="mt-4 grid gap-4 sm:grid-cols-2">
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
        <details className="mt-4 rounded-xl border border-zinc-200 bg-zinc-50/40 px-4 py-3">
          <summary className="cursor-pointer select-none text-xs font-medium text-zinc-600">高级设置 · 网关与工作空间（通常保持已保存的值即可）</summary>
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
        </details>
      </section>

      {/* 智能体目录与路由：名称/状态/渠道短码来自 Agent 中台；后续新增 Agent 点同步即出现 */}
      <section aria-label="Agent 中台智能体" className="quote-v3-rise rounded-2xl border border-zinc-200/80 bg-white p-5 shadow-xs">
        <div className="flex flex-wrap items-start justify-between gap-3">
          <SectionTitle
            icon={iconGlyph(presetIconSvg.templateAgent)}
            title="Agent 中台智能体"
            note="名称、发布状态与渠道短码实时取自 openJiuwen Agent 中台；本地不改名。新增 Agent 发布网页渠道后点「同步」即可选择"
          />
          <button type="button" onClick={() => syncAgents.mutate()} disabled={busy || agentsLoading} className={buttonOutline}>
            {syncAgents.isPending ? <Loader2 className="size-4 animate-spin" aria-hidden /> : <RefreshCw className="size-4" aria-hidden />}
            同步 Agent 目录
          </button>
        </div>

        {(agentData?.syncedAt || agentData?.stale) && (
          <p className="mt-2 text-[11px] text-zinc-400">
            {agentData?.stale ? "使用上次同步的目录：" : "最近同步："}
            {agentData?.syncedAt ? new Date(agentData.syncedAt).toLocaleString() : "未同步"}
            {agentData?.workspaceId ? ` · 工作空间 ${agentData.workspaceId.slice(0, 8)}…` : ""}
          </p>
        )}

        {agentError && (
          <p role="alert" className="mt-3 rounded-lg border border-red-100 bg-red-50/60 px-3 py-2 text-xs leading-5 text-red-700">
            {agentError}{agents.length > 0 ? "；下方为上次成功同步的目录。" : ""}
          </p>
        )}

        <details className="mt-3 rounded-xl border border-zinc-200 bg-zinc-50/40 px-4 py-3">
          <summary className="cursor-pointer select-none text-xs leading-5 text-zinc-600">
            目录：{agents.length} 个智能体 · {workflows.length} 个工作流（点开查看，只读）
          </summary>
        {agentsLoading && agents.length === 0 ? (
          <div role="status" className="mt-4 flex items-center gap-2 text-xs text-zinc-500">
            <Loader2 className="size-4 animate-spin" aria-hidden />正在从 Agent 中台读取智能体…
          </div>
        ) : agents.length === 0 ? (
          <div className="mt-4 rounded-xl border border-dashed border-zinc-200 bg-zinc-50/60 px-4 py-5 text-xs leading-5 text-zinc-500">
            当前工作空间还没有可用的 Agent。先在 openJiuwen 创建智能体并发布网页渠道，然后点「同步 Agent 目录」。
          </div>
        ) : (
          <div className="mt-4 divide-y divide-zinc-100 rounded-xl border border-zinc-200">
            {agents.map(agent => (
              <AgentRow key={agent.agentId} agent={agent} />
            ))}
          </div>
        )}

        {workflows.length > 0 && (
          <div className="mt-3">
            <p className="mb-1.5 text-[11px] font-medium uppercase tracking-wider text-zinc-400">工作流</p>
            <div className="divide-y divide-zinc-100 rounded-xl border border-zinc-200">
              {workflows.map(workflow => (
                <div key={workflow.workflowId} className="px-4 py-2">
                  <div className="flex flex-wrap items-center gap-2">
                    <p className="text-sm font-semibold text-zinc-900">{workflow.name}</p>
                    <SettingsStatusBadge
                      tone={workflow.status === "1" ? "ok" : workflow.status ? "warning" : "neutral"}
                      text={workflow.status === "1" ? "已启用" : workflow.status ? `状态：${workflow.status}` : "状态未知"}
                    />
                  </div>
                  {workflow.description && <p className="mt-0.5 line-clamp-1 text-[11px] leading-5 text-zinc-500">{workflow.description}</p>}
                  <p className="mt-1 text-[11px] leading-4 text-zinc-400">
                    {workflow.shortCode
                      ? <>渠道 <span className="font-mono text-zinc-600">{workflow.shortCode}</span>{workflow.channelStatus ? ` · ${workflow.channelStatus}` : ""}</>
                      : "未发布网页渠道，暂时不能绑定"}
                    {workflow.creator ? ` · 创建人 ${workflow.creator}` : ""}
                  </p>
                </div>
              ))}
            </div>
          </div>
        )}

        {!canBind && agents.length > 0 && (
          <p className="mt-2 text-[11px] leading-4 text-zinc-400">保存接入参数并启用后，可直接在表中把 Agent 设为默认或业务入口。</p>
        )}

        <p className="mt-3 text-[11px] leading-4 text-zinc-400">
          绑定统一在下方「业务入口 × 智能体」表中完成，目录这里只读。
        </p>
        </details>
      </section>

      {/* 业务入口 × 智能体：规范 docs/ai-middle-agent-integration-spec.md */}
      <section aria-label="业务入口与智能体路由" className="quote-v3-rise rounded-2xl border border-zinc-200/80 bg-white p-5 shadow-xs">
        <SectionTitle
          icon={iconGlyph(presetIconSvg.aiMiddle)}
          title="业务入口 × 智能体"
          note="按平台稳定 ID 绑定，名称与发布状态以 Agent 中台为准；不选 = 跟随默认智能体"
        />
        {routesQuery.error && (
          <p role="alert" className="mt-3 rounded-lg border border-red-100 bg-red-50/60 px-3 py-2 text-xs leading-5 text-red-700">
            {routesQuery.error.message}
          </p>
        )}
        {routesQuery.data ? (
          <>
          <div className="mt-4 divide-y divide-zinc-100 rounded-xl border border-zinc-200">
            {/* 默认智能体：全局兜底（原独立下拉并入本表） */}
            <div className="flex items-center justify-between gap-3 bg-red-50/30 px-3 py-2">
              <p className="min-w-0 text-xs font-medium text-zinc-800">
                默认智能体
                <span className="ml-2 text-[10px] font-normal text-zinc-400">全局兜底</span>
              </p>
              <div className="flex shrink-0 items-center gap-2">
                <span className={cn("rounded-full px-1.5 py-0.5 text-[10px] font-medium ring-1", routesQuery.data.defaultAgentId ? "bg-zinc-100 text-zinc-700 ring-zinc-200" : "bg-zinc-50 text-zinc-500 ring-zinc-200")}>
                  {routesQuery.data.defaultAgentId ? "已发布" : "未选择"}
                </span>
                <select
                  value={routesQuery.data.defaultAgentId ?? ""}
                  onChange={event => {
                    if (event.target.value) bindAgent.mutate({ role: "default", agentId: event.target.value, expectedVersion: effectiveVersion });
                  }}
                  disabled={busy || bindAgent.isPending || !routesQuery.data.ok}
                  aria-label="默认智能体"
                  className="h-8 min-w-[180px] rounded-lg border border-zinc-200 bg-white px-2 text-xs text-zinc-700 focus:border-red-300 focus:outline-none focus:ring-2 focus:ring-red-100"
                >
                  <option value="" disabled>未选择</option>
                  <optgroup label="智能体">
                    {channelAgents.map(agent => (
                      <option key={agent.agentId} value={agent.agentId}>{agent.name}</option>
                    ))}
                  </optgroup>
                </select>
              </div>
            </div>
            {routesQuery.data.routes.map(route => {
              const first = route.targets[0];
              const current = first ? (first.kind === "workflow" ? `wf:${first.id}` : first.id) : "";
              const followedDefault = route.targets.length === 0;
              const missing = route.targets.some(target => target.missing);
              const unpublished = route.targets.some(target => !target.missing && !target.published);
              const status = followedDefault
                ? "跟随默认"
                : missing
                  ? "目录缺失"
                  : unpublished
                    ? "缺渠道"
                    : "已发布";
              // 红白灰体系：正常=中性灰，缺失/异常=品牌红，不再用绿/橙。
              const statusClass = followedDefault
                ? "bg-zinc-100 text-zinc-600 ring-zinc-200"
                : missing || unpublished
                  ? "bg-red-50 text-red-700 ring-red-100"
                  : "bg-zinc-100 text-zinc-700 ring-zinc-200";
              return (
                <div key={route.moduleKey} className="flex items-center justify-between gap-3 px-3 py-2">
                  <p className="min-w-0 text-xs font-medium text-zinc-800">
                    {route.label}
                    <span className="ml-2 hidden text-[10px] font-normal text-zinc-400 sm:inline">{route.description}</span>
                  </p>
                  <div className="flex shrink-0 items-center gap-2">
                    <span className={cn("rounded-full px-1.5 py-0.5 text-[10px] font-medium ring-1", statusClass)}>{status}</span>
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
                      className="h-8 min-w-[170px] rounded-lg border border-zinc-200 bg-white px-2 text-xs text-zinc-700 focus:border-red-300 focus:outline-none focus:ring-2 focus:ring-red-100"
                    >
                      <option value="">跟随默认智能体</option>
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
          <p className="mt-2 text-[11px] leading-4 text-zinc-500">
            一句话规则：没单独选 = 跟随默认；只有已发布网页渠道的智能体 / 工作流才能选。工作流在平台发布渠道后会出现在「工作流」分组。
          </p>
          </>
        ) : (
          <p className="mt-3 text-xs text-zinc-500">正在读取业务路由…</p>
        )}
      </section>

      {/* Agent 卡片列表的快捷绑定在目录区内；这里只保留连通性检测 */}

      {/* 连通性检测：只验证、不落库 */}
      <section aria-label="连通性检测" className="quote-v3-rise rounded-2xl border border-zinc-200/80 bg-white p-5 shadow-xs">
        <SectionTitle icon={iconGlyph(checkIconSvg)} title="连通性检测" note="点上方「测试并保存」会先真实调一次 token + agent ping，通过后才写入配置" />
        {shownChecks && (
          <div className="mt-3 rounded-lg border border-zinc-200 bg-zinc-50/60 px-3 py-2.5">
            <ChecksStrip checks={shownChecks} />
          </div>
        )}
      </section>
    </div>
  );
}

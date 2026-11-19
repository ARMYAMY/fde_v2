import { useEffect, useRef, useState } from "react";
import { Bot, FileSignature, Loader2, PlugZap, RefreshCw, ShieldCheck, Sparkles, Waypoints } from "lucide-react";
import type { OpenJiuwenAgent, OpenJiuwenChecks, OpenJiuwenStatus } from "@contracts/openjiuwen";
import { trpc } from "@/providers/trpc";
import { cn } from "@/lib/utils";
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
              ? <ShieldCheck className="size-3.5 text-emerald-600" aria-hidden />
              : <Sparkles className="size-3.5 text-red-500" aria-hidden />}
            {item.label} {item.ok ? item.okText : `失败${item.err ? `：${item.err}` : ""}`}
          </span>
        ))}
      </p>
      {checks.checkedNote && !checks.agentOk && <p className="text-[11px] leading-4 text-zinc-500">{checks.checkedNote}</p>}
    </div>
  );
}

/**
 * 一行 Agent 目录：名称/状态/渠道短码来自平台；已绑定的入口显示徽标，未绑定的入口提供快捷绑定。
 */
function AgentRow({
  agent,
  canBind,
  onBind,
}: {
  agent: OpenJiuwenAgent;
  canBind: boolean;
  onBind: (role: "default" | "contract") => void;
}) {
  const published = agent.status?.toLowerCase() === "published";
  const tone: SettingsBadgeTone = published ? "ok" : agent.status ? "warning" : "neutral";
  const statusText = published ? "已发布" : agent.status ? `状态：${agent.status}` : "状态未知";
  const smallButton =
    "inline-flex items-center rounded-md border border-zinc-200 bg-white px-2.5 py-1 text-[11px] text-zinc-700 shadow-xs transition-colors hover:bg-zinc-50 disabled:cursor-not-allowed disabled:opacity-50";
  return (
    <div className="flex flex-wrap items-start justify-between gap-3 px-4 py-3">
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
        {agent.description && <p className="mt-1 line-clamp-2 text-xs leading-5 text-zinc-500">{agent.description}</p>}
        <p className="mt-1 text-[11px] leading-4 text-zinc-400">
          {agent.shortCode
            ? <>渠道 <span className="font-mono text-zinc-600">{agent.shortCode}</span>{agent.channelStatus ? ` · ${agent.channelStatus}` : ""}</>
            : "未发布网页渠道，暂时不能绑定"}
          {agent.creator ? ` · 创建人 ${agent.creator}` : ""}
        </p>
      </div>
      {agent.shortCode && (
        <div className="flex shrink-0 flex-wrap gap-2">
          {!agent.roles.includes("default") && (
            <button type="button" onClick={() => onBind("default")} disabled={!canBind} className={smallButton}>
              设为报价默认
            </button>
          )}
          {!agent.roles.includes("contract") && (
            <button type="button" onClick={() => onBind("contract")} disabled={!canBind} className={smallButton}>
              设为合同审查
            </button>
          )}
        </div>
      )}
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
              <Bot className="size-4.5" aria-hidden />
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
        <SectionTitle icon={PlugZap} title="接入参数" note="对接 openJiuwen 平台的信息，全部保存在本系统数据库；改这里会同时影响下面所有智能体入口" />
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
      </section>

      {/* 智能体目录与路由：名称/状态/渠道短码来自 Agent 中台；后续新增 Agent 点同步即出现 */}
      <section aria-label="Agent 中台智能体" className="quote-v3-rise rounded-2xl border border-zinc-200/80 bg-white p-5 shadow-xs">
        <div className="flex flex-wrap items-start justify-between gap-3">
          <SectionTitle
            icon={Waypoints}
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
              <AgentRow
                key={agent.agentId}
                agent={agent}
                canBind={canBind}
                onBind={role => bindAgent.mutate({ role, agentId: agent.agentId, expectedVersion: effectiveVersion })}
              />
            ))}
          </div>
        )}

        {!canBind && agents.length > 0 && (
          <p className="mt-2 text-[11px] leading-4 text-zinc-400">保存接入参数并启用后，可直接在列表中把 Agent 设为报价默认或合同审查。</p>
        )}

        <div className="mt-4 grid gap-4 sm:grid-cols-2">
          <div className="space-y-1.5">
            <label htmlFor="oj-agent" className="flex items-center gap-1.5 text-sm font-medium text-zinc-700">
              <Sparkles className="size-3.5 text-zinc-400" aria-hidden />
              默认智能体（报价）
            </label>
            {channelAgents.length > 0 ? (
              <select
                id="oj-agent"
                value={agentShortCode}
                onChange={event => setAgentShortCode(event.target.value)}
                disabled={busy}
                className={inputClass}
              >
                <option value="">请选择 Agent</option>
                {channelAgents.map(agent => (
                  <option key={agent.agentId} value={agent.shortCode!}>
                    {agent.name} · {agent.shortCode}
                  </option>
                ))}
                {agentShortCode && !channelAgents.some(agent => agent.shortCode === agentShortCode) && (
                  <option value={agentShortCode}>{agentShortCode}（目录中未找到对应 Agent）</option>
                )}
              </select>
            ) : (
              <input
                id="oj-agent"
                type="text"
                value={agentShortCode}
                onChange={event => setAgentShortCode(event.target.value.trim())}
                disabled={busy}
                placeholder="Xq2J3QLR"
                className={inputClass}
              />
            )}
            <p className="text-[11px] leading-4 text-zinc-500">报价建议、AI 改价助手与保毛利 note 走这个 Agent，必填；保存配置时生效。</p>
          </div>
          <div className="space-y-1.5">
            <label htmlFor="oj-contract" className="flex items-center gap-1.5 text-sm font-medium text-zinc-700">
              <FileSignature className="size-3.5 text-zinc-400" aria-hidden />
              合同审查智能体
            </label>
            {channelAgents.length > 0 ? (
              <select
                id="oj-contract"
                value={contractShortCode}
                onChange={event => setContractShortCode(event.target.value)}
                disabled={busy}
                className={inputClass}
              >
                <option value="">跟随默认智能体</option>
                {channelAgents.map(agent => (
                  <option key={agent.agentId} value={agent.shortCode!}>
                    {agent.name} · {agent.shortCode}
                  </option>
                ))}
                {contractShortCode && !channelAgents.some(agent => agent.shortCode === contractShortCode) && (
                  <option value={contractShortCode}>{contractShortCode}（目录中未找到对应 Agent）</option>
                )}
              </select>
            ) : (
              <input
                id="oj-contract"
                type="text"
                value={contractShortCode}
                onChange={event => setContractShortCode(event.target.value.trim())}
                disabled={busy}
                placeholder="留空 = 跟随默认"
                className={inputClass}
              />
            )}
            <p className="text-[11px] leading-4 text-zinc-500">留空时合同审查跟随默认 Agent；选择器名称与短码来自 Agent 中台。</p>
          </div>
        </div>
        <p className="mt-3 text-[11px] leading-4 text-zinc-400">
          {agents.length > 1
            ? `当前工作空间共 ${agents.length} 个 Agent；新增入口时在这里按名称选择，不再手抄渠道短码。`
            : "后续新增 Agent（知识库、灰度、记忆等）时，发布网页渠道后同步即可在这里按名称选择。"}
        </p>
      </section>

      {/* 业务入口 × 智能体：规范 docs/ai-middle-agent-integration-spec.md */}
      <section aria-label="业务入口与智能体路由" className="quote-v3-rise rounded-2xl border border-zinc-200/80 bg-white p-5 shadow-xs">
        <SectionTitle
          icon={Waypoints}
          title="业务入口 × 智能体"
          note="按平台稳定 ID 绑定，名称与发布状态以 Agent 中台为准；不选 = 跟随默认智能体"
        />
        {routesQuery.error && (
          <p role="alert" className="mt-3 rounded-lg border border-red-100 bg-red-50/60 px-3 py-2 text-xs leading-5 text-red-700">
            {routesQuery.error.message}
          </p>
        )}
        {routesQuery.data ? (
          <div className="mt-4 space-y-2">
            {routesQuery.data.routes.map(route => {
              const current = route.targets[0]?.id ?? "";
              const followedDefault = route.targets.length === 0;
              const missing = route.targets.some(target => target.missing);
              const unpublished = route.targets.some(target => !target.missing && !target.published);
              const status = followedDefault
                ? `跟随默认${routesQuery.data.defaultAgentName ? `（${routesQuery.data.defaultAgentName}）` : ""}`
                : missing
                  ? "目录中不存在"
                  : unpublished
                    ? "渠道缺失"
                    : "已发布";
              const statusClass = followedDefault
                ? "bg-zinc-100 text-zinc-600 ring-zinc-200"
                : missing
                  ? "bg-red-50 text-red-700 ring-red-100"
                  : unpublished
                    ? "bg-amber-50 text-amber-700 ring-amber-100"
                    : "bg-emerald-50 text-emerald-700 ring-emerald-100";
              return (
                <div key={route.moduleKey} className="flex flex-col gap-2 rounded-xl border border-zinc-200 bg-zinc-50/40 px-3 py-2.5 sm:flex-row sm:items-center sm:justify-between">
                  <div className="min-w-0">
                    <p className="text-xs font-medium text-zinc-800">{route.label}</p>
                    <p className="text-[11px] leading-4 text-zinc-500">{route.description}</p>
                  </div>
                  <div className="flex flex-wrap items-center gap-2">
                    <span className={cn("rounded-full px-2 py-0.5 text-[10px] font-medium ring-1", statusClass)}>{status}</span>
                    <select
                      value={current}
                      onChange={event => {
                        if (!routesQuery.data) return;
                        bindRoute.mutate({
                          moduleKey: route.moduleKey,
                          targets: event.target.value ? [{ kind: "agent", id: event.target.value }] : [],
                          expectedVersion: routesQuery.data.version,
                        });
                      }}
                      disabled={busy || bindRoute.isPending || !routesQuery.data.ok}
                      aria-label={`${route.label} 使用智能体`}
                      className="h-8 min-w-[180px] rounded-lg border border-zinc-200 bg-white px-2 text-xs text-zinc-700 focus:border-red-300 focus:outline-none focus:ring-2 focus:ring-red-100"
                    >
                      <option value="">跟随默认智能体</option>
                      {channelAgents.map(agent => (
                        <option key={agent.agentId} value={agent.agentId}>{agent.name}</option>
                      ))}
                    </select>
                  </div>
                </div>
              );
            })}
          </div>
        ) : (
          <p className="mt-3 text-xs text-zinc-500">正在读取业务路由…</p>
        )}
      </section>

      {/* Agent 卡片列表的快捷绑定在目录区内；这里只保留连通性检测 */}

      {/* 连通性检测：只验证、不落库 */}
      <section aria-label="连通性检测" className="quote-v3-rise rounded-2xl border border-zinc-200/80 bg-white p-5 shadow-xs">
        <SectionTitle icon={ShieldCheck} title="连通性检测" note="点上方「测试并保存」会先真实调一次 token + agent ping，通过后才写入配置" />
        {shownChecks && (
          <div className="mt-3 rounded-lg border border-zinc-200 bg-zinc-50/60 px-3 py-2.5">
            <ChecksStrip checks={shownChecks} />
          </div>
        )}
      </section>
    </div>
  );
}

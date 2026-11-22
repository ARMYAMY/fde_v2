/**
 * AI 中台「智能体与工作流」Tab：
 * 上半张卡展示平台目录（只读，自动同步），下半张卡完成报价/合同业务入口绑定。
 * 设置页只保留连接配置，不再混放目录与路由。
 */
import { useEffect, useRef, useState } from "react";
import { Link } from "react-router";
import { AlertTriangle, CheckCircle2, ChevronDown, Loader2, RefreshCw } from "lucide-react";
import type { OpenJiuwenAgent, OpenJiuwenWorkflow } from "@contracts/openjiuwen";
import { trpc } from "@/providers/trpc";
import { cn } from "@/lib/utils";
import { GameIcon } from "@/components/icons/GameIcon";
import { presetIconSvg } from "@/components/icons/presetIcons";
import {
  settingsCardClass as cardClass,
  settingsOutlineButton as buttonOutline,
  settingsTextActionClass as textActionClass,
  SettingsSectionHeading,
  SettingsStatusBadge,
  type SettingsBadgeTone,
 } from "./settingsUi";

type Props = { isAdmin: boolean };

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

/** 目录行状态：可绑定=中性灰；未开通渠道/未发布=红，避免绿色胶囊刷屏。 */
function bindableStatus(status: string | null, hasChannel: boolean) {
  if (hasChannel) return { text: "可绑定", className: "text-zinc-600", dotClass: "bg-zinc-400" };
  if (status?.toLowerCase() === "published" || status === "1") {
    return { text: "未开通网页渠道", className: "text-red-600", dotClass: "bg-red-400" };
  }
  if (status) return { text: `未发布 · ${status}`, className: "text-red-600", dotClass: "bg-red-400" };
  return { text: "状态未知", className: "text-zinc-500", dotClass: "bg-zinc-300" };
}

/** 一行 Agent 目录：只读展示平台侧名称/状态/渠道；绑定统一在业务入口表完成。 */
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

export function AgentWorkflowPanel({ isAdmin }: Props) {
  const utils = trpc.useUtils();
  const status = trpc.aiSettings.openjiuwenStatus.useQuery(undefined, { enabled: isAdmin, retry: false });
  const [dirMessage, setDirMessage] = useState("");
  const [dirTone, setDirTone] = useState<"ok" | "error">("ok");
  const [routeMessage, setRouteMessage] = useState("");
  const [routeTone, setRouteTone] = useState<"ok" | "error">("ok");
  const notifyDir = (tone: "ok" | "error", text: string) => { setDirTone(tone); setDirMessage(text); };
  const notifyRoute = (tone: "ok" | "error", text: string) => { setRouteTone(tone); setRouteMessage(text); };
  const onDirError = (error: { message: string }) => notifyDir("error", readableError(error));
  const onRouteError = (error: { message: string }) => notifyRoute("error", readableError(error));

  // Agent 中台目录：名称/状态/渠道短码以平台为准，本地只缓存。
  const agentsQuery = trpc.aiSettings.openjiuwenAgents.useQuery(undefined, { enabled: isAdmin, retry: false });
  const syncAgents = trpc.aiSettings.openjiuwenAgentsSync.useMutation({
    onError: onDirError,
    onSuccess(data) {
      utils.aiSettings.openjiuwenAgents.setData(undefined, data);
      void utils.aiSettings.agentRoutes.invalidate();
      if (data.ok) notifyDir("ok", `已同步 ${data.agents.length} 个 Agent、${data.workflows.length} 个工作流（名称与状态来自 Agent 中台）。`);
      else notifyDir("error", data.error ?? "Agent 目录同步失败");
    },
  });
  const syncAgentsRef = useRef(syncAgents.mutate);
  useEffect(() => { syncAgentsRef.current = syncAgents.mutate; }, [syncAgents.mutate]);
  const autoSyncChecked = useRef(false);
  // 打开 Tab 时：目录 stale 或超过 10 分钟未同步就自动同步一次；页面停留期间每 10 分钟自动刷新。
  useEffect(() => {
    if (!isAdmin || autoSyncChecked.current || status.data?.state !== "enabled") return;
    const value = agentsQuery.data;
    if (!value) return;
    autoSyncChecked.current = true;
    const syncedAt = value.syncedAt ? Date.parse(value.syncedAt) : Number.NaN;
    if (value.stale || !Number.isFinite(syncedAt) || Date.now() - syncedAt > 10 * 60_000) syncAgentsRef.current();
  }, [isAdmin, status.data?.state, agentsQuery.data]);
  useEffect(() => {
    if (!isAdmin || status.data?.state !== "enabled") return;
    const timer = setInterval(() => {
      if (document.visibilityState === "visible") syncAgentsRef.current();
    }, 10 * 60_000);
    return () => clearInterval(timer);
  }, [isAdmin, status.data?.state]);

  // 业务入口 × 智能体/工作流：只存平台稳定 ID，名称由目录实时解析。
  const routesQuery = trpc.aiSettings.agentRoutes.useQuery(undefined, { enabled: isAdmin, retry: false });
  // 合同报价的失败兜底：默认大语言模型（来自商汤兜底链路配置）。
  const modelSettings = trpc.aiSettings.get.useQuery(undefined, { enabled: isAdmin, retry: false });
  const bindRoute = trpc.aiSettings.agentRouteBind.useMutation({
    onError: onRouteError,
    onSuccess(data) {
      utils.aiSettings.agentRoutes.setData(undefined, data);
      void utils.aiSettings.openjiuwenStatus.invalidate();
      notifyRoute("ok", "业务路由已更新，下一个请求立即生效。");
    },
  });

  if (!isAdmin) return null;

  const state = status.data?.state ?? "unconfigured";
  const disabled = bindRoute.isPending;
  const agentData = agentsQuery.data;
  const agents = agentData?.agents ?? [];
  const workflows = agentData?.workflows ?? [];
  const channelAgents = agents.filter(agent => !!agent.shortCode);
  const channelWorkflows = workflows.filter(workflow => !!workflow.shortCode);
  const agentError = agentsQuery.error?.message ?? agentData?.error ?? "";
  const agentsLoading = agentsQuery.isLoading || syncAgents.isPending;

  // 模块默认：绑定在 contractQuoteDefault；无显式绑定时沿用平台默认。
  const moduleDefault = routesQuery.data?.routes.find(route => route.moduleKey === "contractQuoteDefault")?.targets[0];
  const moduleDefaultName = moduleDefault?.published ? moduleDefault.name : moduleDefault ? null : routesQuery.data?.defaultAgentName;
  const defaultModelName = modelSettings.data?.state === "configured" ? modelSettings.data.model : null;

  const stateBadge: { tone: SettingsBadgeTone; text: string } =
    state === "enabled"
      ? { tone: "ok", text: "中台已启用" }
      : state === "disabled"
        ? { tone: "warning", text: "中台已停用" }
        : state === "error"
          ? { tone: "error", text: "配置异常" }
          : { tone: "neutral", text: "中台未配置" };

  return (
    <div className="space-y-5">
      <section aria-label="智能体与工作流目录" className={cardClass}>
        <header className="flex flex-wrap items-start justify-between gap-3 px-5 py-4">
          <div className="flex min-w-0 items-start gap-2.5">
            <span className="mt-0.5 flex size-9 shrink-0 items-center justify-center rounded-lg bg-red-50 text-red-600 ring-1 ring-red-100">
              <GameIcon svg={presetIconSvg.templateAgent} size={16} />
            </span>
            <div className="min-w-0">
              <div className="flex flex-wrap items-center gap-2">
                <h2 className="text-sm font-semibold text-zinc-900">智能体与工作流</h2>
                <SettingsStatusBadge tone={stateBadge.tone} text={stateBadge.text} />
              </div>
              <p className="mt-0.5 text-[11px] leading-4 text-zinc-500">
                目录名称、状态与渠道短码以 openJiuwen 平台为准；已发布网页渠道的条目才能绑定业务入口。
              </p>
            </div>
          </div>
          {state !== "enabled" && (
            <Link to="/ai-middle?tab=settings" className={cn(textActionClass, "shrink-0")}>去设置启用中台 →</Link>
          )}
        </header>

        <div className="border-t border-zinc-100 px-5 py-4">
          <SettingsSectionHeading
            title="平台目录"
            note={agentData?.syncedAt
              ? `${agentData.stale ? "使用上次同步的目录" : "最近同步"} ${new Date(agentData.syncedAt).toLocaleString()}${agentData.workspaceId ? ` · 工作空间 ${agentData.workspaceId.slice(0, 8)}…` : ""} · 每 10 分钟自动同步`
              : "尚未同步；打开页面会自动同步一次，也可手动点「同步」"}
            action={(
              <button type="button" onClick={() => syncAgents.mutate()} disabled={agentsLoading} className={cn(buttonOutline, "h-8 px-3 text-xs")}>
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

      {/* 业务入口绑定：模块默认 + 失败兜底 + 各入口绑定 */}
      <section aria-label="业务入口绑定" className={cardClass}>
        <header className="px-5 py-4">
          <div className="flex min-w-0 items-start gap-2.5">
            <span className="mt-0.5 flex size-9 shrink-0 items-center justify-center rounded-lg bg-red-50 text-red-600 ring-1 ring-red-100">
              <GameIcon svg={presetIconSvg.connection} size={16} />
            </span>
            <div className="min-w-0">
              <h2 className="text-sm font-semibold text-zinc-900">业务入口绑定</h2>
              <p className="mt-0.5 text-[11px] leading-4 text-zinc-500">
                按报价/合同业务入口选择智能体或工作流；未单独绑定的入口跟随模块默认，失败时回落默认大语言模型。
              </p>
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
              读取业务路由失败：{routesQuery.error.message}
            </p>
          )}
          {!routesQuery.error && routesQuery.data?.error && (
            <p role="alert" className="mb-3 rounded-lg border border-red-100 bg-red-50/60 px-3 py-2 text-xs leading-5 text-red-700">
              {routesQuery.data.error}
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
                    disabled={disabled || !routesQuery.data.ok}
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
                        {route.targets.length > 1 && <span className="ml-2 rounded bg-zinc-100 px-1.5 py-0.5 text-[10px] font-normal text-zinc-500">{route.targets.length} 个目标</span>}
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
                            const rest = route.targets.slice(1).map(target => ({ kind: target.kind, id: target.id }));
                            bindRoute.mutate({
                              moduleKey: route.moduleKey,
                              targets: value
                                ? [value.startsWith("wf:")
                                  ? { kind: "workflow", id: value.slice(3) }
                                  : { kind: "agent", id: value }, ...rest]
                                : [],
                              expectedVersion: routesQuery.data.version,
                            });
                          }}
                          disabled={disabled || !routesQuery.data.ok}
                          aria-label={`${route.label} 使用智能体或工作流`}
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
          ) : routesQuery.isLoading ? (
            <p className="mt-3 flex items-center gap-1.5 text-xs text-zinc-500"><Loader2 className="size-3.5 animate-spin" aria-hidden />正在读取业务路由…</p>
          ) : (
            <p className="mt-3 text-xs text-zinc-500">暂无路由数据；请确认中台已启用，或在设置 Tab 完成保存后刷新。</p>
          )}
          <p className="mt-2 text-[11px] leading-4 text-zinc-400">
            中台超时、断开或结果无效时，改用默认大语言模型。主动停止会结束任务。
          </p>
        </div>
      </section>
    </div>
  );
}

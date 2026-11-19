/**
 * 业务入口 × 智能体 路由服务（规范：docs/ai-middle-agent-integration-spec.md）。
 * - 只存平台稳定 ID（agentId / workflowId），名称每次按目录实时解析。
 * - 解析顺序：入口绑定 → 合同报价默认智能体 → 旧接入配置。失效的显式绑定交由业务走默认模型。
 * - 写入带乐观锁（version），不触碰 secret 与接入参数。
 */
import type { AgentRoutesResult, AgentRouteRow, AgentTarget } from "@contracts/openjiuwen";
import { AGENT_MODULES, isModuleKey } from "@contracts/agentModules";
import { useDefaultModelOnly } from "./agentFallbackChoice";
import { getSqliteClient } from "../queries/connection";
import { migrateOpenJiuwenRoutes } from "../../db/openjiuwen-config-schema";
import { OpenJiuwenConfigError, resolveContractShortCode, resolveOpenJiuwenConfig } from "./openjiuwenConfig";
import { readCachedAgentRows, readCachedWorkflowRows, type AgentRow, type WorkflowRow } from "./openjiuwenAgents";

type StoredRoutes = Record<string, { targets?: AgentTarget[] }>;

type ConfigState = { version: number; routesJson: string | null };

function client() {
  const sqlite = getSqliteClient();
  migrateOpenJiuwenRoutes(sqlite);
  return sqlite;
}

function readState(): ConfigState {
  const row = client()
    .prepare("SELECT version, routes_json FROM openjiuwen_configs WHERE id = 1")
    .get() as { version: number; routes_json: string | null } | undefined;
  return { version: row?.version ?? 0, routesJson: row?.routes_json ?? null };
}

/** 解析路由 JSON；损坏或未知 moduleKey 一律忽略（不阻塞设置页）。 */
function parseRoutes(raw: string | null): StoredRoutes {
  if (!raw) return {};
  try {
    const parsed = JSON.parse(raw) as unknown;
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return {};
    const result: StoredRoutes = {};
    for (const [key, value] of Object.entries(parsed as Record<string, unknown>)) {
      if (!isModuleKey(key)) continue;
      const targets = (value as { targets?: unknown })?.targets;
      if (!Array.isArray(targets)) continue;
      result[key] = {
        targets: targets.flatMap(target => {
          if (!target || typeof target !== "object") return [];
          const kind = (target as { kind?: unknown }).kind;
          const id = (target as { id?: unknown }).id;
          if ((kind !== "agent" && kind !== "workflow") || typeof id !== "string" || !id.trim()) return [];
          return [{ kind, id: id.trim() }];
        }),
      };
    }
    return result;
  } catch {
    return {};
  }
}

function resolveTargetRow(
  target: AgentTarget,
  agents: AgentRow[],
  workflows: WorkflowRow[]
): AgentRouteRow["targets"][number] {
  if (target.kind === "workflow") {
    const workflow = workflows.find(row => row.workflow_id === target.id);
    if (!workflow) return { kind: "workflow", id: target.id, name: null, published: false, missing: true };
    return {
      kind: "workflow",
      id: target.id,
      name: workflow.name,
      published: !!workflow.short_code,
      missing: false,
    };
  }
  const agent = agents.find(row => row.agent_id === target.id);
  if (!agent) return { kind: "agent", id: target.id, name: null, published: false, missing: true };
  return {
    kind: "agent",
    id: target.id,
    name: agent.name,
    published: !!agent.short_code,
    missing: false,
  };
}

/** 设置页读取：注册表全部模块 + 路由解析结果。 */
export function listOpenJiuwenRoutes(): AgentRoutesResult {
  const state = readState();
  const routes = parseRoutes(state.routesJson);
  let config: ReturnType<typeof resolveOpenJiuwenConfig> = null;
  try {
    config = resolveOpenJiuwenConfig();
  } catch {
    config = null;
  }
  const agents = readCachedAgentRows();
  const workflows = readCachedWorkflowRows();
  const defaultAgent = agents.find(row => row.short_code === config?.shortCode) ?? null;

  const rows: AgentRouteRow[] = (Object.keys(AGENT_MODULES) as Array<keyof typeof AGENT_MODULES>).map(moduleKey => {
    const module = AGENT_MODULES[moduleKey];
    const stored = routes[moduleKey]?.targets ?? [];
    return {
      moduleKey,
      label: module.label,
      description: module.description,
      kinds: [...module.kinds],
      targets: stored.map(target => resolveTargetRow(target, agents, workflows)),
      effective: stored.length > 0 ? "route" : "default",
    };
  });

  return {
    ok: !config ? false : true,
    error: config ? null : "AI 中台尚未配置，先保存接入参数后再绑定路由。",
    version: state.version,
    defaultAgentId: defaultAgent?.agent_id ?? null,
    defaultAgentName: defaultAgent?.name ?? null,
    routes: rows,
  };
}

/** 绑定/清空某个模块的路由；targets=[] 表示恢复跟随默认智能体。 */
export function bindOpenJiuwenRoute(
  input: { moduleKey: string; targets: AgentTarget[]; expectedVersion: number },
  actor: { id: number; username: string }
): AgentRoutesResult {
  if (!isModuleKey(input.moduleKey)) throw new OpenJiuwenConfigError("未知业务入口，先在注册表登记。");
  const module = AGENT_MODULES[input.moduleKey];
  const allowedKinds: ReadonlyArray<AgentTarget["kind"]> = module.kinds;
  const seen = new Set<string>();
  const targets = input.targets.filter(target => {
    const key = `${target.kind}:${target.id}`;
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
  for (const target of targets) {
    if (!allowedKinds.includes(target.kind))
      throw new OpenJiuwenConfigError(`「${module.label}」不支持绑定${target.kind === "workflow" ? "工作流" : "智能体"}。`);
    if (target.kind === "workflow") {
      const workflow = readCachedWorkflowRows().find(row => row.workflow_id === target.id);
      if (!workflow) throw new OpenJiuwenConfigError("只允许绑定已同步的工作流，请先点「同步 Agent 目录」。");
      if (!workflow.short_code) throw new OpenJiuwenConfigError(`「${workflow.name}」还没有已发布的网页渠道。`);
      continue;
    }
    const agent = readCachedAgentRows().find(row => row.agent_id === target.id);
    if (!agent) throw new OpenJiuwenConfigError("只允许绑定已同步的 Agent，请先点「同步 Agent 目录」。");
    if (!agent.short_code) throw new OpenJiuwenConfigError(`「${agent.name}」还没有已发布的网页渠道。`);
  }

  const state = readState();
  if (state.version !== input.expectedVersion)
    throw new OpenJiuwenConfigError("配置已变更，原提交未覆盖，请刷新后重试", 409);

  const routes = parseRoutes(state.routesJson);
  if (targets.length > 0) routes[input.moduleKey] = { targets };
  else delete routes[input.moduleKey];

  const changed = client()
    .prepare(
      "UPDATE openjiuwen_configs SET routes_json = ?, version = version + 1, updated_by = ?, updated_at = ? WHERE id = 1 AND version = ?"
    )
    .run(JSON.stringify(routes), actor.id, Date.now(), input.expectedVersion).changes;
  if (changed === 0) throw new OpenJiuwenConfigError("配置已变更，原提交未覆盖，请刷新后重试", 409);

  return listOpenJiuwenRoutes();
}

/**
 * 显式绑定优先，其次读取合同报价模块默认。绑定已失效时由调用方走默认模型。
 */
export function resolveOpenJiuwenTargets(moduleKey: keyof typeof AGENT_MODULES, opts: { allowDefault?: boolean; allowLegacy?: boolean } = {}): Array<{
  kind: AgentTarget["kind"];
  id: string;
  name: string | null;
  shortCode: string;
}> {
  type ResolvedTarget = { kind: AgentTarget["kind"]; id: string; name: string | null; shortCode: string };
  const routes = parseRoutes(readState().routesJson);
  const agents = readCachedAgentRows();
  const workflows = readCachedWorkflowRows();
  const resolved: ResolvedTarget[] = [];
  const own = routes[moduleKey]?.targets ?? [];
  const inherited = opts.allowDefault === false || moduleKey === "contractQuoteDefault" ? [] : routes.contractQuoteDefault?.targets ?? [];
  const configured = own.length ? own : inherited;
  for (const target of configured) {
    if (target.kind === "workflow") {
      const workflow = workflows.find(row => row.workflow_id === target.id);
      if (workflow?.short_code)
        resolved.push({ kind: "workflow", id: workflow.workflow_id, name: workflow.name, shortCode: workflow.short_code });
      continue;
    }
    const agent = agents.find(row => row.agent_id === target.id);
    if (agent?.short_code) resolved.push({ kind: "agent", id: agent.agent_id, name: agent.name, shortCode: agent.short_code });
  }
  if (configured.length || opts.allowDefault === false || opts.allowLegacy === false) return resolved;
  let config: ReturnType<typeof resolveOpenJiuwenConfig> = null;
  try {
    config = resolveOpenJiuwenConfig();
  } catch {
    config = null;
  }
  const shortCode = moduleKey === "contractReview" && config ? resolveContractShortCode() : config?.shortCode;
  const fallback = agents.find(row => row.short_code === shortCode);
  return shortCode
    ? [{ kind: "agent", id: fallback?.agent_id ?? "", name: fallback?.name ?? null, shortCode }]
    : [];
}

export function resolveContractQuoteInvocation(moduleKey: Exclude<keyof typeof AGENT_MODULES, "contractQuoteDefault">) {
  if (useDefaultModelOnly()) return null;
  try {
    const config = resolveOpenJiuwenConfig();
    if (!config) return null;
    const [target] = resolveOpenJiuwenTargets(moduleKey);
    return target ? { config: { ...config, shortCode: target.shortCode }, target } : null;
  } catch {
    return null;
  }
}

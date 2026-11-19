/**
 * Agent 中台智能体目录服务：从 openJiuwen 拉取 Agent 名称/状态/网页渠道并缓存到
 * openjiuwen_agents，供 AI 中台设置页展示与业务入口绑定。
 *
 * 口径：
 * - 名称与发布状态以 Agent 中台为准，本地不改名；
 * - 缓存 10 分钟，同步失败时回退上次成功目录（页面标注 stale）；
 * - 绑定只更新 openjiuwen_configs 的渠道短码，不重测连接、不碰 secret。
 */
import type { OpenJiuwenAgent, OpenJiuwenAgentsResult, OpenJiuwenWorkflow } from "@contracts/openjiuwen";
import { getSqliteClient } from "../queries/connection";
import { migrateOpenJiuwenAgents } from "../../db/openjiuwen-agents-schema";
import { migrateOpenJiuwenWorkflows } from "../../db/openjiuwen-workflows-schema";
import {
  bindOpenJiuwenChannel,
  OpenJiuwenConfigError,
  resolveContractShortCode,
  resolveOpenJiuwenConfig,
  type OpenJiuwenStatus,
} from "./openjiuwenConfig";
import {
  listOpenJiuwenPlatformAgents,
  listOpenJiuwenPlatformWorkflows,
  OpenJiuwenError,
  type OpenJiuwenPlatformAgent,
  type OpenJiuwenPlatformWorkflow,
} from "../integrations/openjiuwen";

const CACHE_TTL_MS = 10 * 60_000;

export type AgentRow = {
  workspace_id: string;
  agent_id: string;
  name: string;
  description: string | null;
  status: string | null;
  creator: string | null;
  short_code: string | null;
  channel_status: string | null;
  channel_type: string | null;
  synced_at_ms: number;
};

export type WorkflowRow = {
  workspace_id: string;
  workflow_id: string;
  name: string;
  description: string | null;
  status: string | null;
  creator: string | null;
  short_code: string | null;
  channel_status: string | null;
  channel_type: string | null;
  synced_at_ms: number;
};

function tableReady() {
  migrateOpenJiuwenAgents(getSqliteClient());
  migrateOpenJiuwenWorkflows(getSqliteClient());
}

/** 路由/绑定等只需要缓存目录的场景使用：不触发回源，未配置时返回空。 */
export function readCachedAgentRows(): AgentRow[] {
  let config: ReturnType<typeof resolveOpenJiuwenConfig>;
  try {
    config = resolveOpenJiuwenConfig();
  } catch {
    return [];
  }
  if (!config) return [];
  try {
    return readRows(config.workspaceId);
  } catch {
    return [];
  }
}

function readRows(workspaceId: string): AgentRow[] {
  tableReady();
  return getSqliteClient()
    .prepare(
      `SELECT workspace_id, agent_id, name, description, status, creator,
              short_code, channel_status, channel_type, synced_at_ms
         FROM openjiuwen_agents
        WHERE workspace_id = ?
        ORDER BY name COLLATE NOCASE ASC`
    )
    .all(workspaceId) as AgentRow[];
}

function errorMessage(error: unknown): string {
  if (error instanceof OpenJiuwenError) return error.message;
  return "Agent 中台目录同步失败，请检查网关与工作空间配置";
}

function toAgents(rows: AgentRow[], defaultShortCode: string, contractShortCode: string | null): OpenJiuwenAgent[] {
  return rows.map(row => {
    const roles: OpenJiuwenAgent["roles"] = [];
    if (row.short_code && row.short_code === defaultShortCode) roles.push("default");
    if (row.short_code && contractShortCode && row.short_code === contractShortCode) roles.push("contract");
    return {
      agentId: row.agent_id,
      name: row.name,
      description: row.description ?? "",
      status: row.status,
      creator: row.creator,
      shortCode: row.short_code,
      channelStatus: row.channel_status,
      channelType: row.channel_type,
      roles,
    };
  });
}

function readWorkflowRows(workspaceId: string): WorkflowRow[] {
  tableReady();
  return getSqliteClient()
    .prepare(
      `SELECT workspace_id, workflow_id, name, description, status, creator,
              short_code, channel_status, channel_type, synced_at_ms
         FROM openjiuwen_workflows
        WHERE workspace_id = ?
        ORDER BY name COLLATE NOCASE ASC`
    )
    .all(workspaceId) as WorkflowRow[];
}

/** 路由/绑定读取工作流缓存：不触发回源，未配置时返回空。 */
export function readCachedWorkflowRows(): WorkflowRow[] {
  let config: ReturnType<typeof resolveOpenJiuwenConfig>;
  try {
    config = resolveOpenJiuwenConfig();
  } catch {
    return [];
  }
  if (!config) return [];
  try {
    return readWorkflowRows(config.workspaceId);
  } catch {
    return [];
  }
}

function toWorkflows(rows: WorkflowRow[]): OpenJiuwenWorkflow[] {
  return rows.map(row => ({
    workflowId: row.workflow_id,
    name: row.name,
    description: row.description ?? "",
    status: row.status,
    creator: row.creator,
    shortCode: row.short_code,
    channelStatus: row.channel_status,
    channelType: row.channel_type,
  }));
}

function writeWorkflowRows(workspaceId: string, workflows: OpenJiuwenPlatformWorkflow[], syncedAtMs: number): void {
  const db = getSqliteClient();
  tableReady();
  db.transaction(() => {
    // 同 Agent：渠道接口失败时保留旧短码，不让整条工作流绑定失效。
    const previous = db
      .prepare("SELECT workflow_id, short_code FROM openjiuwen_workflows WHERE workspace_id = ?")
      .all(workspaceId) as Array<{ workflow_id: string; short_code: string | null }>;
    const previousShortCodes = new Map(previous.map(row => [row.workflow_id, row.short_code]));
    db.prepare("DELETE FROM openjiuwen_workflows WHERE workspace_id <> ?").run(workspaceId);
    db.prepare("DELETE FROM openjiuwen_workflows WHERE workspace_id = ?").run(workspaceId);
    const insert = db.prepare(
      `INSERT INTO openjiuwen_workflows
         (workspace_id, workflow_id, name, description, status, creator, update_time_ms,
          short_code, channel_status, channel_type, synced_at_ms)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
    );
    for (const workflow of workflows) {
      insert.run(
        workspaceId,
        workflow.workflowId,
        workflow.name,
        workflow.description || null,
        workflow.status,
        workflow.creator,
        workflow.updateTimeMs,
        workflow.shortCode ?? previousShortCodes.get(workflow.workflowId) ?? null,
        workflow.channelStatus,
        workflow.channelType,
        syncedAtMs,
      );
    }
  })();
}

function buildResult(
  rows: AgentRow[],
  workflowRows: WorkflowRow[],
  config: { shortCode: string; workspaceId: string },
  options: { ok: boolean; error: string | null; stale: boolean }
): OpenJiuwenAgentsResult {
  const contractShortCode = resolveContractShortCode();
  const syncedAtMs = [...rows, ...workflowRows].reduce((max, row) => Math.max(max, row.synced_at_ms), 0);
  return {
    ok: options.ok,
    error: options.error,
    stale: options.stale,
    workspaceId: config.workspaceId,
    syncedAt: syncedAtMs ? new Date(syncedAtMs).toISOString() : null,
    agents: toAgents(rows, config.shortCode, contractShortCode),
    workflows: toWorkflows(workflowRows),
  };
}

function writeRows(workspaceId: string, agents: OpenJiuwenPlatformAgent[], syncedAtMs: number): void {
  const db = getSqliteClient();
  tableReady();
  db.transaction(() => {
    // 渠道接口失败时新行只有 null 短码：保留旧短码，避免一次同步把可用绑定打哑。
    const previous = db
      .prepare("SELECT agent_id, short_code FROM openjiuwen_agents WHERE workspace_id = ?")
      .all(workspaceId) as Array<{ agent_id: string; short_code: string | null }>;
    const previousShortCodes = new Map(previous.map(row => [row.agent_id, row.short_code]));
    // 只保留当前工作空间目录；平台已删除的 Agent 同步后自然消失。
    db.prepare("DELETE FROM openjiuwen_agents WHERE workspace_id <> ?").run(workspaceId);
    db.prepare("DELETE FROM openjiuwen_agents WHERE workspace_id = ?").run(workspaceId);
    const insert = db.prepare(
      `INSERT INTO openjiuwen_agents
         (workspace_id, agent_id, name, description, status, creator, update_time_ms,
          short_code, channel_status, channel_type, synced_at_ms)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
    );
    for (const agent of agents) {
      insert.run(
        workspaceId,
        agent.agentId,
        agent.name,
        agent.description || null,
        agent.status,
        agent.creator,
        agent.updateTimeMs,
        agent.shortCode ?? previousShortCodes.get(agent.agentId) ?? null,
        agent.channelStatus,
        agent.channelType,
        syncedAtMs,
      );
    }
  })();
}

/**
 * 读取 Agent 目录。默认命中 10 分钟内缓存；refresh=true 强制回源。
 * 同步失败且本地有缓存时返回 stale 目录，便于设置页继续选已有 Agent。
 */
export async function listOpenJiuwenAgents(
  options: { refresh?: boolean; fetchImpl?: typeof fetch } = {}
): Promise<OpenJiuwenAgentsResult> {
  let config: ReturnType<typeof resolveOpenJiuwenConfig>;
  try {
    config = resolveOpenJiuwenConfig();
  } catch {
    config = null;
  }
  if (!config) {
    return {
      ok: false,
      error: "AI 中台尚未配置，先填写接入参数并保存。",
      stale: false,
      workspaceId: null,
      syncedAt: null,
      agents: [],
      workflows: [],
    };
  }

  let rows: AgentRow[] = [];
  let workflowRows: WorkflowRow[] = [];
  try {
    rows = readRows(config.workspaceId);
  } catch {
    rows = [];
  }
  try {
    workflowRows = readWorkflowRows(config.workspaceId);
  } catch {
    workflowRows = [];
  }
  const latestSync = [...rows, ...workflowRows].reduce((max, row) => Math.max(max, row.synced_at_ms), 0);
  if (!options.refresh && (rows.length > 0 || workflowRows.length > 0) && Date.now() - latestSync < CACHE_TTL_MS) {
    return buildResult(rows, workflowRows, config, { ok: true, error: null, stale: false });
  }

  try {
    const agents = await listOpenJiuwenPlatformAgents(config, { fetchImpl: options.fetchImpl });
    // 网关 200 但响应结构不认识时会被解析成空数组：此时不能清空已有目录。
    if (!agents.length && rows.length > 0) throw new Error("目录同步返回空列表，已保留上次缓存");
    const syncedAtMs = Date.now();
    writeRows(config.workspaceId, agents, syncedAtMs);
    rows = readRows(config.workspaceId);
    // 工作流目录单独取：失败不影响 Agent 目录（保留上次缓存）。
    try {
      const workflows = await listOpenJiuwenPlatformWorkflows(config, { fetchImpl: options.fetchImpl });
      if (!workflows.length && workflowRows.length > 0) throw new Error("工作流目录同步返回空列表，已保留上次缓存");
      writeWorkflowRows(config.workspaceId, workflows, syncedAtMs);
      workflowRows = readWorkflowRows(config.workspaceId);
    } catch (workflowError) {
      return buildResult(rows, workflowRows, config, { ok: false, error: `工作流目录同步失败：${errorMessage(workflowError)}`, stale: workflowRows.length > 0 });
    }
    return buildResult(rows, workflowRows, config, { ok: true, error: null, stale: false });
  } catch (error) {
    if (rows.length > 0 || workflowRows.length > 0) {
      return buildResult(rows, workflowRows, config, { ok: false, error: errorMessage(error), stale: true });
    }
    return buildResult([], [], config, { ok: false, error: errorMessage(error), stale: false });
  }
}

/** 绑定 Agent 到业务入口：只接受已同步、且有已发布网页渠道的 Agent。 */
export function bindOpenJiuwenAgent(
  input: { role: "default" | "contract"; agentId: string; expectedVersion: number },
  actor: { id: number; username: string }
): OpenJiuwenStatus {
  const config = resolveOpenJiuwenConfig();
  if (!config) throw new OpenJiuwenConfigError("AI 中台尚未配置，先保存接入参数。");
  const rows = readRows(config.workspaceId);
  if (input.role === "contract" && !input.agentId.trim()) {
    return bindOpenJiuwenChannel({ role: "contract", shortCode: "", expectedVersion: input.expectedVersion }, actor);
  }
  const agent = rows.find(row => row.agent_id === input.agentId);
  if (!agent) throw new OpenJiuwenConfigError("只允许绑定已同步的 Agent，请先点「同步」刷新 Agent 目录。");
  if (!agent.short_code)
    throw new OpenJiuwenConfigError(`「${agent.name}」还没有已发布的网页渠道，先在 Agent 中台发布渠道。`);
  return bindOpenJiuwenChannel(
    { role: input.role, shortCode: agent.short_code, expectedVersion: input.expectedVersion },
    actor,
  );
}

import { TRPCError } from "@trpc/server";
import type { AgentScope } from "@contracts/agentScopes";
import type { SessionUser } from "../../context";
import type { AgentPrincipal } from "../../services/quoteAgentService";
import type { DownloadContext } from "../project/mcp/libraryTransfer";
import { env } from "../../lib/env";
import { getSqliteClient } from "../../queries/connection";
import { recordAgentOperation } from "@db/repositories/identity/agentAudit";

export type McpTool = {
  name: string;
  title?: string;
  description: string;
  inputSchema: { type: "object"; [key: string]: unknown };
  requiredScope: AgentScope;
  execute: (user: Readonly<SessionUser>, args: Record<string, unknown>, download?: DownloadContext) => Promise<unknown>;
};

type Transport = "rpc" | "rest";
type ResolveCurrent = () => AgentPrincipal | null;
const downloadTool = "download_project_file";

function canDownload(actor: AgentPrincipal) {
  return env.featureProjectMcpDownload && actor.scopes.includes("project:read");
}

function downloadContext(actor: AgentPrincipal, operationId: number, resolve?: ResolveCurrent): DownloadContext {
  return Object.freeze({
    tokenId: actor.tokenId, operationId,
    revalidateProjectRead() {
      const current = resolve?.();
      if (!current || current.tokenId !== actor.tokenId || current.user.id !== actor.user.id)
        throw new TRPCError({ code: "UNAUTHORIZED" });
      if (!canDownload(current)) throw new TRPCError({ code: "FORBIDDEN" });
      return Object.freeze({ ...current.user });
    },
  });
}

function permitted(actor: AgentPrincipal, tool: McpTool) {
  if (tool.name === downloadTool) return tool.requiredScope === "project:read" && canDownload(actor);
  return tool.requiredScope !== "project:write" && actor.scopes.includes(tool.requiredScope);
}

function audit(actor: AgentPrincipal, transport: Transport, tool: string, outcome: "started" | "success" | "denied" | "error", operationId?: number) {
  return recordAgentOperation(getSqliteClient(), actor.user.id, actor.tokenId, transport, tool, outcome, operationId);
}

// Business tools can commit independently. Keep the durable start event and
// report a missing receipt without asking a caller to repeat a completed write.
function finish(actor: AgentPrincipal, transport: Transport, name: string, operationId: number,
  outcome: "success" | "denied" | "error") {
  try {
    audit(actor, transport, name, outcome, operationId);
  } catch {
    console.error("MCP audit receipt unavailable", { operationId, outcome });
  }
}

// A pickup is a second authenticated operation, not a second tools/call.
export function beginPickup(actor: AgentPrincipal, resolve: ResolveCurrent) {
  const name = "redeem_project_file";
  const operationId = audit(actor, "rest", name, "started");
  function complete(outcome: "success" | "denied" | "error") {
    finish(actor, "rest", name, operationId, outcome);
  }
  if (!canDownload(actor)) {
    complete("denied");
    throw new TRPCError({ code: "FORBIDDEN" });
  }
  return { context: downloadContext(actor, operationId, resolve), complete };
}

export function createToolRegistry(tools: readonly McpTool[]) {
  const registered = new Map<string, McpTool>();
  for (const tool of tools) {
    if (!/^[a-zA-Z0-9_.-]{1,128}$/.test(tool.name) || registered.has(tool.name))
      throw new Error("MCP 工具名称无效或重复");
    registered.set(tool.name, tool);
  }
  return {
    list(actor: AgentPrincipal, transport: Transport) {
      const visible = [...registered.values()].filter(tool => permitted(actor, tool))
        .map(({ name, title, description, inputSchema }) => ({ name, title, description, inputSchema }));
      audit(actor, transport, "tools/list", "success");
      return visible;
    },
    async call(actor: AgentPrincipal, transport: Transport, name: unknown, args: unknown, resolve?: ResolveCurrent) {
      const tool = typeof name === "string" ? registered.get(name) : undefined;
      if (!tool || !permitted(actor, tool)) {
        audit(actor, transport, tool?.name ?? "unknown", "denied");
        throw new TRPCError({ code: "FORBIDDEN", message: "工具不可用或未授权" });
      }
      // If the initial audit cannot be persisted, do not invoke the tool.
      const operationId = audit(actor, transport, tool.name, "started");
      let result: unknown;
      try {
        if (!args || typeof args !== "object" || Array.isArray(args) ||
            Object.keys(args).some(key => /^(actor|operator|user|currentuser|sessionuser|actinguser|runas)(user)?(id)?$|^role$/i.test(key.replace(/[_-]/g, "")))) {
          throw new TRPCError({ code: "BAD_REQUEST", message: "请仅提供工具的业务参数" });
        }
        const user = Object.freeze({ ...actor.user });
        const input = args as Record<string, unknown>;
        result = tool.name === downloadTool
          ? await tool.execute(user, input, downloadContext(actor, operationId, resolve))
          : await tool.execute(user, input);
      } catch (error) {
        const denied = error instanceof TRPCError && ["FORBIDDEN", "UNAUTHORIZED"].includes(error.code);
        finish(actor, transport, tool.name, operationId, denied ? "denied" : "error");
        throw error;
      }
      finish(actor, transport, tool.name, operationId, "success");
      return result;
    },
  };
}

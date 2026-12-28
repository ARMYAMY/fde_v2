export type QuoteAgentClient = "codex" | "hermes" | "claude" | "generic";
export type QuoteAgentShell = "bash" | "powershell";

/** 未生成令牌时代码块使用的占位符；生成后由页面传入真实令牌自动填充。 */
export const QUOTE_AGENT_TOKEN_PLACEHOLDER = "<你的访问令牌>";

export type QuoteAgentConfig = {
  /** 代码块内嵌 Header 左侧的短标签（文件路径或命令用途）。 */
  label: string;
  /** pnpm/toml/json 原文，令牌已按需填入。 */
  text: string;
  /** 代码块下方的一句提示。 */
  hint: string;
};

export function quoteAgentConfig(
  client: QuoteAgentClient,
  origin: string,
  shell: QuoteAgentShell = "bash",
  token = "",
): QuoteAgentConfig {
  const url = `${origin.replace(/\/$/, "")}/api/mcp/rpc`;
  const quotedUrl = JSON.stringify(url);
  const credential = token.trim() || QUOTE_AGENT_TOKEN_PLACEHOLDER;
  const envRef = shell === "powershell" ? "$env:FDE_QUOTE_TOKEN" : "${FDE_QUOTE_TOKEN}";
  switch (client) {
    case "codex":
      return {
        label: "~/.codex/config.toml",
        text: `[mcp_servers.fde_quote]\nurl = ${quotedUrl}\nbearer_token_env_var = "FDE_QUOTE_TOKEN"\ndisabled_tools = ["download_project_file"]`,
        hint: "合并到现有配置（Windows：%USERPROFILE%\\.codex\\config.toml），重启 Codex 后运行 /mcp 检查工具。",
      };
    case "hermes":
      return {
        label: "~/.hermes/config.yaml",
        text: `mcp_servers:\n  fde_quote:\n    url: ${quotedUrl}\n    headers:\n      Authorization: "Bearer ${envRef}"`,
        hint: "合并到现有 mcp_servers 下（Windows：%USERPROFILE%\\.hermes\\config.yaml），重启 Hermes 后运行 /mcp 检查工具。",
      };
    case "claude":
      return {
        label: "终端一行安装",
        text: `claude mcp add --transport http fde-quote ${url} --header "Authorization: Bearer ${credential}"`,
        hint: "复制这一行在终端执行，重启 Claude Code 后运行 /mcp 检查连接。",
      };
    case "generic":
      return {
        label: "通用 MCP JSON",
        text: JSON.stringify({ mcpServers: { fde_quote: { url, headers: { Authorization: `Bearer ${credential}` } } } }, null, 2),
        hint: "供 Cursor 等支持远程 Streamable HTTP 的客户端参考；字段名随版本变化，请查其官方文档。",
      };
  }
}

export function quoteAgentEnvironment(shell: QuoteAgentShell, token = "") {
  const credential = token.trim() || QUOTE_AGENT_TOKEN_PLACEHOLDER;
  return shell === "powershell" ? `$env:FDE_QUOTE_TOKEN = '${credential}'` : `export FDE_QUOTE_TOKEN='${credential}'`;
}

/**
 * Codex 配置仅引用环境变量，其他客户端保留各自原有格式。
 * 右上角一次「复制」即可拿到全部内容（Claude Code / 通用 JSON 令牌已内联，无需环境变量）。
 */
export function quoteAgentSetup(client: QuoteAgentClient, origin: string, token = ""): QuoteAgentConfig {
  const config = quoteAgentConfig(client, origin, "bash", token);
  if (client === "codex") return {
    ...config,
    hint: "只复制上方 TOML 到个人配置，已有 fde_quote 时更新原条目。在启动 Codex 的环境中设置 FDE_QUOTE_TOKEN，重启后在 CLI 输入 /mcp 核对工具。请勿将令牌写入配置、对话或命令历史。",
  };
  if (client !== "hermes") return config;
  const lines = [
    "# 1) 设置本机令牌：下面两行按你的 Shell 任选一行执行",
    quoteAgentEnvironment("bash", token),
    quoteAgentEnvironment("powershell", token),
    "",
    `# 2) 合并到 ${config.label}`,
    config.text,
  ];
  return {
    label: config.label,
    text: lines.join("\n"),
    hint: "先设置环境变量，再把配置合并进 ~/.hermes/config.yaml，重启 Hermes 后检查工具。",
  };
}

// Only probe the current origin. Never send a session cookie or follow a redirect with a PAT.
export async function verifyAgentConnection(token: string): Promise<string[]> {
  const signal = AbortSignal.timeout(10000);
  async function send(method: string, id?: number, params: object = {}) {
    const response = await fetch("/api/mcp/rpc", {
      method: "POST", credentials: "omit", redirect: "error", cache: "no-store", signal,
      headers: {
        Authorization: `Bearer ${token}`,
        "Content-Type": "application/json",
        Accept: "application/json, text/event-stream",
        ...(method !== "initialize" ? { "MCP-Protocol-Version": "2025-06-18" } : {}),
      },
      body: JSON.stringify({ jsonrpc: "2.0", id, method, params }),
    });
    if (!response.ok) throw new Error("连接失败");
    if (id === undefined) {
      if (response.status !== 202) throw new Error("初始化失败");
      return;
    }
    const message = await response.json();
    if (message?.jsonrpc !== "2.0" || message.id !== id || message.error || !message.result)
      throw new Error("响应异常");
    return message.result;
  }
  const hello = await send("initialize", 1, {
    protocolVersion: "2025-06-18", capabilities: {}, clientInfo: { name: "fde-settings", version: "1" },
  });
  if (hello?.protocolVersion !== "2025-06-18" || !hello.capabilities?.tools) throw new Error("协议异常");
  await send("notifications/initialized");
  const list = await send("tools/list", 2);
  if (!Array.isArray(list?.tools)) throw new Error("工具列表异常");
  return list.tools.map((tool: { name: string }) => {
    if (typeof tool?.name !== "string") throw new Error("工具名称异常");
    return tool.name;
  });
}

export type QuoteAgentClient = "codex" | "hermes" | "claude" | "generic";
export type QuoteAgentShell = "bash" | "powershell";

export function quoteAgentConfig(client: QuoteAgentClient, origin: string, shell: QuoteAgentShell = "bash") {
  const url = `${origin.replace(/\/$/, "")}/api/mcp/rpc`;
  const quotedUrl = JSON.stringify(url);
  switch (client) {
    case "codex":
      return { location: "~/.codex/config.toml（Windows：%USERPROFILE%\\.codex\\config.toml）", text: `[mcp_servers.fde_quote]\nurl = ${quotedUrl}\nbearer_token_env_var = "FDE_QUOTE_TOKEN"`, hint: "合并到现有配置，避免重复同名表。在已设置环境变量的终端启动 Codex，使用 /mcp 检查工具。" };
    case "hermes":
      return { location: "~/.hermes/config.yaml（Windows：%USERPROFILE%\\.hermes\\config.yaml）", text: `mcp_servers:\n  fde_quote:\n    url: ${quotedUrl}\n    headers:\n      Authorization: "Bearer \${FDE_QUOTE_TOKEN}"`, hint: "合并到现有 mcp_servers 下。Hermes 从进程环境或 ~/.hermes/.env 解析 ${FDE_QUOTE_TOKEN}；重启 Hermes 后检查工具。" };
    case "claude":
      return { location: "Claude Code：在设置环境变量的终端执行", text: `claude mcp add --transport http fde_quote ${quotedUrl} --header "Authorization: Bearer ${shell === "powershell" ? "$env:FDE_QUOTE_TOKEN" : "${FDE_QUOTE_TOKEN}"}"`, hint: "命令会把请求头保存到本机 Claude 配置，请妥善保护该文件。重启 Claude Code，使用 /mcp 检查连接。" };
    case "generic":
      return { location: "通用 MCP JSON（按客户端要求合并）", text: JSON.stringify({ mcpServers: { fde_quote: { url, headers: { Authorization: "Bearer <你的访问令牌>" } } } }, null, 2), hint: "供 Cursor 等支持远程 Streamable HTTP 的客户端参考。配置位置、transport/type 字段与环境变量语法随客户端版本变化，请查其文档；此占位符须在本机替换，未逐一实测。" };
  }
}

export function quoteAgentEnvironment(shell: QuoteAgentShell) {
  return shell === "powershell" ? "$env:FDE_QUOTE_TOKEN = '<你的访问令牌>'" : "export FDE_QUOTE_TOKEN='<你的访问令牌>'";
}

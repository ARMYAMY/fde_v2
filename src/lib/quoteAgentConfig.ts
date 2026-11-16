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
        text: `[mcp_servers.fde_quote]\nurl = ${quotedUrl}\nbearer_token_env_var = "FDE_QUOTE_TOKEN"`,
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
 * 每个客户端 Tab 只展示一个代码块：把「设置本机令牌」和「客户端配置」合在一起，
 * 右上角一次「复制」即可拿到全部内容（Claude Code / 通用 JSON 令牌已内联，无需环境变量）。
 */
export function quoteAgentSetup(client: QuoteAgentClient, origin: string, token = ""): QuoteAgentConfig {
  const config = quoteAgentConfig(client, origin, "bash", token);
  if (client === "claude" || client === "generic") return config;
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
    hint:
      client === "codex"
        ? "先执行上面两行中的一行设置令牌，再把配置合并进 ~/.codex/config.toml，重启 Codex 后运行 /mcp 检查工具。"
        : "先执行上面两行中的一行设置令牌，再把配置合并进 ~/.hermes/config.yaml 的 mcp_servers 下，重启 Hermes 后运行 /mcp 检查工具。",
  };
}

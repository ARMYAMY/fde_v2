import { describe, expect, it } from "vitest";
import { quoteAgentConfig, quoteAgentEnvironment } from "../src/lib/quoteAgentConfig";

describe("Agent client configuration", () => {
  const origin = "https://quote.example:33828";
  it("generates Codex remote HTTP TOML using an environment token", () => {
    const config = quoteAgentConfig("codex", origin + "/");
    expect(config.location).toContain(".codex/config.toml");
    expect(config.text).toBe('[mcp_servers.fde_quote]\nurl = "https://quote.example:33828/api/mcp/rpc"\nbearer_token_env_var = "FDE_QUOTE_TOKEN"');
  });
  it("preserves the literal Hermes environment reference and YAML nesting", () => {
    const config = quoteAgentConfig("hermes", origin);
    expect(config.location).toContain(".hermes/config.yaml");
    expect(config.text).toBe('mcp_servers:\n  fde_quote:\n    url: "https://quote.example:33828/api/mcp/rpc"\n    headers:\n      Authorization: "Bearer ${FDE_QUOTE_TOKEN}"');
  });
  it("produces valid generic JSON with a local token placeholder", () => {
    const config = JSON.parse(quoteAgentConfig("generic", origin).text);
    expect(config.mcpServers.fde_quote).toEqual({ url: origin + "/api/mcp/rpc", headers: { Authorization: "Bearer <你的访问令牌>" } });
  });
  it("uses each shell's variable syntax for Claude and environment setup", () => {
    expect(quoteAgentConfig("claude", origin, "bash").text).toContain('Bearer ${FDE_QUOTE_TOKEN}');
    expect(quoteAgentConfig("claude", origin, "powershell").text).toContain('Bearer $env:FDE_QUOTE_TOKEN');
    expect(quoteAgentEnvironment("bash")).toBe("export FDE_QUOTE_TOKEN='<你的访问令牌>'");
    expect(quoteAgentEnvironment("powershell")).toBe("$env:FDE_QUOTE_TOKEN = '<你的访问令牌>'");
  });
});

import { describe, expect, it } from "vitest";
import { quoteAgentSetup, quoteAgentConfig, quoteAgentEnvironment } from "../src/lib/quoteAgentConfig";

describe("Agent client configuration", () => {
  const origin = "https://quote.example:33828";
  const token = "fde_pat_0123456789abcdef";

  it("generates Codex remote HTTP TOML using an environment token", () => {
    const config = quoteAgentConfig("codex", origin + "/");
    expect(config.label).toContain(".codex/config.toml");
    expect(config.text).toBe('[mcp_servers.fde_quote]\nurl = "https://quote.example:33828/api/mcp/rpc"\nbearer_token_env_var = "FDE_QUOTE_TOKEN"\ndisabled_tools = ["download_project_file"]');
  });
  it("preserves the literal Hermes environment reference and YAML nesting", () => {
    const config = quoteAgentConfig("hermes", origin);
    expect(config.label).toContain(".hermes/config.yaml");
    expect(config.text).toBe('mcp_servers:\n  fde_quote:\n    url: "https://quote.example:33828/api/mcp/rpc"\n    headers:\n      Authorization: "Bearer ${FDE_QUOTE_TOKEN}"');
    expect(quoteAgentConfig("hermes", origin, "powershell").text).toContain('Bearer $env:FDE_QUOTE_TOKEN');
  });
  it("produces valid generic JSON with a local token placeholder before a token exists", () => {
    const config = JSON.parse(quoteAgentConfig("generic", origin).text);
    expect(config.mcpServers.fde_quote).toEqual({ url: origin + "/api/mcp/rpc", headers: { Authorization: "Bearer <你的访问令牌>" } });
  });
  it("never embeds the PAT in the Codex setup block", () => {
    const setup = quoteAgentSetup("codex", origin, token);
    expect(setup.text).toBe(quoteAgentConfig("codex", origin).text);
    expect(setup.text).not.toContain(token);
  });
  it("retains explicit shell helpers and non-Codex credentials", () => {
    expect(quoteAgentEnvironment("bash", token)).toBe(`export FDE_QUOTE_TOKEN='${token}'`);
    expect(quoteAgentEnvironment("powershell", token)).toBe(`$env:FDE_QUOTE_TOKEN = '${token}'`);
    const generic = JSON.parse(quoteAgentConfig("generic", origin, "bash", token).text);
    expect(generic.mcpServers.fde_quote.headers.Authorization).toBe(`Bearer ${token}`);
    expect(quoteAgentConfig("claude", origin, "bash", token).text).toBe(`claude mcp add --transport http fde-quote ${origin}/api/mcp/rpc --header "Authorization: Bearer ${token}"`);
  });
  it("keeps the Claude one-line install command usable before a token exists", () => {
    const config = quoteAgentConfig("claude", origin);
    expect(config.label).toBe("终端一行安装");
    expect(config.text).toBe(`claude mcp add --transport http fde-quote ${origin}/api/mcp/rpc --header "Authorization: Bearer <你的访问令牌>"`);
    expect(quoteAgentEnvironment("bash")).toBe("export FDE_QUOTE_TOKEN='<你的访问令牌>'");
    expect(quoteAgentEnvironment("powershell")).toBe("$env:FDE_QUOTE_TOKEN = '<你的访问令牌>'");
  });
});

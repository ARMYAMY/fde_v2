// Launch with Node 20+ as a local MCP stdio server, never on the remote FDE host.
import { createAssistant } from "./assistant.mjs";

const send = message => {
  if (process.stdout.writable) process.stdout.write(JSON.stringify(message) + "\n");
};
const assistant = createAssistant({
  origin: process.env.FDE_MCP_ORIGIN,
  token: process.env.FDE_QUOTE_TOKEN,
  directory: process.env.FDE_MCP_DOWNLOAD_DIR,
}, send);

function disconnect() {
  assistant.close();
  process.stdin.destroy();
}

process.stdout.once("error", disconnect);
process.stdout.once("close", disconnect);
process.stdin.setEncoding("utf8");
let frame = "";
let oversized = false;
for await (const chunk of process.stdin) {
  const lines = chunk.split("\n");
  for (let i = 0; i < lines.length; i++) {
    if (frame.length + lines[i].length > 65536) oversized = true;
    if (!oversized) frame += lines[i];
    if (i === lines.length - 1) break;
    try {
      if (oversized) throw new Error();
      // Do not block cancellation or a form response while the request is active.
      if (frame.trim()) void assistant.receive(JSON.parse(frame)).catch(disconnect);
    } catch {
      send({ jsonrpc: "2.0", id: null, error: { code: -32700, message: "Parse error" } });
    }
    frame = "";
    oversized = false;
  }
}
assistant.close();

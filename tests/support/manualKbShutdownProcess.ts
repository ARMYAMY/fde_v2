// CI-only actual Hono/tRPC server; no mocked router, auth, sync or persistence.
import { assertTestEnvironment } from "./environment";
assertTestEnvironment(process.env, process.cwd());
if (!process.send) throw Error("FIXTURE_IPC_REQUIRED");
// Keep the shared test guard unchanged. Only after it accepts this private
// marked run may the actor select the parent-owned loopback HTTP replacement.
const provider = new URL(process.env.FDE_KB_FIXTURE_PROVIDER_URL || "");
if (provider.protocol !== "http:" || provider.hostname !== "127.0.0.1" || !provider.port ||
    provider.username || provider.password || provider.pathname !== "/" || provider.search || provider.hash)
  throw Error("FIXTURE_PROVIDER_MUST_BE_LOOPBACK");
process.env.LLM_MOCK = "0";
process.env.LLM_BASE_URL = provider.origin;
process.env.LLM_API_KEY = "synthetic-offline-provider-key";
const [{ createApp }, { serve }, { appLifecycle, installShutdownSignals }, { registerHttpShutdown },
  { getSqliteClient }, { migrateQuoteContractSchema }] = await Promise.all([
  import("../../api/app"), import("@hono/node-server"), import("../../api/core/runtime/lifecycle"),
  import("../../api/core/runtime/startup"), import("../../api/queries/connection"),
  import("../../api/services/quoteContractSchema"),
]);
migrateQuoteContractSchema(getSqliteClient());
installShutdownSignals(appLifecycle);
appLifecycle.onStop("fixture-notification", () => { process.send!({ kind: "stopping" }); });
const app = createApp();
const server = serve({ fetch: app.fetch, port: 0, hostname: "127.0.0.1" }, address => {
  process.send!({ kind: "ready", port: address.port });
}) as import("node:http").Server;
registerHttpShutdown(server);
server.on("request", request => {
  if (request.url?.startsWith("/api/trpc/openjiuwenKb.syncNow")) {
    request.socket.once("close", () => { process.send!({ kind: "manual-client-closed" }); });
  }
});

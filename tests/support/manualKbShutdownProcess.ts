// CI-only actual Hono/tRPC server; no mocked router, auth, sync or persistence.
import { assertTestEnvironment } from "./environment";
assertTestEnvironment(process.env, process.cwd());
if (!process.send) throw Error("FIXTURE_IPC_REQUIRED");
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

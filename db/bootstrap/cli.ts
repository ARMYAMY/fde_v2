import path from "node:path";
import { fileURLToPath } from "node:url";
import { BootstrapRefused, initializeDatabase, readBootstrapBundle, upgradeDatabase, verifyDatabase } from "./initialize";

// A must ship cli.mjs and the reviewed manifest/SQL beside it. No cwd or dotenv fallback.
try {
  const command = process.argv[2];
  if (process.argv.length !== 3 || !["init", "verify", "upgrade"].includes(command ?? ""))
    throw new BootstrapRefused("BOOTSTRAP_COMMAND_REQUIRED");
  const databasePath = process.env.DATABASE_PATH || "";
  const adminPassword = process.env.FDE_BOOTSTRAP_ADMIN_PASSWORD;
  delete process.env.FDE_BOOTSTRAP_ADMIN_PASSWORD;
  const bundle = readBootstrapBundle(path.dirname(fileURLToPath(import.meta.url)));
  if (command === "upgrade" && process.env.FDE_BOOTSTRAP_UPGRADE_OFFLINE !== "1")
    throw new BootstrapRefused("BOOTSTRAP_OFFLINE_ACK_REQUIRED");
  const result = command === "init"
    ? initializeDatabase({ databasePath, bundle,
        adminUsername: process.env.FDE_BOOTSTRAP_ADMIN_NAME, adminPassword })
    : command === "upgrade" ? upgradeDatabase(databasePath, bundle) : verifyDatabase(databasePath, bundle);
  console.log(JSON.stringify(result));
} catch (error) {
  console.error(JSON.stringify({ status: "refused", code: error instanceof BootstrapRefused
    ? error.code : "BOOTSTRAP_FAILED_PRESERVE_TARGET" }));
  process.exitCode = 1;
}

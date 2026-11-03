import path from "node:path";
import { fileURLToPath } from "node:url";
import { assertTestEnvironment } from "./environment";

// Runs before application imports. Do not import dotenv or the app above it.
assertTestEnvironment(process.env, path.resolve(fileURLToPath(new URL("../../", import.meta.url))));

// Additional accidental-egress protection, not an OS isolation replacement.
// Integration clients below dispatch through app.fetch, never a network socket.
globalThis.fetch = async () => { throw new Error("External fetch is disabled in foundation tests"); };

import path from "node:path";
import { fileURLToPath } from "node:url";
import { assertTestEnvironment } from "./environment";

// Runs before application imports. Do not import dotenv or the app above it.
assertTestEnvironment(process.env, path.resolve(fileURLToPath(new URL("../../", import.meta.url))));

const nativeFetch = globalThis.fetch;
/** Actual TCP tests may reach only their explicit ephemeral loopback servers. */
export function fixtureFetch(input: RequestInfo | URL, init?: RequestInit) {
  const url = new URL(input instanceof Request ? input.url : String(input));
  if (url.protocol !== "http:" || url.hostname !== "127.0.0.1") throw Error("Only fixture loopback HTTP is allowed");
  return nativeFetch(input, init);
}

// Additional accidental-egress protection, not an OS isolation replacement.
// Integration clients below dispatch through app.fetch, never a network socket.
globalThis.fetch = async () => { throw new Error("External fetch is disabled in foundation tests"); };

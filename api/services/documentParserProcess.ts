import { spawn } from "node:child_process";
import { existsSync } from "node:fs";
import path from "node:path";
import { fileURLToPath as resolveFileUrlPath } from "node:url";
import type { ParsedDocument } from "./documentParser";
import { appLifecycle, ShutdownCancellation } from "../core/runtime/lifecycle";
import {
  DOCUMENT_PARSE_TIMEOUT_MS,
  MAX_CONCURRENT_DOCUMENT_PARSERS,
} from "./documentParserConstants";

export type DocumentParseOptions = {
  signal?: AbortSignal;
  timeoutMs?: number;
};

// Shared by interactive quote recognition and background document jobs. Reject
// excess work instead of retaining an unbounded queue of uploaded documents.
let activeParsers = 0;
const MAX_OUTPUT_BYTES = 2_000_000;
const stopParsers = new Set<() => void>();
appLifecycle.onStop("document-parsers", () => {
  let failed = false;
  for (const stop of stopParsers) { try { stop(); } catch { failed = true; } }
  if (failed) throw Error("DOCUMENT_PARSER_STOP_FAILED");
});

/**
 * 生产构建时 worker 与 boot.js 一起打包在 dist/；vite dev 直接跑源码时
 * import.meta.url 指向 api/services，需回退到项目根目录的 dist 产物。
 */
function resolveWorkerPath(currentDir: string, configured?: string): string {
  if (configured) return configured;
  const candidates = [
    path.resolve(currentDir, "document-parser-child.js"),
    path.resolve(currentDir, "../../dist/document-parser-child.js"),
    path.resolve(process.cwd(), "dist/document-parser-child.js"),
  ];
  return candidates.find(candidate => existsSync(candidate)) ?? candidates[0];
}

export async function parseInChildProcess(
  filePath: string,
  options: DocumentParseOptions = {}
): Promise<ParsedDocument> {
  return appLifecycle.track(() => parseOwnedProcess(filePath, options));
}

async function parseOwnedProcess(filePath: string, options: DocumentParseOptions): Promise<ParsedDocument> {
  const { signal, timeoutMs = DOCUMENT_PARSE_TIMEOUT_MS } = options;
  if (signal?.aborted) throw new Error("DOCUMENT_PARSE_ABORTED");
  if (
    !Number.isFinite(timeoutMs) ||
    timeoutMs <= 0 ||
    timeoutMs > DOCUMENT_PARSE_TIMEOUT_MS
  )
    throw new Error("INVALID_DOCUMENT_PARSE_TIMEOUT");
  const currentDir = path.dirname(resolveFileUrlPath(import.meta.url));
  const configuredWorkerPath = process.env.PROJECT_DOCUMENT_PARSER_PATH?.trim();
  if (configuredWorkerPath && !path.isAbsolute(configuredWorkerPath)) {
    throw new Error("PROJECT_DOCUMENT_PARSER_PATH must be absolute");
  }
  const workerPath = resolveWorkerPath(currentDir, configuredWorkerPath);
  if (activeParsers >= MAX_CONCURRENT_DOCUMENT_PARSERS)
    throw new Error("DOCUMENT_PARSE_BUSY");

  activeParsers++;
  try {
    return await new Promise<ParsedDocument>((resolve, reject) => {
      const child = spawn(
        process.execPath,
        ["--max-old-space-size=512", workerPath],
        { stdio: ["pipe", "pipe", "pipe"], windowsHide: true }
      );
      let stdout = "";
      let outputBytes = 0;
      let failure: Error | undefined;
      const stop = (code: string) => {
        failure ??= new Error(code);
        // Parsers may be blocked in synchronous/native code or ignore SIGTERM.
        // Wait for close before freeing capacity or deleting the input file.
        child.kill("SIGKILL");
      };
      const onAbort = () => stop("DOCUMENT_PARSE_ABORTED");
      const onShutdown = () => {
        failure ??= new ShutdownCancellation("DOCUMENT_PARSE_ABORTED");
        child.kill("SIGKILL");
      };
      stopParsers.add(onShutdown);
      const timer = setTimeout(() => stop("DOCUMENT_PARSE_TIMEOUT"), timeoutMs);
      signal?.addEventListener("abort", onAbort, { once: true });
      child.stdout.setEncoding("utf8");
      child.stdout.on("data", (chunk: string) => {
        if (failure) return;
        outputBytes += Buffer.byteLength(chunk);
        if (outputBytes > MAX_OUTPUT_BYTES) stop("DOCUMENT_PARSE_OUTPUT_LIMIT");
        else stdout += chunk;
      });
      // Drain diagnostics without retaining arbitrary parser output in memory
      // or returning internal paths and process details to an API caller.
      child.stderr.on("data", () => {});
      child.stdin.on("error", () => stop("DOCUMENT_PARSE_FAILED"));
      child.on("error", () => stop("DOCUMENT_PARSE_FAILED"));
      child.on("close", code => {
        stopParsers.delete(onShutdown);
        clearTimeout(timer);
        signal?.removeEventListener("abort", onAbort);
        if (failure) {
          reject(failure);
          return;
        }
        try {
          const payload = JSON.parse(stdout) as {
            ok: boolean;
            result?: ParsedDocument;
            error?: string;
          };
          if (code === 0 && payload.ok && payload.result)
            resolve(payload.result);
          else reject(new Error(payload.error || "DOCUMENT_PARSE_FAILED"));
        } catch {
          reject(new Error("DOCUMENT_PARSE_FAILED"));
        }
      });
      if (signal?.aborted) onAbort();
      else child.stdin.end(JSON.stringify({ filePath }));
    });
  } finally {
    activeParsers--;
  }
}

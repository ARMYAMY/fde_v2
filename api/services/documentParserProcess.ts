import { spawn } from "node:child_process";
import path from "node:path";
import { fileURLToPath as resolveFileUrlPath } from "node:url";
import type { ParsedDocument } from "./documentParser";

function parserEnvironment(): NodeJS.ProcessEnv {
  const childEnv: NodeJS.ProcessEnv = {};
  // Exclude secrets and loader hooks (NODE_OPTIONS/NODE_PATH/LD_PRELOAD).
  for (const key of ["PATH", "SystemRoot", "WINDIR", "TEMP", "TMP", "TMPDIR", "LANG", "LC_ALL", "TZ", "NODE_ENV"]) {
    if (process.env[key] !== undefined) childEnv[key] = process.env[key];
  }
  if (process.env.NODE_ENV === "test") {
    for (const key of ["FDE_TEST_ROOT", "FDE_TEST_RUN_ID"]) {
      if (process.env[key] !== undefined) childEnv[key] = process.env[key];
    }
  }
  return childEnv;
}

export function parseInChildProcess(filePath: string): Promise<ParsedDocument> {
  const currentDir = path.dirname(resolveFileUrlPath(import.meta.url));
  const configuredWorkerPath = process.env.PROJECT_DOCUMENT_PARSER_PATH?.trim();
  if (configuredWorkerPath && !path.isAbsolute(configuredWorkerPath)) {
    throw new Error("PROJECT_DOCUMENT_PARSER_PATH must be absolute");
  }
  const workerPath = configuredWorkerPath || path.resolve(currentDir, "document-parser-child.js");
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, ["--max-old-space-size=512", workerPath], {
      stdio: ["pipe", "pipe", "pipe"], windowsHide: true, env: parserEnvironment(),
    });
    let stdout = "", stderr = "", stdoutBytes = 0, stderrBytes = 0;
    let settled = false;
    const fail = (error: Error) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      child.stdin.destroy();
      child.kill("SIGKILL");
      reject(error);
    };
    const timer = setTimeout(() => fail(new Error("DOCUMENT_PARSE_TIMEOUT")), 10 * 60_000);
    child.stdout.setEncoding("utf8");
    child.stderr.setEncoding("utf8");
    child.stdout.on("data", (chunk: string) => {
      if (settled) return;
      stdoutBytes += Buffer.byteLength(chunk);
      if (stdoutBytes > 2_000_000) return fail(new Error("DOCUMENT_PARSE_OUTPUT_LIMIT"));
      stdout += chunk;
    });
    child.stderr.on("data", (chunk: string) => {
      if (settled) return;
      stderrBytes += Buffer.byteLength(chunk);
      if (stderrBytes > 65_536) return fail(new Error("DOCUMENT_PARSE_OUTPUT_LIMIT"));
      stderr = (stderr + chunk).slice(-1000);
    });
    child.stdin.on("error", fail);
    child.on("error", fail);
    child.on("close", code => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      try {
        const payload = JSON.parse(stdout) as {ok: boolean; result?: ParsedDocument; error?: string};
        if (code === 0 && payload.ok && payload.result) resolve(payload.result);
        else reject(new Error(payload.error || stderr || `parser exited ${code}`));
      } catch {
        reject(new Error(stderr || "解析子进程返回无效结果"));
      }
    });
    child.stdin.end(JSON.stringify({ filePath }));
  });
}

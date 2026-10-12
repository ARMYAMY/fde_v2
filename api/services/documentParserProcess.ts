import { spawn } from "node:child_process";
import path from "node:path";
import { fileURLToPath as resolveFileUrlPath } from "node:url";
import type { ParsedDocument } from "./documentParser";

export function parseInChildProcess(filePath: string): Promise<ParsedDocument> {
  const currentDir = path.dirname(resolveFileUrlPath(import.meta.url));
  const configuredWorkerPath =
    process.env.PROJECT_DOCUMENT_PARSER_PATH?.trim();
  if (configuredWorkerPath && !path.isAbsolute(configuredWorkerPath)) {
    throw new Error("PROJECT_DOCUMENT_PARSER_PATH must be absolute");
  }
  const workerPath =
    configuredWorkerPath ||
    path.resolve(currentDir, "document-parser-child.js");
  return new Promise((resolve, reject) => {
    const child = spawn(
      process.execPath,
      ["--max-old-space-size=512", workerPath],
      { stdio: ["pipe", "pipe", "pipe"], windowsHide: true }
    );
    let stdout = "";
    let stderr = "";
    const timer = setTimeout(() => {
      child.kill();
      reject(new Error("DOCUMENT_PARSE_TIMEOUT"));
    }, 10 * 60_000);
    child.stdout.setEncoding("utf8");
    child.stderr.setEncoding("utf8");
    child.stdout.on("data", chunk => {
      stdout += chunk;
      if (stdout.length > 2_000_000) child.kill();
    });
    child.stderr.on("data", chunk => {
      stderr += chunk;
    });
    child.on("error", error => {
      clearTimeout(timer);
      reject(error);
    });
    child.on("close", code => {
      clearTimeout(timer);
      try {
        const payload = JSON.parse(stdout) as {
          ok: boolean;
          result?: ParsedDocument;
          error?: string;
        };
        if (code === 0 && payload.ok && payload.result) resolve(payload.result);
        else
          reject(
            new Error(
              payload.error || stderr.slice(-1000) || `parser exited ${code}`
            )
          );
      } catch {
        reject(new Error(stderr.slice(-1000) || "解析子进程返回无效结果"));
      }
    });
    child.stdin.end(JSON.stringify({ filePath }));
  });
}

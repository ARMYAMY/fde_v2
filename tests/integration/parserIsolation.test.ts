import fs from "node:fs";
import path from "node:path";
import { randomUUID } from "node:crypto";
import { afterEach, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { parseInChildProcess } from "../../api/services/documentParserProcess";

// A real subprocess, with no spawn mock and no model/document-parser dependency.
const keys = ["PROJECT_DOCUMENT_PARSER_PATH", "APP_SECRET", "LLM_API_KEY", "NODE_OPTIONS"] as const;
let previous: Record<string, string | undefined>;
let directory: string;
let worker: string;
const workerSource = `
import path from 'node:path';
let input = '';
process.stdin.setEncoding('utf8');
process.stdin.on('data', chunk => { input += chunk; });
process.stdin.on('end', () => {
  const mode = path.basename(JSON.parse(input).filePath);
  if (mode === 'stderr-limit') {
    process.stderr.write('x'.repeat(65537));
    return;
  }
  if (mode === 'stdout-limit') {
    process.stdout.write('x'.repeat(2000001));
    return;
  }
  if (mode === 'failure') {
    process.stdout.write(JSON.stringify({ok:false,error:'synthetic parser failure'}));
    process.exitCode = 23;
    return;
  }
  const present = Object.fromEntries(['APP_SECRET','LLM_API_KEY','NODE_OPTIONS'].map(key => [key, Object.hasOwn(process.env, key)]));
  process.stdout.write(JSON.stringify({ok:true,result:{
    text: JSON.stringify({present,mode}), parserType:'synthetic', confidence:null,
    pageCount:1,sheetNames:null,locators:[],requiresReview:false
  }}));
});
`;

beforeAll(() => {
  const root = process.env.FDE_TEST_ROOT;
  if (!root || !path.isAbsolute(root)) throw Error("A guarded absolute FDE_TEST_ROOT is required");
  directory = path.join(root, "parser-isolation-" + randomUUID());
  fs.mkdirSync(directory, { mode: 0o700 });
  worker = path.join(directory, "synthetic-parser.mjs");
  fs.writeFileSync(worker, workerSource, { flag: "wx", mode: 0o600 });
});
beforeEach(() => {
  previous = Object.fromEntries(keys.map(key => [key, process.env[key]]));
  process.env.PROJECT_DOCUMENT_PARSER_PATH = worker;
});
afterEach(() => {
  for (const key of keys) {
    if (previous[key] === undefined) delete process.env[key];
    else process.env[key] = previous[key];
  }
});
// Scratch evidence stays in FDE_TEST_ROOT; no files are deleted.
const parse = (mode: string) => parseInChildProcess(path.join(directory, mode));

describe("real parser subprocess isolation", () => {
  it("excludes signing keys, provider keys and Node loader settings from the actual child environment", async () => {
    process.env.APP_SECRET = "synthetic-secret-not-a-production-key";
    process.env.LLM_API_KEY = "synthetic-provider-key";
    process.env.NODE_OPTIONS = "--trace-warnings";
    const result = await parse("environment");
    expect(JSON.parse(result.text)).toEqual({
      present: { APP_SECRET: false, LLM_API_KEY: false, NODE_OPTIONS: false },
      mode: "environment",
    });
    expect(process.env.APP_SECRET).toBe("synthetic-secret-not-a-production-key");
  }, 15_000);

  it.each(["stderr-limit", "stdout-limit"])("rejects real %s output and permits the next isolated job", async mode => {
    await expect(parse(mode)).rejects.toThrow("DOCUMENT_PARSE_OUTPUT_LIMIT");
    expect(await parse("recovered")).toMatchObject({parserType:"synthetic", requiresReview:false});
  }, 15_000);

  it("reports abnormal child exit and successfully runs a later parser child", async () => {
    await expect(parse("failure")).rejects.toThrow("synthetic parser failure");
    const result = await parse("after-failure");
    expect(JSON.parse(result.text).mode).toBe("after-failure");
    expect(result.pageCount).toBe(1);
  }, 15_000);
});

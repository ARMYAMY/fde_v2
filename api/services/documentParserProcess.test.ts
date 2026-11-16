import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import {
  afterAll,
  afterEach,
  beforeAll,
  describe,
  expect,
  it,
  vi,
} from "vitest";
import { parseInChildProcess } from "./documentParserProcess";
import { MAX_CONCURRENT_DOCUMENT_PARSERS } from "./documentParserConstants";

const directory = fs.mkdtempSync(
  path.join(os.tmpdir(), "parser-process-test-")
);
const worker = path.join(directory, "worker.cjs");
beforeAll(() => {
  fs.writeFileSync(
    worker,
    `
    const fs = require('node:fs');
    let input = '';
    process.stdin.on('data', chunk => input += chunk);
    process.stdin.on('end', () => {
      const {filePath} = JSON.parse(input);
      if (filePath.endsWith('.hang')) {
        process.on('SIGTERM', () => {});
        fs.writeFileSync(filePath + '.pid', String(process.pid));
        setInterval(() => {}, 1000);
      } else if (filePath === 'oversized-output') {
        process.stdout.write('x'.repeat(2_100_000));
        setInterval(() => {}, 1000);
      } else if (filePath === 'broken-output') {
        process.stderr.write('private parser diagnostics');
        process.stdout.write('invalid protocol');
      } else {
        process.stdout.write(JSON.stringify({ok:true,result:{
          text:'Fixture requirement',parserType:'fixture',confidence:null,
          pageCount:1,sheetNames:null,locators:[],requiresReview:false
        }}));
      }
    });
  `
  );
});
afterEach(() => vi.unstubAllEnvs());
afterAll(() => fs.rmSync(directory, { recursive: true, force: true }));

function configureWorker() {
  vi.stubEnv("PROJECT_DOCUMENT_PARSER_PATH", worker);
}
function expectStopped(filename: string) {
  const pid = Number(fs.readFileSync(filename + ".pid", "utf8"));
  expect(() => process.kill(pid, 0)).toThrow(
    expect.objectContaining({ code: "ESRCH" })
  );
}

describe("isolated document parser lifecycle", () => {
  it("times out a child that ignores SIGTERM and frees capacity only after it exits", async () => {
    configureWorker();
    const filename = path.join(directory, "timeout.hang");
    let ticks = 0;
    const heartbeat = setInterval(() => ticks++, 10);
    try {
      await expect(
        parseInChildProcess(filename, { timeoutMs: 500 })
      ).rejects.toThrow("DOCUMENT_PARSE_TIMEOUT");
    } finally {
      clearInterval(heartbeat);
    }
    expect(ticks).toBeGreaterThan(2);
    expectStopped(filename);
    await expect(
      parseInChildProcess("retry", { timeoutMs: 2000 })
    ).resolves.toMatchObject({ text: "Fixture requirement" });
  });

  it("bounds shared concurrency, kills cancelled children, and accepts a later retry", async () => {
    configureWorker();
    const controllers = Array.from(
      { length: MAX_CONCURRENT_DOCUMENT_PARSERS },
      () => new AbortController()
    );
    const filenames = controllers.map((_, index) =>
      path.join(directory, `concurrent-${index}.hang`)
    );
    const running = Promise.allSettled(
      controllers.map((controller, index) =>
        parseInChildProcess(filenames[index], {
          signal: controller.signal,
          timeoutMs: 3000,
        })
      )
    );
    try {
      await vi.waitFor(() =>
        filenames.forEach(filename =>
          expect(fs.existsSync(filename + ".pid")).toBe(true)
        )
      );
      await expect(parseInChildProcess("overflow")).rejects.toThrow(
        "DOCUMENT_PARSE_BUSY"
      );
    } finally {
      controllers.forEach(controller => controller.abort());
    }
    for (const result of await running) {
      expect(result).toMatchObject({
        status: "rejected",
        reason: new Error("DOCUMENT_PARSE_ABORTED"),
      });
    }
    filenames.forEach(expectStopped);
    await expect(parseInChildProcess("retry")).resolves.toMatchObject({
      parserType: "fixture",
    });
  });

  it("honors an already cancelled signal without creating a child", async () => {
    configureWorker();
    const filename = path.join(directory, "pre-aborted.hang");
    const controller = new AbortController();
    controller.abort();
    await expect(
      parseInChildProcess(filename, { signal: controller.signal })
    ).rejects.toThrow("DOCUMENT_PARSE_ABORTED");
    expect(fs.existsSync(filename + ".pid")).toBe(false);
    await expect(parseInChildProcess("retry")).resolves.toMatchObject({
      parserType: "fixture",
    });
  });

  it.each(["oversized-output", "broken-output"])(
    "releases a failed %s child without returning its diagnostics",
    async input => {
      configureWorker();
      await expect(
        parseInChildProcess(input, { timeoutMs: 2000 })
      ).rejects.toThrow(
        input === "oversized-output"
          ? "DOCUMENT_PARSE_OUTPUT_LIMIT"
          : "DOCUMENT_PARSE_FAILED"
      );
      await expect(parseInChildProcess("retry")).resolves.toMatchObject({
        parserType: "fixture",
      });
    }
  );

  it("can retry after a worker fails to start", async () => {
    vi.stubEnv(
      "PROJECT_DOCUMENT_PARSER_PATH",
      path.join(directory, "missing.cjs")
    );
    await expect(parseInChildProcess("requirement")).rejects.toThrow(
      "DOCUMENT_PARSE_FAILED"
    );
    configureWorker();
    await expect(parseInChildProcess("retry")).resolves.toMatchObject({
      parserType: "fixture",
    });
  });
});

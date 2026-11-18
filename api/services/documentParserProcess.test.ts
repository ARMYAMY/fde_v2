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
    // 启动即写 pid：父进程超时可能早于 stdin 处理完成，等 'end' 才写会导致
    // 「进程已被杀但测试读不到 pid 文件」，进而泄漏并发槽位、级联出 BUSY。
    const earlyTarget = process.env.FIXTURE_HANG_TARGET;
    if (earlyTarget) fs.writeFileSync(earlyTarget + '.pid', String(process.pid));
    // 解析就绪即武装，不等 stdin 关闭（冷启动 + stdin 收尾可能超过超时预算）。
    let input = '';
    let done = false;
    function handle() {
      if (done) return;
      let parsed;
      try { parsed = JSON.parse(input); } catch { return; }
      done = true;
      const {filePath} = parsed;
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
    }
    process.stdin.on('data', chunk => { input += chunk; handle(); });
    process.stdin.on('end', handle);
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
    // 让假 worker 在启动瞬间就把 pid 落盘，断言与被杀时机解耦（冷启动不再是随机项）。
    vi.stubEnv("FIXTURE_HANG_TARGET", filename);
    let ticks = 0;
    const heartbeat = setInterval(() => ticks++, 10);
    try {
      await expect(
        // 4000ms：全量套件满载并行时，Windows 上「spawn node + 加载模块」本身可能 >1s；
        // 这里只要求「超时生效并杀掉忽略 SIGTERM 的子进程」，与子进程永生的语义无关。
        parseInChildProcess(filename, { timeoutMs: 4000 })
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
      await vi.waitFor(
        () =>
          filenames.forEach(filename =>
            expect(fs.existsSync(filename + ".pid")).toBe(true)
          ),
        { timeout: 5000 }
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

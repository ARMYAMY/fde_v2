import { describe, expect, it } from "vitest";
import {
  imageReference,
  markdownText,
  requirementState,
} from "../../domain/project/exportMarkdown";
import { exportProjectFilename } from "../../contracts/projectExport";
import { downloadMarkdown } from "../../src/features/project/export/downloadMarkdown";
import { vi } from "vitest";

describe("server Markdown export formatting", () => {
  it("keeps untrusted text in its field without raw HTML, headings or links", () => {
    expect(markdownText("# A\r\n![x](file)\n<b> & | *_")).toBe(
      "\\# A<br>\\!\\[x\\](file)<br>&lt;b&gt; &amp; \\| \\*\\_"
    );
    expect(markdownText("---")).toBe("\\---");
    expect(markdownText("1. 项目")).toBe("1\\. 项目");
    expect(markdownText("  + 内容")).toBe("&#32;&#32;+ 内容");
    expect(markdownText("🧭中".repeat(15000))).toHaveLength(45000);
    expect(exportProjectFilename({ code: "PR-1", name: "测试/组" }, "md")).toBe(
      "PR-1-测试_组-项目资料.md"
    );
  });
  it("embeds only safe relative image paths provided by the ZIP packager", () => {
    expect(imageReference("图.png")).toBe("图.png");
    expect(imageReference("图.png", "图/中文 #1.png")).toBe(
      "![图.png](<图/中文 %231.png>)"
    );
    for (const path of ["../a", "https://example.invalid/a", "/a", "a\\b"]) {
      expect(() => imageReference("x", path)).toThrow();
    }
  });
  it("computes progress excluding cancelled work and giving blockers precedence", () => {
    const state = (...statuses: string[]) =>
      requirementState(statuses.map(status => ({ status })));
    expect(state()).toBe("未开始");
    expect(state("cancelled")).toBe("已取消");
    expect(state("done", "cancelled")).toBe("已完成");
    expect(state("done", "not_started")).toBe("进行中");
    expect(state("blocked", "done")).toBe("受阻");
  });
  it("never saves an error, HTML redirect, or partial response as a Markdown file", async () => {
    const fetch = vi.spyOn(globalThis, "fetch");
    try {
      const run = () =>
        downloadMarkdown(
          {
            projectId: 1,
            format: "md",
            selected: ["overview"],
            history: false,
            images: false,
            snapshot: "a".repeat(64),
          },
          new AbortController().signal
        );
      fetch.mockResolvedValueOnce(
        Response.json({ error: "读取失败" }, { status: 500 })
      );
      await expect(run()).rejects.toThrow("读取失败");
      fetch.mockResolvedValueOnce(new Response("<html>登录</html>"));
      await expect(run()).rejects.toThrow("未收到");
      fetch.mockResolvedValueOnce(
        new Response("short", {
          headers: {
            "content-disposition": "attachment; filename*=UTF-8''test.md",
            "content-type": "text/markdown",
            "content-length": "50",
          },
        })
      );
      await expect(run()).rejects.toThrow("不完整");
    } finally {
      fetch.mockRestore();
    }
  });
});

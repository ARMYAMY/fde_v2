import { describe, expect, it } from "vitest";
import { pdfFontCss, resolvePdfCjkFonts } from "./pdfCjkFonts";

describe("pdfFontCss", () => {
  it("按 canvas 能解析的 CSS 顺序输出，带空格的家族名加引号", () => {
    expect(pdfFontCss("Microsoft YaHei", 9)).toBe('9px "Microsoft YaHei"');
    expect(pdfFontCss("fde-pdf-cjk-3", 8.5)).toBe("8.5px fde-pdf-cjk-3");
  });

  it("空家族名回退 sans-serif，并剔除会破坏字体串的引号", () => {
    expect(pdfFontCss("", 9)).toBe("9px sans-serif");
    expect(pdfFontCss('my"font', 9)).toBe("9px myfont");
  });
});

describe("resolvePdfCjkFonts", () => {
  it("解析出的家族能真正画出汉字，而不是 notdef 方块", async () => {
    const fonts = await resolvePdfCjkFonts();
    // 精简容器可能没装中文字体：此时必须显式降级到 sans-serif 并给出告警，不能假装成功。
    if (!fonts.found) {
      expect(fonts.regular).toBe("sans-serif");
      return;
    }

    const { createCanvas } = await import("@napi-rs/canvas");
    const ctx = createCanvas(80, 80).getContext("2d");
    const mask = (char: string) => {
      ctx.clearRect(0, 0, 80, 80);
      ctx.fillStyle = "#000";
      ctx.font = pdfFontCss(fonts.regular, 36);
      ctx.fillText(char, 6, 56);
      const data = ctx.getImageData(0, 0, 80, 80).data;
      let ink = 0;
      let signature = 0;
      for (let index = 3; index < data.length; index += 4) {
        if (data[index] <= 24) continue;
        ink += 1;
        signature = (signature * 131 + index) % 2147483647;
      }
      return { ink, signature };
    };

    const first = mask("服");
    const second = mask("务");
    expect(first.ink).toBeGreaterThan(20);
    expect(second.ink).toBeGreaterThan(20);
    // 方块字形两字完全相同；真汉字形状必须不同。
    expect(first.signature).not.toBe(second.signature);
  });
});

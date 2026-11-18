/**
 * PDF 渲染（@napi-rs/canvas → JPEG 图像层）用的中文字体解析。
 *
 * 2026-11-18 合同/确认单导出中文全部变成 □，两个原因叠在一起：
 * 1) 字体串写成 `${family} ${size}px`。@napi-rs/canvas 只认 CSS 顺序 `12px "family"`，
 *    解析失败后回退默认 sans-serif（有拉丁字形、没有汉字）；
 * 2) 候选字体只有 Debian 的 Noto/WQY 路径，Windows/macOS 一条都命中不了。
 *
 * 这里统一解析：环境变量覆盖 → 各平台字体文件 → 已注册的系统家族，
 * 每个候选都用真实汉字渲染校验（排除 notdef 方块 / 空字形），只把验证通过的家族交给生成器。
 * 全部失败时退回 sans-serif 并打印明确告警，不再静默产出乱码文件。
 */
import { existsSync, readdirSync } from "node:fs";
import type { Canvas } from "@napi-rs/canvas";

export type PdfCjkFonts = { regular: string; bold: string; found: boolean; source: string };

type FontFile = { path: string; weight: "normal" | "bold" };

/** canvas 字体串必须按 CSS 顺序，家族名带空格要加引号。 */
export function pdfFontCss(family: string, size: number): string {
  const name = family.replace(/"/g, "").trim() || "sans-serif";
  return /\s/.test(name) ? `${size}px "${name}"` : `${size}px ${name}`;
}

const SAMPLE = ["服", "务"];
const FAMILY_PREFIX = "fde-pdf-cjk";

/** 系统已注册、含汉字的家族（Windows / macOS 常见组合），用于字体文件缺失时的兜底。 */
const SYSTEM_FAMILIES = [
  "Microsoft YaHei",
  "Microsoft JhengHei",
  "Noto Sans SC",
  "Noto Sans CJK SC",
  "Source Han Sans SC",
  "PingFang SC",
  "Heiti SC",
  "SimHei",
  "SimSun",
  "WenQuanYi Micro Hei",
  "Droid Sans Fallback",
];

const FONT_SCAN_DIRS = ["/usr/share/fonts", "/usr/local/share/fonts", "/run/current-system/sw/share/fonts"];
const FONT_SCAN_PATTERN =
  /(noto[_-]?sans[_-]?(cjk|sc)|source[_-]?han|wqy|droid[_-]?sans[_-]?fallback|arphic|msyh|simhei|simsun|pingfang|stheiti|hiragino)/i;

function windowsFontDir(): string {
  const dir = process.env.WINDIR || process.env.SystemRoot || "C:\\Windows";
  return dir.replace(/\\/g, "/").replace(/\/+$/, "");
}

function platformFontFiles(): FontFile[] {
  const win = windowsFontDir();
  return [
    // Windows：雅黑优先，黑体/宋体/等线兜底
    { path: `${win}/Fonts/msyh.ttc`, weight: "normal" },
    { path: `${win}/Fonts/msyhbd.ttc`, weight: "bold" },
    { path: `${win}/Fonts/msyh.ttf`, weight: "normal" },
    { path: `${win}/Fonts/msyhbd.ttf`, weight: "bold" },
    { path: `${win}/Fonts/simhei.ttf`, weight: "normal" },
    { path: `${win}/Fonts/simsun.ttc`, weight: "normal" },
    { path: `${win}/Fonts/Deng.ttf`, weight: "normal" },
    // macOS
    { path: "/System/Library/Fonts/PingFang.ttc", weight: "normal" },
    { path: "/System/Library/Fonts/STHeiti Medium.ttc", weight: "bold" },
    { path: "/System/Library/Fonts/STHeiti Light.ttc", weight: "normal" },
    { path: "/System/Library/Fonts/Hiragino Sans GB.ttc", weight: "normal" },
    { path: "/Library/Fonts/Arial Unicode.ttf", weight: "normal" },
    // Linux（Debian/Ubuntu、Arch、Fedora、Alpine 常见安装位置）
    { path: "/usr/share/fonts/opentype/noto/NotoSansCJK-Regular.ttc", weight: "normal" },
    { path: "/usr/share/fonts/opentype/noto/NotoSansCJK-Bold.ttc", weight: "bold" },
    { path: "/usr/share/fonts/truetype/noto/NotoSansCJK-Regular.ttc", weight: "normal" },
    { path: "/usr/share/fonts/noto-cjk/NotoSansCJK-Regular.ttc", weight: "normal" },
    { path: "/usr/share/fonts/noto-cjk/NotoSansCJK-Bold.ttc", weight: "bold" },
    { path: "/usr/share/fonts/google-noto-cjk/NotoSansCJK-Regular.ttc", weight: "normal" },
    { path: "/usr/share/fonts/google-noto-cjk/NotoSansCJK-Bold.ttc", weight: "bold" },
    { path: "/usr/share/fonts/opentype/source-han-sans/SourceHanSansSC-Regular.otf", weight: "normal" },
    { path: "/usr/share/fonts/opentype/source-han-sans/SourceHanSansSC-Bold.otf", weight: "bold" },
    { path: "/usr/share/fonts/adobe-source-han-sans/SourceHanSansSC-Regular.otf", weight: "normal" },
    { path: "/usr/share/fonts/truetype/wqy/wqy-microhei.ttc", weight: "normal" },
    { path: "/usr/share/fonts/truetype/wqy/wqy-zenhei.ttc", weight: "normal" },
    { path: "/usr/share/fonts/wqy-microhei/wqy-microhei.ttc", weight: "normal" },
    { path: "/usr/share/fonts/truetype/droid/DroidSansFallbackFull.ttf", weight: "normal" },
    { path: "/usr/share/fonts/truetype/arphic/uming.ttc", weight: "normal" },
  ];
}

function envFontFiles(): FontFile[] {
  const files: FontFile[] = [];
  const regular = process.env.FDE_PDF_CJK_FONT?.trim();
  const bold = process.env.FDE_PDF_CJK_FONT_BOLD?.trim();
  if (regular) files.push({ path: regular, weight: "normal" });
  if (bold) files.push({ path: bold, weight: "bold" });
  return files;
}

/** 发行版把字体装在非常规路径（NixOS 等）时的兜底扫描：只看两层，够覆盖常见安装布局。 */
function scannedFontFiles(): FontFile[] {
  const found: FontFile[] = [];
  const walk = (dir: string, depth: number) => {
    if (depth > 3 || found.length >= 40) return;
    let entries;
    try {
      entries = readdirSync(dir, { withFileTypes: true });
    } catch {
      return;
    }
    for (const entry of entries) {
      if (found.length >= 40) return;
      const full = `${dir}/${entry.name}`;
      if (entry.isDirectory()) {
        walk(full, depth + 1);
        continue;
      }
      if (!FONT_SCAN_PATTERN.test(entry.name) || !/\.(ttc|ttf|otf|otc)$/i.test(entry.name)) continue;
      found.push({ path: full, weight: /bold|heavy|black/i.test(entry.name) ? "bold" : "normal" });
    }
  };
  for (const dir of FONT_SCAN_DIRS) {
    if (existsSync(dir)) walk(dir, 0);
  }
  return found;
}

/** 真实渲染两个汉字：要求有笔画，且两字形状不同（notdef 方块两字完全相同）。 */
function makeVerifier(createCanvas: (width: number, height: number) => Canvas) {
  return (family: string): boolean => {
    const ctx = createCanvas(72, 72).getContext("2d");
    const masks = SAMPLE.map(char => {
      ctx.clearRect(0, 0, 72, 72);
      ctx.fillStyle = "#000";
      ctx.font = pdfFontCss(family, 36);
      ctx.fillText(char, 6, 50);
      const data = ctx.getImageData(0, 0, 72, 72).data;
      let ink = 0;
      let signature = 0;
      for (let index = 3; index < data.length; index += 4) {
        if (data[index] <= 24) continue;
        ink += 1;
        signature = (signature * 131 + index) % 2147483647;
      }
      return { ink, signature };
    });
    const [first, second] = masks;
    return first.ink > 20 && second.ink > 20 && first.signature !== second.signature;
  };
}

async function detect(): Promise<PdfCjkFonts> {
  try {
    const { GlobalFonts, createCanvas } = await import("@napi-rs/canvas");
    const verify = makeVerifier(createCanvas);

    let regular = "";
    let bold = "";
    let source = "";
    const seen = new Set<string>();
    const files = [...envFontFiles(), ...platformFontFiles(), ...scannedFontFiles()];

    for (const [index, file] of files.entries()) {
      if (!existsSync(file.path) || seen.has(file.path)) continue;
      seen.add(file.path);
      const family = `${FAMILY_PREFIX}-${index}`;
      try {
        GlobalFonts.registerFromPath(file.path, family);
      } catch {
        continue;
      }
      if (!verify(family)) continue;
      if (file.weight === "bold" && !bold) bold = family;
      if (file.weight === "normal" && !regular) regular = family;
      if (!source) source = file.path;
      if (regular && bold) break;
    }

    if (!regular) {
      const registered = GlobalFonts.families.map(entry => String(entry.family));
      for (const name of SYSTEM_FAMILIES) {
        const match = registered.find(family => family.toLowerCase() === name.toLowerCase());
        if (!match || !verify(match)) continue;
        regular = match;
        source = `system-family:${match}`;
        break;
      }
    }

    if (!regular) {
      console.warn(
        "[pdf-cjk-fonts] 未找到可用的中文字体，导出的 PDF 中文会显示为方框；" +
          "请安装 Noto CJK / 微软雅黑，或用 FDE_PDF_CJK_FONT 指定字体文件路径",
      );
      return { regular: "sans-serif", bold: "sans-serif", found: false, source: "none" };
    }

    const resolvedBold = bold || regular;
    console.info(
      `[pdf-cjk-fonts] 中文渲染字体：${source}` +
        (bold ? "" : "（无独立粗体，粗体复用常规字体）"),
    );
    return { regular, bold: resolvedBold, found: true, source };
  } catch (error) {
    console.error("[pdf-cjk-fonts] 字体解析失败，PDF 中文可能显示为方框", error);
    return { regular: "sans-serif", bold: "sans-serif", found: false, source: "error" };
  }
}

let resolution: Promise<PdfCjkFonts> | undefined;

/** 进程内只解析一次；两个 PDF 生成器共用同一组字体家族。 */
export function resolvePdfCjkFonts(): Promise<PdfCjkFonts> {
  resolution ??= detect();
  return resolution;
}

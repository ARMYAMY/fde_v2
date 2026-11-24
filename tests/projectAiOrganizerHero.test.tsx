// @vitest-environment happy-dom
import fs from "node:fs";
import path from "node:path";
import { act, type ReactNode } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  ProjectAiOrganizerHero,
  ProjectAiUploadDialog,
} from "../src/components/project/ProjectAiOrganizerLauncher";

// 弹层用例不需要真实后端：tRPC hooks 用轻量替身，只验证渲染出的样式回退。
vi.mock("../src/providers/trpc", () => ({
  trpc: {
    projectMemory: {
      requestProjectOrganize: {
        useMutation: () => ({ mutateAsync: async () => ({ id: 1 }), isPending: false, error: null }),
      },
      aiRunStatus: {
        useQuery: () => ({ data: undefined, error: null, refetch: async () => {} }),
      },
    },
  },
}));

/**
 * issue #74：项目页 AI 项目助理的「提示建议框」在 Edge 下配色发白、看不清。
 * 回归关注两件事：
 * 1. 主视觉不能只靠渐变 background-image，必须有静态深色底（否则 Edge 丢弃渐变时白字落在白卡上）；
 * 2. 提示框必须用不透明静态底色 + 纯白文字（旧写法 bg-white/15 + text-violet-50 实测仅 4.04:1）。
 */
let host: HTMLDivElement;
let root: Root;

const SRGB = {
  violet600: "#7c3aed", // 主视觉静态回退底色
  violet700: "#6d28d9", // 提示建议框底色
  white: "#ffffff",
  violet700Text: "#6d28d9", // 白底上传按钮的文字色
};

function channel(value: number) {
  const v = value / 255;
  return v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4;
}

function luminance(hex: string) {
  const value = hex.replace("#", "");
  const [r, g, b] = [0, 2, 4].map(index => parseInt(value.slice(index, index + 2), 16));
  return 0.2126 * channel(r) + 0.7152 * channel(g) + 0.0722 * channel(b);
}

function contrastRatio(a: string, b: string) {
  const la = luminance(a);
  const lb = luminance(b);
  const [hi, lo] = la > lb ? [la, lb] : [lb, la];
  return (hi + 0.05) / (lo + 0.05);
}

async function render(node: ReactNode) {
  await act(async () => root.render(node));
}

beforeEach(() => {
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
});

afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
  document.body.innerHTML = "";
});

describe("AI项目助理主视觉与提示建议框（issue #74）", () => {
  it("普通成员看到的提示建议框使用不透明深色底、白色文字且对比度达到 WCAG AA", async () => {
    await render(<ProjectAiOrganizerHero canUpload={false} enabled onUpload={() => {}} />);
    const hint = host.querySelector<HTMLElement>('[data-testid="ai-organizer-hint"]');
    expect(hint).toBeTruthy();
    expect(hint?.textContent).toContain("你可以查看结果，上传整理需要项目成员权限");

    const className = hint?.className ?? "";
    // 静态回退：不再依赖半透明白色叠加与近白色文字
    expect(className).toContain("bg-violet-700");
    expect(className).toContain("text-white");
    expect(className).toContain("border-violet-300");
    expect(className).not.toContain("bg-white/15");
    expect(className).not.toContain("text-violet-50");
    expect(className).toContain("border");

    expect(contrastRatio(SRGB.white, SRGB.violet700)).toBeGreaterThanOrEqual(4.5);
  });

  it("AI整理未开放时的提示框与成员权限提示共用同一高对比样式", async () => {
    await render(<ProjectAiOrganizerHero canUpload={false} enabled={false} onUpload={() => {}} />);
    const hint = host.querySelector<HTMLElement>('[data-testid="ai-organizer-hint"]');
    expect(hint?.textContent).toContain("AI整理功能暂未向当前账号开放");
    expect(hint?.getAttribute("data-variant")).toBe("unavailable");
    expect(hint?.className).toContain("bg-violet-700");
    expect(hint?.className).not.toContain("bg-white/15");
  });

  it("主视觉保留静态深色回退底色，即使渐变背景未渲染也不会白字白底", async () => {
    await render(<ProjectAiOrganizerHero canUpload enabled onUpload={() => {}} />);
    const section = host.querySelector("section");
    const className = section?.className ?? "";
    expect(className).toContain("bg-violet-600");
    expect(className).toContain("bg-gradient-to-r");
    expect(className).toContain("from-violet-600");
    expect(className).toContain("to-indigo-600");
    expect(className).toContain("text-white");

    expect(contrastRatio(SRGB.white, SRGB.violet600)).toBeGreaterThanOrEqual(4.5);
  });

  it("编辑者的上传按钮保持白底紫字的高对比静态配色", async () => {
    await render(<ProjectAiOrganizerHero canUpload enabled onUpload={() => {}} />);
    const button = host.querySelector<HTMLElement>("button");
    expect(button?.textContent).toContain("上传资料并让AI整理项目");
    expect(button?.className).toContain("bg-white");
    expect(button?.className).toContain("text-violet-700");
    expect(host.querySelector('[data-testid="ai-organizer-hint"]')).toBeNull();

    expect(contrastRatio(SRGB.violet700Text, SRGB.white)).toBeGreaterThanOrEqual(4.5);
  });

  it("组件源码不再引入 Edge 兼容性不确定的现代颜色函数", () => {
    const source = fs.readFileSync(
      path.resolve(process.cwd(), "src/components/project/ProjectAiOrganizerLauncher.tsx"),
      "utf8"
    );
    expect(source).not.toMatch(/\b(?:color-mix|oklch|oklab|lab)\s*\(/i);
  });

  it("AI助理上传弹层的虚线资料框使用静态底色，不再叠加半透明白", async () => {
    await render(
      <ProjectAiUploadDialog
        open
        onOpenChange={() => {}}
        projectId={1}
        projectVersion={1}
        memoryRevision={0}
        onChanged={async () => {}}
        onReview={() => {}}
        ownerLabel="项目负责人"
        canManage
      />
    );
    const dropzone = document.querySelector<HTMLElement>('label[class*="border-dashed"]');
    expect(dropzone).toBeTruthy();
    const className = dropzone?.className ?? "";
    expect(className).toContain("bg-violet-50");
    expect(className).not.toContain("bg-violet-50/50");
    expect(className).toContain("border-violet-200");
  });
});

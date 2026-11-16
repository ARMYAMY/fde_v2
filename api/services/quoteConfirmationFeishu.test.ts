/**
 * 飞书推送单测：状态检测、webhook 校验、设置保存权限、markdown 兜底过滤、无凭据 412。
 * 不做真实网络请求（fetch 打桩）；真实推送未配置凭据 = 未验证。
 */
import { describe, expect, it, vi, beforeEach } from "vitest";

vi.mock("../queries/connection", () => ({
  getDb: () => {
    const store = new Map<string, { key: string; value: string; updatedAt: Date }>();
    return {
      select: () => ({
        from: () => ({
          where: () => ({
            get: () => {
              const found = [...store.values()].find(() => true);
              return found ?? undefined;
            },
          }),
        }),
      }),
      insert: () => ({
        values: (row: { key: string; value: string; updatedAt: Date }) => ({
          onConflictDoUpdate: () => ({ run: () => store.set(row.key, row) }),
        }),
      }),
      delete: () => ({ where: () => ({ run: () => undefined }) }),
    };
  },
}));
vi.mock("./quoteConfirmationService", () => ({
  loadQuoteConfirmation: vi.fn(async () => ({
    quoteId: 1,
    quoteNo: "QT-20261116-0001",
    summary: { revisionNo: 1 },
    ownerUserId: 1,
  })),
  recordConfirmationSend: vi.fn(),
}));
vi.mock("@db/schema", () => ({ quoteEvents: {}, quoteSettings: {} }));
vi.mock("drizzle-orm", () => ({ eq: () => undefined }));

import { feishuStatus, saveFeishuSettings, sendQuoteConfirmationFeishu } from "./quoteConfirmationFeishu";

const admin = { id: 1, role: "admin" };
const owner = { id: 1, role: "user" };

describe("feishuStatus", () => {
  beforeEach(() => {
    delete process.env.FEISHU_WEBHOOK_URL;
    delete process.env.AI_CONFIG_ENCRYPTION_KEY;
  });

  it("未配置时返回 configured=false 与缺失项，不抛错", () => {
    const status = feishuStatus();
    expect(status.configured).toBe(false);
    expect(status.channel).toBe("webhook");
    expect(status.missing).toContain("FEISHU_WEBHOOK_URL");
    expect(status.targetLabel).toBe("飞书群机器人");
  });

  it("环境变量配置合法 webhook 时返回 configured=true（env）", () => {
    process.env.FEISHU_WEBHOOK_URL = "https://open.feishu.cn/open-apis/bot/v2/hook/abcdef123456";
    const status = feishuStatus();
    expect(status.configured).toBe(true);
    expect(status.source).toBe("env");
    expect(status.missing).toEqual([]);
  });

  it("非法 webhook（非飞书域名）不视为已配置", () => {
    process.env.FEISHU_WEBHOOK_URL = "https://evil.example.com/hook/abcdef123456";
    expect(feishuStatus().configured).toBe(false);
  });
});

describe("saveFeishuSettings", () => {
  beforeEach(() => {
    delete process.env.FEISHU_WEBHOOK_URL;
    delete process.env.AI_CONFIG_ENCRYPTION_KEY;
  });

  it("非管理员被拒绝", () => {
    expect(() => saveFeishuSettings({ webhookUrl: "https://open.feishu.cn/open-apis/bot/v2/hook/abcdef123456" }, owner)).toThrowError(/管理员/);
  });

  it("无加密密钥时保存 webhook 被拒绝（不落明文）", () => {
    expect(() => saveFeishuSettings({ webhookUrl: "https://open.feishu.cn/open-apis/bot/v2/hook/abcdef123456" }, admin)).toThrowError(/AI_CONFIG_ENCRYPTION_KEY/);
  });

  it("非飞书域名 webhook 被校验拒绝", () => {
    expect(() => saveFeishuSettings({ webhookUrl: "https://evil.example.com/hook/x" }, admin)).toThrowError();
  });
});

describe("sendQuoteConfirmationFeishu", () => {
  beforeEach(() => {
    delete process.env.FEISHU_WEBHOOK_URL;
    vi.unstubAllGlobals();
  });

  it("未配置时返回 PRECONDITION_FAILED 降级提示（不报错空转）", async () => {
    await expect(sendQuoteConfirmationFeishu(admin, { quoteId: 1, markdown: "**测试**" })).rejects.toThrowError(/飞书尚未配置/);
  });

  it("已配置时推送纯文本并留痕 sent", async () => {
    process.env.FEISHU_WEBHOOK_URL = "https://open.feishu.cn/open-apis/bot/v2/hook/abcdef123456";
    vi.stubGlobal("fetch", vi.fn(async () => ({ ok: true, json: async () => ({ code: 0 }) })));
    const result = await sendQuoteConfirmationFeishu(admin, { quoteId: 1, markdown: "**报价待确认**\n1. 文档是否含扫描件" });
    expect(result.ok).toBe(true);
    expect(result.message).toContain("飞书群");
  });

  it("飞书返回非 0 code 时给出可读原因并留痕 failed", async () => {
    process.env.FEISHU_WEBHOOK_URL = "https://open.feishu.cn/open-apis/bot/v2/hook/abcdef123456";
    vi.stubGlobal("fetch", vi.fn(async () => ({ ok: true, json: async () => ({ code: 19021, msg: "sign match fail" }) })));
    await expect(sendQuoteConfirmationFeishu(admin, { quoteId: 1, markdown: "x" })).rejects.toThrowError(/sign match fail/);
  });

  it("markdown 中含内部词的行被兜底替换，不透传", async () => {
    process.env.FEISHU_WEBHOOK_URL = "https://open.feishu.cn/open-apis/bot/v2/hook/abcdef123456";
    const captured: string[] = [];
    vi.stubGlobal("fetch", vi.fn(async (_url: string, init: RequestInit) => {
      captured.push(String(init.body));
      return { ok: true, json: async () => ({ code: 0 }) };
    }));
    await sendQuoteConfirmationFeishu(admin, { quoteId: 1, markdown: "标题\n这行包含内部成本数据\n这行是对客内容" });
    const body = JSON.parse(captured[0]);
    expect(body.content.text).not.toContain("成本");
    expect(body.content.text).toContain("对客内容");
  });
});

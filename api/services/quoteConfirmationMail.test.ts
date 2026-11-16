import { afterEach, describe, expect, it } from "vitest";
import { SendConfirmationInputSchema, SmtpSettingsSchema } from "@contracts/quoteConfirmation";
import { buildMimeMessage } from "./quoteConfirmationMail";

const INTERNAL_WORDS = ["SMTP_PASS-value", "secret-password"];

const base = {
  quoteId: 1,
  to: ["customer@example.com"],
  cc: [],
  subject: "确认单",
  body: "请确认",
  attachments: ["pdf"] as Array<"pdf">,
};

describe("send confirmation input validation", () => {
  it("accepts a well-formed request with multiple recipients and attachments", () => {
    const parsed = SendConfirmationInputSchema.safeParse({
      ...base,
      to: ["a@example.com", "b@example.com"],
      cc: ["cc@example.com"],
      attachments: ["pdf", "docx"],
    });
    expect(parsed.success).toBe(true);
  });

  it("rejects empty or invalid recipients, bad subject/body and unknown attachments", () => {
    expect(SendConfirmationInputSchema.safeParse({ ...base, to: [] }).success).toBe(false);
    expect(SendConfirmationInputSchema.safeParse({ ...base, to: ["not-an-email"] }).success).toBe(false);
    expect(SendConfirmationInputSchema.safeParse({ ...base, subject: "" }).success).toBe(false);
    expect(SendConfirmationInputSchema.safeParse({ ...base, body: "" }).success).toBe(false);
    expect(SendConfirmationInputSchema.safeParse({ ...base, attachments: ["xls"] }).success).toBe(false);
    expect(SendConfirmationInputSchema.safeParse({ ...base, to: Array(6).fill("a@example.com") }).success).toBe(false);
    expect(SendConfirmationInputSchema.safeParse({ ...base, cc: Array(6).fill("a@example.com") }).success).toBe(false);
  });
});

describe("smtp settings schema", () => {
  it("applies safe defaults and validates the port range", () => {
    const parsed = SmtpSettingsSchema.parse({});
    expect(parsed.port).toBe(465);
    expect(parsed.secure).toBe(true);
    expect(parsed.requireTls).toBe(true);
    expect(SmtpSettingsSchema.safeParse({ port: 0 }).success).toBe(false);
    expect(SmtpSettingsSchema.safeParse({ port: 70000 }).success).toBe(false);
  });
});

describe("mime message assembly", () => {
  it("builds multipart/mixed with base64 body and utf-8 encoded attachments", () => {
    const message = buildMimeMessage({
      fromName: "FDE 技术交付中心",
      from: "fde@example.com",
      to: ["customer@example.com"],
      cc: ["cc@example.com"],
      subject: "客户需求与报价确认单（QT1 v1）",
      body: "某客户 您好：\n请确认附件。",
      attachments: [
        { filename: "确认单.pdf", mime: "application/pdf", content: Buffer.from("%PDF-1.4 test") },
      ],
    });
    expect(message).toContain("From: =?UTF-8?B?");
    expect(message).toContain("To: customer@example.com");
    expect(message).toContain("Cc: cc@example.com");
    expect(message).toContain("Subject: =?UTF-8?B?");
    expect(message).toContain("multipart/mixed");
    expect(message).toContain("Content-Type: application/pdf");
    expect(message).toContain("Content-Transfer-Encoding: base64");
    expect(message).toContain(Buffer.from("%PDF-1.4 test").toString("base64"));
    // 正文按行 base64，不能出现未编码中文。
    expect(message).not.toContain("某客户 您好：");
  });

  it("never leaks smtp passwords into the message", () => {
    const message = buildMimeMessage({
      fromName: "x",
      from: "fde@example.com",
      to: ["customer@example.com"],
      cc: [],
      subject: "s",
      body: "b",
      attachments: [],
    });
    for (const word of INTERNAL_WORDS) expect(message.includes(word)).toBe(false);
  });
});

describe("smtp degrade path", () => {
  const envKeys = ["SMTP_HOST", "SMTP_PORT", "SMTP_USER", "SMTP_PASS", "SMTP_FROM", "SMTP_FROM_NAME", "SMTP_SECURE"];
  const original = { ...process.env };

  afterEach(() => {
    for (const key of envKeys) {
      if (key in original) process.env[key] = original[key];
      else delete process.env[key];
    }
  });

  it("resolves to null (未配置) without env vars so the UI disables sending but keeps copy/export", async () => {
    for (const key of envKeys) delete process.env[key];
    const { resolveSmtp } = await import("./quoteConfirmationMail");
    expect(resolveSmtp()).toBeNull();
  });

  it("resolves env configuration when host and from are set", async () => {
    process.env.SMTP_HOST = "smtp.example.com";
    process.env.SMTP_FROM = "fde@example.com";
    process.env.SMTP_USER = "user@example.com";
    process.env.SMTP_PASS = "secret-password";
    process.env.SMTP_PORT = "587";
    const { resolveSmtp } = await import("./quoteConfirmationMail");
    const resolved = resolveSmtp();
    expect(resolved).not.toBeNull();
    expect(resolved?.options.host).toBe("smtp.example.com");
    expect(resolved?.options.port).toBe(587);
    expect(resolved?.options.secure).toBe(false);
    expect(resolved?.from).toBe("fde@example.com");
  });
});

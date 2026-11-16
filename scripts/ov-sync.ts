/**
 * 把 fde_v2 的过程数据（报价历史、发布记录等）沉淀到 OpenViking 记忆服务。
 *
 * 用法：
 *   npx tsx scripts/ov-sync.ts quote            # 同步全部报价及修订/事件摘要
 *   npx tsx scripts/ov-sync.ts quote <quoteId>  # 只同步一个报价
 *   npx tsx scripts/ov-sync.ts note <file> <title>  # 把任意 Markdown 文档写入记忆
 *
 * 环境变量：
 *   OV_URL      默认 http://127.0.0.1:1943
 *   OV_API_KEY  默认读取 ~/.openviking/ovcli.conf 的 api_key
 *   OV_URI_BASE 默认 viking://user/default/projects/fde-v2
 */
import { readFileSync, existsSync } from "node:fs";
import { homedir } from "node:os";
import path from "node:path";
import Database from "better-sqlite3";

const DB_PATH = process.env.DATABASE_PATH || path.join(process.cwd(), "fde_training.db");
const OV_URL = process.env.OV_URL || "http://127.0.0.1:1943";
const URI_BASE = process.env.OV_URI_BASE || "viking://user/default/projects/fde-v2";

function apiKey(): string {
  if (process.env.OV_API_KEY) return process.env.OV_API_KEY;
  const confPath = path.join(homedir(), ".openviking", "ovcli.conf");
  if (existsSync(confPath)) {
    const conf = JSON.parse(readFileSync(confPath, "utf8")) as { api_key?: string };
    if (conf.api_key) return conf.api_key;
  }
  throw new Error("缺少 OV_API_KEY，且未找到 ~/.openviking/ovcli.conf");
}

const KEY = apiKey();

async function ovWrite(uri: string, content: string, mode: "replace" | "append" = "replace") {
  const response = await fetch(`${OV_URL}/api/v1/content/write`, {
    method: "POST",
    headers: { "X-API-Key": KEY, "Content-Type": "application/json" },
    body: JSON.stringify({ uri, content, mode, wait: true }),
  });
  const body = (await response.json()) as { status?: string; error?: { message?: string } };
  if (!response.ok || body.status === "error") {
    throw new Error(`OpenViking 写入失败 ${response.status}: ${body.error?.message ?? "未知错误"}`);
  }
  return body;
}

/** SQLite 行使用 snake_case 列名，统一映射为脚本内的 camelCase 字段。 */
function fromRow(row: Record<string, unknown>): Record<string, unknown> {
  const mapped: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(row)) {
    const camel = key.replace(/_([a-z])/g, (_, ch: string) => ch.toUpperCase());
    mapped[camel] = value;
  }
  return mapped;
}

function yuan(cents: number): string {
  return `¥${(cents / 100).toLocaleString("zh-CN", { maximumFractionDigits: 2 })}`;
}

function when(value: number | string | null | undefined): string {
  if (value == null) return "-";
  let date: Date;
  if (typeof value === "number") {
    // SQLite 迁移脚本用 unixepoch() 秒；drizzle 用毫秒。
    date = new Date(value < 10_000_000_000 ? value * 1000 : value);
  } else {
    date = new Date(value);
  }
  return Number.isNaN(date.getTime()) ? "-" : date.toLocaleString("zh-CN");
}

const STATUS_LABELS: Record<string, string> = {
  draft: "草稿",
  pending_approval: "待审批",
  sent: "已发送",
  accepted: "已成交",
  rejected: "已拒绝",
  expired: "已过期",
  archived: "已归档",
};

type QuoteRow = {
  id: number;
  quoteNo: string;
  title: string;
  customerName: string;
  status: string;
  currentRevisionNo: number;
  totalCents: number;
  createdAt: number | string;
  updatedAt: number | string;
};

type RevisionRow = {
  revisionNo: number;
  priceBookVersion: number;
  subtotalCents: number;
  discountCents: number;
  taxCents: number;
  totalCents: number;
  changeNote: string | null;
  createdAt: number | string;
};

type EventRow = {
  eventType: string;
  summary: string;
  createdAt: number | string;
};

function quoteMarkdown(quote: QuoteRow, revisions: RevisionRow[], events: EventRow[]): string {
  const lines: string[] = [
    `# 报价 ${quote.quoteNo}：${quote.title}`,
    "",
    `- 客户：${quote.customerName}`,
    `- 状态：${STATUS_LABELS[quote.status] ?? quote.status}`,
    `- 当前版本：v${quote.currentRevisionNo}`,
    `- 合计：${yuan(quote.totalCents)}`,
    `- 创建：${when(quote.createdAt)} 最近更新：${when(quote.updatedAt)}`,
    "",
    "## 修订历史",
    "",
  ];
  for (const revision of [...revisions].sort((a, b) => a.revisionNo - b.revisionNo)) {
    lines.push(
      `- v${revision.revisionNo}（${when(revision.createdAt)}）：合计 ${yuan(revision.totalCents)}，折扣 ${yuan(revision.discountCents)}，税额 ${yuan(revision.taxCents)}，价目表 v${revision.priceBookVersion}${revision.changeNote ? `，说明：${revision.changeNote}` : ""}`
    );
  }
  lines.push("", "## 过程记录", "");
  for (const event of events) {
    lines.push(`- [${when(event.createdAt)}] ${event.summary}`);
  }
  return lines.join("\n");
}

async function syncQuote(quoteId?: number) {
  const db = new Database(DB_PATH, { readonly: true });
  const quotes = (
    quoteId
      ? db.prepare("SELECT * FROM quotes WHERE id = ?").all(quoteId)
      : db.prepare("SELECT * FROM quotes ORDER BY id").all()
  ).map(row => fromRow(row as Record<string, unknown>)) as QuoteRow[];
  if (quotes.length === 0) {
    console.log("没有可同步的报价");
    return;
  }
  for (const quote of quotes) {
    const revisions = (
      db
        .prepare("SELECT * FROM quote_revisions WHERE quote_id = ? ORDER BY revision_no")
        .all(quote.id) as Record<string, unknown>[]
    ).map(fromRow) as RevisionRow[];
    const events = (
      db
        .prepare("SELECT * FROM quote_events WHERE quote_id = ? ORDER BY id")
        .all(quote.id) as Record<string, unknown>[]
    ).map(fromRow) as EventRow[];
    const markdown = quoteMarkdown(quote, revisions, events);
    const uri = `${URI_BASE}/quotes/${quote.quoteNo}.md`;
    await ovWrite(uri, markdown);
    console.log(`已同步 ${uri}（v${quote.currentRevisionNo}，${yuan(quote.totalCents)}）`);
  }
  await ovWrite(
    `${URI_BASE}/quotes/.overview.md`,
    [
      "# 报价同步概览",
      "",
      `- 最近同步：${when(Date.now())}`,
      `- 报价总数：${quotes.length}`,
      ...quotes.map(quote => `- ${quote.quoteNo} ${quote.title}：${STATUS_LABELS[quote.status] ?? quote.status}，${yuan(quote.totalCents)}`),
    ].join("\n")
  );
  console.log("已更新概览");
}

async function syncNote(file: string, title: string) {
  const content = readFileSync(file, "utf8");
  const slug = title.replace(/[^\p{L}\p{N}]+/gu, "-").replace(/^-|-$/g, "").toLowerCase() || "note";
  const uri = `${URI_BASE}/notes/${slug}.md`;
  await ovWrite(uri, `# ${title}\n\n${content}`);
  console.log(`已写入 ${uri}`);
}

async function main() {
  const [command, ...rest] = process.argv.slice(2);
  switch (command) {
    case "quote":
      await syncQuote(rest[0] ? Number(rest[0]) : undefined);
      break;
    case "note":
      if (!rest[0] || !rest[1]) throw new Error("用法：ov-sync.ts note <file> <title>");
      await syncNote(rest[0], rest[1]);
      break;
    default:
      console.log("用法：ov-sync.ts quote [quoteId] | note <file> <title>");
      process.exitCode = 1;
  }
}

main().catch(error => {
  console.error(error instanceof Error ? error.message : error);
  process.exit(1);
});

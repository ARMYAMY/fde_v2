import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { generateSQLiteDrizzleJson, generateSQLiteMigration } from "drizzle-kit/api";
import { weeklyReports } from "@db/schema";
import {
  classifyWeekStart,
  getBeijingWeekStart,
  shiftWeekStart,
  weekStartEpochMs,
} from "@contracts/week";

vi.mock("../queries/connection", async importOriginal => {
  const actual = await importOriginal<typeof import("../queries/connection")>();
  const { default: Database } = await import("better-sqlite3");
  const { drizzle } = await import("drizzle-orm/better-sqlite3");
  const tables = await import("@db/schema");
  const sqlite = new Database(":memory:");
  sqlite.pragma("foreign_keys = ON");
  const db = drizzle(sqlite, { schema: { weeklyReports: tables.weeklyReports } });
  return { ...actual, getDb: () => db, getSqliteClient: () => sqlite };
});

import { weeklyReportRouter } from "./weeklyReport";
import { getSqliteClient } from "../queries/connection";

const sqlite = getSqliteClient();

beforeAll(async () => {
  const empty = await generateSQLiteDrizzleJson({});
  const current = await generateSQLiteDrizzleJson({ weeklyReports });
  for (const statement of await generateSQLiteMigration(empty, current)) sqlite.exec(statement);
}, 30_000);

beforeEach(() => sqlite.exec("DELETE FROM weekly_reports"));
afterAll(() => sqlite.close());

function caller() {
  return weeklyReportRouter.createCaller({
    user: { id: 1, username: "weekly-report-tester", displayName: "测试", role: "admin" },
    req: new Request("http://fixture.invalid/api/trpc"),
    resHeaders: new Headers(),
  });
}

describe("北京时间周一周期口径", () => {
  it("以 UTC+8 计算周期，周一零点与周日末刻分属不同周", () => {
    // 北京 2026-03-01（周日）23:59:59，仍属于 2026-02-23 起的一周。
    expect(getBeijingWeekStart(new Date("2026-03-01T15:59:59.000Z"))).toBe("2026-02-23");
    expect(classifyWeekStart("2026-02-23", new Date("2026-03-01T15:59:59.000Z"))).toBe("current");
    expect(classifyWeekStart("2026-03-02", new Date("2026-03-01T15:59:59.000Z"))).toBe("future");

    // 北京 2026-03-02（周一）00:00:00，进入 2026-03-02 起的一周。
    expect(getBeijingWeekStart(new Date("2026-03-01T16:00:00.000Z"))).toBe("2026-03-02");
    expect(classifyWeekStart("2026-02-23", new Date("2026-03-01T16:00:00.000Z"))).toBe("past");
    expect(classifyWeekStart("2026-03-02", new Date("2026-03-01T16:00:00.000Z"))).toBe("current");
    expect(classifyWeekStart("2026-03-09", new Date("2026-03-01T16:00:00.000Z"))).toBe("future");

    // 边界换算为 unix 毫秒：北京时间周一 00:00 = UTC 周日 16:00。
    expect(weekStartEpochMs("2026-03-02")).toBe(Date.parse("2026-03-01T16:00:00.000Z"));
    expect(weekStartEpochMs("2026-03-02")).not.toBe(Date.parse("2026-03-02T00:00:00.000Z"));
  });

  it("拒绝未来周的聚合与保存，历史周和当前周仍可生成", async () => {
    const api = caller();
    const currentWeek = getBeijingWeekStart();
    const futureWeek = shiftWeekStart(currentWeek, 1)!;
    const pastWeek = shiftWeekStart(currentWeek, -2)!;

    await expect(
      api.aggregateData({ weekStart: futureWeek }),
    ).rejects.toMatchObject({
      code: "BAD_REQUEST",
      message: "该周期尚未开始，暂不可生成",
    });

    await expect(
      api.save({ weekStart: futureWeek, content: { marker: "future" } }),
    ).rejects.toMatchObject({
      code: "BAD_REQUEST",
      message: "该周期尚未开始，暂不可生成",
    });

    const currentSaved = await api.save({
      weekStart: currentWeek,
      content: { marker: "current" },
    });
    expect(currentSaved.success).toBe(true);
    expect((await api.getByWeek({ weekStart: currentWeek }))?.content).toEqual({
      marker: "current",
    });

    const pastSaved = await api.save({
      weekStart: pastWeek,
      content: { marker: "past" },
    });
    expect(pastSaved.success).toBe(true);
    expect((await api.getByWeek({ weekStart: pastWeek }))?.content).toEqual({
      marker: "past",
    });
  });

  it("先校验再删除：未来周保存被拒时不会清掉已有周报", async () => {
    const api = caller();
    const futureWeek = shiftWeekStart(getBeijingWeekStart(), 1)!;
    sqlite
      .prepare("INSERT INTO weekly_reports (week_start, content, status) VALUES (?, ?, 'draft')")
      .run(futureWeek, JSON.stringify({ legacy: true }));

    await expect(
      api.save({ weekStart: futureWeek, content: { replacement: true } }),
    ).rejects.toMatchObject({ code: "BAD_REQUEST" });

    expect((await api.getByWeek({ weekStart: futureWeek }))?.content).toEqual({
      legacy: true,
    });
  });

  it("拒绝非周一或非法日期，避免周期起点漂移", async () => {
    const api = caller();
    await expect(
      api.save({ weekStart: "2026-02-24", content: { marker: "tuesday" } }),
    ).rejects.toMatchObject({
      code: "BAD_REQUEST",
      message: "周报周期必须以周一为起点",
    });
    await expect(
      api.save({ weekStart: "2026-02-30", content: { marker: "invalid" } }),
    ).rejects.toMatchObject({
      code: "BAD_REQUEST",
      message: "周起始日期格式无效，应为 YYYY-MM-DD",
    });
  });

  it("在周日 23:59 与周一 00:00 之间切换时按北京时间判定当前周", async () => {
    const api = caller();
    vi.useFakeTimers({ toFake: ["Date"] });
    try {
      vi.setSystemTime(new Date("2026-03-01T15:59:59.000Z")); // 北京周日 23:59
      await expect(
        api.save({ weekStart: "2026-03-02", content: { marker: "monday-not-yet" } }),
      ).rejects.toMatchObject({
        code: "BAD_REQUEST",
        message: "该周期尚未开始，暂不可生成",
      });
      await expect(
        api.save({ weekStart: "2026-02-23", content: { marker: "sunday-week" } }),
      ).resolves.toMatchObject({ success: true });

      vi.setSystemTime(new Date("2026-03-01T16:00:00.000Z")); // 北京周一 00:00
      await expect(
        api.save({ weekStart: "2026-03-02", content: { marker: "monday-week" } }),
      ).resolves.toMatchObject({ success: true });
      await expect(
        api.save({ weekStart: "2026-03-09", content: { marker: "next-week" } }),
      ).rejects.toMatchObject({
        code: "BAD_REQUEST",
        message: "该周期尚未开始，暂不可生成",
      });
    } finally {
      vi.useRealTimers();
    }
  });
});

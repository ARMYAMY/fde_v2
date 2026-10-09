import { describe, expect, it, vi } from "vitest";
import { configureSqliteClient } from "./connection";

describe("configureSqliteClient", () => {
  it("enables the required SQLite runtime protections", () => {
    const pragma = vi.fn();
    configureSqliteClient({ pragma } as never);
    expect(pragma.mock.calls.map(([statement]) => statement)).toEqual([
      "foreign_keys = ON",
      "busy_timeout = 5000",
      "journal_mode = WAL",
      "synchronous = NORMAL",
    ]);
  });
});


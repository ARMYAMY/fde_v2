import { describe, expect, it } from "vitest";
import { AuthLimits } from "../../api/services/authLimits";
import { trustedClientIp } from "../../api/services/clientIp";

describe("bounded authentication limits", () => {
  it("counts failed attempts by IP plus username and expires the lock after fifteen minutes", () => {
    let now = 0;
    const limits = new AuthLimits(() => now);
    for (let i = 0; i < 10; i++) limits.login("192.0.2.1", "alice")(false);
    expect(() => limits.login("192.0.2.1", "alice")).toThrow(expect.objectContaining({ code: "TOO_MANY_REQUESTS" }));
    expect(() => limits.login("192.0.2.2", "alice")(false)).not.toThrow();
    expect(() => limits.login("192.0.2.1", "bob")(false)).not.toThrow();
    now = 15 * 60_000;
    expect(() => limits.login("192.0.2.1", "alice")(false)).not.toThrow();
  });

  it("reserves in-flight work so concurrent batch members cannot skip the limit", () => {
    const limits = new AuthLimits(() => 0);
    const pending = Array.from({ length: 10 }, () => limits.login("192.0.2.3", "alice"));
    expect(() => limits.login("192.0.2.3", "alice")).toThrow();
    pending.forEach(finish => finish(false));
    expect(() => limits.login("192.0.2.3", "alice")).toThrow();
  });

  it("clears account failures on successful login without clearing the IP ceiling", () => {
    const limits = new AuthLimits(() => 0);
    for (let i = 0; i < 9; i++) limits.login("192.0.2.4", "alice")(false);
    limits.login("192.0.2.4", "alice")(true);
    for (let i = 0; i < 9; i++) limits.login("192.0.2.4", "alice")(false);
    limits.login("192.0.2.4", "alice")(true);
    for (let i = 0; i < 40; i++) limits.login("192.0.2.4", `other-${i}`)(true);
    expect(() => limits.login("192.0.2.4", "alice")).toThrow();
  });

  it("counts registration attempts, releases expired capacity, and never evicts a live limit", () => {
    let now = 0;
    const limits = new AuthLimits(() => now, 1);
    for (let i = 0; i < 5; i++) limits.register("192.0.2.5");
    expect(() => limits.register("192.0.2.5")).toThrow();
    expect(() => limits.register("192.0.2.6")).toThrow();
    now = 60 * 60_000;
    expect(() => limits.register("192.0.2.6")).not.toThrow();
  });
});

describe("transport-bound client IP", () => {
  it("ignores both forwarded headers from an untrusted peer", () => {
    expect(trustedClientIp("192.0.2.10", new Headers({ "x-real-ip": "192.0.2.11", "x-forwarded-for": "192.0.2.12" }))).toBe("192.0.2.10");
    expect(trustedClientIp(undefined, new Headers({ "x-real-ip": "192.0.2.11" }))).toBe("unknown");
  });
  it("accepts only a valid single IP overwritten by a loopback proxy", () => {
    expect(trustedClientIp("::ffff:127.0.0.1", new Headers({ "x-real-ip": "192.0.2.11" }))).toBe("192.0.2.11");
    expect(trustedClientIp("::1", new Headers({ "x-real-ip": "192.0.2.11, 192.0.2.12" }))).toBe("::1");
    expect(trustedClientIp("::1", new Headers({ "x-forwarded-for": "192.0.2.11" }))).toBe("::1");
  });
  it("canonicalizes IPv6 and IPv4-mapped IPv6 bucket keys", () => {
    expect(trustedClientIp("::ffff:192.0.2.10", new Headers())).toBe("192.0.2.10");
    expect(trustedClientIp("2001:0db8:0:0:0:0:0:1", new Headers())).toBe("2001:db8::1");
  });
});

import { TRPCError } from "@trpc/server";
import { isIP } from "node:net";

const windowMs = 5 * 60_000;
const failures = new Map<string, { count: number; until: number }>();

// Only the local gateway may supply the last hop. Ignore client-supplied chains on direct connections.
export function sourceAddress(peer?: string, forwarded?: string | null) {
  if (peer === "::1" || peer === "127.0.0.1" || peer === "::ffff:127.0.0.1") {
    const last = forwarded?.split(",").at(-1)?.trim();
    if (last && isIP(last)) return last;
  }
  return peer || "";
}

function count(key: string) {
  const entry = failures.get(key);
  if (entry && entry.until > Date.now()) return entry.count;
  failures.delete(key);
  return 0;
}

export function checkPasswordAttempts(account: number | undefined, address: string) {
  if ((account !== undefined && count(`account:${account}`) >= 8) ||
      (address && count(`ip:${address}`) >= 120)) {
    throw new TRPCError({ code: "TOO_MANY_REQUESTS", message: "尝试次数过多，请在五分钟后再试" });
  }
}

export function recordPasswordFailure(account: number | undefined, address: string) {
  const keys = [];
  if (account !== undefined) keys.push(`account:${account}`);
  if (address) keys.push(`ip:${address}`);
  for (const key of keys) {
    const n = count(key);
    if (n) failures.get(key)!.count++;
    else {
      // Bound memory on the single-instance trial service.
      if (failures.size >= 16384) {
        const first = failures.keys().next();
        if (!first.done) failures.delete(first.value);
      }
      failures.set(key, { count: 1, until: Date.now() + windowMs });
    }
  }
}

export function clearAccountFailures(account: number) {
  failures.delete(`account:${account}`);
}

// ── 注册限流：未认证接口的写入面（防批量灌 pending 账号）────────────
// 与登录失败计数同一张内存表（单实例口径）；只按来源地址维度计数。
const REGISTER_LIMIT = 5; // 每 5 分钟每 IP 的注册提交次数
const REGISTER_KEY_PREFIX = "register:";

export function checkRegisterAttempts(address: string) {
  if (address && count(`${REGISTER_KEY_PREFIX}${address}`) >= REGISTER_LIMIT) {
    throw new TRPCError({ code: "TOO_MANY_REQUESTS", message: "注册请求过于频繁，请五分钟后再试" });
  }
}

export function recordRegisterAttempt(address: string) {
  if (!address) return;
  const key = `${REGISTER_KEY_PREFIX}${address}`;
  const n = count(key);
  if (n) failures.get(key)!.count++;
  else {
    if (failures.size >= 16384) {
      const first = failures.keys().next();
      if (!first.done) failures.delete(first.value);
    }
    failures.set(key, { count: 1, until: Date.now() + windowMs });
  }
}

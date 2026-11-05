import { TRPCError } from "@trpc/server";

type Bucket = { count: number; expiresAt: number };
type LoginBucket = { failures: number; inFlight: number; expiresAt: number };
const MINUTE = 60_000;

/** Process-local protection for the current single-process deployment.
 * Reserve each procedure before awaiting password work, including tRPC batches.
 * Never evict a live bucket to make room: fail closed at the memory bound.
 */
export class AuthLimits {
  private readonly loginIps = new Map<string, Bucket>();
  private readonly registerIps = new Map<string, Bucket>();
  private readonly accounts = new Map<string, LoginBucket>();
  private nextSweep = 0;

  private readonly clock: () => number;
  private readonly maxKeys: number;
  constructor(clock = Date.now, maxKeys = 10_000) {
    this.clock = clock;
    this.maxKeys = maxKeys;
  }

  private reject(): never {
    throw new TRPCError({ code: "TOO_MANY_REQUESTS", message: "尝试过于频繁，请稍后再试" });
  }

  private sweep(now: number) {
    if (now < this.nextSweep) return;
    for (const map of [this.loginIps, this.registerIps]) {
      for (const [key, bucket] of map) if (bucket.expiresAt <= now) map.delete(key);
    }
    for (const [key, bucket] of this.accounts) {
      if (bucket.expiresAt <= now && bucket.inFlight === 0) this.accounts.delete(key);
    }
    this.nextSweep = now + MINUTE;
  }

  private consume(map: Map<string, Bucket>, key: string, limit: number, ttl: number, now: number) {
    let bucket = map.get(key);
    if (bucket && bucket.expiresAt <= now) { map.delete(key); bucket = undefined; }
    if (!bucket) {
      if (map.size >= this.maxKeys) this.reject();
      bucket = { count: 0, expiresAt: now + ttl };
      map.set(key, bucket);
    }
    if (bucket.count >= limit) this.reject();
    bucket.count++;
  }

  register(ip: string) {
    const now = this.clock();
    this.sweep(now);
    this.consume(this.registerIps, ip, 5, 60 * MINUTE, now);
  }

  login(ip: string, username: string): (success: boolean) => void {
    const now = this.clock();
    this.sweep(now);
    this.consume(this.loginIps, ip, 60, MINUTE, now);
    // JSON tuple is unambiguous even when the username contains separators.
    const key = JSON.stringify([ip, username]);
    let bucket = this.accounts.get(key);
    if (bucket && bucket.expiresAt <= now && bucket.inFlight === 0) {
      this.accounts.delete(key); bucket = undefined;
    }
    if (!bucket) {
      if (this.accounts.size >= this.maxKeys) this.reject();
      bucket = { failures: 0, inFlight: 0, expiresAt: now + 15 * MINUTE };
      this.accounts.set(key, bucket);
    }
    if (bucket.failures + bucket.inFlight >= 10) this.reject();
    bucket.inFlight++;
    const reserved = bucket;
    let finished = false;
    return (success: boolean) => {
      if (finished) return;
      finished = true;
      reserved.inFlight--;
      if (success) reserved.failures = 0;
      else reserved.failures++;
      if (reserved.inFlight === 0 && reserved.failures === 0) this.accounts.delete(key);
    };
  }
}

export const authLimits = new AuthLimits();

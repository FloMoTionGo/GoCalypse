import { TokenBucket } from "../util/limits";

/**
 * What one outside bot may ask of the API (tasks/2026-12-01_bot-api): 60 calls a minute per
 * token, whatever the calls are, from a bucket that fills a call a second (util/limits.ts
 * TokenBucket). One process on one machine: the counters in memory are the whole truth.
 */
export const CALLS_PER_MINUTE = 60;

export type Take = { ok: true; remaining: number } | { ok: false; retryAfter: number };

export class BotLimiter {
  private readonly perMinute: number;
  private readonly now: () => number;
  private buckets = new Map<string, TokenBucket>();

  constructor(opts: { perMinute?: number; now?: () => number } = {}) {
    this.perMinute = opts.perMinute ?? CALLS_PER_MINUTE;
    this.now = opts.now ?? Date.now;
  }

  get limit(): number {
    return this.perMinute;
  }

  /** One call by this bot: counted, or refused with how many seconds to wait for the next. */
  take(botId: string): Take {
    let bucket = this.buckets.get(botId);
    if (!bucket) this.buckets.set(botId, (bucket = new TokenBucket(this.perMinute / 60, this.perMinute, this.now)));
    if (!bucket.take()) return { ok: false, retryAfter: Math.ceil(60 / this.perMinute) };
    return { ok: true, remaining: bucket.remaining() };
  }
}

/**
 * Calls with a token that is not a bot's, per address: a program that keeps guessing is slowed to
 * twenty guesses a minute (nobody can guess a 256-bit token; this only keeps the noise cheap). Only
 * the failures are counted here, so a bot with a good token is never held up by it.
 */
export class AuthFailures {
  private readonly perMinute: number;
  private readonly maxEntries: number;
  private readonly now: () => number;
  private buckets = new Map<string, TokenBucket>();

  constructor(opts: { perMinute?: number; maxEntries?: number; now?: () => number } = {}) {
    this.perMinute = opts.perMinute ?? 20;
    this.maxEntries = opts.maxEntries ?? 10_000;
    this.now = opts.now ?? Date.now;
  }

  /** Whether this address may fail once more: false once it has used up its minute. */
  allow(ip: string): boolean {
    let bucket = this.buckets.get(ip);
    if (!bucket) {
      if (this.buckets.size >= this.maxEntries) this.buckets.clear(); // never more than this many addresses in memory
      this.buckets.set(ip, (bucket = new TokenBucket(this.perMinute / 60, this.perMinute, this.now)));
    }
    return bucket.take();
  }

  size(): number {
    return this.buckets.size;
  }
}

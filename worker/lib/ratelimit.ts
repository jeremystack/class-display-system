import type { Ctx } from '../types';
import { ContractError } from './util';

export interface RateLimitOptions {
  scope: string;
  subject: string;
  maxFailures: number;
  windowSeconds: number;
  lockSeconds: number;
}

/** 返回当前是否被锁；被锁时抛出 4094 并带 Retry-After。 */
export async function assertNotLocked(ctx: Ctx, options: RateLimitOptions): Promise<void> {
  const rows = await ctx.store.list('security_counters', {
    scope: options.scope,
    subject: options.subject,
  });
  const locked = rows.find((row) => Number(row.lock_until ?? 0) > ctx.nowSec);
  if (locked) {
    const retryAfter = Math.max(1, Number(locked.lock_until) - ctx.nowSec);
    throw new ContractError(4094, '尝试过于频繁', undefined, { 'Retry-After': String(retryAfter) });
  }
}

/** 只计失败；达到阈值写 lock_until，并返回是否刚触发锁定。 */
export async function recordFailure(ctx: Ctx, options: RateLimitOptions): Promise<boolean> {
  const windowStart = Math.floor(ctx.nowSec / options.windowSeconds) * options.windowSeconds;
  const key = { scope: options.scope, subject: options.subject, window_start: windowStart };
  const existing = await ctx.store.get('security_counters', key);
  const failCount = Number(existing?.fail_count ?? 0) + 1;
  const locked = failCount >= options.maxFailures;
  const row = {
    ...key,
    fail_count: failCount,
    lock_until: locked ? ctx.nowSec + options.lockSeconds : null,
    updated_at: ctx.nowSec,
  };
  ctx.errorOps.push({ op: 'replace', table: 'security_counters', key, row });
  return locked;
}

export async function clearFailures(ctx: Ctx, scope: string, subject: string): Promise<void> {
  const rows = await ctx.store.list('security_counters', { scope, subject });
  for (const row of rows) {
    ctx.ops.push({
      op: 'remove',
      table: 'security_counters',
      where: {
        scope,
        subject,
        window_start: row.window_start,
      },
    });
  }
}

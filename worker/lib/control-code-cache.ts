import type { Ctx, Env, Row } from '../types';

/**
 * 控制码（6 位播放控制码）的 KV 读缓存层。
 *
 * 为什么单独隔离：控制码是「屏端每次自检、控制端每次打开页面」都要读的热数据，
 * 但写入极稀疏（只在首次生成与 rotate 时各写一次）。放在 D1 上等于用最贵的
 * 写配额去承载最高频的读；放进 Workers KV 后，读走边缘、写仍留 D1 事务。
 *
 * 一致性边界（重要，不要"优化"掉）：
 * 1. **KV 绝不超前于 D1**。所有 KV 写入都排在 `ctx.afterCommit` 里，只有
 *    `store.batch()` 成功提交后才执行；D1 是权威源，KV 只是它的投影。
 * 2. D1 成功、KV 失败 ⇒ 下一次读 miss ⇒ 回落 D1 并回填，自愈，不需要对账。
 * 3. 未绑定 `CONTROL_CODES` 时全链路回落 D1（本地、CI、未启用 KV 的环境），
 *    行为与改造前完全一致。
 *
 * 最终一致风险 R-16：KV 的跨 colo 传播最长约 60s，`rotate` 之后旧码在其它
 * 边缘节点可能仍有短暂命中窗口。因 KV 使用 `cc:h:{codeHash}` 精确键（旧 hash
 * 与新 hash 不同键），且写入时显式删除旧 hash 键，实际窗口受删除传播限制；
 * 真实教室前以 `POST /control-code/rotate` → 立即 `GET /devices/me` 复核。
 */

/** 仅声明用到的 KV 方法，避免把 Workers 运行时类型带进单测。 */
export interface KvNamespaceLike {
  get(key: string): Promise<string | null>;
  put(key: string, value: string, options?: { expirationTtl?: number }): Promise<void>;
  delete(key: string): Promise<void>;
}

export interface ControlCodeEntry {
  userId: string;
  codeHash: string;
  rotatedAt: number;
  createdAt: number;
}

export const DEFAULT_CACHE_TTL_SECONDS = 2_592_000; // 30 天；控制码长期有效，TTL 只用于回收脏键。

const USER_KEY = (userId: string): string => `cc:u:${userId}`;
const HASH_KEY = (codeHash: string): string => `cc:h:${codeHash}`;

function cacheOf(env: Env): KvNamespaceLike | null {
  const kv = env.CONTROL_CODES;
  return kv && typeof kv.get === 'function' ? kv : null;
}

export function controlCodeCacheMode(env: Env): 'kv' | 'd1' {
  return cacheOf(env) ? 'kv' : 'd1';
}

function ttlOf(env: Env): number {
  const raw = Number(env.CONTROL_CODE_CACHE_TTL_SECONDS);
  return Number.isFinite(raw) && raw >= 60 ? Math.floor(raw) : DEFAULT_CACHE_TTL_SECONDS;
}

function parseEntry(raw: string | null): ControlCodeEntry | null {
  if (!raw) return null;
  try {
    const value = JSON.parse(raw) as Row;
    if (
      typeof value.userId !== 'string'
      || typeof value.codeHash !== 'string'
      || !Number.isFinite(Number(value.rotatedAt))
    ) {
      return null;
    }
    return {
      userId: value.userId,
      codeHash: value.codeHash,
      rotatedAt: Number(value.rotatedAt),
      createdAt: Number(value.createdAt ?? value.rotatedAt),
    };
  } catch {
    // 脏值当作 miss，不阻断请求；下一次回填会覆盖它。
    return null;
  }
}

function entryFromRow(userId: string, row: Row): ControlCodeEntry {
  return {
    userId,
    codeHash: String(row.code_hash ?? ''),
    rotatedAt: Number(row.rotated_at ?? row.created_at ?? 0),
    createdAt: Number(row.created_at ?? row.rotated_at ?? 0),
  };
}

/** KV 写入统一失败静默：缓存不可用不能把一次成功的业务写入变成 500。 */
async function safePut(env: Env, key: string, value: string): Promise<void> {
  const kv = cacheOf(env);
  if (!kv) return;
  try {
    await kv.put(key, value, { expirationTtl: ttlOf(env) });
  } catch {
    /* 忽略：D1 仍是权威，读 miss 会自愈 */
  }
}

async function safeDelete(env: Env, key: string): Promise<void> {
  const kv = cacheOf(env);
  if (!kv) return;
  try {
    await kv.delete(key);
  } catch {
    /* 忽略：TTL 到期会回收；旧键残留也只会命中一条已不存在的映射 */
  }
}

/** 读该用户的控制码条目：KV 优先，miss 回落 D1 并回填。 */
export async function loadControlCode(ctx: Ctx, userId: string): Promise<ControlCodeEntry | null> {
  const kv = cacheOf(ctx.env);
  if (kv) {
    try {
      const cached = parseEntry(await kv.get(USER_KEY(userId)));
      if (cached && cached.userId === userId) {
        return cached;
      }
    } catch {
      /* 缓存读失败当作 miss */
    }
  }
  const row = await ctx.store.get('control_codes', { user_id: userId });
  if (!row) return null;
  const entry = entryFromRow(userId, row);
  if (entry.codeHash) {
    await safePut(ctx.env, USER_KEY(userId), JSON.stringify(entry));
    await safePut(ctx.env, HASH_KEY(entry.codeHash), userId);
  }
  return entry;
}

/** 按 `code_hash` 反查 userId（绑屏路径）：KV 优先，miss 回落 D1 并回填。 */
export async function lookupUserByCodeHash(ctx: Ctx, codeHash: string): Promise<string | null> {
  const kv = cacheOf(ctx.env);
  if (kv) {
    try {
      const cached = await kv.get(HASH_KEY(codeHash));
      if (cached) return cached;
    } catch {
      /* miss */
    }
  }
  const row = await ctx.store.get('control_codes', { code_hash: codeHash });
  if (!row) return null;
  const userId = String(row.user_id);
  await safePut(ctx.env, HASH_KEY(codeHash), userId);
  await safePut(ctx.env, USER_KEY(userId), JSON.stringify(entryFromRow(userId, row)));
  return userId;
}

/**
 * 登记一条"提交后写缓存"的任务。
 * 调用方必须**同时**把 D1 写入 push 进 `ctx.ops`；这里只镜像，不产生权威写入。
 */
export function scheduleControlCodeCache(
  ctx: Ctx,
  entry: ControlCodeEntry,
  previousCodeHash?: string | null,
): void {
  if (!cacheOf(ctx.env)) return;
  const payload = JSON.stringify(entry);
  ctx.afterCommit.push(async () => {
    // 顺序：先删旧 hash 键，再写新映射 —— 旧码在任何节点都不应继续可绑定。
    if (previousCodeHash && previousCodeHash !== entry.codeHash) {
      await safeDelete(ctx.env, HASH_KEY(previousCodeHash));
    }
    await safePut(ctx.env, HASH_KEY(entry.codeHash), entry.userId);
    await safePut(ctx.env, USER_KEY(entry.userId), payload);
  });
}

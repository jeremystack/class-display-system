import type { BatchOp, Ctx, Env, Row, Store } from '../types';
import { envInt, fail, nowSeconds, randomId } from './util';

export interface CreateCtxInput {
  env: Env;
  store: Store;
  request: Request;
  url: URL;
  params: Record<string, string>;
  body: Row;
  rawBody: string;
  auth: Ctx['auth'];
}

export function createCtx(input: CreateCtxInput): Ctx {
  const ops: BatchOp[] = [];
  const errorOps: BatchOp[] = [];
  const queueMessages: string[] = [];
  const nowSec = nowSeconds();
  const ctx: Ctx = {
    ...input,
    nowSec,
    ops,
    errorOps,
    queueMessages,
    afterCommit: [],
    enqueue: async (eventType, aggregate, aggregateId, payload, dedupeKey) => {
      const existing = await input.store.get('outbox_events', { dedupe_key: dedupeKey });
      if (existing) {
        return;
      }
      const id = randomId('obx');
      const row: Row = {
        id,
        aggregate,
        aggregate_id: aggregateId,
        event_type: eventType,
        payload_json: JSON.stringify(payload),
        dedupe_key: dedupeKey,
        state: 'pending',
        attempts: 0,
        next_at: nowSec,
        last_error: null,
        created_at: nowSec,
        updated_at: nowSec,
      };
      ops.push({ op: 'insert', table: 'outbox_events', row });
      // 只有真正的 MQTT 发布事件才值得唤醒 Queue consumer；
      // scene.snapshot 等本地登记事件 payload 不含 topic/qos，进发布队列只会
      // 在 publisher 的 QoS 校验上必然失败、重试到死信（2026-12-01 实测 53 dead）。
      if (eventType === 'mqtt.publish') {
        queueMessages.push(id);
      }
    },
    audit: (action, targetType, targetId, detail = {}) => {
      ops.push({
        op: 'insert',
        table: 'audit_log',
        row: {
          user_id: input.auth.username ?? input.auth.userId ?? null,
          actor_type: input.auth.kind === 'device' ? 'device' : 'user',
          action,
          target_type: targetType,
          target_id: targetId,
          detail_json: JSON.stringify(detail),
          ip: input.request.headers.get('cf-connecting-ip'),
          ua: input.request.headers.get('user-agent'),
          created_at: nowSec,
        },
      });
    },
  };
  return ctx;
}

export function requireJwt(ctx: Ctx): string {
  if (ctx.auth.kind !== 'jwt' || !ctx.auth.username) {
    fail(1001);
  }
  return ctx.auth.username;
}

export function requireAdmin(ctx: Ctx): string {
  const username = requireJwt(ctx);
  if (ctx.auth.role !== 'admin') {
    fail(1003, '仅管理员可执行此操作');
  }
  return username;
}

export function requireDevice(ctx: Ctx): string {
  if (ctx.auth.kind !== 'device' || !ctx.auth.deviceId) {
    fail(4107);
  }
  return ctx.auth.deviceId;
}

/** 设备凭据只是身份；当前归属账号一律从 device_bindings 查。 */
export async function resolveDeviceUser(ctx: Ctx): Promise<string | null> {
  const deviceId = requireDevice(ctx);
  const binding = await ctx.store.get('device_bindings', {
    device_id: deviceId,
    revoked_at: null,
  });
  return binding ? String(binding.user_id) : null;
}

export function connectedLimit(ctx: Ctx): number {
  return envInt(ctx.env, 'TERMINAL_CONNECTED_LIMIT', 4);
}

/** 4 台上限：绑定未撤销 + presence.online=1 + now-lastSeenAt ≤ 75s，去重 deviceId。 */
export async function countConnected(ctx: Ctx, userId: string): Promise<number> {
  const stale = envInt(ctx.env, 'PRESENCE_STALE_SECONDS', 75);
  const bindings = await ctx.store.list('device_bindings', { user_id: userId });
  const active = bindings.filter((row) => row.revoked_at === null || row.revoked_at === undefined);
  const presence = await ctx.store.list('device_presence', { user_id: userId, online: 1 });
  const fresh = new Set(
    presence
      .filter((row) => Number(row.last_seen_at ?? 0) >= ctx.nowSec - stale)
      .map((row) => String(row.device_id)),
  );
  return new Set(active.filter((row) => fresh.has(String(row.device_id))).map((row) => String(row.device_id))).size;
}

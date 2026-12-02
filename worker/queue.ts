import type { Env, Row, Store } from './types';
import { computeBackoffSeconds, nextStateAfterFailure } from './lib/outbox';
import { createPublisher, type MqttPublisher } from './lib/mqtt';
import { D1Store } from './lib/store';
import { envInt, isD1WriteQuotaError, nowSeconds } from './lib/util';

export interface QueueMessage {
  id: string;
}

interface PublishPayload {
  topic: string;
  qos: number;
  retain: boolean;
  message: Row;
  msgId: string;
}

function parsePayload(raw: string): PublishPayload | null {
  try {
    return JSON.parse(raw) as PublishPayload;
  } catch {
    return null;
  }
}

/** 单条 outbox 事件：幂等发布 → done；失败 → 退避重投 / dead + 告警。 */
export async function processOutboxEvent(
  message: QueueMessage,
  env: Env,
  store: Store,
  publisher: MqttPublisher | null,
  nowSec = nowSeconds(),
): Promise<'done' | 'retry' | 'dead' | 'invalid'> {
  const event = await store.get('outbox_events', { id: message.id });
  if (!event || event.state === 'done') {
    return 'invalid';
  }
  const attempts = Number(event.attempts ?? 0) + 1;
  // 场景快照等本地登记事件不是 MQTT 发布任务（payload 无 topic/qos），
  // 直接完结：否则会在 publisher 的 QoS 校验上必然失败并重试到死信。
  if (String(event.event_type ?? '') !== 'mqtt.publish') {
    await store.update('outbox_events', { id: message.id }, {
      state: 'done', attempts, last_error: null, updated_at: nowSec,
    });
    return 'done';
  }
  const maxAttempts = envInt(env, 'OUTBOX_MAX_ATTEMPTS', 8);
  const base = envInt(env, 'OUTBOX_RETRY_BASE_SECONDS', 3);

  let publishError = '';
  const payload = parsePayload(String(event.payload_json ?? ''));
  if (!payload) {
    publishError = 'invalid_payload_json';
  } else if (!publisher) {
    publishError = 'mqtt_publisher_not_configured';
  } else {
    try {
      await publisher.publish(payload.topic, payload.message, {
        qos: payload.qos,
        retain: payload.retain,
      });
    } catch (error) {
      publishError = error instanceof Error ? error.message : String(error);
    }
  }

  if (!publishError) {
    await store.update('outbox_events', { id: message.id }, {
      state: 'done', attempts, last_error: null, updated_at: nowSec,
    });
    return 'done';
  }

  const state = nextStateAfterFailure(attempts, maxAttempts);
  const ops: Parameters<Store['batch']>[0] = [
    {
      op: 'update',
      table: 'outbox_events',
      where: { id: message.id },
      patch: {
        state,
        attempts,
        next_at: nowSec + computeBackoffSeconds(attempts, base),
        last_error: publishError,
        updated_at: nowSec,
      },
    },
  ];
  if (state === 'dead') {
    ops.push({
      op: 'insert',
      table: 'audit_log',
      row: {
        user_id: null,
        actor_type: 'worker',
        action: 'outbox.dead_letter',
        target_type: 'outbox_events',
        target_id: message.id,
        detail_json: JSON.stringify({ publishError, attempts }),
        created_at: nowSec,
      },
    });
  }
  await store.batch(ops);
  return state === 'dead' ? 'dead' : 'retry';
}

export async function handleQueue(
  messages: QueueMessage[],
  env: Env,
  store: Store,
  publisher: MqttPublisher | null = createPublisher(env),
): Promise<void> {
  // 并行发布：每条独立 WSS 短连接，串行会把 N 条延迟叠成 N 倍（实测 10~66s）。
  // 单条毒消息不能让整批失败并无限重试；事件仍是 pending，由 Cron 兜底重投。
  const results = await Promise.allSettled(
    messages.map(async (message) => {
      try {
        return await processOutboxEvent(message, env, store, publisher);
      } catch (error) {
        if (!isD1WriteQuotaError(error)) {
          console.error('[cds] queue outbox event failed', message.id, error);
        }
        return 'failed' as const;
      }
    }),
  );
  const quotaHit = results.some((r) => r.status === 'rejected' || r.value === 'failed');
  if (quotaHit) {
    console.error('[cds] queue batch had failures; pending events left to cron retry');
  }
}

/**
 * REST 提交后的「立即发布」：请求生命周期内（waitUntil）直接把本次产生的
 * mqtt.publish 事件发布到 EMQX，不等 Queue 攒批调度（实测 10~66 秒延迟的根因）。
 * 成功即标 done，Queue/Cron 后续扫描会跳过（幂等）；失败保持 pending 交给兜底。
 */
export async function fastPublishDownlinks(
  env: Env,
  ids: string[],
  publisher: MqttPublisher | null = createPublisher(env),
): Promise<void> {
  const store = env.DB ? new D1Store(env.DB) : null;
  if (!store) {
    return;
  }
  await Promise.allSettled(
    ids.map(async (id) => {
      try {
        await processOutboxEvent({ id }, env, store, publisher);
      } catch (error) {
        // 留给 Queue consumer / Cron 按 next_at 兜底重投。
        if (!isD1WriteQuotaError(error)) {
          console.error('[cds] fast publish failed', id, error);
        }
      }
    }),
  );
}

/** Cron：重投到期 pending / 回滚卡住的 in_flight / 清过期撤销令牌 / 对账登记。
 *  每个阶段独立容错；空闲轮次不写审计，避免每分钟白耗 D1 免费版写入行数。 */
export async function handleScheduled(
  env: Env,
  store: Store,
  publisher: MqttPublisher | null = createPublisher(env),
  nowSec = nowSeconds(),
): Promise<{ retried: number; dead: number; cleaned: number; failed: number; quotaExceeded: boolean }> {
  let pending: Row[] = [];
  let dead = 0;
  let failed = 0;
  let expiredCount = 0;
  let quotaExceeded = false;

  try {
    const due = await store.list('outbox_events', {});
    pending = due.filter((row) => {
      const state = String(row.state);
      return (state === 'pending' || state === 'in_flight') && Number(row.next_at ?? 0) <= nowSec;
    });
    // 并行重投：串行逐条新建 WSS 会把积压的延迟叠成分钟级。
    const results = await Promise.allSettled(
      pending.map(async (row) => {
        try {
          return await processOutboxEvent({ id: String(row.id) }, env, store, publisher, nowSec);
        } catch (error) {
          if (!isD1WriteQuotaError(error)) {
            console.error('[cds] cron outbox event failed', String(row.id), error);
          }
          quotaExceeded = quotaExceeded || isD1WriteQuotaError(error);
          return 'failed' as const;
        }
      }),
    );
    for (const r of results) {
      if (r.status === 'fulfilled' && r.value === 'dead') dead += 1;
      if (r.status === 'fulfilled' && r.value === 'failed') failed += 1;
    }
  } catch (error) {
    failed += 1;
    if (isD1WriteQuotaError(error)) {
      quotaExceeded = true;
    } else {
      console.error('[cds] cron outbox scan failed', error);
    }
  }

  // 配额耗尽时所有写入都会被拒，直接短路；UTC 00:00 重置或升级计划后自然恢复。
  if (quotaExceeded) {
    return { retried: pending.length, dead, cleaned: 0, failed, quotaExceeded: true };
  }

  try {
    const expiredUndo = await store.list('cast_undo', {});
    const expired = expiredUndo.filter((row) => Number(row.expires_at ?? 0) < nowSec);
    expiredCount = expired.length;
    if (expired.length > 0) {
      await store.batch(
        expired.map((row) => ({
          op: 'remove' as const,
          table: 'cast_undo' as const,
          where: { cast_id: row.cast_id },
        })),
      );
    }
  } catch (error) {
    failed += 1;
    if (isD1WriteQuotaError(error)) {
      quotaExceeded = true;
    } else {
      console.error('[cds] cron cast_undo cleanup failed', error);
    }
  }

  // 仅当有实际变化或异常时登记对账审计：空闲 Cron 不再每分钟消耗 1 行写入额度
  //（免费版账号级 100000 行/日）。异常仍保证留痕，延续「对账必达」的设计意图。
  const noteworthy = pending.length > 0 || dead > 0 || expiredCount > 0 || failed > 0;
  if (!quotaExceeded && noteworthy) {
    try {
      await store.insert('audit_log', {
        user_id: null,
        actor_type: 'system',
        action: 'outbox.reconcile',
        target_type: 'scene_snapshot',
        target_id: 'cron',
        detail_json: JSON.stringify({ due: pending.length, dead, expiredUndo: expiredCount, failed }),
        created_at: nowSec,
      });
    } catch (error) {
      if (isD1WriteQuotaError(error)) {
        quotaExceeded = true;
      } else {
        console.error('[cds] cron reconcile audit failed', error);
      }
    }
  }

  return { retried: pending.length, dead, cleaned: expiredCount, failed, quotaExceeded };
}

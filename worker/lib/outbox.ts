/**
 * D1 ↔ MQTT 最终一致：业务写入与 outbox_events 在同一 D1 本地事务落库。
 * 契约见 docs/架构-一致性边界.md；表结构见 migrations/0001_init.sql。
 */

export type OutboxState = 'pending' | 'in_flight' | 'done' | 'dead';

export interface OutboxEvent {
  id: string;
  aggregate: string;
  aggregate_id: string;
  event_type: string;
  payload_json: string;
  dedupe_key: string;
  state: OutboxState;
  attempts: number;
  next_at: number;
}

export interface OutboxInput {
  id: string;
  aggregate: string;
  aggregateId: string;
  eventType: string;
  payload: Record<string, unknown>;
  dedupeKey: string;
}

export function makeOutboxEvent(input: OutboxInput, nowSeconds: number): OutboxEvent {
  return {
    id: input.id,
    aggregate: input.aggregate,
    aggregate_id: input.aggregateId,
    event_type: input.eventType,
    payload_json: JSON.stringify(input.payload),
    dedupe_key: input.dedupeKey,
    state: 'pending',
    attempts: 0,
    next_at: nowSeconds,
  };
}

export interface OutboxStatement {
  sql: string;
  binds: (string | number)[];
}

/** 与业务 UPDATE/INSERT 一起交给 db.batch()，保证同一 D1 本地事务。 */
export function outboxInsertStatement(event: OutboxEvent): OutboxStatement {
  return {
    sql: `INSERT INTO outbox_events
      (id, aggregate, aggregate_id, event_type, payload_json, dedupe_key, state, attempts, next_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    binds: [
      event.id,
      event.aggregate,
      event.aggregate_id,
      event.event_type,
      event.payload_json,
      event.dedupe_key,
      event.state,
      event.attempts,
      event.next_at,
    ],
  };
}

/** 指数退避：base × 2^(attempts-1)，上限 capSeconds。 */
export function computeBackoffSeconds(attempts: number, baseSeconds = 3, capSeconds = 3600): number {
  if (attempts < 1) {
    return 0;
  }
  return Math.min(capSeconds, baseSeconds * 2 ** (attempts - 1));
}

export function nextStateAfterFailure(attempts: number, maxAttempts = 8): 'pending' | 'dead' {
  return attempts >= maxAttempts ? 'dead' : 'pending';
}

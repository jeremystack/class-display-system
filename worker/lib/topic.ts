import type { Env } from '../types';

/**
 * Topic 前缀与叶子构造的唯一入口（CO-002 §2「隔离 topic 前缀」）。
 *
 * 为什么必须集中校验：EMQX 共享账密下 ACL 近似全放行，隔离完全依赖前缀本身。
 * 若 `EMQX_TOPIC_PREFIX` 被写成 `cds/#`、`cds/v1/`、空串或以 `/` 开头，
 * 下行就会落到通配层级或与其它应用共树，隔离形同不存在 —— 因此非法前缀一律
 * fail-closed（抛错阻断发布），不做「尽力纠正后继续发」。
 */

export const DEFAULT_TOPIC_PREFIX = 'cds/v1';

/** 每段只允许字母/数字/下划线/连字符；禁止 `+` `#`、空段、首尾斜杠。 */
const PREFIX_PATTERN = /^[A-Za-z0-9][A-Za-z0-9_-]*(\/[A-Za-z0-9][A-Za-z0-9_-]*)*$/;

/** 主题段禁止出现分隔符与通配符：`u/{userId}/cmd` 里一个 `/` 就能改写整棵主题树。 */
const SEGMENT_PATTERN = /^[A-Za-z0-9][A-Za-z0-9_.:-]*$/;

export class TopicPrefixError extends Error {
  constructor(public readonly raw: string, public readonly reason: string) {
    super(`EMQX_TOPIC_PREFIX_INVALID:${reason}:${raw}`);
  }
}

function assertSegment(value: string, label: string): string {
  if (!SEGMENT_PATTERN.test(value)) {
    throw new TopicPrefixError(value, `${label}_illegal_segment`);
  }
  return value;
}

/** 规范化并校验前缀；空值回落默认前缀，显式非法值抛错（fail-closed）。 */
export function topicPrefix(env: Env): string {
  const raw = typeof env.EMQX_TOPIC_PREFIX === 'string' ? env.EMQX_TOPIC_PREFIX.trim() : '';
  if (raw.length === 0) {
    return DEFAULT_TOPIC_PREFIX;
  }
  // 允许运维误写尾斜杠，仅此一种宽容：`cds/v1/` → `cds/v1`。
  const normalized = raw.replace(/\/+$/, '');
  if (!PREFIX_PATTERN.test(normalized)) {
    throw new TopicPrefixError(raw, 'illegal_pattern');
  }
  return normalized;
}

/** 健康探针用：非法前缀不抛错，返回校验结论供页面/运维直接看到。 */
export function inspectTopicPrefix(env: Env): { prefix: string | null; isolated: boolean; error: string | null } {
  try {
    const prefix = topicPrefix(env);
    return { prefix, isolated: prefix !== DEFAULT_TOPIC_PREFIX, error: null };
  } catch (error) {
    return { prefix: null, isolated: false, error: error instanceof Error ? error.message : String(error) };
  }
}

export const topicFor = {
  /** 控制端下行：`{prefix}/u/{userId}/cmd`（唯一 cmd 主题）。 */
  userCmd: (prefix: string, userId: string): string =>
    `${prefix}/u/${assertSegment(userId, 'user_id')}/cmd`,
  /** 绑定快照：`{prefix}/d/{deviceId}/bind`，retain=true，不带 `to`。 */
  deviceBind: (prefix: string, deviceId: string): string =>
    `${prefix}/d/${assertSegment(deviceId, 'device_id')}/bind`,
  /** 屏端在线状态（LWT）：每屏一条叶，禁止共用。 */
  devicePresence: (prefix: string, userId: string, deviceId: string): string =>
    `${prefix}/u/${assertSegment(userId, 'user_id')}/presence/${assertSegment(deviceId, 'device_id')}`,
  /** 屏端上报：`state` / `ack` / `hello` 同构。 */
  deviceLeaf: (prefix: string, userId: string, kind: 'state' | 'ack' | 'hello', deviceId: string): string =>
    `${prefix}/u/${assertSegment(userId, 'user_id')}/${kind}/${assertSegment(deviceId, 'device_id')}`,
} as const;

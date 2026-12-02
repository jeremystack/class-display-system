import { mqttError } from '../../src/lib/errors';
import type { Env, Row } from '../types';

/** 业务失败统一抛错；router 捕获后不提交任何 D1 写入。 */
export class ContractError extends Error {
  constructor(
    public readonly code: number,
    message?: string,
    public readonly machineName?: string,
    public readonly headers?: Record<string, string>,
  ) {
    super(message ?? '');
  }
}

/**
 * 以 MQTT 错误码失败：按 schemas/errors.json 的 `rest` 映射回 REST 码，machine 名沿用注册表。
 * handler 直接写 4015 之类 MQTT 码会打挂 restResponse（它只认 REST 码），必须走这里。
 */
export function failMqtt(code: number, message?: string): never {
  const definition = mqttError(code);
  throw new ContractError(definition.rest, message ?? definition.msg, definition.error);
}

export function fail(
  code: number,
  message?: string,
  machineName?: string,
  headers?: Record<string, string>,
): never {
  throw new ContractError(code, message, machineName, headers);
}

export function envInt(env: Env, key: keyof Env, fallback: number): number {
  const raw = env[key];
  const parsed = typeof raw === 'string' ? Number(raw) : NaN;
  return Number.isFinite(parsed) && parsed > 0 ? Math.floor(parsed) : fallback;
}

export function envStr(env: Env, key: keyof Env, fallback = ''): string {
  const raw = env[key];
  return typeof raw === 'string' && raw.length > 0 ? raw : fallback;
}

/**
 * 识别 Cloudflare D1 免费版「账号级每日写入行数」耗尽。
 * 该错误不是业务 bug，任何写库请求（登录引导、审计、Cron 对账）都会失败，
 * 必须给出可执行的提示，而不是笼统的 3001 internal_error。
 * 文案由 D1 运行时返回：
 * "D1_ERROR: Your account has exceeded D1's free tier daily row write limit..."
 */
export function isD1WriteQuotaError(error: unknown): boolean {
  const message = error instanceof Error ? error.message : String(error ?? '');
  return /D1_ERROR/i.test(message) && /daily\s+row\s+write\s+limit|row\s+write\s+limit/i.test(message);
}

export function asString(value: unknown, fallback = ''): string {
  return typeof value === 'string' ? value : fallback;
}

export function asNumber(value: unknown, fallback = 0): number {
  const parsed = typeof value === 'number' ? value : Number(value);
  return Number.isFinite(parsed) ? parsed : fallback;
}

export function asBoolean(value: unknown, fallback = false): boolean {
  return typeof value === 'boolean' ? value : fallback;
}

export function asRow(value: unknown): Row {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
    ? (value as Row)
    : {};
}

export function randomId(prefix: string): string {
  const bytes = new Uint8Array(12);
  globalThis.crypto.getRandomValues(bytes);
  return `${prefix}-${Array.from(bytes).map((b) => b.toString(16).padStart(2, '0')).join('')}`;
}

export function nowSeconds(): number {
  return Math.floor(Date.now() / 1000);
}

export function requireFields(row: Row, fields: string[]): void {
  const missing = fields.filter((field) => {
    const value = row[field];
    return value === undefined || value === null || value === '';
  });
  if (missing.length > 0) {
    fail(2001, `缺少参数：${missing.join(', ')}`);
  }
}

export function clamp(value: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, value));
}

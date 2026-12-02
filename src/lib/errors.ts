import registry from '../../schemas/errors.json';

/**
 * CO-001 / V2.3 错误码唯一真相源是 schemas/errors.json。
 * 禁止在 handler 里写裸数字；新增码必须同时改 JSON、docs/统一错误码映射.md 与本文件。
 */
export interface RestError {
  code: number;
  error: string;
  http: number;
  msg: string;
  retryAfter: boolean;
}

export interface MqttError {
  code: number;
  error: string;
  rest: number;
  msg: string;
}

interface ErrorRegistry {
  version: string;
  rest: RestError[];
  mqtt: MqttError[];
}

const errors = registry as unknown as ErrorRegistry;

export const ERROR_REGISTRY_VERSION = errors.version;
export const REST_ERRORS: readonly RestError[] = errors.rest;
export const MQTT_ERRORS: readonly MqttError[] = errors.mqtt;

const restByCode = new Map<number, RestError>(errors.rest.map((item) => [item.code, item]));
const mqttByCode = new Map<number, MqttError>(errors.mqtt.map((item) => [item.code, item]));

export function restError(code: number): RestError {
  const found = restByCode.get(code);
  if (!found) {
    throw new Error(`unknown REST error code: ${code}`);
  }
  return found;
}

export function mqttError(code: number): MqttError {
  const found = mqttByCode.get(code);
  if (!found) {
    throw new Error(`unknown MQTT error code: ${code}`);
  }
  return found;
}

export interface RestEnvelope {
  code: number;
  msg: string;
  data: Record<string, unknown> | null;
  ts: number;
  error?: string;
}

export interface RestResponse {
  body: RestEnvelope;
  status: number;
  headers: Record<string, string>;
}

/** 统一 REST 响应；retryAfter 的码自动带 Retry-After 头。 */
export function restResponse(
  code: number,
  data: Record<string, unknown> | null = null,
  overrides: { msg?: string; error?: string; retryAfterSeconds?: number } = {},
  now = Date.now(),
): RestResponse {
  const definition = restError(code);
  const body: RestEnvelope = {
    code,
    msg: overrides.msg ?? definition.msg,
    data,
    ts: now,
  };
  if (code !== 0 || overrides.error) {
    body.error = overrides.error ?? definition.error;
  }
  const headers: Record<string, string> = {
    'content-type': 'application/json; charset=utf-8',
  };
  if (definition.retryAfter) {
    headers['Retry-After'] = String(overrides.retryAfterSeconds ?? 60);
  }
  return { body, status: definition.http, headers };
}

/** MQTT ack 码 → 对应 REST 码，供 Worker 映射使用。 */
export function restCodeForMqtt(code: number): number {
  return mqttError(code).rest;
}

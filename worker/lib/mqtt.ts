import type { Ctx, Env, Row } from '../types';
import { hmacSha256Hex, timingSafeEqualHex } from './crypto';
import { ed25519SignHex } from './crypto';
import { topicFor, topicPrefix } from './topic';
import { randomId } from './util';

export interface Downlink {
  topic: string;
  qos: number;
  retain: boolean;
  message: Row;
  msgId: string;
}

export interface DownlinkOptions {
  /** device.bindState 走 d/{deviceId}/bind retained 快照，不带 to。 */
  bindSnapshotDeviceId?: string;
  styleVersion?: number;
  castId?: string;
  version?: number;
}

/** 构造 CO-001 下行包络：to 是唯一目标字段，缺 to 的 cmd 不得下发。 */
export function buildDownlink(
  ctx: Ctx,
  userId: string,
  type: string,
  to: string,
  payload: Row,
  options: DownlinkOptions = {},
  msgId = randomId('m'),
): Downlink {
  const prefix = topicPrefix(ctx.env);
  const isBindSnapshot = Boolean(options.bindSnapshotDeviceId);
  const message: Row = {
    v: 1,
    msgId,
    ts: Date.now(),
    type,
    payload,
    ...(isBindSnapshot ? {} : { to }),
  };
  if (options.styleVersion !== undefined) message.styleVersion = options.styleVersion;
  if (options.castId !== undefined) message.castId = options.castId;
  if (options.version !== undefined) message.version = options.version;
  return {
    topic: isBindSnapshot
      ? topicFor.deviceBind(prefix, String(options.bindSnapshotDeviceId))
      : topicFor.userCmd(prefix, userId),
    qos: 1,
    retain: isBindSnapshot,
    message,
    msgId,
  };
}

/** 所有下行都进 outbox，与业务写入同一 D1 本地事务；不在此直接连 EMQX。 */
export async function enqueueDownlink(
  ctx: Ctx,
  userId: string,
  type: string,
  to: string,
  payload: Row,
  dedupeKey: string,
  options: DownlinkOptions = {},
): Promise<Downlink> {
  const downlink = buildDownlink(ctx, userId, type, to, payload, options);
  await ctx.enqueue('mqtt.publish', 'scene', userId, {
    topic: downlink.topic,
    qos: downlink.qos,
    retain: downlink.retain,
    message: downlink.message,
    msgId: downlink.msgId,
  }, dedupeKey);
  return downlink;
}

/** 上行验签结论。区分「缺签名 / 设备未知 / 设备不匹配 / 摘要不符」，便于排障时不泄露细节给客户端。 */
export type DevSigReason = 'ok' | 'missing' | 'unknown_device' | 'device_mismatch' | 'mismatch';

export interface DevSigResult {
  ok: boolean;
  reason: DevSigReason;
  mode: 'strict' | 'optional';
}

/**
 * `DEV_SIG_MODE`：默认 `strict` —— 缺 `dev/sig` 一律丢弃（验收 §2 #17 / 错误码 4015）。
 * `optional` 只用于隔离联调（历史契约「共享口令环境此字段为空」），必须显式配置，
 * 且由 `/health` 暴露给页面，避免「以为在验签、其实全放行」。
 */
export function devSigMode(env: Env): 'strict' | 'optional' {
  return (env.DEV_SIG_MODE ?? '').trim().toLowerCase() === 'optional' ? 'optional' : 'strict';
}

/** `dev/sig` 预映像：`msgId|type|ts`（契约冻结，不得单方改）。 */
export function devSigPayload(message: Row): string {
  return `${String(message.msgId ?? '')}|${String(message.type ?? '')}|${String(message.ts ?? '')}`;
}

/** 上行 `dev/sig = HMAC_SHA256(devices.token_hash, msgId|type|ts)`。 */
export async function verifyDevSig(
  ctx: Ctx,
  deviceId: string,
  message: Row,
): Promise<DevSigResult> {
  const mode = devSigMode(ctx.env);
  if (message.deviceId !== undefined && String(message.deviceId) !== deviceId) {
    return { ok: false, reason: 'device_mismatch', mode };
  }
  const provided = typeof message.sig === 'string' ? message.sig.trim().toLowerCase() : '';
  if (provided.length === 0) {
    return mode === 'optional'
      ? { ok: true, reason: 'ok', mode }
      : { ok: false, reason: 'missing', mode };
  }
  const device = await ctx.store.get('devices', { device_id: deviceId });
  if (!device) {
    return { ok: false, reason: 'unknown_device', mode };
  }
  const expected = await hmacSha256Hex(String(device.token_hash ?? ''), devSigPayload(message));
  return timingSafeEqualHex(expected, provided)
    ? { ok: true, reason: 'ok', mode }
    : { ok: false, reason: 'mismatch', mode };
}

export interface MqttPublisher {
  publish(topic: string, payload: Row, opts: { qos: number; retain: boolean }): Promise<void>;
}

/* -------------------------------------------------------------------------- */
/* MQTT 3.1.1 over WebSocket：Workers 直接连 EMQX WSS，不依赖 HTTP API Token。 */
/* -------------------------------------------------------------------------- */

const textEncoder = new TextEncoder();

function concat(parts: Uint8Array[]): Uint8Array {
  const total = parts.reduce((sum, part) => sum + part.length, 0);
  const out = new Uint8Array(total);
  let offset = 0;
  for (const part of parts) {
    out.set(part, offset);
    offset += part.length;
  }
  return out;
}

function encodeMqttLength(length: number): number[] {
  const out: number[] = [];
  let remaining = length;
  do {
    let digit = remaining % 128;
    remaining = Math.floor(remaining / 128);
    if (remaining > 0) digit |= 0x80;
    out.push(digit);
  } while (remaining > 0);
  return out;
}

function mqttString(value: string): Uint8Array {
  const bytes = textEncoder.encode(value);
  const out = new Uint8Array(2 + bytes.length);
  out[0] = (bytes.length >> 8) & 0xff;
  out[1] = bytes.length & 0xff;
  out.set(bytes, 2);
  return out;
}

export function encodeConnectPacket(
  clientId: string,
  username: string,
  password: string,
  keepaliveSec = 60,
): Uint8Array {
  const variable = concat([
    mqttString('MQTT'),
    new Uint8Array([4, 0xc2]), // MQTT 3.1.1, clean session + username + password
    new Uint8Array([(keepaliveSec >> 8) & 0xff, keepaliveSec & 0xff]),
  ]);
  const body = concat([
    variable,
    mqttString(clientId),
    mqttString(username),
    mqttString(password),
  ]);
  return concat([new Uint8Array([0x10, ...encodeMqttLength(body.length)]), body]);
}

export function encodePublishPacket(topic: string, payload: string, packetId: number): Uint8Array {
  const body = concat([
    mqttString(topic),
    new Uint8Array([(packetId >> 8) & 0xff, packetId & 0xff]),
    textEncoder.encode(payload),
  ]);
  return concat([new Uint8Array([0x32, ...encodeMqttLength(body.length)]), body]);
}

export interface MqttPacket {
  type: number;
  returnCode?: number;
  packetId?: number;
}

function readLength(bytes: Uint8Array, offset: number): { length: number; offset: number } {
  let multiplier = 1;
  let length = 0;
  let index = offset;
  let digit = 0;
  do {
    if (index >= bytes.length) throw new Error('MQTT packet truncated');
    digit = bytes[index];
    index += 1;
    length += (digit & 0x7f) * multiplier;
    multiplier *= 128;
  } while ((digit & 0x80) !== 0 && multiplier <= 128 * 128 * 128 * 128);
  return { length, offset: index };
}

export function parseMqttPacket(data: ArrayBuffer | Uint8Array): MqttPacket {
  const bytes = data instanceof Uint8Array ? data : new Uint8Array(data);
  if (bytes.length < 2) throw new Error('MQTT packet too short');
  const type = bytes[0] >> 4;
  const { offset } = readLength(bytes, 1);
  if (type === 2 && bytes.length >= offset + 2) {
    return { type, returnCode: bytes[offset + 1] };
  }
  if (type === 4 && bytes.length >= offset + 2) {
    return { type, packetId: (bytes[offset] << 8) | bytes[offset + 1] };
  }
  return { type };
}

function waitOpen(ws: WebSocket, timeoutMs: number): Promise<void> {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error('MQTT WebSocket open timeout')), timeoutMs);
    const cleanup = () => {
      clearTimeout(timer);
      ws.removeEventListener('open', onOpen);
      ws.removeEventListener('error', onError);
    };
    const onOpen = () => { cleanup(); resolve(); };
    const onError = () => { cleanup(); reject(new Error('MQTT WebSocket error')); };
    ws.addEventListener('open', onOpen);
    ws.addEventListener('error', onError);
  });
}

function waitPacket(
  ws: WebSocket,
  timeoutMs: number,
  match: (packet: MqttPacket) => boolean,
): Promise<MqttPacket> {
  return new Promise((resolve, reject) => {
    const cleanup = () => {
      clearTimeout(timer);
      ws.removeEventListener('message', onMessage);
      ws.removeEventListener('error', onError);
      ws.removeEventListener('close', onClose);
    };
    const timer = setTimeout(() => { cleanup(); reject(new Error('MQTT packet timeout')); }, timeoutMs);
    const onMessage = (event: MessageEvent) => {
      try {
        const packet = parseMqttPacket(event.data as ArrayBuffer);
        if (match(packet)) { cleanup(); resolve(packet); }
      } catch (error) {
        cleanup();
        reject(error instanceof Error ? error : new Error(String(error)));
      }
    };
    const onError = () => { cleanup(); reject(new Error('MQTT WebSocket error')); };
    const onClose = () => { cleanup(); reject(new Error('MQTT WebSocket closed')); };
    ws.addEventListener('message', onMessage);
    ws.addEventListener('error', onError);
    ws.addEventListener('close', onClose);
  });
}

function randomPacketId(): number {
  const bytes = new Uint8Array(2);
  globalThis.crypto.getRandomValues(bytes);
  return ((bytes[0] << 8) | bytes[1]) || 1;
}

/** 下行 `srvSig` 预映像：`msgId|type|ts`（契约冻结，不得单方改）。 */
export function srvSigPayload(message: Row): string {
  return `${String(message.msgId ?? '')}|${String(message.type ?? '')}|${String(message.ts ?? '')}`;
}

/**
 * 下行签名。缺私钥直接抛错 —— 宁可不发，也不发一条无签名下行（验收 §2 #18）。
 * 预映像缺 `msgId`/`type`/`ts` 时同样拒绝：否则两条不同消息会得到同一预映像 `||`。
 */
export async function applySrvSig(
  payload: Row,
  privateKeyBase64?: string,
  kid?: string,
): Promise<Row> {
  if (!privateKeyBase64) {
    throw new Error('SRV_SIG_PRIVATE_KEY_NOT_CONFIGURED');
  }
  for (const field of ['msgId', 'type', 'ts'] as const) {
    if (payload[field] === undefined || payload[field] === null || payload[field] === '') {
      throw new Error(`SRV_SIG_PREIMAGE_MISSING_${field}`);
    }
  }
  return {
    ...payload,
    kid: kid ?? 'default',
    srvSig: await ed25519SignHex(privateKeyBase64, srvSigPayload(payload)),
  };
}

/** 直接用 MQTT over WSS 发布到 EMQX；每次发布短连接，QoS1 等 PUBACK。 */
export class MqttWsPublisher implements MqttPublisher {
  constructor(
    private readonly url: string,
    private readonly username: string,
    private readonly password: string,
    private readonly privateKeyBase64?: string,
    private readonly kid?: string,
    private readonly timeoutMs = 15000,
  ) {}

  async publish(topic: string, payload: Row, opts: { qos: number; retain: boolean }): Promise<void> {
    if (opts.qos !== 1) {
      throw new Error('MQTT publisher only supports QoS1');
    }
    const message = await applySrvSig(payload, this.privateKeyBase64, this.kid);
    const ws = new WebSocket(this.url, 'mqtt');
    ws.binaryType = 'arraybuffer';
    try {
      await waitOpen(ws, this.timeoutMs);
      const clientId = `cds-${Date.now().toString(36)}-${randomId('p').slice(2, 10)}`;
      ws.send(encodeConnectPacket(clientId, this.username, this.password, 60));
      const connack = await waitPacket(ws, this.timeoutMs, (packet) => packet.type === 2);
      if (connack.returnCode !== 0) {
        throw new Error(`MQTT CONNACK rejected: ${connack.returnCode}`);
      }
      const packetId = randomPacketId();
      ws.send(encodePublishPacket(topic, JSON.stringify(message), packetId));
      await waitPacket(ws, this.timeoutMs, (packet) => packet.type === 4 && packet.packetId === packetId);
    } finally {
      try { ws.close(); } catch { /* already closed */ }
    }
  }
}

/** EMQX HTTP API 认证：Cloud 的 API Key 是 `Basic base64(App ID:App Secret)`，自建版多用 Bearer。 */
export interface EmqxHttpAuth {
  kind: 'basic' | 'bearer';
  header: string;
}

export function emqxHttpAuth(
  appId?: string,
  appSecret?: string,
  token?: string,
): EmqxHttpAuth | null {
  const id = (appId ?? '').trim();
  const secret = (appSecret ?? '').trim();
  if (id && secret) {
    return { kind: 'basic', header: `Basic ${btoa(`${id}:${secret}`)}` };
  }
  const bearer = (token ?? '').trim();
  if (bearer) {
    return { kind: 'bearer', header: `Bearer ${bearer}` };
  }
  return null;
}

/** 容忍 `EMQX_API_URL` 带或不带 `/api/v5`：已带就只补 `/publish`，否则补全整段。 */
export function emqxPublishEndpoint(baseUrl: string): string {
  const trimmed = baseUrl.trim().replace(/\/+$/, '');
  return /\/api\/v5$/.test(trimmed) ? `${trimmed}/publish` : `${trimmed}/api/v5/publish`;
}

/**
 * MQTT 的 PUBACK/PUBREC 原因码约定：`< 0x80` 属成功类（0 = 成功，16 = 无匹配订阅者），
 * `>= 0x80` 才是失败。把 16 当错误会误触发回落，实测已踩过一次。
 */
export function mqttReasonIsError(code: number): boolean {
  return code >= 0x80;
}

/**
 * EMQX HTTP API 发布：一次 HTTPS 往返，broker 受理即返回。
 *
 * 相比 `MqttWsPublisher` 每次发布都重新握手（TLS + CONNECT/CONNACK + PUBLISH/PUBACK
 * 四段往返，实测约 1.5 秒），HTTP 只花一次往返，是「点一下就直接出去」的主要来源。
 * 注意：它不等订阅端 PUBACK，可靠性与 QoS0.5 相当；outbox 仍保证失败可重投。
 */
export class EmqxHttpPublisher implements MqttPublisher {
  constructor(
    private readonly baseUrl: string,
    private readonly auth: EmqxHttpAuth,
    private readonly privateKeyBase64?: string,
    private readonly kid?: string,
    private readonly timeoutMs = 4000,
  ) {}

  async publish(topic: string, payload: Row, opts: { qos: number; retain: boolean }): Promise<void> {
    const message = await applySrvSig(payload, this.privateKeyBase64, this.kid);
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), this.timeoutMs);
    try {
      const response = await fetch(emqxPublishEndpoint(this.baseUrl), {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          authorization: this.auth.header,
        },
        body: JSON.stringify({
          topic,
          payload: JSON.stringify(message),
          qos: opts.qos,
          retain: opts.retain,
        }),
        signal: controller.signal,
      });
      const text = await response.text();
      // 保留一行成功日志：排障时能直接从 `wrangler tail` 看到 EMQX 的真实返回码
      // （200 = 有订阅者、202 = 无匹配订阅者），不用再猜「到底发出去没有」。
      console.log('[cds] emqx http publish', response.status, String(message.msgId), topic);
      if (!response.ok) {
        // 403 + 空响应体 = 网关层拦截（EMQX Cloud 的 API 访问白名单），不是凭据错误，
        // 报错必须区分开，否则会误判成 App ID/Secret 填错而反复换密钥。
        const hint = response.status === 403 && text.trim().length === 0
          ? '（网关拒绝：请检查 EMQX Cloud API 访问白名单是否放行 Cloudflare 出口 IP）'
          : '';
        throw new Error(`EMQX publish failed: HTTP ${response.status}${hint} ${text.slice(0, 200)}`);
      }
      let reasonCode: number | undefined;
      try {
        const parsed = JSON.parse(text) as Row;
        if (typeof parsed.reason_code === 'number') reasonCode = parsed.reason_code;
      } catch {
        // 空体或非 JSON：HTTP 2xx 已表示 broker 受理。
      }
      if (reasonCode !== undefined && mqttReasonIsError(reasonCode)) {
        throw new Error(`EMQX publish rejected: reason_code=${reasonCode}`);
      }
    } finally {
      clearTimeout(timer);
    }
  }
}

/**
 * 主通道失败即切备通道。
 * 重复投递是安全的：同一预览报文沿用同一 `msgId`，屏端 `seen` 去重会吸收第二次。
 */
export class ChainPublisher implements MqttPublisher {
  constructor(
    private readonly primary: MqttPublisher,
    private readonly secondary: MqttPublisher,
  ) {}

  async publish(topic: string, payload: Row, opts: { qos: number; retain: boolean }): Promise<void> {
    try {
      await this.primary.publish(topic, payload, opts);
    } catch (error) {
      console.error('[cds] primary publisher failed, switching to MQTT WSS', error);
      await this.secondary.publish(topic, payload, opts);
    }
  }
}

/** 当前生效的发布通道，供 `/health` 自查；不暴露任何凭据。 */
export function publisherMode(env: Env): 'http+wss' | 'http' | 'wss' | 'none' {
  const apiUrl = (env.EMQX_API_URL ?? '').trim();
  const auth = apiUrl
    ? emqxHttpAuth(env.EMQX_API_APP_ID, env.EMQX_API_APP_SECRET, env.EMQX_API_TOKEN)
    : null;
  const wss = Boolean(env.EMQX_WSS_URL && env.EMQX_USERNAME && env.EMQX_PASSWORD);
  if (auth && wss) return 'http+wss';
  if (auth) return 'http';
  if (wss) return 'wss';
  return 'none';
}

let lastWarmAt = 0;

/**
 * 预热 HTTP API 的出站连接（免费方案下的冷启动缓解，不依赖 Durable Object）。
 *
 * Workers 无法跨请求持有连接，但**同一 isolate 内**可以复用。这里在请求最开始就发起
 * 一次轻量 GET，让 TLS 握手与后续的鉴权、D1 写入并行，而不是等 batch 写完才开始握手；
 * 即便预热请求本身返回 403/404，握手也已完成，后面的 publish 可直接复用该连接。
 * 节流 45 秒，避免每个请求都多打一次 EMQX。
 */
export function warmPublishChannel(
  env: Env,
  waitUntil?: (promise: Promise<unknown>) => void,
): void {
  if (!waitUntil) return;
  const apiUrl = (env.EMQX_API_URL ?? '').trim();
  if (!apiUrl) return;
  const auth = emqxHttpAuth(env.EMQX_API_APP_ID, env.EMQX_API_APP_SECRET, env.EMQX_API_TOKEN);
  if (!auth) return;
  const now = Date.now();
  if (now - lastWarmAt < 45_000) return;
  lastWarmAt = now;
  const warmUrl = emqxPublishEndpoint(apiUrl).replace(/\/publish$/, '/status');
  waitUntil((async () => {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 5000);
    try {
      await fetch(warmUrl, {
        method: 'GET',
        headers: { authorization: auth.header },
        signal: controller.signal,
      });
    } catch {
      // 预热失败不影响业务：真正的 publish 仍会自建连接，失败还有 WSS 兜底。
    } finally {
      clearTimeout(timer);
    }
  })());
}

export function createPublisher(env: Env): MqttPublisher | null {
  const apiUrl = (env.EMQX_API_URL ?? '').trim();
  const auth = apiUrl
    ? emqxHttpAuth(env.EMQX_API_APP_ID, env.EMQX_API_APP_SECRET, env.EMQX_API_TOKEN)
    : null;
  const http = auth
    ? new EmqxHttpPublisher(apiUrl, auth, env.SRV_SIG_PRIVATE_KEY, env.SRV_SIG_KEY_ID)
    : null;

  const wss = env.EMQX_WSS_URL && env.EMQX_USERNAME && env.EMQX_PASSWORD
    ? new MqttWsPublisher(
      env.EMQX_WSS_URL,
      env.EMQX_USERNAME,
      env.EMQX_PASSWORD,
      env.SRV_SIG_PRIVATE_KEY,
      env.SRV_SIG_KEY_ID,
    )
    : null;

  // HTTP 优先（单次往返）；WSS 保留为兜底，避免 API Key 失效时投屏整体中断。
  if (http && wss) return new ChainPublisher(http, wss);
  return http ?? wss;
}

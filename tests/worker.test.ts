import { describe, expect, it } from 'vitest';

import { presignGet, presignPut } from '../worker/lib/r2';
import {
  PBKDF2_MAX_ITERATIONS,
  deviceTokenHash,
  hashPassword,
  pbkdf2Iterations,
  randomToken,
  signJwt,
} from '../worker/lib/auth';
import { ENDPOINTS, endpointKey, missingHandlerKeys } from '../worker/lib/router';
import { hmacSha256Hex } from '../worker/lib/crypto';
import { MemoryStore } from '../worker/lib/store';
import { ContractError, isD1WriteQuotaError } from '../worker/lib/util';
import {
  ChainPublisher,
  createPublisher,
  EmqxHttpPublisher,
  emqxHttpAuth,
  emqxPublishEndpoint,
  encodeConnectPacket,
  encodePublishPacket,
  MqttWsPublisher,
  mqttReasonIsError,
  parseMqttPacket,
  publisherMode,
  type MqttPublisher,
} from '../worker/lib/mqtt';
import { handleRequest, needsPublishWarm, type Env } from '../worker';
import { handlers } from '../worker/handlers';
import { handleScheduled, processOutboxEvent } from '../worker/queue';
import type { Row, TableName } from '../worker/types';

const env: Env = {
  EMQX_TOPIC_PREFIX: 'cds/v1',
  EMQX_HTTP_AUTHN_SECRET: 'callback-secret',
  DEVICE_TOKEN_PEPPER: 'device-pepper',
  CONTROL_CODE_PEPPER: 'code-pepper',
  REFRESH_TOKEN_PEPPER: 'refresh-pepper',
  JWT_ACCESS_SECRET: 'access-secret',
  JWT_REFRESH_SECRET: 'refresh-secret',
  PBKDF2_ITERATIONS: '1000',
  JWT_ACCESS_TTL_SECONDS: '1800',
  JWT_REFRESH_TTL_SECONDS: '604800',
  TERMINAL_CONNECTED_LIMIT: '4',
  CAST_UNDO_TTL_SECONDS: '3',
  R2_ACCOUNT_ID: 'test-account',
  R2_ACCESS_KEY_ID: 'test-access-key',
  R2_SECRET_ACCESS_KEY: 'test-secret-key',
  CF_R2_BUCKET: 'test-bucket',
  BOOTSTRAP_ADMIN_USERNAME: 'root',
  BOOTSTRAP_ADMIN_PASSWORD: 'root-pass',
};

const nowSec = () => Math.floor(Date.now() / 1000);

async function accessToken(username = 'root', role: 'teacher' | 'admin' = 'admin'): Promise<string> {
  return signJwt('access-secret', username, role, 'access', 1800, nowSec());
}

async function seedAdmin(store: MemoryStore, username = 'root'): Promise<void> {
  const salt = randomToken().slice(0, 32);
  const hash = await hashPassword('pass', salt, 1000);
  store.seed('users', [
    {
      username, password_algo: 'pbkdf2-sha256', password_salt: salt, password_hash: hash,
      role: 'admin', status: 'active', display_name: null, created_at: nowSec(),
      updated_at: nowSec(), last_login_at: null, failed_login_count: 0, locked_until: null,
    },
  ]);
}

function request(method: string, path: string, body: Row = {}, headers: Record<string, string> = {}): Request {
  return new Request(`https://cds.test/api/v1${path}`, {
    method,
    headers: { 'content-type': 'application/json', ...headers },
    body: method === 'GET' || method === 'HEAD' ? undefined : JSON.stringify(body),
  });
}

async function call(
  store: MemoryStore,
  method: string,
  path: string,
  body: Row = {},
  auth: 'jwt' | 'device' | 'public' = 'jwt',
  overrides: Env = {},
): Promise<{ status: number; body: Row }> {
  const headers: Record<string, string> = {};
  if (auth === 'jwt') headers.authorization = `Bearer ${await accessToken()}`;
  if (auth === 'device') headers.authorization = 'Device dev-token';
  const response = await handleRequest(request(method, path, body, headers), { ...env, ...overrides }, store);
  const parsed = (await response.json()) as Row;
  return { status: response.status, body: parsed };
}

/** 真实设备上行必须带 dev/sig（strict 模式，验收 §2 #17）：msgId|type|ts 的 HMAC。 */
async function signedUpstream(type: string, body: Row, deviceId = 'dev_001'): Promise<Row> {
  const tokenHash = await deviceTokenHash('device-pepper', 'dev-token');
  const message: Row = {
    msgId: `m-${Math.random().toString(36).slice(2, 10)}`,
    type,
    ts: Date.now(),
    deviceId,
    ...body,
  };
  message.sig = await hmacSha256Hex(tokenHash, `${message.msgId}|${message.type}|${message.ts}`);
  return message;
}

async function seedDevice(store: MemoryStore): Promise<void> {
  store.seed('devices', [
    { device_id: 'dev_001', token_hash: await deviceTokenHash('device-pepper', 'dev-token'), fingerprint: null },
  ]);
}

describe('Worker HTTP shell', () => {
  it('serves a deployment landing page at /', async () => {
    const response = await handleRequest(new Request('https://cds.test/'), env);
    expect(response.status).toBe(200);
    expect(response.headers.get('content-type')).toContain('text/html');
    const html = await response.text();
    expect(html).toContain('Class Display System');
    expect(html).toContain('/api/v1/health');
    expect(html).toContain('V3.0.1');
  });
});

describe('74 endpoint registry', () => {
  it('has a handler for every catalogued endpoint', () => {
    expect(ENDPOINTS).toHaveLength(74);
    expect(missingHandlerKeys(handlers)).toEqual([]);
    expect(endpointKey('GET', '/health')).toBe('GET /health');
  });

  it('never returns 4113 or 3001 across all endpoints', async () => {
    const failures: string[] = [];
    for (const endpoint of ENDPOINTS) {
      const store = new MemoryStore();
      await seedAdmin(store);
      const path = endpoint.path.replace(/\{[^}]+\}/g, 'sample');
      const headers: Record<string, string> = {};
      if (endpoint.auth === 'jwt') headers.authorization = `Bearer ${await accessToken()}`;
      if (endpoint.auth === 'device') {
        await seedDevice(store);
        headers.authorization = 'Device dev-token';
      }
      const url = endpoint.path.startsWith('/internal/')
        ? `https://cds.test${path}`
        : `https://cds.test/api/v1${path}`;
      const response = await handleRequest(
        new Request(url, {
          method: endpoint.method,
          headers: { 'content-type': 'application/json', ...headers },
          body: endpoint.method === 'GET' ? undefined : '{}',
        }),
        env,
        store,
      );
      const payload = (await response.json()) as Row;
      if (payload.code === 4113 || payload.code === 3001) {
        failures.push(`${endpointKey(endpoint.method, endpoint.path)} → ${String(payload.code)} ${String(payload.msg ?? '')}`);
      }
    }
    expect(failures).toEqual([]);
  });
});

describe('Cloudflare R2 SigV4 presign', () => {
  it('produces signed GET / PUT URLs with R2 domain and bounded TTL', async () => {
    const now = new Date('2026-11-30T01:30:00.000Z');
    const put = await presignPut(env, 'standby/sb_1', 300, now);
    const get = await presignGet(env, 'cast/asset_1', 600, now);
    for (const result of [put, get]) {
      const url = new URL(result.url);
      expect(url.hostname).toBe('test-account.r2.cloudflarestorage.com');
      expect(url.searchParams.get('X-Amz-Algorithm')).toBe('AWS4-HMAC-SHA256');
      expect(url.searchParams.get('X-Amz-Signature')).toMatch(/^[0-9a-f]{64}$/);
      expect(url.searchParams.get('X-Amz-Credential')).toContain('test-access-key/20261130/auto/s3/aws4_request');
      expect(url.searchParams.get('X-Amz-SignedHeaders')).toBe('host');
    }
    expect(new URL(put.url).searchParams.get('X-Amz-Expires')).toBe('300');
    expect(new URL(get.url).searchParams.get('X-Amz-Expires')).toBe('600');
    expect(get.url).toContain('/test-bucket/cast/asset_1');
    expect(put.expiresAt).toBe(Math.floor(now.getTime() / 1000) + 300);
  });

  it('matches the AWS SigV4 reference signature (raw-byte derived keys)', async () => {
    const now = new Date('2026-11-30T03:12:44.000Z');
    const result = await presignGet(env, 'praise/local/', 120, now);
    const url = new URL(result.url);
    expect(url.searchParams.get('X-Amz-Signature')).toBe(
      'd4fcd5053f176bf1776703b3b193df62a74f971c510fa1883ca565912b6043bb',
    );
  });

  it('fails closed when R2 credentials are missing', async () => {
    await expect(presignGet({ R2_ACCOUNT_ID: 'account' }, 'cast/a', 60)).rejects.toMatchObject({
      code: 3001,
    });
  });
});

describe('MQTT over WSS publisher', () => {
  it('encodes MQTT 3.1.1 CONNECT with username/password and clean session', () => {
    const packet = encodeConnectPacket('cds-test', 'user', 'pw', 60);
    const text = new TextDecoder().decode(packet);
    expect(packet[0]).toBe(0x10);
    expect(text).toContain('MQTT');
    expect(text).toContain('cds-test');
    expect(text).toContain('user');
    expect(text).toContain('pw');
    // byte 0=fixed header, byte 1=remaining length, bytes 2..7=protocol name
    expect(packet[8]).toBe(4);
    expect(packet[9]).toBe(0xc2);
  });

  it('encodes QoS1 PUBLISH and parses CONNACK / PUBACK', () => {
    const publish = encodePublishPacket('cds/v1/u/u1/cmd', '{"v":1}', 0x1234);
    expect(publish[0]).toBe(0x32);
    expect(new TextDecoder().decode(publish)).toContain('cds/v1/u/u1/cmd');
    expect(parseMqttPacket(new Uint8Array([0x20, 0x02, 0x00, 0x00]))).toMatchObject({
      type: 2, returnCode: 0,
    });
    expect(parseMqttPacket(new Uint8Array([0x40, 0x02, 0x12, 0x34]))).toMatchObject({
      type: 4, packetId: 0x1234,
    });
  });

  it('prefers HTTP API when an EMQX Cloud key is configured and keeps WSS as fallback', () => {
    const chain = createPublisher({
      EMQX_API_URL: 'https://broker.example:8443/api/v5',
      EMQX_API_APP_ID: 'app',
      EMQX_API_APP_SECRET: 'secret',
      EMQX_WSS_URL: 'wss://broker.example/mqtt',
      EMQX_USERNAME: 'u',
      EMQX_PASSWORD: 'p',
      SRV_SIG_PRIVATE_KEY: 'key',
    });
    expect(chain).toBeInstanceOf(ChainPublisher);
  });

  it('uses HTTP API alone when no WSS credentials are present', () => {
    const http = createPublisher({
      EMQX_API_URL: 'https://broker.example:8443/api/v5',
      EMQX_API_APP_ID: 'app',
      EMQX_API_APP_SECRET: 'secret',
      SRV_SIG_PRIVATE_KEY: 'key',
    });
    expect(http).toBeInstanceOf(EmqxHttpPublisher);
  });

  it('falls back to MQTT WSS when the API key is absent', () => {
    const wss = createPublisher({
      EMQX_API_URL: 'https://broker.example:8443/api/v5',
      EMQX_WSS_URL: 'wss://broker.example/mqtt',
      EMQX_USERNAME: 'u',
      EMQX_PASSWORD: 'p',
      SRV_SIG_PRIVATE_KEY: 'key',
    });
    expect(wss).toBeInstanceOf(MqttWsPublisher);
  });

  it('builds Basic auth for Cloud keys and normalizes the publish endpoint', () => {
    const auth = emqxHttpAuth('test-app-id', 'test-app-secret');
    expect(auth?.kind).toBe('basic');
    expect(auth?.header).toBe(`Basic ${btoa('test-app-id:test-app-secret')}`);
    expect(emqxHttpAuth('', '', 'tok')?.header).toBe('Bearer tok');
    expect(emqxHttpAuth('', '', '')).toBeNull();
    // 带 /api/v5 只补 publish；不带走完整路径，避免拼成 /api/v5/api/v5/publish。
    expect(emqxPublishEndpoint('https://h:8443/api/v5')).toBe('https://h:8443/api/v5/publish');
    expect(emqxPublishEndpoint('https://h:8443/api/v5/')).toBe('https://h:8443/api/v5/publish');
    expect(emqxPublishEndpoint('https://h:8443')).toBe('https://h:8443/api/v5/publish');
  });

  it('reports the active publisher channel without leaking credentials', () => {
    const wssCreds = { EMQX_WSS_URL: 'wss://h/mqtt', EMQX_USERNAME: 'u', EMQX_PASSWORD: 'p' };
    const key = { EMQX_API_URL: 'https://h:8443/api/v5', EMQX_API_APP_ID: 'a', EMQX_API_APP_SECRET: 's' };
    expect(publisherMode({ ...key, ...wssCreds })).toBe('http+wss');
    expect(publisherMode(key)).toBe('http');
    expect(publisherMode(wssCreds)).toBe('wss');
    expect(publisherMode({})).toBe('none');
    // 只有 URL 没有密钥时不得声称 HTTP 可用，否则会把「配了一半」误报成正常。
    expect(publisherMode({ EMQX_API_URL: 'https://h:8443/api/v5' })).toBe('none');
  });

  it('treats PUBACK reason code 16 as success, not failure', () => {
    // EMQX 在「无匹配订阅者」时回 reason_code=16；当成错误会白跑一次 WSS 回落。
    expect(mqttReasonIsError(0)).toBe(false);
    expect(mqttReasonIsError(16)).toBe(false);
    expect(mqttReasonIsError(0x80)).toBe(true);
    expect(mqttReasonIsError(135)).toBe(true);
  });

  it('warms the publish channel only for requests that actually enqueue a downlink', () => {
    // 会下发的写请求 → 预热
    expect(needsPublishWarm('POST', '/control/play')).toBe(true);
    expect(needsPublishWarm('POST', '/control/style')).toBe(true);
    expect(needsPublishWarm('POST', '/cast/start')).toBe(true);
    expect(needsPublishWarm('POST', '/standby/commit')).toBe(true);
    expect(needsPublishWarm('POST', '/devices/hello')).toBe(true);
    expect(needsPublishWarm('POST', '/devices/bind-requests/br-1')).toBe(true);
    expect(needsPublishWarm('PUT', '/articles/position')).toBe(true);
    // 不下发的 → 一律跳过，避免给 EMQX 打多余请求
    expect(needsPublishWarm('GET', '/music/list')).toBe(false);
    expect(needsPublishWarm('GET', '/health')).toBe(false);
    expect(needsPublishWarm('GET', '/control/style')).toBe(false);
    expect(needsPublishWarm('POST', '/devices/state/report')).toBe(false);
    expect(needsPublishWarm('POST', '/auth/login')).toBe(false);
    expect(needsPublishWarm('POST', '/standby/presign')).toBe(false);
  });
});

describe('identity, accounts and JWT', () => {
  it('bootstraps the first admin, logs in and rotates refresh tokens', async () => {
    const store = new MemoryStore();
    const login = await call(store, 'POST', '/auth/login', { username: 'root', password: 'root-pass' }, 'public');
    expect(login.status).toBe(200);
    expect(login.body.code).toBe(0);
    const data = login.body.data as Row;
    expect(data.accessTokenExpiresIn).toBe(1800);
    expect(data.refreshTokenExpiresIn).toBe(604800);

    const refresh = await call(store, 'POST', '/auth/refresh', { refreshToken: data.refreshToken }, 'public');
    expect(refresh.body.code).toBe(0);
    const replay = await call(store, 'POST', '/auth/refresh', { refreshToken: data.refreshToken }, 'public');
    expect(replay.body.code).toBe(4108);
    expect(store.snapshot('refresh_tokens')).toHaveLength(2);
  });

  it('rejects wrong passwords with a uniform error and locks after 5 failures', async () => {
    const store = new MemoryStore();
    await seedAdmin(store);
    for (let i = 0; i < 5; i += 1) {
      const result = await call(store, 'POST', '/auth/login', { username: 'root', password: 'wrong' }, 'public');
      expect(result.body.code).toBe(1001);
    }
    const locked = await call(store, 'POST', '/auth/login', { username: 'root', password: 'pass' }, 'public');
    expect(locked.body.code).toBe(4094);
  });

  it('protects the last admin and supports account CRUD', async () => {
    const store = new MemoryStore();
    await seedAdmin(store);
    const created = await call(store, 'POST', '/accounts', { username: 'teacher1', password: 'pw', role: 'teacher' });
    expect(created.body.code).toBe(0);
    const list = await call(store, 'GET', '/accounts');
    const rows = (list.body.data as Row).rows as Row[];
    expect(rows).toHaveLength(2);
    expect(rows[0].password_hash).toBeUndefined();

    const removed = await call(store, 'DELETE', '/accounts/root');
    expect(removed.body.code).toBe(4102);
    const deleted = await call(store, 'DELETE', '/accounts/teacher1');
    expect(deleted.body.code).toBe(0);
  });
});

describe('device takeover and control codes', () => {
  it('binds via pending → approve, enforces 4 connected terminals and rotate revokes', async () => {
    const store = new MemoryStore();
    await seedAdmin(store);
    await seedDevice(store);
    const codeRow = await call(store, 'GET', '/control-code');
    const code = String((codeRow.body.data as Row).code);
    expect(code).toMatch(/^\d{6}$/);
    expect(store.snapshot('control_codes')[0].code).toBeUndefined(); // 只存 hash，不存明文

    const pending = await call(store, 'POST', '/devices/bind', { code }, 'device');
    expect((pending.body.data as Row).state).toBe('pending');
    const requestId = String((pending.body.data as Row).requestId);

    const approved = await call(store, 'POST', `/devices/bind-requests/${requestId}`, { action: 'approve' });
    expect((approved.body.data as Row).state).toBe('bound');
    expect(store.snapshot('outbox_events').some((row) => row.event_type === 'mqtt.publish')).toBe(true);

    const rotated = await call(store, 'POST', '/control-code/rotate');
    expect((rotated.body.data as Row).revokedCount).toBe(1);
    expect(String(store.snapshot('device_bindings')[0].revoked_at)).not.toBe('null');
  });

  it('returns 4092 with a uniform message for an invalid code', async () => {
    const store = new MemoryStore();
    await seedDevice(store);
    const result = await call(store, 'POST', '/devices/bind', { code: '000000' }, 'device');
    expect(result.body.code).toBe(4092);
    expect(result.body.msg).toBe('控制码不对，或这台屏暂时不能接管');
  });

  it('tracks online / connected / bound separately', async () => {
    const store = new MemoryStore();
    await seedAdmin(store);
    store.seed('device_bindings', [
      { device_id: 'dev_001', user_id: 'root', bound_at: nowSec(), revoked_at: null, updated_at: nowSec() },
    ]);
    store.seed('device_presence', [
      { device_id: 'dev_001', user_id: 'root', online: 1, last_seen_at: nowSec(), updated_at: nowSec() },
    ]);
    const list = await call(store, 'GET', '/devices/list');
    const row = ((list.body.data as Row).rows as Row[])[0];
    expect(row.online).toBe(true);
    expect(row.connected).toBe(true);
  });
});

describe('content contracts', () => {
  it('keeps three preselection scenes and rejects invalid ones', async () => {
    const store = new MemoryStore();
    await seedAdmin(store);
    for (const scene of ['music', 'article', 'cast']) {
      const put = await call(store, 'PUT', `/preselections/${scene}`, {
        items: [{ itemId: `${scene}-1`, itemType: scene === 'cast' ? 'text' : 'song', payload: {} }],
      });
      expect(put.body.code).toBe(0);
    }
    expect(await call(store, 'GET', '/preselections/music').then((r) => (r.body.data as Row).items)).toHaveLength(1);
    const invalid = await call(store, 'GET', '/preselections/bible');
    expect(invalid.body.code).toBe(4106);
    const badCast = await call(store, 'PUT', '/preselections/cast', { items: [{ itemId: 'x', itemType: 'image' }] });
    expect(badCast.body.code).toBe(2001);
  });

  it('supports 3-second undo and rejects expired tokens', async () => {
    const store = new MemoryStore();
    await seedAdmin(store);
    const started = await call(store, 'POST', '/cast/start', {
      contentType: 'text', content: '板书内容', to: 'dev_001',
    });
    const castId = String((started.body.data as Row).castId);
    expect(started.body.code).toBe(0);
    const undone = await call(store, 'POST', '/cast/undo', { castId });
    expect(undone.body.code).toBe(0);
    const repeat = await call(store, 'POST', '/cast/undo', { castId });
    expect(repeat.body.code).toBe(4103);

    const started2 = await call(store, 'POST', '/cast/start', {
      contentType: 'text', content: '第二条', to: 'dev_001',
    });
    const castId2 = String((started2.body.data as Row).castId);
    await store.update('cast_undo', { cast_id: castId2 }, { expires_at: nowSec() - 1 });
    const expired = await call(store, 'POST', '/cast/undo', { castId: castId2 });
    expect(expired.body.code).toBe(4103);
  });

  it('filters delisted songs on sync and enforces optimistic locking', async () => {
    const store = new MemoryStore();
    await seedAdmin(store);
    store.seed('music_items', [
      { id: 's1', source_id: 'ext-1', title: '歌一', lyric: '', lyric_timing: null, timing_updated_at: 0, source_state: 'delisted' },
      { id: 's2', source_id: 'ext-2', title: '歌二', lyric: '', lyric_timing: null, timing_updated_at: 0, source_state: 'active' },
    ]);
    const sync = await call(store, 'POST', '/admin/music/sync', {
      items: [{ sourceId: 'ext-1', title: '歌一' }, { sourceId: 'ext-2', title: '歌二', lyric: '新词' }],
    });
    expect((sync.body.data as Row).created).toBe(0);
    expect((sync.body.data as Row).skipped).toBe(1);
    expect(store.snapshot('music_items').find((row) => row.id === 's1')?.source_state).toBe('delisted');
    expect(store.snapshot('music_items').find((row) => row.id === 's2')?.lyric).toBe('新词');

    const write = await call(store, 'PUT', '/music/items/s2/lyric-timing', { timing: [{ t: 0 }], baseUpdatedAt: 0 });
    expect(write.body.code).toBe(0);
    const conflict = await call(store, 'PUT', '/music/items/s2/lyric-timing', { timing: [{ t: 1 }], baseUpdatedAt: 0 });
    expect(conflict.body.code).toBe(4098);
  });

  it('steps within a section, normalizes legacy pageMap and replays hello', async () => {
    const store = new MemoryStore();
    await seedAdmin(store);
    await seedDevice(store);
    store.seed('device_bindings', [
      { device_id: 'dev_001', user_id: 'root', bound_at: nowSec(), revoked_at: null, updated_at: nowSec() },
    ]);
    await call(store, 'POST', '/control/article/navigate', { volumeId: 1, chapterSn: 1, verseSn: 1, subCount: 3 });
    const stepped = await call(store, 'POST', '/control/article/step', { dir: 'next' });
    expect(stepped.body.code).toBe(0);
    expect(((stepped.body.data as Row).article as Row).subPage).toBe(2);

    const legacyPageMap = {
      anchor: { verseSn: 1, charOffset: 0 }, unit: 'page', pageIndex: 1, pageCount: 1,
      sectionIndex: 1, sectionCount: 1, viewLines: 5,
    };
    const reportBody = await signedUpstream('state.report', { pageMap: legacyPageMap });
    const report = await call(store, 'POST', '/devices/state/report', reportBody, 'device');
    expect(report.body.code).toBe(0);
    const snapshotRow = store.snapshot('scene_snapshot')[0];
    const displayState = (JSON.parse(String(snapshotRow.payload_json)) as Row).displayState as Row;
    expect((displayState.pageMap as Row).subCount).toBe(1);

    const hello = await call(store, 'POST', '/devices/hello', await signedUpstream('device.hello', { reason: 'reconnect' }), 'device');
    expect(hello.body.code).toBe(0);
  });

  it('blocks music during article/cast scene', async () => {
    const store = new MemoryStore();
    await seedAdmin(store);
    await call(store, 'POST', '/control/article/navigate', { volumeId: 1, chapterSn: 1, verseSn: 1 });
    const blocked = await call(store, 'POST', '/control/play', { musicId: 's1' });
    expect(blocked.body.code).toBe(4096);
  });
});

describe('outbox and cron', () => {
  const seedEvent = (store: MemoryStore, id: string, attempts = 0): void => {
    store.seed('outbox_events', [
      {
        id, aggregate: 'scene', aggregate_id: 'root', event_type: 'mqtt.publish',
        payload_json: JSON.stringify({
          topic: 'cds/v1/u/root/cmd', qos: 1, retain: false,
          message: { v: 1, msgId: 'm-1', ts: 1, type: 'player.play', to: '*', payload: {} },
          msgId: 'm-1',
        }),
        dedupe_key: `dedupe-${id}`, state: 'pending', attempts,
        next_at: nowSec() - 1, last_error: null, created_at: nowSec(), updated_at: nowSec(),
      },
    ]);
  };

  it('publishes idempotently and marks the event done', async () => {
    const store = new MemoryStore();
    seedEvent(store, 'o1');
    const published: string[] = [];
    const publisher: MqttPublisher = {
      publish: async (topic) => { published.push(topic); },
    };
    expect(await processOutboxEvent({ id: 'o1' }, env, store, publisher)).toBe('done');
    expect(published).toEqual(['cds/v1/u/root/cmd']);
    expect(store.snapshot('outbox_events')[0].state).toBe('done');
    expect(await processOutboxEvent({ id: 'o1' }, env, store, publisher)).toBe('invalid');
  });

  it('retries with backoff and dead-letters with an audit record', async () => {
    const store = new MemoryStore();
    seedEvent(store, 'o2', 7);
    expect(await processOutboxEvent({ id: 'o2' }, env, store, null)).toBe('dead');
    const row = store.snapshot('outbox_events')[0];
    expect(row.state).toBe('dead');
    expect(row.last_error).toBe('mqtt_publisher_not_configured');
    expect(store.snapshot('audit_log').some((entry) => entry.action === 'outbox.dead_letter')).toBe(true);
  });

  it('cleans expired cast_undo tokens and logs reconciliation', async () => {
    const store = new MemoryStore();
    store.seed('cast_undo', [
      { cast_id: 'c1', user_id: 'root', device_id: 'dev_001', previous_scene: 'standby', previous_payload_json: '{}', expires_at: nowSec() - 10, used_at: null },
    ]);
    const result = await handleScheduled(env, store, null);
    expect(result.cleaned).toBe(1);
    expect(store.snapshot('cast_undo')).toHaveLength(0);
    expect(store.snapshot('audit_log').some((entry) => entry.action === 'outbox.reconcile')).toBe(true);
  });
});

// 回归：Cloudflare Workers 的 PBKDF2 100000 次硬上限曾让线上首管理员引导全部 3001。
describe('PBKDF2 platform ceiling (login 3001 regression)', () => {
  it('clamps over-limit configuration to the Cloudflare Workers maximum', () => {
    expect(PBKDF2_MAX_ITERATIONS).toBe(100_000);
    expect(pbkdf2Iterations({ ...env, PBKDF2_ITERATIONS: '210000' })).toBe(100_000);
    expect(pbkdf2Iterations({ ...env, PBKDF2_ITERATIONS: '1000' })).toBe(1000);
    expect(pbkdf2Iterations({})).toBe(100_000);
  });

  it('derives the same hash when a caller passes an over-limit iteration count', async () => {
    const salt = randomToken().slice(0, 32);
    const capped = await hashPassword('Admin@138237', salt, 210000);
    const expected = await hashPassword('Admin@138237', salt, PBKDF2_MAX_ITERATIONS);
    expect(capped).toBe(expected);
    expect(capped).toHaveLength(64);
  });
});

// 回归：单条 outbox 异常不得让 Cron 整轮对账静默消失（线上曾连续数小时无审计）。
describe('Cron reconciliation resilience', () => {
  it('writes the reconcile audit even when an outbox event throws', async () => {
    class FlakyStore extends MemoryStore {
      async get(table: TableName, where: Row): Promise<Row | null> {
        if (table === 'outbox_events') {
          throw new Error('simulated D1 failure');
        }
        return super.get(table, where);
      }
    }
    const store = new FlakyStore();
    store.seed('outbox_events', [
      {
        id: 'o-flaky', aggregate: 'scene', aggregate_id: 'root', event_type: 'mqtt.publish',
        payload_json: '{}', dedupe_key: 'dedupe-o-flaky', state: 'pending', attempts: 0,
        next_at: nowSec() - 1, last_error: null, created_at: nowSec(), updated_at: nowSec(),
      },
    ]);
    const result = await handleScheduled(env, store, null);
    expect(result.failed).toBe(1);
    expect(result.retried).toBe(1);
    const reconcile = store.snapshot('audit_log').find((entry) => entry.action === 'outbox.reconcile');
    expect(reconcile).toBeDefined();
    expect(String(reconcile?.detail_json)).toContain('"failed":1');
  });
});

// 回归：D1 免费版「账号级每日写入行数」耗尽（100000 行/日）曾让登录写库全失败，
// 却被兜底成无信息量的 3001，且 Cron 每分钟白写审计进一步消耗额度。
const D1_QUOTA_MESSAGE =
  "D1_ERROR: Your account has exceeded D1's free tier daily row write limit. " +
  'Upgrade to a paid plan or wait until tomorrow (midnight UTC) to continue.';

describe('D1 free-tier daily write quota', () => {
  it('classifies only the daily-write-limit error, not other failures', () => {
    expect(isD1WriteQuotaError(new Error(D1_QUOTA_MESSAGE))).toBe(true);
    expect(isD1WriteQuotaError(D1_QUOTA_MESSAGE)).toBe(true);
    expect(isD1WriteQuotaError(new Error('simulated D1 failure'))).toBe(false);
    expect(isD1WriteQuotaError(new ContractError(1001))).toBe(false);
    expect(isD1WriteQuotaError(null)).toBe(false);
  });

  it('returns an actionable 3001 with a diagnostic header when login writes are quota-blocked', async () => {
    class QuotaStore extends MemoryStore {
      async batch(): Promise<void> {
        throw new Error(D1_QUOTA_MESSAGE);
      }
    }
    const response = await handleRequest(
      request('POST', '/auth/login', { username: 'root', password: 'root-pass' }),
      env,
      new QuotaStore(),
    );
    expect(response.status).toBe(500);
    expect(response.headers.get('x-cds-diagnostic')).toBe('d1_daily_write_quota_exceeded');
    const body = (await response.json()) as Row;
    expect(body.code).toBe(3001);
    expect(String(body.msg)).toContain('配额');
    expect(String(body.msg)).toContain('UTC 00:00');
    expect(Number(response.headers.get('retry-after'))).toBeGreaterThan(0);
  });

  it('reports real dataset counts from the store on the public health probe', async () => {
    const store = new MemoryStore();
    store.seed('books', [{ id: 1 }, { id: 2 }]);
    store.seed('verses', [{ id: 1 }, { id: 2 }, { id: 3 }]);
    store.seed('music_items', [{ id: 'm1' }]);
    store.seed('import_issues', [{ id: 1 }]);
    const response = await handleRequest(
      new Request('https://cds.test/api/v1/health'),
      env,
      store,
    );
    expect(response.status).toBe(200);
    const body = (await response.json()) as Row;
    const data = body.data as Row;
    expect(data.endpointCount).toBe(74);
    expect(data.dataset).toEqual({ books: 2, verses: 3, musicItems: 1, importIssues: 1 });
  });

  it('does not write a reconcile audit on an idle cron tick', async () => {
    const store = new MemoryStore();
    const result = await handleScheduled(env, store, null);
    expect(result.retried).toBe(0);
    expect(result.failed).toBe(0);
    expect(result.quotaExceeded).toBe(false);
    expect(store.snapshot('audit_log')).toHaveLength(0);
  });

  it('short-circuits a cron tick without writing when the quota is exhausted', async () => {
    class QuotaStore extends MemoryStore {
      async batch(): Promise<void> {
        throw new Error(D1_QUOTA_MESSAGE);
      }
    }
    const store = new QuotaStore();
    store.seed('outbox_events', [
      {
        id: 'o-quota', aggregate: 'scene', aggregate_id: 'root', event_type: 'mqtt.publish',
        payload_json: '{}', dedupe_key: 'dedupe-o-quota', state: 'pending', attempts: 0,
        next_at: nowSec() - 1, last_error: null, created_at: nowSec(), updated_at: nowSec(),
      },
    ]);
    const result = await handleScheduled(env, store, null);
    expect(result.quotaExceeded).toBe(true);
    expect(result.failed).toBeGreaterThan(0);
    expect(store.snapshot('audit_log')).toHaveLength(0);
  });
});

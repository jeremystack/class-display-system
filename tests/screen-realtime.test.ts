import { generateKeyPairSync } from 'node:crypto';
import { describe, expect, it } from 'vitest';

import { deviceTokenHash } from '../worker/lib/auth';
import { applySrvSig } from '../worker/lib/mqtt';
import { MemoryStore } from '../worker/lib/store';
import { verifySrvSigMessage } from '../src/lib/srv-sig';
import type { Row } from '../worker/types';
import { handleRequest, type Env } from '../worker';

const nowSec = (): number => Math.floor(Date.now() / 1000);

const { publicKey, privateKey } = generateKeyPairSync('ed25519');
const privateKeyBase64 = privateKey.export({ format: 'der', type: 'pkcs8' }).toString('base64');
// raw Ed25519 公钥 = SPKI 末尾 32 字节；屏端只认这个形状（crypto.subtle.importKey('raw')）。
const spki = publicKey.export({ format: 'der', type: 'spki' });
const publicKeyBase64 = Buffer.from(spki.subarray(spki.length - 32)).toString('base64');

const baseEnv: Env = {
  EMQX_TOPIC_PREFIX: 'cds/v1-stage',
  EMQX_USERNAME: 'worker-publisher',
  EMQX_PASSWORD: 'worker-publisher-pass',
  EMQX_WSS_URL: 'wss://broker.example:8084/mqtt',
  EMQX_SCREEN_USERNAME: 'screen-subscriber',
  EMQX_SCREEN_PASSWORD: 'screen-subscriber-pass',
  SRV_SIG_PRIVATE_KEY: privateKeyBase64,
  SRV_SIG_PUBLIC_KEY: publicKeyBase64,
  SRV_SIG_KEY_ID: 'k-2026-12',
  DEVICE_TOKEN_PEPPER: 'device-pepper',
  CONTROL_CODE_PEPPER: 'code-pepper',
  REFRESH_TOKEN_PEPPER: 'refresh-pepper',
  JWT_ACCESS_SECRET: 'access-secret',
  JWT_REFRESH_SECRET: 'refresh-secret',
  PBKDF2_ITERATIONS: '1000',
  TERMINAL_CONNECTED_LIMIT: '4',
};

function request(method: string, path: string, headers: Record<string, string> = {}): Request {
  return new Request(`https://cds.test/api/v1${path}`, {
    method,
    headers: { 'content-type': 'application/json', ...headers },
  });
}

async function seed(store: MemoryStore, options: { bound?: boolean } = {}): Promise<void> {
  store.seed('users', [{
    username: 'root', password_algo: 'pbkdf2-sha256', password_salt: 'salt', password_hash: 'hash',
    role: 'admin', status: 'active', display_name: null, created_at: nowSec(),
    updated_at: nowSec(), last_login_at: null, failed_login_count: 0, locked_until: null,
  }]);
  store.seed('devices', [{
    device_id: 'dev_001', token_hash: await deviceTokenHash('device-pepper', 'dev-token'), fingerprint: null,
  }]);
  if (options.bound) {
    store.seed('device_bindings', [{
      device_id: 'dev_001', user_id: 'root', bound_at: nowSec(), revoked_at: null, updated_at: nowSec(),
    }]);
  }
}

async function devicesMe(store: MemoryStore, env: Env = baseEnv): Promise<Row> {
  const response = await handleRequest(request('GET', '/devices/me', { authorization: 'Device dev-token' }), env, store);
  return ((await response.json()) as Row).data as Row;
}

describe('屏端 srvSig 验签（CO-002 §2）', () => {
  const message: Row = {
    v: 1, msgId: 'm-100', ts: 1763350000000, type: 'player.play', to: 'dev_001',
    payload: { musicId: 'song-1' },
  };

  it('服务端私钥签名 → 屏端公钥验签通过', async () => {
    const signed = await applySrvSig(message, privateKeyBase64, 'k-2026-12');
    const result = await verifySrvSigMessage(signed, { publicKey: publicKeyBase64, kid: 'k-2026-12' });
    expect(result).toEqual({ ok: true, reason: 'ok' });
  });

  it('篡改 ts / msgId 后签名失效，屏端拒收', async () => {
    const signed = await applySrvSig(message, privateKeyBase64, 'k-2026-12');
    expect(await verifySrvSigMessage({ ...signed, ts: Number(signed.ts) + 1 }, { publicKey: publicKeyBase64, kid: 'k-2026-12' }))
      .toEqual({ ok: false, reason: 'bad_signature' });
    expect(await verifySrvSigMessage({ ...signed, msgId: 'm-101' }, { publicKey: publicKeyBase64, kid: 'k-2026-12' }))
      .toEqual({ ok: false, reason: 'bad_signature' });
  });

  it('缺签名 / kid 不匹配 / 无公钥 一律拒收，不降级放行', async () => {
    const signed = await applySrvSig(message, privateKeyBase64, 'k-2026-12');
    const unsigned: Row = { ...signed };
    delete unsigned.srvSig;
    expect(await verifySrvSigMessage(unsigned, { publicKey: publicKeyBase64, kid: 'k-2026-12' }))
      .toEqual({ ok: false, reason: 'missing_signature' });

    expect(await verifySrvSigMessage(signed, { publicKey: publicKeyBase64, kid: 'k-old' }))
      .toEqual({ ok: false, reason: 'kid_mismatch' });
    expect(await verifySrvSigMessage(signed, { publicKey: null, kid: 'k-2026-12' }))
      .toEqual({ ok: false, reason: 'public_key_missing' });
  });

  it('登记 R-15：预映像不含 payload，替换载荷后签名仍通过（须 V3.1 修）', async () => {
    const signed = await applySrvSig(message, privateKeyBase64, 'k-2026-12');
    const tampered = { ...signed, payload: { musicId: 'song-2' } };
    expect(await verifySrvSigMessage(tampered, { publicKey: publicKeyBase64, kid: 'k-2026-12' }))
      .toEqual({ ok: true, reason: 'ok' });
  });
});

describe('GET /devices/me 下发实时通道配置', () => {
  it('已绑定：下发隔离前缀主题、屏端专用账号与公钥，不下发 Worker 发布账号', async () => {
    const store = new MemoryStore();
    await seed(store, { bound: true });
    const data = await devicesMe(store);
    expect(data.state).toBe('bound');
    const realtime = data.realtime as Row;
    expect(realtime).toBeTruthy();
    expect(realtime.topicPrefix).toBe('cds/v1-stage');
    expect(realtime.subscribe).toEqual([
      'cds/v1-stage/u/root/cmd',
      'cds/v1-stage/d/dev_001/bind',
    ]);
    expect(realtime.username).toBe('screen-subscriber');
    expect(realtime.username).not.toBe(baseEnv.EMQX_USERNAME);
    expect(realtime.password).not.toBe(baseEnv.EMQX_PASSWORD);
    // clientId 必须等于 deviceId：ACL 的 ${clientid} 是整段替换，加前缀会让
    // `{prefix}/d/${clientid}/bind` 匹配不到真实主题，绑定快照就只能退化成 `d/+/bind`。
    expect(realtime.clientId).toBe('dev_001');
    expect(realtime.scope).toBe('shared-prefix');
    const sig = realtime.srvSig as Row;
    expect(sig.alg).toBe('Ed25519');
    expect(sig.kid).toBe('k-2026-12');
    expect(sig.publicKey).toBe(publicKeyBase64);
    expect(sig.preimage).toBe('msgId|type|ts');
  });

  it('未绑定：只订阅自己的绑定快照，拿不到其它用户的 cmd 主题', async () => {
    const store = new MemoryStore();
    await seed(store);
    const data = await devicesMe(store);
    expect(data.state).toBe('unbound');
    const realtime = data.realtime as Row;
    expect(realtime.subscribe).toEqual(['cds/v1-stage/d/dev_001/bind']);
  });

  it('缺公钥或屏端凭据时 fail-closed：不下发通道并说明原因', async () => {
    const store = new MemoryStore();
    await seed(store, { bound: true });

    const noKey = await devicesMe(store, { ...baseEnv, SRV_SIG_PUBLIC_KEY: undefined } as Env);
    expect(noKey.realtime).toBeNull();
    expect(String(noKey.realtimeReason)).toContain('SRV_SIG_PUBLIC_KEY');

    const noCredential = await devicesMe(store, { ...baseEnv, EMQX_SCREEN_PASSWORD: undefined } as Env);
    expect(noCredential.realtime).toBeNull();
    expect(String(noCredential.realtimeReason)).toContain('EMQX_SCREEN');

    const badPrefix = await devicesMe(store, { ...baseEnv, EMQX_TOPIC_PREFIX: 'cds/#' } as Env);
    expect(badPrefix.realtime).toBeNull();
    expect(String(badPrefix.realtimeReason)).toContain('EMQX_TOPIC_PREFIX');
  });
});

describe('isolation 前缀下发不随 Worker 默认值漂移', () => {
  it('health 与 /devices/me 使用同一前缀来源', async () => {
    const store = new MemoryStore();
    await seed(store, { bound: true });
    const health = await handleRequest(request('GET', '/health'), baseEnv, store);
    const healthData = ((await health.json()) as Row).data as Row;
    const me = await devicesMe(store);
    expect(healthData.topicPrefix).toBe((me.realtime as Row).topicPrefix);
    expect(healthData.topicIsolated).toBe(true);
  });
});

import { generateKeyPairSync } from 'node:crypto';
import { describe, expect, it } from 'vitest';

import { deviceTokenHash } from '../worker/lib/auth';
import { applySrvSig, buildDownlink, devSigMode, srvSigPayload, verifyDevSig } from '../worker/lib/mqtt';
import { MemoryStore } from '../worker/lib/store';
import {
  DEFAULT_TOPIC_PREFIX,
  TopicPrefixError,
  inspectTopicPrefix,
  topicFor,
  topicPrefix,
} from '../worker/lib/topic';
import type { Ctx, Env, Row } from '../worker/types';
import { handleRequest, type Env as WorkerEnv } from '../worker';

const baseEnv: Env = {
  EMQX_TOPIC_PREFIX: 'cds/v1',
  EMQX_USERNAME: 'mqtt-user',
  EMQX_PASSWORD: 'mqtt-pass',
  DEVICE_TOKEN_PEPPER: 'device-pepper',
  CONTROL_CODE_PEPPER: 'code-pepper',
  REFRESH_TOKEN_PEPPER: 'refresh-pepper',
  JWT_ACCESS_SECRET: 'access-secret',
  JWT_REFRESH_SECRET: 'refresh-secret',
  PBKDF2_ITERATIONS: '1000',
} as Env;

function ctxFor(store: MemoryStore, env: Partial<Env> = {}, body: Row = {}): Ctx {
  return {
    env: { ...baseEnv, ...env } as Env,
    store,
    body,
    nowSec: Math.floor(Date.now() / 1000),
  } as unknown as Ctx;
}

async function seedDevice(store: MemoryStore, deviceId = 'dev_001', token = 'dev-token'): Promise<string> {
  const tokenHash = await deviceTokenHash('device-pepper', token);
  store.seed('devices', [{ device_id: deviceId, token_hash: tokenHash, fingerprint: null }]);
  return tokenHash;
}

async function devSig(tokenHash: string, message: Row): Promise<string> {
  const { hmacSha256Hex } = await import('../worker/lib/crypto');
  return hmacSha256Hex(tokenHash, `${message.msgId}|${message.type}|${message.ts}`);
}

describe('topic 前缀与隔离（CO-002 §2）', () => {
  it('空值回落默认前缀，尾斜杠归一', () => {
    expect(topicPrefix({} as Env)).toBe(DEFAULT_TOPIC_PREFIX);
    expect(topicPrefix({ EMQX_TOPIC_PREFIX: '  ' } as Env)).toBe(DEFAULT_TOPIC_PREFIX);
    expect(topicPrefix({ EMQX_TOPIC_PREFIX: 'cds/v1/' } as Env)).toBe('cds/v1');
    expect(topicPrefix({ EMQX_TOPIC_PREFIX: 'cds/v1-stage' } as Env)).toBe('cds/v1-stage');
  });

  it('通配符 / 空段 / 首斜杠一律 fail-closed', () => {
    for (const bad of ['cds/#', 'cds/v1/+', 'cds//v1', '/cds/v1', 'cds v1', 'cds/v1&x']) {
      expect(() => topicPrefix({ EMQX_TOPIC_PREFIX: bad } as Env)).toThrow(TopicPrefixError);
    }
  });

  it('隔离前缀可被识别，非法前缀在 health 侧不抛错而是显式报错', () => {
    expect(inspectTopicPrefix({ EMQX_TOPIC_PREFIX: 'cds/v1' } as Env))
      .toEqual({ prefix: 'cds/v1', isolated: false, error: null });
    expect(inspectTopicPrefix({ EMQX_TOPIC_PREFIX: 'cds/v1-stage' } as Env))
      .toEqual({ prefix: 'cds/v1-stage', isolated: true, error: null });
    const bad = inspectTopicPrefix({ EMQX_TOPIC_PREFIX: 'cds/#' } as Env);
    expect(bad.prefix).toBeNull();
    expect(bad.error).toContain('EMQX_TOPIC_PREFIX_INVALID');
  });

  it('主题段禁止分隔符，避免改写整棵主题树', () => {
    expect(() => topicFor.userCmd('cds/v1', 'u1/cmd/../x')).toThrow(TopicPrefixError);
    expect(() => topicFor.deviceBind('cds/v1', 'dev+')).toThrow(TopicPrefixError);
    expect(topicFor.userCmd('cds/v1', 'u_001')).toBe('cds/v1/u/u_001/cmd');
    expect(topicFor.deviceBind('cds/v1', 'dev_001')).toBe('cds/v1/d/dev_001/bind');
  });

  it('下行主题随隔离前缀走，绑定快照 retain 且不带 to', () => {
    const store = new MemoryStore();
    const ctx = ctxFor(store, { EMQX_TOPIC_PREFIX: 'cds/v1-stage' });
    const cmd = buildDownlink(ctx, 'u_001', 'article.step', 'dev_001', { dir: 'next' });
    expect(cmd.topic).toBe('cds/v1-stage/u/u_001/cmd');
    expect(cmd.retain).toBe(false);
    expect(cmd.message.to).toBe('dev_001');

    const bind = buildDownlink(ctx, 'u_001', 'device.bindState', 'dev_001', { state: 'bound' }, { bindSnapshotDeviceId: 'dev_001' });
    expect(bind.topic).toBe('cds/v1-stage/d/dev_001/bind');
    expect(bind.retain).toBe(true);
    expect(bind.message.to).toBeUndefined();
  });

  it('非法前缀时拒绝构造下行，而不是发到未知层级', () => {
    const store = new MemoryStore();
    const ctx = ctxFor(store, { EMQX_TOPIC_PREFIX: 'cds/#' });
    expect(() => buildDownlink(ctx, 'u_001', 'article.step', 'dev_001', {})).toThrow(TopicPrefixError);
  });
});

describe('dev/sig 上行验签（验收 §2 #17）', () => {
  it('默认 strict：缺签名直接拒绝', async () => {
    const store = new MemoryStore();
    await seedDevice(store);
    const ctx = ctxFor(store);
    const result = await verifyDevSig(ctx, 'dev_001', { msgId: 'd-1', type: 'state.report', ts: 1 });
    expect(devSigMode(ctx.env)).toBe('strict');
    expect(result).toEqual({ ok: false, reason: 'missing', mode: 'strict' });
  });

  it('optional 模式必须显式配置，才允许缺签名（仅隔离联调）', async () => {
    const store = new MemoryStore();
    await seedDevice(store);
    const ctx = ctxFor(store, { DEV_SIG_MODE: 'optional' });
    const result = await verifyDevSig(ctx, 'dev_001', { msgId: 'd-1', type: 'state.report', ts: 1 });
    expect(result).toEqual({ ok: true, reason: 'ok', mode: 'optional' });
  });

  it('正确签名通过，篡改 ts 或 type 后失败', async () => {
    const store = new MemoryStore();
    const tokenHash = await seedDevice(store);
    const ctx = ctxFor(store);
    const message: Row = { msgId: 'd-1', type: 'state.report', ts: 1763350000000 };
    message.sig = await devSig(tokenHash, message);
    expect((await verifyDevSig(ctx, 'dev_001', message)).ok).toBe(true);

    const tampered = { ...message, ts: 1763350000001 };
    expect(await verifyDevSig(ctx, 'dev_001', tampered)).toEqual({ ok: false, reason: 'mismatch', mode: 'strict' });

    const retyped = { ...message, type: 'device.hello' };
    expect(await verifyDevSig(ctx, 'dev_001', retyped)).toEqual({ ok: false, reason: 'mismatch', mode: 'strict' });
  });

  it('未知设备、设备不匹配均拒绝', async () => {
    const store = new MemoryStore();
    const tokenHash = await seedDevice(store);
    const ctx = ctxFor(store);
    const message: Row = { msgId: 'd-1', type: 'state.report', ts: 1 };
    message.sig = await devSig(tokenHash, message);
    expect(await verifyDevSig(ctx, 'dev_404', message)).toEqual({ ok: false, reason: 'unknown_device', mode: 'strict' });
    expect(await verifyDevSig(ctx, 'dev_001', { ...message, deviceId: 'dev_002' }))
      .toEqual({ ok: false, reason: 'device_mismatch', mode: 'strict' });
  });

  it('HTTP 层缺签名返回 4015（REST 映射 1001，machine=signature_invalid）', async () => {
    const store = new MemoryStore();
    await seedDevice(store);
    const env = { ...baseEnv } as unknown as WorkerEnv;
    const response = await handleRequest(
      new Request('https://cds.test/api/v1/devices/state/report', {
        method: 'POST',
        headers: { 'content-type': 'application/json', authorization: 'Device dev-token' },
        body: JSON.stringify({ msgId: 'd-1', ts: 1, type: 'state.report', pageMap: {} }),
      }),
      env,
      store,
    );
    const payload = (await response.json()) as Row;
    expect(response.status).toBe(401);
    expect(payload.code).toBe(1001);
    expect(payload.error).toBe('signature_invalid');
  });
});

describe('srvSig 下行签名（验收 §2 #18）', () => {
  const { publicKey, privateKey } = generateKeyPairSync('ed25519');
  const privateKeyBase64 = privateKey.export({ format: 'der', type: 'pkcs8' }).toString('base64');
  const spki = publicKey.export({ format: 'der', type: 'spki' });

  async function verifyHex(hex: string, data: string): Promise<boolean> {
    const key = await crypto.subtle.importKey('spki', spki, { name: 'Ed25519' }, false, ['verify']);
    const bytes = Uint8Array.from(hex.match(/.{2}/g) ?? [], (pair) => parseInt(pair, 16));
    return crypto.subtle.verify('Ed25519', key, bytes, new TextEncoder().encode(data));
  }

  it('用 Worker 私钥签名，显示端公钥可验证；kid 随包下发', async () => {
    const message: Row = { v: 1, msgId: 'm-1', ts: 1763350000000, type: 'article.step', to: 'dev_001', payload: { dir: 'next' } };
    const signed = await applySrvSig(message, privateKeyBase64, 'k-2026-11');
    expect(signed.kid).toBe('k-2026-11');
    expect(String(signed.srvSig)).toMatch(/^[0-9a-f]{128}$/);
    expect(await verifyHex(String(signed.srvSig), srvSigPayload(signed))).toBe(true);
  });

  it('缺私钥不签发，宁可不发也不发未签名下行', async () => {
    await expect(applySrvSig({ msgId: 'm-1', ts: 1, type: 'article.step' }, undefined)).rejects.toThrow('SRV_SIG_PRIVATE_KEY_NOT_CONFIGURED');
  });

  it('预映像字段缺失时拒绝签名，避免退化成 "||" 歧义', async () => {
    await expect(applySrvSig({ ts: 1, type: 'article.step' }, privateKeyBase64)).rejects.toThrow('SRV_SIG_PREIMAGE_MISSING_msgId');
    await expect(applySrvSig({ msgId: 'm', ts: 1 }, privateKeyBase64)).rejects.toThrow('SRV_SIG_PREIMAGE_MISSING_type');
    await expect(applySrvSig({ msgId: 'm', type: 'x' }, privateKeyBase64)).rejects.toThrow('SRV_SIG_PREIMAGE_MISSING_ts');
  });

  it('登记 R-15：预映像只覆盖 msgId|type|ts，改 payload 后签名仍有效', async () => {
    const message: Row = { v: 1, msgId: 'm-2', ts: 1763350000000, type: 'article.step', to: 'dev_001', payload: { dir: 'next' } };
    const signed = await applySrvSig(message, privateKeyBase64);
    const tampered: Row = { ...signed, payload: { dir: 'prev' }, to: 'dev_999' };
    // 契约冻结的预映像不含 payload / to / topic ⇒ 共享口令者可截获合法下行后替换载荷重放。
    expect(await verifyHex(String(tampered.srvSig), srvSigPayload(tampered))).toBe(true);
  });
});

describe('health 暴露签名与隔离配置（不回显密钥）', () => {
  it('输出 devSigMode / topicIsolated / srvSigConfigured，且不含私钥原文', async () => {
    const env = {
      ...baseEnv,
      EMQX_TOPIC_PREFIX: 'cds/v1-stage',
      DEV_SIG_MODE: 'strict',
      SRV_SIG_PRIVATE_KEY: 'top-secret-key-material',
      SRV_SIG_KEY_ID: 'k-2026-11',
    } as unknown as WorkerEnv;
    const response = await handleRequest(new Request('https://cds.test/api/v1/health'), env, new MemoryStore());
    const text = await response.text();
    const payload = JSON.parse(text) as Row;
    const data = payload.data as Row;
    expect(data.topicPrefix).toBe('cds/v1-stage');
    expect(data.topicIsolated).toBe(true);
    expect(data.devSigMode).toBe('strict');
    expect(data.srvSigConfigured).toBe(true);
    expect(data.srvSigKid).toBe('k-2026-11');
    expect(text).not.toContain('top-secret-key-material');
  });
});

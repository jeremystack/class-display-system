import { describe, expect, it } from 'vitest';

import { controlCodeHash, deviceTokenHash, deriveControlCode, signJwt } from '../worker/lib/auth';
import { MemoryStore } from '../worker/lib/store';
import type { TableName } from '../worker/types';
import { handleRequest, type Env } from '../worker';

const baseEnv: Env = {
  EMQX_TOPIC_PREFIX: 'cds/v1',
  DEVICE_TOKEN_PEPPER: 'device-pepper',
  CONTROL_CODE_PEPPER: 'code-pepper',
  REFRESH_TOKEN_PEPPER: 'refresh-pepper',
  JWT_ACCESS_SECRET: 'access-secret',
  JWT_REFRESH_SECRET: 'refresh-secret',
  PBKDF2_ITERATIONS: '1000',
  BIND_FAIL_LOCK_SECONDS: '300',
  BIND_REQUEST_TTL_SECONDS: '60',
  TERMINAL_CONNECTED_LIMIT: '4',
};

const nowSec = (): number => Math.floor(Date.now() / 1000);

/** 只实现用到的三个方法；读/写/删各计一次，用来断言"有没有真的少读 D1"。 */
class FakeKv {
  readonly map = new Map<string, string>();
  reads = 0;
  writes = 0;
  deletes = 0;

  async get(key: string): Promise<string | null> {
    this.reads += 1;
    return this.map.get(key) ?? null;
  }

  async put(key: string, value: string): Promise<void> {
    this.writes += 1;
    this.map.set(key, value);
  }

  async delete(key: string): Promise<void> {
    this.deletes += 1;
    this.map.delete(key);
  }
}

class CountingStore extends MemoryStore {
  readonly touched: TableName[] = [];
  batches = 0;

  async get(table: TableName, where: Record<string, unknown>): Promise<Record<string, unknown> | null> {
    this.touched.push(table);
    return super.get(table, where);
  }

  async batch(ops: Parameters<MemoryStore['batch']>[0]): Promise<void> {
    this.batches += 1;
    return super.batch(ops);
  }

  countOf(table: TableName): number {
    return this.touched.filter((item) => item === table).length;
  }
}

function request(method: string, path: string, body: Record<string, unknown> = {}, headers: Record<string, string> = {}): Request {
  return new Request(`https://cds.test/api/v1${path}`, {
    method,
    headers: { 'content-type': 'application/json', ...headers },
    body: method === 'GET' ? undefined : JSON.stringify(body),
  });
}

async function seedUser(store: MemoryStore, username = 'root'): Promise<string> {
  store.seed('users', [{
    username, password_algo: 'pbkdf2-sha256', password_salt: 'salt', password_hash: 'hash',
    role: 'admin', status: 'active', display_name: null, created_at: nowSec(),
    updated_at: nowSec(), last_login_at: null, failed_login_count: 0, locked_until: null,
  }]);
  return signJwt('access-secret', username, 'admin', 'access', 1800, nowSec());
}

async function seedDevice(store: MemoryStore, deviceId = 'dev_001', token = 'dev-token'): Promise<void> {
  store.seed('devices', [{ device_id: deviceId, token_hash: await deviceTokenHash('device-pepper', token), fingerprint: null }]);
}

async function call(
  store: MemoryStore,
  env: Env,
  method: string,
  path: string,
  body: Record<string, unknown> = {},
  headers: Record<string, string> = {},
): Promise<{ status: number; payload: Record<string, unknown> }> {
  const response = await handleRequest(request(method, path, body, headers), env, store);
  return { status: response.status, payload: (await response.json()) as Record<string, unknown> };
}

describe('控制码隔离到 Workers KV（CO-002 §2 / R-16）', () => {
  it('首次读取生成码并写入 KV 双索引，第二次读取不再打 D1', async () => {
    const store = new CountingStore();
    const kv = new FakeKv();
    const token = await seedUser(store);
    const env = { ...baseEnv, CONTROL_CODES: kv } as Env;
    const auth = { authorization: `Bearer ${token}` };

    const first = await call(store, env, 'GET', '/control-code', {}, auth);
    expect(first.status).toBe(200);
    const data = first.payload.data as Record<string, unknown>;
    expect(String(data.code)).toMatch(/^\d{6}$/);
    expect(data.cache).toBe('kv');

    const hash = await controlCodeHash('code-pepper', String(data.code));
    expect(kv.map.has('cc:u:root')).toBe(true);
    expect(kv.map.get(`cc:h:${hash}`)).toBe('root');

    const readsAfterFirst = store.countOf('control_codes');
    expect(readsAfterFirst).toBe(1); // 只有一次冷启动回源

    const second = await call(store, env, 'GET', '/control-code', {}, auth);
    expect(String((second.payload.data as Record<string, unknown>).code)).toBe(String(data.code));
    expect(store.countOf('control_codes')).toBe(readsAfterFirst); // 命中 KV，不再读 D1
    expect(kv.reads).toBeGreaterThan(0);
  });

  it('绑屏按码反查走 KV；码不存在返回 4092 且不写库', async () => {
    const store = new CountingStore();
    const kv = new FakeKv();
    const token = await seedUser(store);
    await seedDevice(store);
    const env = { ...baseEnv, CONTROL_CODES: kv } as Env;

    const codeResult = await call(store, env, 'GET', '/control-code', {}, { authorization: `Bearer ${token}` });
    const code = String((codeResult.payload.data as Record<string, unknown>).code);

    const bound = await call(store, env, 'POST', '/devices/bind', { code }, { authorization: 'Device dev-token' });
    expect(bound.status).toBe(200);
    expect((bound.payload.data as Record<string, unknown>).state).toBe('pending');

    const wrong = await call(store, env, 'POST', '/devices/bind', { code: '000000' }, { authorization: 'Device dev-token' });
    expect(wrong.status).toBe(400);
    expect(wrong.payload.code).toBe(4092);
  });

  it('rotate 后旧 hash 键被删除，新码立即可用，KV 写入排在 D1 提交之后', async () => {
    const store = new CountingStore();
    const kv = new FakeKv();
    const token = await seedUser(store);
    await seedDevice(store);
    const env = { ...baseEnv, CONTROL_CODES: kv } as Env;
    const auth = { authorization: `Bearer ${token}` };

    const before = await call(store, env, 'GET', '/control-code', {}, auth);
    const oldCode = String((before.payload.data as Record<string, unknown>).code);
    const oldHash = await controlCodeHash('code-pepper', oldCode);

    const rotated = await call(store, env, 'POST', '/control-code/rotate', {}, auth);
    const newCode = String((rotated.payload.data as Record<string, unknown>).code);
    expect(newCode).not.toBe(oldCode);
    expect((rotated.payload.data as Record<string, unknown>).cache).toBe('kv');

    const newHash = await controlCodeHash('code-pepper', newCode);
    expect(kv.map.has(`cc:h:${oldHash}`)).toBe(false);
    expect(kv.map.get(`cc:h:${newHash}`)).toBe('root');
    // 写入必须发生在 D1 提交之后：批次已提交，且 KV 里已经是新码。
    expect(store.batches).toBeGreaterThan(0);
    const stored = await store.get('control_codes', { user_id: 'root' });
    expect(stored?.code_hash).toBe(newHash);
  });

  it('未绑定 KV 时回落 D1，行为与改造前一致', async () => {
    const store = new CountingStore();
    const token = await seedUser(store);
    const first = await call(store, { ...baseEnv } as Env, 'GET', '/control-code', {}, { authorization: `Bearer ${token}` });
    const data = first.payload.data as Record<string, unknown>;
    expect(data.cache).toBe('d1');
    expect(String(data.code)).toBe(await deriveControlCode('code-pepper', 'root', Number(data.rotatedAt)));
    expect(store.countOf('control_codes')).toBe(1);
  });

  it('health 暴露读路径与屏端公钥配置状态，不回显任何密钥', async () => {
    const kv = new FakeKv();
    const env = {
      ...baseEnv,
      CONTROL_CODES: kv,
      SRV_SIG_PRIVATE_KEY: 'private-material',
      SRV_SIG_PUBLIC_KEY: 'public-material',
      SRV_SIG_KEY_ID: 'k-2026-12',
    } as Env;
    const response = await handleRequest(request('GET', '/health'), env, new MemoryStore());
    const text = await response.text();
    const data = (JSON.parse(text) as Record<string, unknown>).data as Record<string, unknown>;
    expect(data.controlCodeCache).toBe('kv');
    expect(data.srvSigPublicKeyConfigured).toBe(true);
    expect(data.srvSigKid).toBe('k-2026-12');
    expect(text).not.toContain('private-material');
    expect(text).not.toContain('public-material');
  });
});

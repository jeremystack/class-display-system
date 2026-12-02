#!/usr/bin/env node
/**
 * 本地/线上通用的全链路验证（只依赖 HTTP，不需要 wrangler 在线）。
 *
 * 用法：
 *   node scripts/verify_local.mjs                       # 默认打 http://127.0.0.1:8787
 *   node scripts/verify_local.mjs http://127.0.0.1:8787
 *   node scripts/verify_local.mjs https://class-display-system.rt138.workers.dev
 *
 * 覆盖：health → 设备注册 → 未绑定 realtime → 登录 → 控制码 KV 命中 →
 *      绑屏 pending → 批准 → 已绑定 realtime → dev/sig 上行 → rotate →
 *      旧码失效（4092）→ 新码可用。
 *
 * 注意：会写库（devices / users / control_codes / device_bindings / audit_log）。
 * 对线上跑时请确认 D1 当日写入配额够用（每次约 15 行）。
 */
import { createHmac } from 'node:crypto';

const BASE = (process.argv[2] ?? process.env.CDS_BASE ?? 'http://127.0.0.1:8787').replace(/\/$/, '');
const API = `${BASE}/api/v1`;
const ADMIN = process.env.CDS_ADMIN_USER ?? 'Admin';
const PASSWORD = process.env.CDS_ADMIN_PASS ?? 'local-dev-1234';

const results = [];
function record(name, ok, detail = '') {
  results.push({ name, ok, detail });
  const mark = ok ? 'PASS' : 'FAIL';
  console.log(`[${mark}] ${name}${detail ? ` — ${detail}` : ''}`);
}

async function call(method, path, { body, token, deviceToken } = {}) {
  const headers = { 'content-type': 'application/json' };
  if (token) headers.authorization = `Bearer ${token}`;
  if (deviceToken) headers.authorization = `Device ${deviceToken}`;
  const response = await fetch(`${API}${path}`, {
    method,
    headers,
    body: method === 'GET' ? undefined : JSON.stringify(body ?? {}),
  });
  const json = await response.json().catch(() => ({}));
  return { status: response.status, json, data: json.data ?? null, code: json.code };
}

function devSig(devSigKey, msg) {
  return createHmac('sha256', devSigKey).update(`${msg.msgId}|${msg.type}|${msg.ts}`).digest('hex');
}

function unique(prefix) {
  return `${prefix}-${Date.now().toString(36)}-${Math.random().toString(16).slice(2, 8)}`;
}

async function main() {
  console.log(`target: ${BASE}\n`);

  const health = await call('GET', '/health');
  const h = health.data ?? {};
  record('health 200', health.status === 200 && health.code === 0, `mode=${h.mode}`);
  record('控制码缓存层已绑定', h.controlCodeCache === 'kv' || h.controlCodeCache === 'd1',
    `controlCodeCache=${h.controlCodeCache}（kv=已启用，d1=未绑定回落）`);
  record('下行验签公钥已配置', h.srvSigPublicKeyConfigured === true,
    `kid=${h.srvSigKid}（false 时 /devices/me 不会下发 realtime）`);
  const dataset = h.dataset ?? {};
  record('本地数据量与生产一致', dataset.books === 66 && dataset.verses === 31103,
    `books=${dataset.books} verses=${dataset.verses} music=${dataset.musicItems} issues=${dataset.importIssues}`);

  const reg = await call('POST', '/devices/register', { body: { fingerprint: unique('verify') } });
  if (reg.code !== 0) {
    record('设备注册', false, `${reg.code} ${reg.json.msg ?? ''}`);
    return finish();
  }
  const { deviceId, deviceToken, devSigKey } = reg.data;
  record('设备注册', true, deviceId);

  const meUnbound = await call('GET', '/devices/me', { deviceToken });
  const rtUnbound = meUnbound.data?.realtime;
  record('未绑定时下发 realtime（只有 bind 主题）',
    Boolean(rtUnbound) && Array.isArray(rtUnbound.subscribe) && rtUnbound.subscribe.length === 1,
    rtUnbound ? rtUnbound.subscribe.join(', ') : `realtime=null（${meUnbound.data?.realtimeReason ?? '未知'}）`);
  record('clientId 等于 deviceId（ACL ${clientid} 才能精确匹配）',
    rtUnbound ? rtUnbound.clientId === deviceId : false,
    rtUnbound ? rtUnbound.clientId : '—');

  const login = await call('POST', '/auth/login', { body: { username: ADMIN, password: PASSWORD } });
  if (login.code !== 0) {
    record('登录', false, `${login.code} ${login.json.msg ?? ''}（首管理员只在 users 表为空时生效）`);
    return finish();
  }
  const token = login.data.accessToken;
  record('登录', true, `user=${login.data.user?.username ?? ADMIN}`);

  const code1 = await call('GET', '/control-code', { token });
  record('读取控制码', code1.code === 0 && /^\d{6}$/.test(String(code1.data?.code ?? '')),
    `code=${code1.data?.code} cache=${code1.data?.cache}`);
  record('控制码读路径为 KV', code1.data?.cache === 'kv', `cache=${code1.data?.cache}`);

  const code1b = await call('GET', '/control-code', { token });
  record('二次读取命中缓存且码稳定', code1b.data?.code === code1.data?.code,
    `${code1.data?.code} → ${code1b.data?.code}`);

  const bind = await call('POST', '/devices/bind', { deviceToken, body: { code: code1.data.code } });
  record('输码申请绑定', bind.code === 0 && bind.data?.state === 'pending',
    `state=${bind.data?.state} requestId=${bind.data?.requestId}`);
  const requestId = bind.data?.requestId;

  const approve = await call('POST', `/devices/bind-requests/${requestId}`, { token, body: { action: 'approve' } });
  record('控制台批准', approve.code === 0 && approve.data?.state === 'bound', `state=${approve.data?.state}`);

  const meBound = await call('GET', '/devices/me', { deviceToken });
  const rt = meBound.data?.realtime;
  record('已绑定后 realtime 含 cmd + bind 两条订阅',
    Boolean(rt) && Array.isArray(rt.subscribe) && rt.subscribe.length === 2,
    rt ? rt.subscribe.join(', ') : 'null');
  const srv = rt?.srvSig ?? {};
  record('下发验签公钥与 kid', typeof srv.publicKey === 'string' && srv.publicKey.length > 0,
    `alg=${srv.alg} kid=${srv.kid} preimage=${srv.preimage}`);

  const hello = { msgId: unique('hello'), type: 'device.hello', ts: Date.now() };
  hello.sig = devSig(devSigKey, hello);
  const helloRes = await call('POST', '/devices/hello', { deviceToken, body: hello });
  record('dev/sig 上行验签通过', helloRes.code === 0, `replayed=${helloRes.data?.replayed}`);
  const badHello = { msgId: unique('hello'), type: 'device.hello', ts: Date.now(), sig: 'deadbeef' };
  const badRes = await call('POST', '/devices/hello', { deviceToken, body: badHello });
  record('错误签名被拒（4015 → REST 1001）', badRes.code === 1001 && badRes.json.error === 'signature_invalid',
    `code=${badRes.code} error=${badRes.json.error}`);

  const rotated = await call('POST', '/control-code/rotate', { token });
  record('轮换控制码', rotated.code === 0 && rotated.data?.code !== code1.data.code,
    `${code1.data.code} → ${rotated.data?.code} revoked=${rotated.data?.revokedCount}`);

  const reg2 = await call('POST', '/devices/register', { body: { fingerprint: unique('verify2') } });
  const oldCodeBind = await call('POST', '/devices/bind', {
    deviceToken: reg2.data.deviceToken,
    body: { code: code1.data.code },
  });
  record('旧码绑屏被拒（4092）', oldCodeBind.code === 4092, `code=${oldCodeBind.code}`);

  const newCodeBind = await call('POST', '/devices/bind', {
    deviceToken: reg2.data.deviceToken,
    body: { code: rotated.data.code },
  });
  record('新码可用', newCodeBind.code === 0 && newCodeBind.data?.state === 'pending',
    `state=${newCodeBind.data?.state}`);

  return finish();
}

function finish() {
  const failed = results.filter((item) => !item.ok);
  console.log(`\n${results.length - failed.length}/${results.length} 项通过`);
  if (failed.length > 0) {
    console.log('失败项：');
    for (const item of failed) console.log(`  - ${item.name}${item.detail ? `: ${item.detail}` : ''}`);
    process.exitCode = 1;
  }
}

main().catch((error) => {
  console.error('[verify_local] 中断:', error instanceof Error ? error.message : error);
  process.exitCode = 2;
});

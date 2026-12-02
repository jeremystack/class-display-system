import { PAGE_MAP_FIELDS } from '../../src/lib/contracts';
import type { Ctx, Row } from '../types';
import {
  controlCodeHash,
  deriveControlCode,
  deviceTokenHash,
  randomToken,
} from '../lib/auth';
import {
  connectedLimit,
  countConnected,
  requireDevice,
  requireJwt,
  resolveDeviceUser,
} from '../lib/context';
import { hmacSha256Hex } from '../lib/crypto';
import {
  controlCodeCacheMode,
  loadControlCode,
  lookupUserByCodeHash,
  scheduleControlCodeCache,
} from '../lib/control-code-cache';
import { enqueueDownlink, verifyDevSig } from '../lib/mqtt';
import { presignGet } from '../lib/r2';
import type { HandlerMap } from '../lib/router';
import { inspectTopicPrefix, topicFor } from '../lib/topic';
import { assertNotLocked, clearFailures, recordFailure } from '../lib/ratelimit';
import { buildReplay, readSnapshot, updateDisplayState } from '../lib/scene';
import { asNumber, asRow, asString, envInt, envStr, fail, failMqtt, randomId, requireFields } from '../lib/util';

const pepperOf = (ctx: Ctx): string => envStr(ctx.env, 'CONTROL_CODE_PEPPER', 'dev-code-pepper');
const devicePepperOf = (ctx: Ctx): string => envStr(ctx.env, 'DEVICE_TOKEN_PEPPER', 'dev-device-pepper');

/** 控制码由 userId + rotatedAt 确定性派生，服务端只存 code_hash。 */
export async function ensureControlCode(
  ctx: Ctx,
  userId: string,
): Promise<{ code: string; entry: { rotatedAt: number; createdAt: number; codeHash: string } | null }> {
  const pepper = pepperOf(ctx);
  const cached = await loadControlCode(ctx, userId);
  const rotatedAt = Number(cached?.rotatedAt ?? ctx.nowSec);
  const code = await deriveControlCode(pepper, userId, rotatedAt);
  const hash = await controlCodeHash(pepper, code);
  if (!cached || cached.codeHash !== hash) {
    const entry = {
      userId,
      codeHash: hash,
      rotatedAt,
      createdAt: Number(cached?.createdAt ?? rotatedAt),
    };
    ctx.ops.push({
      op: 'replace',
      table: 'control_codes',
      key: { user_id: userId },
      row: { user_id: userId, code_hash: hash, created_at: entry.createdAt, rotated_at: rotatedAt },
    });
    // KV 镜像排在 D1 提交之后，避免缓存出现"新码已生效、库还是旧码"的分叉。
    scheduleControlCodeCache(ctx, entry, cached?.codeHash ?? null);
    return { code, entry };
  }
  return { code, entry: cached };
}

async function userIdForCode(ctx: Ctx, code: string): Promise<string | null> {
  const hash = await controlCodeHash(pepperOf(ctx), code);
  return lookupUserByCodeHash(ctx, hash);
}

async function bindSnapshot(
  ctx: Ctx,
  deviceId: string,
  userId: string,
  state: 'bound' | 'revoked',
  reason: string,
): Promise<void> {
  await enqueueDownlink(
    ctx,
    userId,
    'device.bindState',
    deviceId,
    { state, userId, deviceId, reason },
    `bind.${state}:${deviceId}:${ctx.nowSec}:${randomId('b')}`,
    { bindSnapshotDeviceId: deviceId },
  );
}

async function issueDeviceCredential(
  ctx: Ctx,
  deviceId: string,
  userId: string | null,
  fingerprint: string | null,
): Promise<{ token: string; tokenHash: string }> {
  const token = randomToken();
  const tokenHash = await deviceTokenHash(devicePepperOf(ctx), token);
  const existing = await ctx.store.get('devices', { device_id: deviceId });
  if (existing) {
    ctx.ops.push({ op: 'update', table: 'devices', where: { device_id: deviceId }, patch: { token_hash: tokenHash } });
  } else {
    ctx.ops.push({
      op: 'insert',
      table: 'devices',
      row: {
        device_id: deviceId, token_hash: tokenHash, fingerprint,
        client_type: 'display', device_name: null, created_at: ctx.nowSec, last_seen_at: ctx.nowSec,
      },
    });
  }
  ctx.ops.push({
    op: 'replace',
    table: 'device_presence',
    key: { device_id: deviceId },
    row: {
      device_id: deviceId, user_id: userId, online: 0,
      broker_session_id: null, last_seen_at: ctx.nowSec, updated_at: ctx.nowSec,
    },
  });
  return { token, tokenHash };
}

/**
 * 屏端实时通道配置（MQTT over WSS）+ 下行验签公钥。
 *
 * 三条硬约束：
 * 1. **没有公钥就不下发通道**：屏端必须能验 `srvSig`，拿不到公钥时连上去等于裸奔，
 *    因此这里 fail-closed 返回 null，并在 `realtime.reason` 说明缺哪一项。
 * 2. **只下发屏端专用账号**（`EMQX_SCREEN_*`），绝不下发 Worker 的发布账号 ——
 *    发布账号能往任意主题写，落到教室设备上等于把广播权交出去。
 * 3. 共享口令环境的残余风险（可监听同前缀主题）属 CO-002 R-14，用 `scope` 显式暴露，
 *    不靠"没写出来"假装不存在。
 */
function screenRealtimeConfig(ctx: Ctx, deviceId: string, userId: string | null): Row | null {
  const prefix = inspectTopicPrefix(ctx.env);
  if (!prefix.prefix) {
    return null;
  }
  const wssUrl = ctx.env.EMQX_WSS_URL ?? '';
  const username = ctx.env.EMQX_SCREEN_USERNAME ?? '';
  const password = ctx.env.EMQX_SCREEN_PASSWORD ?? '';
  const publicKey = ctx.env.SRV_SIG_PUBLIC_KEY ?? '';
  if (!wssUrl || !username || !password || !publicKey) {
    return null;
  }
  const subscribe = [topicFor.deviceBind(prefix.prefix, deviceId)];
  if (userId) {
    subscribe.unshift(topicFor.userCmd(prefix.prefix, userId));
  }
  return {
    wssUrl,
    username,
    password,
    // clientId **必须等于 deviceId**（不能加 `screen-` 之类前缀）：
    // EMQX ACL 的 `${clientid}` 是整段替换，前缀会让 `{prefix}/d/${clientid}/bind`
    // 变成 `.../d/screen-dev_x/bind`，永远匹配不到真实主题 `.../d/dev_x/bind`。
    // 去掉前缀后，绑定快照那条 ACL 可以精确到单台屏，不必写成 `d/+/bind`。
    clientId: deviceId,
    topicPrefix: prefix.prefix,
    subscribe,
    scope: 'shared-prefix',
    srvSig: {
      alg: 'Ed25519',
      kid: ctx.env.SRV_SIG_KEY_ID ?? 'default',
      publicKey,
      // 预映像冻结为 msgId|type|ts；屏端必须逐字复用，不能自己拼别的字段。
      preimage: 'msgId|type|ts',
      required: true,
    },
  };
}

/** 通道不可用时的可执行原因，避免页面只显示一个空对象。 */
function realtimeUnavailableReason(ctx: Ctx): string | null {
  if (!ctx.env.EMQX_WSS_URL) return 'EMQX_WSS_URL 未配置';
  if (!ctx.env.EMQX_SCREEN_USERNAME || !ctx.env.EMQX_SCREEN_PASSWORD) {
    return '屏端 MQTT 凭据未配置（EMQX_SCREEN_USERNAME / EMQX_SCREEN_PASSWORD）';
  }
  if (!ctx.env.SRV_SIG_PUBLIC_KEY) return 'SRV_SIG_PUBLIC_KEY 未配置，屏端无法验签';
  const prefix = inspectTopicPrefix(ctx.env);
  if (!prefix.prefix) return `EMQX_TOPIC_PREFIX 非法：${prefix.error ?? 'unknown'}`;
  return null;
}

/** 通道 + 原因一起返回：可用时 reason 为 null，不可用时让页面能直接显示缺哪一项。 */
function realtimeField(ctx: Ctx, deviceId: string, userId: string | null): Row {
  const realtime = screenRealtimeConfig(ctx, deviceId, userId);
  return { realtime, realtimeReason: realtime ? null : realtimeUnavailableReason(ctx) };
}

function normalizePageMap(raw: unknown): Row | null {  if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) {
    return null;
  }
  const row = { ...(raw as Row) };
  const missing = PAGE_MAP_FIELDS.slice(0, 7).filter((field) => row[field] === undefined);
  if (missing.length > 0) {
    return null;
  }
  if (row.subPage === undefined) row.subPage = 1;
  if (row.subCount === undefined) row.subCount = 1;
  if (row.src === undefined) row.src = 'display';
  if (asNumber(row.subPage, 0) < 1 || asNumber(row.subCount, 0) < 1) {
    return null;
  }
  if (row.src !== 'display' && row.src !== 'screen') {
    return null;
  }
  return row;
}

export const handlers: HandlerMap = {
  'POST /devices/register': async (ctx) => {
    const fingerprint = asString(ctx.body.fingerprint) || null;
    const subject = fingerprint ?? ctx.request.headers.get('cf-connecting-ip') ?? 'anonymous';
    await assertNotLocked(ctx, {
      scope: 'register', subject, maxFailures: 3, windowSeconds: 60, lockSeconds: 60,
    });
    const deviceId = randomId('dev');
    const { token, tokenHash } = await issueDeviceCredential(ctx, deviceId, null, fingerprint);
    ctx.audit('device.register', 'devices', deviceId);
    // devSigKey 是 dev/sig 的 HMAC 密钥（= devices.token_hash，契约 §6）。
    // 它的持有权限等价于 deviceToken，不引入额外授权面；缺它设备无法实现上行验签。
    return { data: { deviceId, deviceToken: token, devSigKey: tokenHash, devSigAlg: 'HMAC-SHA256', fingerprint } };
  },

  'POST /devices/bind': async (ctx) => {
    requireFields(ctx.body, ['code']);
    const deviceId = requireDevice(ctx);
    const code = asString(ctx.body.code);
    const lockSeconds = envInt(ctx.env, 'BIND_FAIL_LOCK_SECONDS', 300);
    await assertNotLocked(ctx, {
      scope: 'bind', subject: deviceId, maxFailures: 5, windowSeconds: lockSeconds, lockSeconds,
    });
    const userId = await userIdForCode(ctx, code);
    if (!userId) {
      await recordFailure(ctx, {
        scope: 'bind', subject: deviceId, maxFailures: 5, windowSeconds: lockSeconds, lockSeconds,
      });
      fail(4092);
    }
    const binding = await ctx.store.get('device_bindings', { device_id: deviceId });
    if (binding && (binding.revoked_at === null || binding.revoked_at === undefined)) {
      if (String(binding.user_id) !== userId) {
        fail(4091);
      }
      await clearFailures(ctx, 'bind', deviceId);
      return { data: { state: 'bound', userId, boundAt: binding.bound_at } };
    }
    if ((await countConnected(ctx, userId)) >= connectedLimit(ctx)) {
      fail(4100);
    }
    const requestId = randomId('req');
    const ttl = envInt(ctx.env, 'BIND_REQUEST_TTL_SECONDS', 60);
    ctx.ops.push({ op: 'remove', table: 'device_bind_requests', where: { device_id: deviceId, status: 'pending' } });
    ctx.ops.push({
      op: 'insert',
      table: 'device_bind_requests',
      row: {
        request_id: requestId, device_id: deviceId, user_id: userId,
        requested_at: ctx.nowSec, expires_at: ctx.nowSec + ttl, status: 'pending',
        decided_at: null, decided_by: null,
        ip: ctx.request.headers.get('cf-connecting-ip'), ua: ctx.request.headers.get('user-agent'),
      },
    });
    ctx.audit('bind.request', 'device_bind_requests', requestId, { deviceId });
    await clearFailures(ctx, 'bind', deviceId);
    return { data: { state: 'pending', requestId, expiresAt: ctx.nowSec + ttl } };
  },

  'GET /devices/bind-requests': async (ctx) => {
    const userId = requireJwt(ctx);
    const rows = await ctx.store.list('device_bind_requests', { user_id: userId, status: 'pending' });
    return {
      data: {
        rows: rows.filter((row) => Number(row.expires_at) > ctx.nowSec).map((row) => ({
          requestId: row.request_id, deviceId: row.device_id,
          requestedAt: row.requested_at, expiresAt: row.expires_at,
        })),
      },
    };
  },

  'POST /devices/bind-requests/{requestId}': async (ctx) => {
    const username = requireJwt(ctx);
    const action = asString(ctx.body.action);
    if (action !== 'approve' && action !== 'deny') {
      fail(2001, 'action 只能是 approve 或 deny');
    }
    const request = await ctx.store.get('device_bind_requests', { request_id: ctx.params.requestId });
    if (!request || String(request.user_id) !== username || Number(request.expires_at) <= ctx.nowSec || request.status === 'expired') {
      fail(4105);
    }
    if (request.status !== 'pending') {
      fail(4112);
    }
    const deviceId = String(request.device_id);
    if (action === 'deny') {
      ctx.ops.push({
        op: 'update', table: 'device_bind_requests', where: { request_id: ctx.params.requestId },
        patch: { status: 'denied', decided_at: ctx.nowSec, decided_by: username },
      });
      ctx.audit('bind.deny', 'device_bind_requests', String(request.request_id), { deviceId });
      return { data: { state: 'denied', requestId: request.request_id } };
    }
    if ((await countConnected(ctx, username)) >= connectedLimit(ctx)) {
      fail(4100);
    }
    ctx.ops.push({
      op: 'update', table: 'device_bind_requests', where: { request_id: ctx.params.requestId },
      patch: { status: 'approved', decided_at: ctx.nowSec, decided_by: username },
    });
    ctx.ops.push({
      op: 'replace', table: 'device_bindings', key: { device_id: deviceId },
      row: { device_id: deviceId, user_id: username, bound_at: ctx.nowSec, revoked_at: null, updated_at: ctx.nowSec },
    });
    ctx.ops.push({
      op: 'update', table: 'device_presence', where: { device_id: deviceId },
      patch: { user_id: username, updated_at: ctx.nowSec },
    });
    ctx.ops.push({
      op: 'insert', table: 'device_bind_events',
      row: {
        user_id: username, device_id: deviceId, kind: 'approve',
        detail_json: JSON.stringify({ requestId: request.request_id }), created_at: ctx.nowSec,
      },
    });
    ctx.audit('bind.approve', 'device_bindings', deviceId);
    await bindSnapshot(ctx, deviceId, username, 'bound', 'approved');
    return { data: { state: 'bound', userId: username, boundAt: ctx.nowSec } };
  },

  'GET /devices/me': async (ctx) => {
    const deviceId = requireDevice(ctx);
    const device = await ctx.store.get('devices', { device_id: deviceId });
    // 设备重装后本地只留 deviceToken，需再取一次 dev/sig 密钥（= token_hash）才能上行验签。
    const sig = { devSigKey: device?.token_hash ?? null, devSigAlg: 'HMAC-SHA256' };
    const binding = await ctx.store.get('device_bindings', { device_id: deviceId });
    if (binding && (binding.revoked_at === null || binding.revoked_at === undefined)) {
      const userId = String(binding.user_id);
      return {
        data: {
          state: 'bound', userId, boundAt: binding.bound_at, deviceId, ...sig,
          ...realtimeField(ctx, deviceId, userId),
        },
      };
    }
    const pending = await ctx.store.list('device_bind_requests', { device_id: deviceId, status: 'pending' });
    const live = pending.find((row) => Number(row.expires_at) > ctx.nowSec);
    if (live) {
      return {
        data: {
          state: 'pending', requestId: live.request_id, expiresAt: live.expires_at, deviceId, ...sig,
          ...realtimeField(ctx, deviceId, null),
        },
      };
    }
    return {
      data: {
        state: 'unbound', userId: null, deviceId, ...sig,
        ...realtimeField(ctx, deviceId, null),
      },
    };
  },

  'POST /devices/me/release': async (ctx) => {
    const deviceId = requireDevice(ctx);
    const userId = await resolveDeviceUser(ctx);
    const binding = await ctx.store.get('device_bindings', { device_id: deviceId });
    if (binding) {
      ctx.ops.push({
        op: 'update', table: 'device_bindings', where: { device_id: deviceId },
        patch: { revoked_at: ctx.nowSec, updated_at: ctx.nowSec },
      });
    }
    ctx.ops.push({
      op: 'insert', table: 'device_bind_events',
      row: {
        user_id: userId, device_id: deviceId, kind: 'release',
        detail_json: '{}', created_at: ctx.nowSec,
      },
    });
    ctx.audit('bind.release', 'device_bindings', deviceId);
    if (userId) {
      await bindSnapshot(ctx, deviceId, userId, 'revoked', 'release');
    }
    return { data: { released: true, deviceId } };
  },

  'POST /devices/unbind': async (ctx) => {
    const username = requireJwt(ctx);
    requireFields(ctx.body, ['deviceId']);
    const deviceId = asString(ctx.body.deviceId);
    const binding = await ctx.store.get('device_bindings', { device_id: deviceId });
    if (!binding || String(binding.user_id) !== username) {
      fail(1003);
    }
    ctx.ops.push({
      op: 'update', table: 'device_bindings', where: { device_id: deviceId },
      patch: { revoked_at: ctx.nowSec, updated_at: ctx.nowSec },
    });
    ctx.audit('bind.unbind', 'device_bindings', deviceId);
    await bindSnapshot(ctx, deviceId, username, 'revoked', 'unbind');
    return { data: { unbound: true, deviceId } };
  },

  'POST /devices/screen-credential': async (ctx) => {
    const username = requireJwt(ctx);
    const fingerprint = asString(ctx.body.fingerprint) || 'default';
    if ((await countConnected(ctx, username)) >= connectedLimit(ctx)) {
      fail(4100);
    }
    const digest = await hmacSha256Hex(devicePepperOf(ctx), `screen:${username}:${fingerprint}`);
    const deviceId = `dev_s_${digest.slice(0, 16)}`;
    const existing = await ctx.store.get('devices', { device_id: deviceId });
    const { token, tokenHash } = await issueDeviceCredential(ctx, deviceId, username, fingerprint);
    ctx.audit('device.screen_credential', 'devices', deviceId, { reused: Boolean(existing) });
    return {
      data: {
        deviceId, deviceToken: token, devSigKey: tokenHash, devSigAlg: 'HMAC-SHA256', reused: Boolean(existing),
        connectedTerminals: await countConnected(ctx, username),
      },
    };
  },

  'GET /devices/list': async (ctx) => {
    const username = requireJwt(ctx);
    const bindings = await ctx.store.list('device_bindings', { user_id: username });
    const stale = envInt(ctx.env, 'PRESENCE_STALE_SECONDS', 75);
    const presence = await ctx.store.list('device_presence', { user_id: username });
    const rows = bindings.map((binding) => {
      const p = presence.find((row) => String(row.device_id) === String(binding.device_id));
      const connected = Number(p?.online ?? 0) === 1
        && Number(p?.last_seen_at ?? 0) >= ctx.nowSec - stale;
      return {
        deviceId: binding.device_id,
        boundAt: binding.bound_at,
        revokedAt: binding.revoked_at ?? null,
        online: true, // 在线＝注册在册
        connected,
        lastSeenAt: p?.last_seen_at ?? null,
      };
    });
    return { data: { rows, total: rows.length } };
  },

  'GET /devices/{deviceId}/state': async (ctx) => {
    const username = requireJwt(ctx);
    const deviceId = ctx.params.deviceId;
    const binding = await ctx.store.get('device_bindings', { device_id: deviceId });
    if (!binding || String(binding.user_id) !== username) {
      fail(1003);
    }
    const snapshot = await readSnapshot(ctx, username);
    const displayState = asRow(snapshot.payload.displayState);
    return {
      data: {
        deviceId,
        owner: username,
        scene: snapshot.scene,
        lastSeenAt: (await ctx.store.get('device_presence', { device_id: deviceId }))?.last_seen_at ?? null,
        stateTs: displayState.stateTs ?? null,
        pageMap: displayState.pageMap ?? null,
        layout: displayState.layout ?? null,
        nowPlaying: displayState.nowPlaying ?? null,
        online: Number((await ctx.store.get('device_presence', { device_id: deviceId }))?.online ?? 0) === 1,
      },
    };
  },

  'POST /devices/hello': async (ctx) => {
    const deviceId = requireDevice(ctx);
    const signature = await verifyDevSig(ctx, deviceId, ctx.body);
    if (!signature.ok) {
      failMqtt(4015, `上行验签失败：${signature.reason}`);
    }
    const userId = await resolveDeviceUser(ctx);
    if (!userId) {
      return { data: { replayed: false, scene: 'standby' } };
    }
    if ((await countConnected(ctx, userId)) > connectedLimit(ctx)) {
      fail(4100);
    }
    ctx.ops.push({
      op: 'update', table: 'device_presence', where: { device_id: deviceId },
      patch: { online: 1, last_seen_at: ctx.nowSec, updated_at: ctx.nowSec },
    });
    const snapshot = await readSnapshot(ctx, userId);
    if (snapshot.controllerOnline !== 1) {
      await enqueueDownlink(ctx, userId, 'standby.set', '*', {}, `hello.standby:${deviceId}:${snapshot.version}`);
      return { data: { replayed: false, scene: 'standby', version: snapshot.version } };
    }
    const steps = buildReplay(snapshot);
    for (const [index, step] of steps.entries()) {
      const payload = { ...step.payload };
      if (step.type === 'cast.start' && payload.contentUrl) {
        const assetId = String(payload.assetId ?? '');
        if (assetId) {
          const read = await presignGet(
            ctx.env,
            `${envStr(ctx.env, 'R2_CAST_PREFIX', 'cast/')}${assetId}`,
            envInt(ctx.env, 'CAST_PRESIGN_TTL_SECONDS', 600),
          );
          payload.contentUrl = read.url;
        }
      }
      await enqueueDownlink(
        ctx, userId, step.type, '*', payload,
        `hello:${deviceId}:${snapshot.version}:${index}`,
        { version: snapshot.version },
      );
    }
    return { data: { replayed: true, scene: snapshot.scene, version: snapshot.version, steps: steps.length } };
  },

  'POST /devices/state/report': async (ctx) => {
    const deviceId = requireDevice(ctx);
    const signature = await verifyDevSig(ctx, deviceId, ctx.body);
    if (!signature.ok) {
      failMqtt(4015, `上行验签失败：${signature.reason}`);
    }
    const userId = await resolveDeviceUser(ctx);
    if (!userId) {
      fail(4107);
    }
    const pageMap = ctx.body.pageMap === undefined ? null : normalizePageMap(ctx.body.pageMap);
    if (ctx.body.pageMap !== undefined && !pageMap) {
      fail(2001, 'pageMap 字段非法');
    }
    const snapshot = await readSnapshot(ctx, userId);
    const previous = asRow(snapshot.payload.displayState);
    const incomingTs = asNumber(ctx.body.ts, 0);
    if (previous.ts && incomingTs < asNumber(previous.ts, 0)) {
      return { data: { accepted: false, reason: 'stale_state_report' } };
    }
    await updateDisplayState(ctx, userId, {
      pageMap,
      layout: ctx.body.layout ?? null,
      nowPlaying: ctx.body.nowPlaying ?? null,
      scene: ctx.body.scene ?? snapshot.scene,
      ts: incomingTs,
    });
    ctx.ops.push({
      op: 'update', table: 'device_presence', where: { device_id: deviceId },
      patch: { online: 1, last_seen_at: ctx.nowSec, updated_at: ctx.nowSec },
    });
    return { data: { accepted: true } };
  },

  'POST /devices/reload': async (ctx) => {
    const username = requireJwt(ctx);
    requireFields(ctx.body, ['deviceId']);
    const deviceId = asString(ctx.body.deviceId);
    const downlink = await enqueueDownlink(ctx, username, 'device.reload', deviceId, {}, `reload:${deviceId}:${ctx.nowSec}`);
    return { data: { msgId: downlink.msgId, to: deviceId } };
  },

  'POST /devices/restart': async (ctx) => {
    const username = requireJwt(ctx);
    requireFields(ctx.body, ['deviceId']);
    const deviceId = asString(ctx.body.deviceId);
    const downlink = await enqueueDownlink(ctx, username, 'device.restart', deviceId, {}, `restart:${deviceId}:${ctx.nowSec}`);
    return { data: { msgId: downlink.msgId, to: deviceId } };
  },

  'GET /control-code': async (ctx) => {
    const username = requireJwt(ctx);
    const { code, entry } = await ensureControlCode(ctx, username);
    return {
      data: {
        code,
        rotatedAt: entry?.rotatedAt ?? ctx.nowSec,
        // 让页面/验收直接看到读路径：kv = 边缘缓存命中，d1 = 未绑定 KV 回落数据库。
        cache: controlCodeCacheMode(ctx.env),
      },
    };
  },

  'POST /control-code/rotate': async (ctx) => {
    const username = requireJwt(ctx);
    const pepper = pepperOf(ctx);
    const previous = await loadControlCode(ctx, username);
    // 同一秒内连续轮换也必须换码：码由 rotatedAt 派生，时间戳不变等于没换。
    const rotatedAt = Math.max(ctx.nowSec, Number(previous?.rotatedAt ?? 0) + 1);
    const code = await deriveControlCode(pepper, username, rotatedAt);
    const hash = await controlCodeHash(pepper, code);
    const createdAt = Number(previous?.createdAt ?? rotatedAt);
    ctx.ops.push({
      op: 'replace', table: 'control_codes', key: { user_id: username },
      row: { user_id: username, code_hash: hash, created_at: createdAt, rotated_at: rotatedAt },
    });
    scheduleControlCodeCache(
      ctx,
      { userId: username, codeHash: hash, rotatedAt, createdAt },
      previous?.codeHash ?? null,
    );
    const bindings = await ctx.store.list('device_bindings', { user_id: username });
    const active = bindings.filter((row) => row.revoked_at === null || row.revoked_at === undefined);
    for (const binding of active) {
      const deviceId = String(binding.device_id);
      ctx.ops.push({
        op: 'update', table: 'device_bindings', where: { device_id: deviceId },
        patch: { revoked_at: ctx.nowSec, updated_at: ctx.nowSec },
      });
      await bindSnapshot(ctx, deviceId, username, 'revoked', 'code_rotated');
    }
    ctx.audit('control_code.rotate', 'control_codes', username, { revokedCount: active.length });
    return {
      data: {
        code, rotatedAt, revokedCount: active.length,
        cache: controlCodeCacheMode(ctx.env),
      },
    };
  },
};

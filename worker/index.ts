import { BASELINE } from '../src/lib/contracts';
import { restResponse } from '../src/lib/errors';
import type { AuthIdentity, Ctx, Env, Row, Store } from './types';
import { deviceTokenHash, parseBearer, parseDevice, verifyJwt } from './lib/auth';
import { createCtx } from './lib/context';
import { D1Store, MemoryStore } from './lib/store';
import { buildRoutes, bodyFromQuery, matchRoute } from './lib/router';
import { handlers } from './handlers';
import { asRow, ContractError, envStr, isD1WriteQuotaError } from './lib/util';
import { fastPublishDownlinks, handleQueue, handleScheduled, type QueueMessage } from './queue';
import { warmPublishChannel } from './lib/mqtt';

export type { Env } from './types';

const API_BASE = '/api/v1';
const routes = buildRoutes(handlers);

/** 会产生 MQTT 下行的路径前缀（`enqueueDownlink` 的调用方）。 */
const WARM_PREFIXES = ['/control/', '/cast/'];
/** 同样是下发路径，但只命中单条，用精确表更安全。 */
const WARM_EXACT = new Set([
  '/devices/hello',
  '/devices/bind',
  '/devices/reload',
  '/devices/restart',
  '/devices/screen-credential',
  '/articles/position',
  '/standby/commit',
]);

/**
 * 是否需要预热发布通道。
 *
 * 只对「会真的产生 MQTT 下行」的写请求预热：曲库翻页、health 探测、`devices/state/report`
 * 这些高频 GET/上报一律跳过，避免为了省 300ms 反而给 EMQX 打多余请求。
 */
export function needsPublishWarm(method: string, path: string): boolean {
  if (method === 'GET' || method === 'HEAD') return false;
  if (WARM_PREFIXES.some((prefix) => path.startsWith(prefix))) return true;
  if (WARM_EXACT.has(path)) return true;
  return path.startsWith('/devices/bind-requests/');
}

function createStore(env: Env): Store | null {
  return env.DB ? new D1Store(env.DB) : null;
}

function envelope(response: ReturnType<typeof restResponse>): Response {
  return new Response(JSON.stringify(response.body), {
    status: response.status,
    headers: response.headers,
  });
}

function rawJson(payload: unknown, status = 200): Response {
  return new Response(JSON.stringify(payload), {
    status,
    headers: { 'content-type': 'application/json; charset=utf-8' },
  });
}

function landingPage(): Response {
  const html = `<!doctype html>
<html lang="zh-CN"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>Class Display System · Cloudflare Worker</title>
<style>body{font-family:system-ui,-apple-system,"Segoe UI",sans-serif;max-width:760px;margin:48px auto;padding:0 20px;color:#1f2937;line-height:1.6}
h1{font-size:24px}code{background:#f3f4f6;padding:2px 6px;border-radius:4px}li{margin:8px 0}.badge{display:inline-block;background:#065f46;color:#fff;padding:2px 10px;border-radius:12px;font-size:12px}</style></head>
<body><h1>Class Display System <span class="badge">Cloudflare Worker</span></h1>
<p>基线 <code>${BASELINE}</code> · 端点 <code>${routes.length}</code></p>
<p>这是 REST API 服务，没有静态首页。可用入口：</p>
<ul>
<li><a href="/api/v1/health">GET /api/v1/health</a> — 健康检查与基线</li>
<li><a href="/api/v1/articles/volumes">GET /api/v1/articles/volumes</a> — 66 卷经文</li>
<li><a href="/api/v1/music/list">GET /api/v1/music/list</a> — 曲库</li>
<li><code>POST /api/v1/auth/login</code> — 用初始管理员登录（凭据由运维注入）</li>
</ul>
<p>完整接口契约见仓库 <code>docs/契约-REST接口-V2.3.md</code>，部署说明见 <code>docs/部署-Cloudflare.md</code>。</p>
</body></html>`;
  return new Response(html, {
    status: 200,
    headers: { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store' },
  });
}

async function readBody(request: Request, url: URL): Promise<{ body: Row; rawBody: string }> {
  let rawBody = '';
  if (request.method !== 'GET' && request.method !== 'HEAD') {
    rawBody = await request.text();
  }
  let parsed: Row = {};
  if (rawBody) {
    try {
      parsed = asRow(JSON.parse(rawBody) as unknown);
    } catch {
      parsed = {};
    }
  }
  return { body: { ...bodyFromQuery(url), ...parsed }, rawBody };
}

async function resolveIdentity(
  request: Request,
  env: Env,
  store: Store,
  endpointAuth: string,
  nowSec: number,
): Promise<AuthIdentity> {
  if (endpointAuth === 'public') {
    return { kind: 'public' };
  }
  if (endpointAuth === 'internal') {
    return { kind: 'internal' };
  }
  if (endpointAuth === 'jwt') {
    const token = parseBearer(request.headers.get('authorization'));
    if (!token) {
      throw new ContractError(1001);
    }
    const payload = await verifyJwt(
      envStr(env, 'JWT_ACCESS_SECRET', 'dev-access-secret'), token, nowSec,
    );
    if (!payload || payload.typ !== 'access') {
      throw new ContractError(1001);
    }
    const user = await store.get('users', { username: payload.sub });
    if (!user || user.status === 'disabled') {
      throw new ContractError(4101);
    }
    return { kind: 'jwt', username: payload.sub, role: payload.role, userId: payload.sub };
  }
  const token = parseDevice(request.headers.get('authorization'));
  if (!token) {
    throw new ContractError(4107);
  }
  const hash = await deviceTokenHash(envStr(env, 'DEVICE_TOKEN_PEPPER', 'dev-device-pepper'), token);
  const devices = await store.list('devices', { token_hash: hash }, { limit: 1 });
  if (devices.length === 0) {
    throw new ContractError(4107);
  }
  return { kind: 'device', deviceId: String(devices[0].device_id) };
}

/** 可注入 Store 的请求入口；生产由 fetch 提供 D1Store，测试用 MemoryStore。 */
export interface ExecContextLike {
  waitUntil(promise: Promise<unknown>): void;
}

export async function handleRequest(
  request: Request,
  env: Env,
  injectedStore?: Store,
  ectx?: ExecContextLike,
): Promise<Response> {
  const url = new URL(request.url);
  if (request.method === 'GET' && url.pathname === '/') {
    return landingPage();
  }
  const relative = url.pathname.startsWith(API_BASE)
    ? url.pathname.slice(API_BASE.length) || '/'
    : url.pathname;
  const matched = matchRoute(routes, request.method, relative)
    ?? matchRoute(routes, request.method, url.pathname);
  if (!matched) {
    return envelope(restResponse(1002, { path: url.pathname }));
  }

  const { route, params } = matched;
  // 仅在会产生下行的写请求上预热 EMQX HTTP API 连接：与下方鉴权、D1 写入并行，
  // 避免冷 isolate 首次 publish 才刚开始跨太平洋 TLS 握手（实测能把首条下行压下来）。
  if (needsPublishWarm(request.method, relative)) {
    warmPublishChannel(env, ectx ? (task) => ectx.waitUntil(task) : undefined);
  }
  const ephemeral = !injectedStore && !createStore(env);
  const store = injectedStore
    ?? createStore(env)
    ?? (route.endpoint.auth === 'public' || route.endpoint.auth === 'internal'
      ? new MemoryStore()
      : null);
  if (!store) {
    return envelope(restResponse(3001, { reason: 'D1 binding missing' }));
  }

  let ctx: Ctx | undefined;
  try {
    const { body, rawBody } = await readBody(request, url);
    const nowSec = Math.floor(Date.now() / 1000);
    const auth = await resolveIdentity(request, env, store, route.endpoint.auth, nowSec);
    ctx = createCtx({ env, store, request, url, params, body, rawBody, auth });
    const result = await route.handler(ctx);
    const code = result.code ?? 0;

    if (route.endpoint.auth === 'internal') {
      return rawJson(result.data ?? { result: 'deny' });
    }
    if (code !== 0) {
      return envelope(restResponse(code, result.data ?? null, { msg: result.msg, error: result.error }));
    }
    if (!ephemeral) {
      await store.batch(ctx.ops);
      // 提交后副作用（KV 镜像）：必须在 D1 提交之后，缓存永不超前于权威源。
      for (const task of ctx.afterCommit) {
        try {
          await task();
        } catch (error) {
          // 缓存失败不回滚业务；下一次读 miss 会回落 D1 自愈。
          if (!isD1WriteQuotaError(error)) {
            console.error('[cds] afterCommit task failed', error);
          }
        }
      }
      if (ctx.queueMessages.length > 0) {
        // 立即发布：请求生命周期内直接把下行推到 EMQX，不等 Queue 攒批（实测 10~66 秒）。
        // waitUntil 失败不回滚已落库业务，事件保持 pending 由 Queue/Cron 兜底。
        if (ectx) {
          ectx.waitUntil(fastPublishDownlinks(env, ctx.queueMessages));
        }
        if (env.OUTBOX_QUEUE) {
          try {
            await env.OUTBOX_QUEUE.sendBatch(ctx.queueMessages.map((id) => ({ body: { id } })));
          } catch {
            // Queue 投递失败不回滚已落库业务；Cron 会按 next_at 重投。
          }
        }
      }
    }
    const response = restResponse(0, { ...(result.data ?? {}), ephemeral } as Row);
    if (result.headers) {
      Object.assign(response.headers, result.headers);
    }
    return envelope(response);
  } catch (error) {
    // 仅非契约异常留痕：1001/4094 等业务失败属正常路径，不应刷错误日志。
    // D1 免费版每日写入配额耗尽是已知平台状态，每分钟 Cron 都会触发，避免刷屏。
    if (!(error instanceof ContractError) && !isD1WriteQuotaError(error)) {
      console.error('[cds] unhandled request error', error);
    }
    if (ctx && ctx.errorOps.length > 0 && !ephemeral) {
      try {
        await store.batch(ctx.errorOps);
      } catch (batchError) {
        if (!isD1WriteQuotaError(batchError)) {
          console.error('[cds] errorOps batch failed', batchError);
        }
      }
    }
    if (error instanceof ContractError) {
      const response = restResponse(error.code, null, {
        msg: error.message || undefined,
        error: error.machineName,
      });
      if (error.headers) {
        Object.assign(response.headers, error.headers);
      }
      return envelope(response);
    }
    // 账号级配额耗尽：给出可执行的诊断，而不是无信息量的「服务器内部错误」。
    if (isD1WriteQuotaError(error)) {
      const response = restResponse(3001, null, {
        msg: 'Cloudflare D1 免费版每日写入配额已用尽（账号级 100000 行/日）：请在 UTC 00:00（北京时间 08:00）后重试，或升级 Workers Paid 计划立即解除限制',
      });
      response.headers['x-cds-diagnostic'] = 'd1_daily_write_quota_exceeded';
      // 距离下一个 UTC 00:00 的秒数，便于前端显示恢复时间。
      response.headers['Retry-After'] = String(86400 - (Math.floor(Date.now() / 1000) % 86400));
      return envelope(response);
    }
    return envelope(restResponse(3001, null, { msg: '服务器内部错误' }));
  }
}

export default {
  fetch(request: Request, env: Env, ectx: ExecContextLike): Promise<Response> {
    return handleRequest(request, env, undefined, ectx);
  },
  // Cloudflare Queues requires the consumer to be a method on the default export.
  // The named export below is kept as the typed implementation used by tests/guards.
  queue(
    batch: { messages: Array<{ body: unknown }> },
    env: Env,
  ): Promise<void> {
    return queue(batch, env);
  },
  // Same requirement applies to Cron Triggers in module Workers.
  scheduled(event: unknown, env: Env): Promise<void> {
    return scheduled(event, env);
  },
};

/** Cloudflare Queues：消费 outbox_events。 */
export async function queue(
  batch: { messages: Array<{ body: unknown }> },
  env: Env,
): Promise<void> {
  const store = createStore(env);
  if (!store) {
    return;
  }
  const messages: QueueMessage[] = batch.messages
    .map((message) => {
      try {
        // HTTP Push API 可能把 body 作为 JSON 字符串投递，兼容两种形态。
        const body = typeof message.body === 'string'
          ? asRow(JSON.parse(message.body) as unknown)
          : asRow(message.body);
        return { id: String(body.id ?? '') };
      } catch {
        return { id: '' };
      }
    })
    .filter((message) => message.id.length > 0);
  await handleQueue(messages, env, store);
}

/** Cron Triggers：重投、死信告警、过期撤销清理与对账登记。 */
export async function scheduled(_event: unknown, env: Env): Promise<void> {
  try {
    const store = createStore(env);
    if (!store) {
      return;
    }
    await handleScheduled(env, store);
  } catch (error) {
    // Cron 没有 HTTP 响应可回传，异常必须落到日志，否则只是「静默不执行」。
    console.error('[cds] scheduled handler failed', error);
  }
}

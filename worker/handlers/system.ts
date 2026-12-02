import { BASELINE } from '../../src/lib/contracts';
import { ERROR_REGISTRY_VERSION } from '../../src/lib/errors';
import { controlCodeCacheMode } from '../lib/control-code-cache';
import { devSigMode, publisherMode } from '../lib/mqtt';
import { inspectTopicPrefix } from '../lib/topic';
import { ENDPOINTS } from '../lib/router';
import type { HandlerMap } from '../lib/router';

/**
 * health 是唯一对未登录页面可见的公开探针。除基线与配置外，顺带读取核心表真实行数，
 * 让页面在登录不可用（例如 D1 每日写入配额耗尽）时仍能证明「真实 D1 数据在响应」。
 * 只做 SELECT COUNT，不写库，不受每日写入配额影响。
 */
const DATASET_PROBES = [
  ['books', 'books'],
  ['verses', 'verses'],
  ['musicItems', 'music_items'],
  ['importIssues', 'import_issues'],
] as const;

export const handlers: HandlerMap = {
  'GET /health': async (ctx) => {
    const dataset: Record<string, number | null> = {};
    await Promise.all(
      DATASET_PROBES.map(async ([key, table]) => {
        try {
          dataset[key] = await ctx.store.count(table);
        } catch {
          // 单表读取失败不影响 health 本身；保留 null 让调用方区分「0 行」与「读不到」。
          dataset[key] = null;
        }
      }),
    );
    const prefix = inspectTopicPrefix(ctx.env);
    return {
      data: {
        baseline: BASELINE,
        contracts: ERROR_REGISTRY_VERSION,
        ddl: 'migrations/0001_init.sql',
        endpointCount: ENDPOINTS.length,
        emqxHost: ctx.env.EMQX_HOST ?? 'unset',
        topicPrefix: prefix.prefix ?? ctx.env.EMQX_TOPIC_PREFIX ?? 'unset',
        topicIsolated: prefix.isolated,
        topicPrefixError: prefix.error,
        // 下行发布通道：http = EMQX HTTP API（单次往返，实测 ~0.3s），
        // wss = 每次新建 WSS 短连接（~1.5s），http+wss = HTTP 主通道 + 失败回落。
        publisher: publisherMode(ctx.env),
        // 只暴露模式与「是否配置」，绝不回显私钥或口令。
        devSigMode: devSigMode(ctx.env),
        srvSigConfigured: Boolean(ctx.env.SRV_SIG_PRIVATE_KEY),
        // 屏端要独立验签，必须有公钥；只回显「是否配置」，公钥本身由 /devices/me 定向下发。
        srvSigPublicKeyConfigured: Boolean(ctx.env.SRV_SIG_PUBLIC_KEY),
        srvSigKid: ctx.env.SRV_SIG_KEY_ID ?? 'default',
        // 控制码读路径：kv = 边缘 KV，d1 = 未绑定 KV 时回落数据库。
        controlCodeCache: controlCodeCacheMode(ctx.env),
        mode: ctx.env.DB ? 'd1' : 'memory',
        dataset,
      },
    };
  },
};

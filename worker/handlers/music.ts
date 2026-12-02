import type { Ctx, HandlerResult, Row } from '../types';
import { requireAdmin, requireJwt } from '../lib/context';
import type { HandlerMap } from '../lib/router';
import { asNumber, asRow, asString, clamp, fail, randomId } from '../lib/util';

function publicItem(row: Row): Row {
  return {
    id: row.id,
    sourceId: row.source_id ?? null,
    title: row.title,
    fullTitle: row.full_title ?? null,
    praiseNo: row.praise_no ?? null,
    praiseBook: row.praise_book ?? null,
    pinyin: row.pinyin ?? null,
    categoryId: row.category_id ?? null,
    lyric: row.lyric ?? '',
    lrc: row.lrc ?? null,
    lyricOverride: row.lyric_override ?? null,
    lyricTiming: row.lyric_timing ?? null,
    timingUpdatedAt: row.timing_updated_at ?? null,
    audioUrls: row.audio_urls ?? null,
    audioKey: row.audio_key ?? null,
    accompanimentUrl: row.accompaniment_url ?? null,
    coverUrl: row.cover_url ?? null,
    sourceState: row.source_state ?? 'active',
    createdBy: row.created_by ?? null,
    updatedAt: row.updated_at ?? null,
  };
}

/** 同步只补空字段，不覆盖二次编辑；delisted 条目不复活。 */
export async function syncUpstream(ctx: Ctx, upstream: unknown[]): Promise<{ created: number; updated: number; skipped: number }> {
  let created = 0;
  let updated = 0;
  let skipped = 0;
  for (const raw of upstream) {
    const item = asRow(raw);
    const sourceId = asString(item.sourceId ?? item.source_id ?? item.id);
    if (!sourceId) {
      skipped += 1;
      continue;
    }
    const existing = await ctx.store.get('music_items', { source_id: sourceId });
    if (existing?.source_state === 'delisted') {
      skipped += 1;
      continue;
    }
    if (!existing) {
      ctx.ops.push({
        op: 'insert',
        table: 'music_items',
        row: {
          id: randomId('song'), source_id: sourceId,
          title: asString(item.title), full_title: item.fullTitle ?? null,
          praise_no: item.praiseNo ?? null, praise_book: item.praiseBook ?? null,
          pinyin: item.pinyin ?? null, category_id: item.categoryId ?? null,
          lyric: asString(item.lyric), lrc: item.lrc ?? null,
          lyric_override: null, lyric_timing: null, timing_updated_at: null, timing_updated_by: null,
          audio_key: item.audioKey ?? null, audio_urls: item.audioUrls ?? null,
          audio_url: item.audioUrl ?? null, accompaniment_url: item.accompanimentUrl ?? null,
          cover_url: item.coverUrl ?? null, isad: 0, source_state: 'active',
          delisted_at: null, delisted_by: null, created_by: null,
          created_at: ctx.nowSec, updated_at: ctx.nowSec,
        },
      });
      created += 1;
      continue;
    }
    const patch: Row = { updated_at: ctx.nowSec };
    for (const [sourceKey, column] of [
      ['lyric', 'lyric'], ['lrc', 'lrc'], ['audioUrls', 'audio_urls'],
      ['audioKey', 'audio_key'], ['coverUrl', 'cover_url'], ['pinyin', 'pinyin'],
    ] as const) {
      const value = item[sourceKey];
      const current = existing[column];
      if (value !== undefined && (current === null || current === undefined || current === '')) {
        patch[column] = value;
      }
    }
    if (Object.keys(patch).length > 1) {
      ctx.ops.push({ op: 'update', table: 'music_items', where: { id: existing.id }, patch });
      updated += 1;
    } else {
      skipped += 1;
    }
  }
  return { created, updated, skipped };
}

async function optimisticWrite(ctx: Ctx, column: 'lyric_timing' | 'lyric_override'): Promise<HandlerResult> {
  const username = requireJwt(ctx);
  const id = ctx.params.id;
  const item = await ctx.store.get('music_items', { id });
  if (!item) {
    fail(1002);
  }
  const baseUpdatedAt = asNumber(ctx.body.baseUpdatedAt, 0);
  const current = Number(item.timing_updated_at ?? 0);
  if (baseUpdatedAt !== current) {
    return {
      code: 4098,
      data: {
        current: { [column]: item[column], timingUpdatedAt: current },
      },
    };
  }
  const value = column === 'lyric_timing' ? (ctx.body.timing ?? ctx.body.lyricTiming) : (ctx.body.override ?? ctx.body.lyricOverride);
  if (value === undefined || value === null) {
    fail(2001, `缺少 ${column} 内容`);
  }
  ctx.ops.push({
    op: 'update', table: 'music_items', where: { id },
    patch: { [column]: JSON.stringify(value), timing_updated_at: ctx.nowSec, timing_updated_by: username, updated_at: ctx.nowSec },
  });
  return { data: { id, timingUpdatedAt: ctx.nowSec } };
}

export const handlers: HandlerMap = {
  'GET /music/categories': async (ctx) => {
    requireJwt(ctx);
    const rows = await ctx.store.list('music_categories', {});
    rows.sort((a, b) => Number(a.star_order ?? 0) - Number(b.star_order ?? 0));
    return { data: { rows } };
  },

  'GET /music/list': async (ctx) => {
    requireJwt(ctx);
    const pageNum = Math.max(1, asNumber(ctx.body.pageNum, 1));
    const pageSize = clamp(asNumber(ctx.body.pageSize, 50), 1, 200);
    const keyword = asString(ctx.body.keyword).toLowerCase();
    const categoryId = asString(ctx.body.categoryId);
    let rows = (await ctx.store.list('music_items', {})).filter((row) => row.source_state !== 'delisted');
    if (keyword) {
      rows = rows.filter((row) => String(row.title ?? '').toLowerCase().includes(keyword)
        || String(row.pinyin ?? '').toLowerCase().includes(keyword));
    }
    if (categoryId) {
      rows = rows.filter((row) => String(row.category_id ?? '') === categoryId);
    }
    if (String(ctx.body.includeAd ?? 'false') !== 'true') {
      rows = rows.filter((row) => Number(row.isad ?? 0) === 0);
    }
    return {
      data: {
        total: rows.length, pageNum, pageSize,
        rows: rows.slice((pageNum - 1) * pageSize, pageNum * pageSize).map(publicItem),
      },
    };
  },

  'GET /music/{id}': async (ctx) => {
    requireJwt(ctx);
    const item = await ctx.store.get('music_items', { id: ctx.params.id });
    if (!item || item.source_state === 'delisted') {
      fail(1002);
    }
    return { data: publicItem(item) };
  },

  'POST /admin/music/sync': async (ctx) => {
    requireAdmin(ctx);
    let upstream: unknown[] = [];
    if (Array.isArray(ctx.body.items)) {
      upstream = ctx.body.items;
    }
    const result = await syncUpstream(ctx, upstream);
    ctx.audit('music.sync', 'music_items', 'upstream', result);
    return { data: { ...result, delistedFiltered: true, sourceConfigured: Boolean(ctx.env.MUSIC_LIST_URL) } };
  },

  'POST /admin/music/audio/sync': async (ctx) => {
    requireAdmin(ctx);
    const running = await ctx.store.list('outbox_events', { event_type: 'audio.sync' });
    if (running.some((row) => row.state === 'pending' || row.state === 'in_flight')) {
      fail(4099);
    }
    const runId = randomId('run');
    await ctx.enqueue('audio.sync', 'music_items', 'audio', { runId }, `audio.sync:${runId}`);
    return { data: { started: true, runId } };
  },

  'GET /admin/music/audio/report': async (ctx) => {
    requireAdmin(ctx);
    const rows = await ctx.store.list('import_issues', { dataset: 'audio' });
    return { data: { runId: asString(ctx.body.runId), total: rows.length, rows } };
  },

  'POST /admin/music/items/{id}/delist': async (ctx) => {
    const admin = requireAdmin(ctx);
    const item = await ctx.store.get('music_items', { id: ctx.params.id });
    if (!item) {
      fail(1002);
    }
    ctx.ops.push({
      op: 'update', table: 'music_items', where: { id: ctx.params.id },
      patch: { source_state: 'delisted', delisted_at: ctx.nowSec, delisted_by: admin, updated_at: ctx.nowSec },
    });
    ctx.audit('music.delist', 'music_items', ctx.params.id);
    return { data: { id: ctx.params.id, sourceState: 'delisted' } };
  },

  'POST /admin/music/items/{id}/relist': async (ctx) => {
    requireAdmin(ctx);
    const item = await ctx.store.get('music_items', { id: ctx.params.id });
    if (!item) {
      fail(1002);
    }
    ctx.ops.push({
      op: 'update', table: 'music_items', where: { id: ctx.params.id },
      patch: { source_state: 'active', delisted_at: null, delisted_by: null, updated_at: ctx.nowSec },
    });
    ctx.audit('music.relist', 'music_items', ctx.params.id);
    return { data: { id: ctx.params.id, sourceState: 'active' } };
  },

  'PUT /music/items/{id}/lyric-timing': async (ctx) => optimisticWrite(ctx, 'lyric_timing'),

  'PUT /music/items/{id}/lyric-override': async (ctx) => optimisticWrite(ctx, 'lyric_override'),
};

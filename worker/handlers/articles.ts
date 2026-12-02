import type { Ctx, Row } from '../types';
import { requireJwt } from '../lib/context';
import { enqueueDownlink } from '../lib/mqtt';
import type { HandlerMap } from '../lib/router';
import { readSnapshot, writeSnapshot } from '../lib/scene';
import { asNumber, asRow, asString, clamp, fail, randomId, requireFields } from '../lib/util';

function publicBook(row: Row): Row {
  return {
    id: row.id, volumeSn: row.volume_sn, name: row.name, nameShort: row.name_short,
    pinyin: row.pinyin, pinyinShort: row.pinyin_short,
    kindSn: row.kind_sn, testamentSn: row.testament_sn, chapterTotal: row.chapter_total,
  };
}

async function chapterRows(ctx: Ctx, volumeId: number): Promise<Row[]> {
  const verses = await ctx.store.list('verses', { book_id: volumeId });
  const chapterMap = new Map<number, number>();
  for (const verse of verses) {
    const chapter = Number(verse.chapter_sn);
    chapterMap.set(chapter, (chapterMap.get(chapter) ?? 0) + 1);
  }
  return Array.from(chapterMap.entries())
    .sort((a, b) => a[0] - b[0])
    .map(([chapterSn, verseCount]) => ({ chapterSn, verseCount }));
}

async function updateArticle(ctx: Ctx, type: string, patch: Row, clear = false): Promise<Row> {
  const userId = requireJwt(ctx);
  const snapshot = await readSnapshot(ctx, userId);
  const article = clear
    ? { volumeId: 0, chapterSn: 0, verseSn: 0, charOffset: 0, subPage: 1, subCount: 1 }
    : { volumeId: 1, chapterSn: 1, verseSn: 1, charOffset: 0, subPage: 1, subCount: 1, ...asRow(snapshot.payload.article), ...patch };
  const scene = clear ? 'standby' : 'article';
  await writeSnapshot(ctx, userId, scene, { article });
  const downlink = await enqueueDownlink(
    ctx, userId, type, '*', article,
    `article:${userId}:${type}:${randomId('a')}`,
  );
  return { msgId: downlink.msgId, article };
}

export const handlers: HandlerMap = {
  'GET /articles/volumes': async (ctx) => {
    requireJwt(ctx);
    const keyword = asString(ctx.body.keyword).toLowerCase();
    const testament = asString(ctx.body.testamentSn);
    let rows = await ctx.store.list('books', {});
    if (testament !== '') {
      rows = rows.filter((row) => String(row.testament_sn) === testament);
    }
    if (keyword) {
      rows = rows.filter((row) => [row.name, row.name_short, row.pinyin, row.pinyin_short]
        .some((value) => String(value ?? '').toLowerCase().includes(keyword)));
    }
    rows.sort((a, b) => Number(a.volume_sn) - Number(b.volume_sn));
    return { data: { rows: rows.map(publicBook), total: rows.length } };
  },

  'GET /articles/volumes/{volumeId}/chapters': async (ctx) => {
    requireJwt(ctx);
    const volumeId = Number(ctx.params.volumeId);
    const book = await ctx.store.get('books', { id: volumeId });
    if (!book) {
      fail(1002);
    }
    const rows = await chapterRows(ctx, volumeId);
    const pageNum = Math.max(1, asNumber(ctx.body.pageNum, 1));
    const pageSize = clamp(asNumber(ctx.body.pageSize, 100), 1, 200);
    return {
      data: {
        total: rows.length, pageNum, pageSize,
        rows: rows.slice((pageNum - 1) * pageSize, pageNum * pageSize),
      },
    };
  },

  'GET /articles/volumes/{volumeId}/chapters/{chapterSn}': async (ctx) => {
    requireJwt(ctx);
    const volumeId = Number(ctx.params.volumeId);
    const chapterSn = Number(ctx.params.chapterSn);
    const verses = await ctx.store.list('verses', { book_id: volumeId, chapter_sn: chapterSn });
    if (verses.length === 0) {
      fail(4111);
    }
    verses.sort((a, b) => Number(a.verse_sn) - Number(b.verse_sn));
    return {
      data: {
        volumeId, chapterSn,
        verses: verses.map((row) => ({
          verseSn: row.verse_sn, text: row.verse_txt, isEmpty: Number(row.is_empty ?? 0) === 1,
        })),
      },
    };
  },

  'GET /articles/search': async (ctx) => {
    requireJwt(ctx);
    const q = asString(ctx.body.q);
    if (!q) {
      fail(2001, 'q 不能为空');
    }
    const volumeId = asString(ctx.body.volumeId);
    const pageNum = Math.max(1, asNumber(ctx.body.pageNum, 1));
    const pageSize = clamp(asNumber(ctx.body.pageSize, 50), 1, 200);
    let rows = await ctx.store.list('verses', {});
    if (volumeId) {
      rows = rows.filter((row) => String(row.book_id) === volumeId);
    }
    rows = rows.filter((row) => String(row.verse_txt ?? '').includes(q));
    return {
      data: {
        total: rows.length, pageNum, pageSize,
        rows: rows.slice((pageNum - 1) * pageSize, pageNum * pageSize).map((row) => ({
          bookId: row.book_id, chapterSn: row.chapter_sn, verseSn: row.verse_sn, text: row.verse_txt,
        })),
      },
    };
  },

  'PUT /articles/position': async (ctx) => {
    const userId = requireJwt(ctx);
    requireFields(ctx.body, ['volumeId', 'chapterSn', 'verseSn']);
    const snapshot = await readSnapshot(ctx, userId);
    const article = {
      ...asRow(snapshot.payload.article),
      volumeId: asNumber(ctx.body.volumeId, 1),
      chapterSn: asNumber(ctx.body.chapterSn, 1),
      verseSn: asNumber(ctx.body.verseSn, 1),
      charOffset: asNumber(ctx.body.charOffset, 0),
    };
    await writeSnapshot(ctx, userId, 'article', { article });
    // 阅读位置不入 playback_state（CO-001 §4）
    return { data: { article } };
  },

  'POST /control/article/navigate': async (ctx) => ({
    data: await updateArticle(ctx, 'article.navigate', {
      volumeId: asNumber(ctx.body.volumeId, 1),
      chapterSn: asNumber(ctx.body.chapterSn, 1),
      verseSn: asNumber(ctx.body.verseSn, 1),
      charOffset: asNumber(ctx.body.charOffset, 0),
      subPage: 1,
      subCount: asNumber(ctx.body.subCount, 1),
    }),
  }),

  'POST /control/article/step': async (ctx) => {
    requireFields(ctx.body, ['dir']);
    const dir = asString(ctx.body.dir);
    if (dir !== 'next' && dir !== 'prev') {
      fail(2001, 'dir 只能是 next 或 prev');
    }
    const userId = requireJwt(ctx);
    const snapshot = await readSnapshot(ctx, userId);
    const current = asRow(snapshot.payload.article);
    const subPage = asNumber(current.subPage, 1);
    const subCount = Math.max(1, asNumber(current.subCount, 1));
    const nextSub = dir === 'next' ? subPage + 1 : subPage - 1;
    let patch: Row;
    if (nextSub >= 1 && nextSub <= subCount) {
      patch = { subPage: nextSub };
    } else if (dir === 'next') {
      patch = { verseSn: asNumber(current.verseSn, 1) + 1, subPage: 1 };
    } else {
      patch = { verseSn: Math.max(1, asNumber(current.verseSn, 1) - 1), subPage: subCount };
    }
    return { data: await updateArticle(ctx, 'article.step', { ...patch, dir }) };
  },

  'POST /control/article/clear': async (ctx) => ({
    data: await updateArticle(ctx, 'article.clear', {}, true),
  }),
};

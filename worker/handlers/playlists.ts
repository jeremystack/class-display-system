import { requireJwt } from '../lib/context';
import type { HandlerMap } from '../lib/router';
import { asNumber, asString, fail, requireFields } from '../lib/util';

export const handlers: HandlerMap = {
  'POST /playlists': async (ctx) => {
    const userId = requireJwt(ctx);
    requireFields(ctx.body, ['name']);
    const rows = await ctx.store.list('playlists', { user_id: userId });
    const id = rows.reduce((max, row) => Math.max(max, Number(row.id ?? 0)), 0) + 1;
    const musicIds = Array.isArray(ctx.body.musicIds) ? ctx.body.musicIds.map(String) : [];
    ctx.ops.push({
      op: 'insert', table: 'playlists',
      row: { id, user_id: userId, name: asString(ctx.body.name), created_at: ctx.nowSec, updated_at: ctx.nowSec },
    });
    musicIds.forEach((musicId, index) => {
      ctx.ops.push({
        op: 'insert', table: 'playlist_items',
        row: { playlist_id: id, music_id: musicId, position: index, created_at: ctx.nowSec },
      });
    });
    return { data: { id, name: asString(ctx.body.name), count: musicIds.length } };
  },

  'POST /playlists/{id}/items': async (ctx) => {
    requireJwt(ctx);
    requireFields(ctx.body, ['musicId']);
    const id = Number(ctx.params.id);
    if (!(await ctx.store.get('playlists', { id }))) {
      fail(1002);
    }
    const musicId = asString(ctx.body.musicId);
    const position = asNumber(ctx.body.position, 0);
    ctx.ops.push({
      op: 'insert', table: 'playlist_items',
      row: { playlist_id: id, music_id: musicId, position, created_at: ctx.nowSec },
    });
    ctx.ops.push({ op: 'update', table: 'playlists', where: { id }, patch: { updated_at: ctx.nowSec } });
    return { data: { added: true, playlistId: id, musicId, position } };
  },

  'DELETE /playlists/{id}/items/{musicId}': async (ctx) => {
    requireJwt(ctx);
    const id = Number(ctx.params.id);
    ctx.ops.push({
      op: 'remove', table: 'playlist_items',
      where: { playlist_id: id, music_id: ctx.params.musicId },
    });
    ctx.ops.push({ op: 'update', table: 'playlists', where: { id }, patch: { updated_at: ctx.nowSec } });
    return { data: { removed: true, playlistId: id, musicId: ctx.params.musicId } };
  },
};

import type { Ctx } from '../types';
import { requireJwt } from '../lib/context';
import { enqueueDownlink } from '../lib/mqtt';
import { presignPut, publicUrl } from '../lib/r2';
import type { HandlerMap } from '../lib/router';
import { writeSnapshot, readSnapshot } from '../lib/scene';
import { asNumber, asString, envInt, envStr, fail, randomId } from '../lib/util';

function publicAsset(row: Record<string, unknown>) {
  return {
    assetId: row.id, r2Key: row.r2_key, bytes: row.bytes,
    width: row.width, height: row.height, mime: row.mime,
    createdAt: row.created_at, deletedAt: row.deleted_at ?? null,
  };
}

function assetUrl(ctx: Ctx, assetId: string): string {
  return publicUrl(ctx.env, envStr(ctx.env, 'R2_STANDBY_PREFIX', 'standby/'), assetId);
}

export const handlers: HandlerMap = {
  'POST /standby/presign': async (ctx) => {
    const userId = requireJwt(ctx);
    const existing = await ctx.store.list('standby_assets', { user_id: userId });
    const active = existing.filter((row) => row.deleted_at === null || row.deleted_at === undefined);
    if (active.length >= 20) {
      fail(2003);
    }
    const assetId = randomId('sb');
    const ttl = envInt(ctx.env, 'STANDBY_PRESIGN_TTL_SECONDS', 300);
    const r2Key = `${envStr(ctx.env, 'R2_STANDBY_PREFIX', 'standby/')}${assetId}`;
    const upload = await presignPut(ctx.env, r2Key, ttl);
    ctx.ops.push({
      op: 'insert',
      table: 'standby_assets',
      row: {
        id: assetId, user_id: userId,
        r2_key: r2Key,
        bytes: 0, width: null, height: null, mime: ctx.body.mime ?? null,
        created_at: ctx.nowSec, deleted_at: null,
      },
    });
    return {
      data: {
        assetId,
        uploadUrl: upload.url,
        contentUrl: assetUrl(ctx, assetId),
        expiresAt: upload.expiresAt,
      },
    };
  },

  'POST /standby/commit': async (ctx) => {
    const userId = requireJwt(ctx);
    const assetId = asString(ctx.body.assetId);
    const asset = await ctx.store.get('standby_assets', { id: assetId });
    if (!asset || String(asset.user_id) !== userId) {
      fail(1002);
    }
    ctx.ops.push({
      op: 'update', table: 'standby_assets', where: { id: assetId },
      patch: {
        bytes: asNumber(ctx.body.bytes, 0),
        width: ctx.body.width ?? null,
        height: ctx.body.height ?? null,
        mime: ctx.body.mime ?? null,
      },
    });
    const snapshot = await readSnapshot(ctx, userId);
    await writeSnapshot(ctx, userId, snapshot.scene, { standby: { assetId, url: assetUrl(ctx, assetId) } });
    return { data: { committed: true, asset: publicAsset({ ...asset, ...ctx.body }) } };
  },

  'DELETE /standby/assets/{id}': async (ctx) => {
    const userId = requireJwt(ctx);
    const asset = await ctx.store.get('standby_assets', { id: ctx.params.id });
    if (!asset || String(asset.user_id) !== userId) {
      fail(1002);
    }
    ctx.ops.push({
      op: 'update', table: 'standby_assets', where: { id: ctx.params.id },
      patch: { deleted_at: ctx.nowSec },
    });
    const downlink = await enqueueDownlink(
      ctx, userId, 'standby.set', '*', { assetId: null },
      `standby.delete:${ctx.params.id}:${ctx.nowSec}`,
    );
    return { data: { deleted: true, assetId: ctx.params.id, msgId: downlink.msgId } };
  },
};

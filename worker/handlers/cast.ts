import { CAST_CONTENT_TYPES } from '../../src/lib/contracts';
import type { Ctx, Row } from '../types';
import { requireJwt } from '../lib/context';
import { enqueueDownlink } from '../lib/mqtt';
import { presignGet, presignPut } from '../lib/r2';
import type { HandlerMap } from '../lib/router';
import { readSnapshot, restoreSnapshot, writeSnapshot } from '../lib/scene';
import { asRow, asString, envInt, envStr, fail, randomId, requireFields } from '../lib/util';

function r2Key(ctx: Ctx, assetId: string): string {
  return `${envStr(ctx.env, 'R2_CAST_PREFIX', 'cast/')}${assetId}`;
}

export const handlers: HandlerMap = {
  'POST /cast/presign': async (ctx) => {
    const userId = requireJwt(ctx);
    requireFields(ctx.body, ['contentType']);
    const contentType = asString(ctx.body.contentType);
    if (contentType !== 'image' && contentType !== 'pdf') {
      fail(2001, 'contentType 只能是 image 或 pdf');
    }
    const assetId = randomId('asset');
    const ttl = envInt(ctx.env, 'CAST_PRESIGN_TTL_SECONDS', 600);
    const upload = await presignPut(ctx.env, r2Key(ctx, assetId), ttl);
    const read = await presignGet(ctx.env, r2Key(ctx, assetId), ttl);
    ctx.ops.push({
      op: 'insert',
      table: 'cast_assets',
      row: {
        id: assetId, user_id: userId, r2_key: r2Key(ctx, assetId),
        content_kind: contentType, mime: ctx.body.mime ?? null,
        bytes: ctx.body.bytes ?? null, created_at: ctx.nowSec, deleted_at: null,
      },
    });
    return {
      data: {
        assetId,
        uploadUrl: upload.url,
        contentUrl: read.url,
        expiresAt: read.expiresAt,
      },
    };
  },

  'POST /cast/start': async (ctx) => {
    const userId = requireJwt(ctx);
    requireFields(ctx.body, ['contentType']);
    const contentType = asString(ctx.body.contentType);
    if (!(CAST_CONTENT_TYPES as readonly string[]).includes(contentType)) {
      fail(2001, 'contentType 只能是 text / image / pdf');
    }
    const to = asString(ctx.body.to) || asString(ctx.body.deviceId);
    if (!to || to === '*') {
      fail(2001, 'cast.start 必须指定单台 deviceId，不能 to=*');
    }
    let contentUrl = asString(ctx.body.contentUrl);
    if (contentType !== 'text') {
      const assetId = asString(ctx.body.assetId);
      const asset = assetId ? await ctx.store.get('cast_assets', { id: assetId }) : null;
      if (!asset || String(asset.user_id) !== userId) {
        fail(4110);
      }
      if (!contentUrl) {
        const read = await presignGet(ctx.env, r2Key(ctx, assetId), 600);
        contentUrl = read.url;
      }
    }
    const previous = await readSnapshot(ctx, userId);
    const castId = randomId('cast');
    const ttl = envInt(ctx.env, 'CAST_UNDO_TTL_SECONDS', 3);
    const cast: Row = {
      castId, contentType,
      content: asString(ctx.body.content),
      contentUrl: contentUrl || null,
      assetId: asString(ctx.body.assetId) || null,
    };
    ctx.ops.push({
      op: 'insert',
      table: 'cast_undo',
      row: {
        cast_id: castId, user_id: userId, device_id: to,
        previous_scene: previous.scene,
        previous_payload_json: JSON.stringify(previous.payload),
        expires_at: ctx.nowSec + ttl, used_at: null, created_at: ctx.nowSec,
      },
    });
    await writeSnapshot(ctx, userId, 'cast', { cast });
    const downlink = await enqueueDownlink(
      ctx, userId, 'cast.start', to, cast,
      `cast.start:${castId}`, { castId },
    );
    return { data: { castId, msgId: downlink.msgId, undoExpiresAt: ctx.nowSec + ttl } };
  },

  'POST /cast/end': async (ctx) => {
    const userId = requireJwt(ctx);
    const to = asString(ctx.body.to) || asString(ctx.body.deviceId) || '*';
    await writeSnapshot(ctx, userId, 'standby', { cast: null });
    const downlink = await enqueueDownlink(
      ctx, userId, 'cast.end', to, {}, `cast.end:${userId}:${randomId('c')}`,
    );
    return { data: { msgId: downlink.msgId } };
  },

  'POST /cast/undo': async (ctx) => {
    const userId = requireJwt(ctx);
    requireFields(ctx.body, ['castId']);
    const castId = asString(ctx.body.castId);
    const undo = await ctx.store.get('cast_undo', { cast_id: castId });
    if (!undo || String(undo.user_id) !== userId || undo.used_at !== null || Number(undo.expires_at) < ctx.nowSec) {
      fail(4103);
    }
    let previousPayload: Row = {};
    try {
      previousPayload = asRow(JSON.parse(String(undo.previous_payload_json)));
    } catch {
      previousPayload = {};
    }
    ctx.ops.push({
      op: 'update', table: 'cast_undo', where: { cast_id: castId }, patch: { used_at: ctx.nowSec },
    });
    const version = await restoreSnapshot(ctx, userId, String(undo.previous_scene), previousPayload);
    const downlink = await enqueueDownlink(
      ctx, userId, 'cast.undo', String(undo.device_id),
      { castId, previousScene: undo.previous_scene, previousPayload },
      `cast.undo:${castId}`, { castId, version },
    );
    return { data: { undone: true, castId, version, msgId: downlink.msgId } };
  },
};

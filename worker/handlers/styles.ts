import { isScene } from '../../src/lib/contracts';
import type { Ctx, Row } from '../types';
import { requireJwt } from '../lib/context';
import { enqueueDownlink } from '../lib/mqtt';
import type { HandlerMap } from '../lib/router';
import { readSnapshot, writeSnapshot } from '../lib/scene';
import { asRow, fail, randomId } from '../lib/util';

function sceneParam(ctx: Ctx): string {
  const scene = ctx.params.scene;
  if (!isScene(scene)) {
    fail(4104);
  }
  return scene;
}

export const handlers: HandlerMap = {
  'GET /styles/{scene}': async (ctx) => {
    const userId = requireJwt(ctx);
    const scene = sceneParam(ctx);
    const row = await ctx.store.get('scene_styles', { user_id: userId, scene });
    return {
      data: {
        scene,
        styleJson: row?.style_json ? asRow(JSON.parse(String(row.style_json))) : {},
        styleVersion: Number(row?.style_version ?? 0),
        updatedAt: row?.updated_at ?? null,
      },
    };
  },

  'PUT /styles/{scene}': async (ctx) => {
    const userId = requireJwt(ctx);
    const scene = sceneParam(ctx);
    const styleJson = asRow(ctx.body.styleJson ?? ctx.body.style ?? ctx.body);
    const existing = await ctx.store.get('scene_styles', { user_id: userId, scene });
    const version = Number(existing?.style_version ?? 0) + 1;
    const row: Row = {
      user_id: userId, scene, style_json: JSON.stringify(styleJson),
      style_version: version, updated_at: ctx.nowSec,
    };
    ctx.ops.push({ op: 'replace', table: 'scene_styles', key: { user_id: userId, scene }, row });
    const downlink = await enqueueDownlink(
      ctx, userId, 'display.style', '*', { scene, styleJson },
      `style:${userId}:${scene}:${version}`, { styleVersion: version },
    );
    await writeSnapshot(ctx, userId, (await readSnapshot(ctx, userId)).scene, { style: { scene, styleJson } });
    return { data: { scene, styleVersion: version, msgId: downlink.msgId } };
  },

  'POST /control/style': async (ctx) => {
    const userId = requireJwt(ctx);
    const scene = String(ctx.body.scene ?? 'article');
    if (!isScene(scene)) {
      fail(4104);
    }
    const styleJson = asRow(ctx.body.styleJson ?? ctx.body.style ?? {});
    const snapshot = await readSnapshot(ctx, userId);
    const version = snapshot.version + 1;
    const downlink = await enqueueDownlink(
      ctx, userId, 'display.style', '*', { scene, styleJson },
      `style.immediate:${userId}:${version}:${randomId('s')}`, { styleVersion: version },
    );
    return { data: { msgId: downlink.msgId, styleVersion: version } };
  },

  'GET /scene/snapshot': async (ctx) => {
    const userId = requireJwt(ctx);
    const snapshot = await readSnapshot(ctx, userId);
    return {
      data: {
        scene: snapshot.scene,
        version: snapshot.version,
        controllerOnline: snapshot.controllerOnline === 1,
        updatedAt: snapshot.updatedAt,
      },
    };
  },
};

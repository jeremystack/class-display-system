import { PRESELECTION_SCENES } from '../../src/lib/contracts';
import type { Ctx, Row } from '../types';
import { requireJwt } from '../lib/context';
import type { HandlerMap } from '../lib/router';
import { asRow, asString, fail, randomId } from '../lib/util';

function sceneParam(ctx: Ctx): string {
  const scene = ctx.params.scene;
  if (!(PRESELECTION_SCENES as readonly string[]).includes(scene)) {
    fail(4106);
  }
  return scene;
}

function normalizeItem(scene: string, raw: unknown): Row {
  const item = asRow(raw);
  const itemType = asString(item.itemType ?? item.item_type);
  if (!itemType) {
    fail(2001, '预选条目缺少 itemType');
  }
  if (scene === 'cast' && !['text', 'image', 'pdf'].includes(itemType)) {
    fail(2001, '板书预选 itemType 只能是 text / image / pdf');
  }
  if (itemType === 'image' || itemType === 'pdf') {
    if (!item.assetId && !item.r2Key) {
      fail(2001, '图片 / PDF 预选必须带 assetId 或 r2Key');
    }
  }
  return {
    itemId: asString(item.itemId ?? item.item_id) || randomId('pre'),
    itemType,
    payload: asRow(item.payload ?? item),
  };
}

export const handlers: HandlerMap = {
  'GET /preselections/{scene}': async (ctx) => {
    const userId = requireJwt(ctx);
    const scene = sceneParam(ctx);
    const rows = await ctx.store.list('preselections', { user_id: userId, scene });
    rows.sort((a, b) => Number(a.sort_order ?? 0) - Number(b.sort_order ?? 0));
    return {
      data: {
        scene,
        items: rows.map((row) => ({
          itemId: row.item_id,
          itemType: row.item_type,
          sortOrder: row.sort_order,
          payload: row.payload_json ? asRow(JSON.parse(String(row.payload_json))) : {},
        })),
      },
    };
  },

  'PUT /preselections/{scene}': async (ctx) => {
    const userId = requireJwt(ctx);
    const scene = sceneParam(ctx);
    const rawItems = Array.isArray(ctx.body.items) ? ctx.body.items : [];
    const items = rawItems.map((item) => normalizeItem(scene, item));
    ctx.ops.push({ op: 'remove', table: 'preselections', where: { user_id: userId, scene } });
    items.forEach((item, index) => {
      ctx.ops.push({
        op: 'insert',
        table: 'preselections',
        row: {
          user_id: userId, scene, item_id: item.itemId, item_type: item.itemType,
          payload_json: JSON.stringify(item.payload), sort_order: index,
          created_at: ctx.nowSec, updated_at: ctx.nowSec,
        },
      });
    });
    return { data: { scene, count: items.length } };
  },

  'DELETE /preselections/{scene}/{itemId}': async (ctx) => {
    const userId = requireJwt(ctx);
    const scene = sceneParam(ctx);
    const itemId = ctx.params.itemId;
    const existing = await ctx.store.get('preselections', { user_id: userId, scene, item_id: itemId });
    if (!existing) {
      fail(1002);
    }
    ctx.ops.push({ op: 'remove', table: 'preselections', where: { user_id: userId, scene, item_id: itemId } });
    return { data: { deleted: true, itemId } };
  },

  'POST /preselections/{scene}/reorder': async (ctx) => {
    const userId = requireJwt(ctx);
    const scene = sceneParam(ctx);
    const ids = Array.isArray(ctx.body.itemIds) ? ctx.body.itemIds.map(String) : [];
    if (ids.length === 0) {
      fail(2001, 'itemIds 不能为空');
    }
    ids.forEach((itemId, index) => {
      ctx.ops.push({
        op: 'update',
        table: 'preselections',
        where: { user_id: userId, scene, item_id: itemId },
        patch: { sort_order: index, updated_at: ctx.nowSec },
      });
    });
    return { data: { scene, reordered: ids.length } };
  },
};

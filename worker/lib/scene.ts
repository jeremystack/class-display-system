import type { Ctx, Row } from '../types';

export interface Snapshot {
  userId: string;
  scene: string;
  version: number;
  payload: Row;
  controllerOnline: number;
  updatedAt: number;
}

export async function readSnapshot(ctx: Ctx, userId: string): Promise<Snapshot> {
  const row = await ctx.store.get('scene_snapshot', { user_id: userId });
  let payload: Row = {};
  if (row?.payload_json) {
    try {
      payload = JSON.parse(String(row.payload_json)) as Row;
    } catch {
      payload = {};
    }
  }
  return {
    userId,
    scene: String(row?.scene ?? 'standby'),
    version: Number(row?.version ?? 1),
    payload,
    controllerOnline: Number(row?.controller_online ?? 0),
    updatedAt: Number(row?.updated_at ?? ctx.nowSec),
  };
}

/** 更新 scene_snapshot；version 自增，并把快照变更登记进 outbox 供 hello 重放。 */
export async function writeSnapshot(
  ctx: Ctx,
  userId: string,
  scene: string,
  patch: Row,
  controllerOnline = 1,
): Promise<number> {
  const current = await readSnapshot(ctx, userId);
  const version = current.version + 1;
  const merged: Row = { ...current.payload, ...patch };
  const row: Row = {
    user_id: userId,
    scene,
    payload_json: JSON.stringify({ ...merged, scene, version, updatedAt: ctx.nowSec }),
    version,
    // 会话级控制端标识尚未实现（现网靠 controller_online 判定）；此处不得写入
    // topic 前缀等无关值，否则会让「会话」字段看起来有值却毫无语义。
    controller_session_id: null,
    controller_online: controllerOnline,
    updated_at: ctx.nowSec,
  };
  ctx.ops.push({ op: 'replace', table: 'scene_snapshot', key: { user_id: userId }, row });
  await ctx.enqueue(
    'scene.snapshot',
    'scene_snapshot',
    userId,
    { scene, version, userId },
    `scene.snapshot:${userId}:${version}`,
  );
  return version;
}

/** 屏端上行 state.report 的最新摘要；不改变 scene / version，不写 playback_state。 */
export async function updateDisplayState(ctx: Ctx, userId: string, report: Row): Promise<void> {
  const current = await readSnapshot(ctx, userId);
  const row = await ctx.store.get('scene_snapshot', { user_id: userId });
  const payload = { ...current.payload, displayState: { ...report, stateTs: ctx.nowSec } };
  ctx.ops.push({
    op: 'replace',
    table: 'scene_snapshot',
    key: { user_id: userId },
    row: {
      user_id: userId,
      scene: current.scene,
      payload_json: JSON.stringify(payload),
      version: current.version,
      controller_session_id: row?.controller_session_id ?? null,
      controller_online: current.controllerOnline,
      updated_at: ctx.nowSec,
    },
  });
}

/** 3 秒撤销：整份恢复到本次发送前的场景与载荷。 */
export async function restoreSnapshot(
  ctx: Ctx,
  userId: string,
  scene: string,
  payload: Row,
): Promise<number> {
  const current = await readSnapshot(ctx, userId);
  const version = current.version + 1;
  ctx.ops.push({
    op: 'replace',
    table: 'scene_snapshot',
    key: { user_id: userId },
    row: {
      user_id: userId,
      scene,
      payload_json: JSON.stringify({ ...payload, scene, version, updatedAt: ctx.nowSec }),
      version,
      controller_session_id: current.controllerOnline === 1 ? 'controller' : null,
      controller_online: current.controllerOnline,
      updated_at: ctx.nowSec,
    },
  });
  await ctx.enqueue('scene.snapshot', 'scene_snapshot', userId, { scene, version, userId }, `scene.snapshot:${userId}:${version}`);
  return version;
}

/** 从 scene_snapshot 生成 hello 重放序列（顺序固定，不读 playback_state）。 */
export function buildReplay(snapshot: Snapshot): { type: string; payload: Row }[] {
  const steps: { type: string; payload: Row }[] = [];
  steps.push({ type: 'display.style', payload: { scene: snapshot.scene } });
  if (snapshot.scene === 'music' && snapshot.payload.music) {
    steps.push({ type: 'player.sync', payload: snapshot.payload.music as Row });
  }
  if (snapshot.scene === 'article' && snapshot.payload.article) {
    steps.push({ type: 'article.navigate', payload: snapshot.payload.article as Row });
  }
  if (snapshot.scene === 'cast' && snapshot.payload.cast) {
    steps.push({ type: 'cast.start', payload: snapshot.payload.cast as Row });
  }
  if (snapshot.scene === 'standby') {
    steps.push({ type: 'standby.set', payload: {} });
  }
  return steps;
}

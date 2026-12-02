import type { Ctx, Row } from '../types';
import { requireJwt } from '../lib/context';
import { enqueueDownlink } from '../lib/mqtt';
import type { HandlerMap } from '../lib/router';
import { readSnapshot, writeSnapshot } from '../lib/scene';
import { asNumber, asRow, asString, clamp, envInt, fail, randomId, requireFields } from '../lib/util';

const STAGES = ['none', 'bg', 'title', 'lyric'];
const STATES = ['idle', 'playing', 'paused', 'ended'];

function defaultMusic(): Row {
  return {
    musicId: '', positionMs: 0, isPlaying: false, volume: 50,
    track: 'main', stage: 'none',
  };
}

async function guardAudioAllowed(ctx: Ctx): Promise<void> {
  const userId = requireJwt(ctx);
  const snapshot = await readSnapshot(ctx, userId);
  if (snapshot.scene === 'article' || snapshot.scene === 'cast') {
    fail(4096);
  }
  const lease = await ctx.store.get('audio_leases', { user_id: userId });
  const deviceId = asString(ctx.body.deviceId);
  if (
    lease && Number(lease.expires_at) > ctx.nowSec
    && String(lease.device_id) !== deviceId && deviceId
  ) {
    fail(4095);
  }
}

async function applyPlayer(
  ctx: Ctx,
  type: string,
  patch: Row,
  options: { scene?: string; guard?: boolean } = {},
): Promise<Row> {
  const userId = requireJwt(ctx);
  if (options.guard) {
    await guardAudioAllowed(ctx);
  }
  const snapshot = await readSnapshot(ctx, userId);
  const music: Row = { ...defaultMusic(), ...asRow(snapshot.payload.music), ...patch };
  if (!STAGES.includes(String(music.stage))) music.stage = 'bg';
  if (!STATES.includes(String(music.playerState ?? 'idle'))) music.playerState = 'idle';
  const scene = options.scene ?? (snapshot.scene === 'standby' ? 'music' : snapshot.scene);
  await writeSnapshot(ctx, userId, scene, { music });
  ctx.ops.push({
    op: 'update', table: 'playback_state', where: { id: 1 },
    patch: {
      current_item: music.musicId || null,
      current_type: scene,
      playback_time: asNumber(music.positionMs, 0),
      volume: asNumber(music.volume, 50),
      is_playing: music.isPlaying ? 1 : 0,
      device_id: asString(ctx.body.deviceId) || null,
      updated_at: ctx.nowSec,
    },
  });
  const downlink = await enqueueDownlink(
    ctx, userId, type, '*', music,
    `player:${userId}:${type}:${randomId('p')}`,
  );
  return { msgId: downlink.msgId, music };
}

export const handlers: HandlerMap = {
  'POST /control/play': async (ctx) => {
    requireFields(ctx.body, ['musicId']);
    const data = await applyPlayer(ctx, 'player.play', {
      musicId: asString(ctx.body.musicId),
      isPlaying: true,
      playerState: 'playing',
      stage: 'lyric',
      positionMs: asNumber(ctx.body.positionMs, 0),
    }, { scene: 'music', guard: true });
    return { data };
  },

  'POST /control/pause': async (ctx) => ({
    data: await applyPlayer(ctx, 'player.pause', { isPlaying: false, playerState: 'paused' }),
  }),

  'POST /control/resume': async (ctx) => ({
    data: await applyPlayer(ctx, 'player.resume', { isPlaying: true, playerState: 'playing' }, { guard: true }),
  }),

  'POST /control/seek': async (ctx) => ({
    data: await applyPlayer(ctx, 'player.seek', { positionMs: Math.max(0, asNumber(ctx.body.positionMs, 0)) }),
  }),

  'POST /control/stop': async (ctx) => ({
    // CO-001：ended 停留 ended、不自动续播、不归零；stop 是显式人工动作才归零。
    data: await applyPlayer(ctx, 'player.stop', { isPlaying: false, playerState: 'ended', positionMs: 0, stage: 'bg' }),
  }),

  'POST /control/volume': async (ctx) => ({
    data: await applyPlayer(ctx, 'player.volume', { volume: clamp(asNumber(ctx.body.volume, 50), 0, 100) }),
  }),

  'POST /control/track': async (ctx) => {
    const track = asString(ctx.body.track);
    if (track !== 'main' && track !== 'accompaniment') {
      fail(2001, 'track 只能是 main 或 accompaniment');
    }
    return { data: await applyPlayer(ctx, 'player.track', { track }) };
  },

  'POST /control/audio-error': async (ctx) => {
    const userId = requireJwt(ctx);
    const reason = asString(ctx.body.reason);
    if (!['audio_unreachable', 'decode_failed', 'missing_main', 'missing_accompaniment'].includes(reason)) {
      fail(2001, 'reason 非法');
    }
    const downlink = await enqueueDownlink(
      ctx, userId, 'player.error', '*',
      { reason, musicId: asString(ctx.body.musicId), message: asString(ctx.body.message) },
      `player.error:${userId}:${randomId('e')}`,
    );
    return { data: { msgId: downlink.msgId } };
  },

  'POST /control/audio-lease': async (ctx) => {
    const userId = requireJwt(ctx);
    requireFields(ctx.body, ['deviceId']);
    const deviceId = asString(ctx.body.deviceId);
    const existing = await ctx.store.get('audio_leases', { user_id: userId });
    if (
      existing && Number(existing.expires_at) > ctx.nowSec
      && String(existing.device_id) !== deviceId
    ) {
      fail(4095);
    }
    const ttl = envInt(ctx.env, 'AUDIO_LEASE_TTL_SECONDS', 3);
    ctx.ops.push({
      op: 'replace', table: 'audio_leases', key: { user_id: userId },
      row: { user_id: userId, device_id: deviceId, expires_at: ctx.nowSec + ttl, updated_at: ctx.nowSec },
    });
    return { data: { acquired: true, expiresAt: ctx.nowSec + ttl, deviceId } };
  },

  'DELETE /control/audio-lease': async (ctx) => {
    const userId = requireJwt(ctx);
    ctx.ops.push({ op: 'remove', table: 'audio_leases', where: { user_id: userId } });
    return { data: { released: true } };
  },
};

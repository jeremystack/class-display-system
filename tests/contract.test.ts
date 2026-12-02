import Ajv, { type AnySchema } from 'ajv';
import { describe, expect, it } from 'vitest';

import restSchema from '../schemas/rest.schema.json';
import cmdSchema from '../schemas/mqtt.cmd.schema.json';
import ackSchema from '../schemas/mqtt.ack.schema.json';
import articleStepSchema from '../schemas/mqtt.article-step.schema.json';
import stateReportSchema from '../schemas/mqtt.state-report.schema.json';
import helloSchema from '../schemas/mqtt.device-hello.schema.json';
import castUndoSchema from '../schemas/mqtt.cast-undo.schema.json';
import playerErrorSchema from '../schemas/mqtt.player-error.schema.json';
import snapshotSchema from '../schemas/scene-snapshot.schema.json';
import errorsRegistry from '../schemas/errors.json';
import endpointsCatalog from '../schemas/rest.endpoints.json';
import typesRegistry from '../schemas/mqtt.types.json';

import {
  ARTICLE_STEP_DIRECTIONS,
  BASELINE,
  DOWNLINK_TYPES,
  MQTT_TYPES,
  PAGE_MAP_FIELDS,
  PAGE_MAP_LEGACY_FIELDS,
  UPLINK_TYPES,
  isToField,
} from '../src/lib/contracts';
import {
  MQTT_ERRORS,
  REST_ERRORS,
  mqttError,
  restCodeForMqtt,
  restError,
  restResponse,
} from '../src/lib/errors';
import { computeBackoffSeconds, makeOutboxEvent, nextStateAfterFailure, outboxInsertStatement } from '../worker/lib/outbox';
import { decideAcl, decideAuthn, parseAclRequest, parseAuthnRequest } from '../worker/lib/emqx-auth';
import { hmacSha256Hex } from '../worker/lib/crypto';
import { deviceTokenHash } from '../worker/lib/auth';
import { verifyDeviceToken, type D1Like } from '../worker/lib/device-token';
import { handleRequest, type Env } from '../worker';
import { MemoryStore } from '../worker/lib/store';

const ajv = new Ajv({ allErrors: true, strict: false });
function validate(schema: unknown, payload: unknown): boolean {
  const result = ajv.compile(schema as AnySchema)(payload);
  return result === true;
}

const NOW = 1763350000000;

const cmd = (type: string, to: string | null = '*', payload: Record<string, unknown> = {}) => {
  const base: Record<string, unknown> = { v: 1, msgId: 'm-01', ts: NOW, type, payload };
  if (to !== null) base.to = to;
  return base;
};

const pageMap10 = {
  anchor: { verseSn: 12, charOffset: 0 },
  unit: 'page',
  pageIndex: 2,
  pageCount: 12,
  sectionIndex: 3,
  sectionCount: 6,
  viewLines: 5,
  subPage: 2,
  subCount: 2,
  src: 'display',
};

describe('CO-001 constants', () => {
  it('keeps the signed baseline and type registry in sync', () => {
    expect(BASELINE).toBe('V3.0.1 / prototype V2.3.11 / CO-001');
    expect(MQTT_TYPES).toHaveLength(24);
    expect(DOWNLINK_TYPES).toHaveLength(20);
    expect(UPLINK_TYPES).toHaveLength(4);
    expect(MQTT_TYPES).toEqual(typesRegistry.types.map((t) => t.type));
  });

  it('defines the 10-field pageMap and article step directions', () => {
    expect(PAGE_MAP_FIELDS).toHaveLength(10);
    expect(PAGE_MAP_LEGACY_FIELDS).toEqual([
      'anchor', 'unit', 'pageIndex', 'pageCount', 'sectionIndex', 'sectionCount', 'viewLines',
    ]);
    expect(ARTICLE_STEP_DIRECTIONS).toEqual(['next', 'prev']);
    expect(isToField('*')).toBe(true);
    expect(isToField('dev_001')).toBe(true);
    expect(isToField('all')).toBe(false);
    expect(isToField('u/+/cmd')).toBe(false);
  });
});

describe('error registry', () => {
  it('has unique codes and valid MQTT → REST mappings', () => {
    expect(new Set(REST_ERRORS.map((e) => e.code)).size).toBe(REST_ERRORS.length);
    expect(new Set(MQTT_ERRORS.map((e) => e.code)).size).toBe(MQTT_ERRORS.length);
    for (const item of MQTT_ERRORS) {
      expect(() => restError(item.rest)).not.toThrow();
      expect(restCodeForMqtt(item.code)).toBe(item.rest);
    }
    expect(REST_ERRORS).toHaveLength(errorsRegistry.rest.length);
    expect(MQTT_ERRORS).toHaveLength(errorsRegistry.mqtt.length);
  });

  it('does not reuse 4094 for the terminal limit and keeps 4004 audio-only', () => {
    expect(restError(4100).error).toBe('terminal_limit');
    expect(restError(4094).error).toBe('too_many_attempts');
    expect(mqttError(4004).error).toBe('audio_unreachable');
    expect(mqttError(4007).rest).toBe(4093);
    expect(mqttError(4013).rest).toBe(4100);
  });

  it('builds a valid envelope with Retry-After when required', () => {
    const ok = restResponse(0, { baseline: BASELINE }, {}, NOW);
    expect(validate(restSchema, ok.body)).toBe(true);
    expect(ok.status).toBe(200);
    expect(ok.body.code).toBe(0);

    const limited = restResponse(4094, null, {}, NOW);
    expect(validate(restSchema, limited.body)).toBe(true);
    expect(limited.status).toBe(429);
    expect(limited.headers['Retry-After']).toBe('60');
    expect(limited.body.error).toBe('too_many_attempts');
  });

  it('references only registered REST codes from the endpoint catalog', () => {
    const codes = new Set(REST_ERRORS.map((e) => e.code));
    for (const endpoint of endpointsCatalog.endpoints) {
      for (const code of endpoint.errors) {
        expect(codes.has(code)).toBe(true);
      }
    }
    expect(endpointsCatalog.endpoints).toHaveLength(74);
  });
});

describe('MQTT JSON Schemas', () => {
  it('enforces the to field and rejects target / all', () => {
    expect(validate(cmdSchema, cmd('article.step'))).toBe(true);
    expect(validate(cmdSchema, cmd('device.bindState', null))).toBe(true);
    expect(validate(cmdSchema, cmd('player.play', null))).toBe(false);
    expect(validate(cmdSchema, cmd('player.play', 'all'))).toBe(false);
    expect(validate(cmdSchema, { ...cmd('player.play'), target: 'all' })).toBe(false);
    expect(validate(cmdSchema, cmd('unknown.type'))).toBe(false);
  });

  it('validates article.step payload', () => {
    expect(validate(articleStepSchema, cmd('article.step', '*', { dir: 'next' }))).toBe(true);
    expect(validate(articleStepSchema, cmd('article.step', '*', { dir: 'prev' }))).toBe(true);
    expect(validate(articleStepSchema, cmd('article.step', '*', { dir: 'up' }))).toBe(false);
    expect(validate(articleStepSchema, { ...cmd('article.step'), kind: 'articleStep' })).toBe(false);
  });

  it('accepts 10-field pageMap and legacy 7-field reports', () => {
    const report = (pm: Record<string, unknown>) => ({
      v: 1, msgId: 'd-07', ts: NOW, type: 'state.report', deviceId: 'dev_001', userId: 'u_001',
      payload: { scene: 'article', pageMap: pm },
    });
    expect(validate(stateReportSchema, report(pageMap10))).toBe(true);
    const legacy = {
      anchor: pageMap10.anchor,
      unit: pageMap10.unit,
      pageIndex: pageMap10.pageIndex,
      pageCount: pageMap10.pageCount,
      sectionIndex: pageMap10.sectionIndex,
      sectionCount: pageMap10.sectionCount,
      viewLines: pageMap10.viewLines,
    };
    expect(validate(stateReportSchema, report(legacy))).toBe(true);
    expect(validate(stateReportSchema, report({ ...pageMap10, subPage: 0 }))).toBe(false);
    expect(validate(stateReportSchema, report({ ...pageMap10, src: 'console' }))).toBe(false);
    expect(validate(stateReportSchema, report({ ...pageMap10, extraField: 1 }))).toBe(false);
  });

  it('validates hello, undo, player.error, ack and scene snapshot', () => {
    const hello = {
      v: 1, msgId: 'h-01', ts: NOW, type: 'device.hello',
      deviceId: 'dev_001', userId: 'u_001', payload: { reason: 'reconnect' },
    };
    expect(validate(helloSchema, hello)).toBe(true);
    expect(validate(helloSchema, { ...hello, payload: {} })).toBe(false);

    const undo = {
      ...cmd('cast.undo', 'dev_001', {
        castId: 'c-01', previousScene: 'article', previousPayload: {},
      }),
      castId: 'c-01',
    };
    expect(validate(castUndoSchema, undo)).toBe(true);
    expect(validate(castUndoSchema, { ...undo, payload: { castId: 'c-01' } })).toBe(false);

    expect(validate(playerErrorSchema, cmd('player.error', '*', { reason: 'missing_main' }))).toBe(true);
    expect(validate(playerErrorSchema, cmd('player.error', '*', { reason: 'url_expired' }))).toBe(false);

    const ack = {
      v: 1, msgId: 'a-01', ts: NOW, type: 'ack', replyTo: 'm-01',
      deviceId: 'dev_001', ok: true, payload: { code: 0 },
    };
    expect(validate(ackSchema, ack)).toBe(true);
    expect(validate(ackSchema, { ...ack, payload: { ok: true } })).toBe(false);

    const snapshot = {
      scene: 'music', version: 3, updatedAt: NOW, controllerSessionId: null,
      music: {
        musicId: 's-01', positionMs: 42500, isPlaying: true,
        volume: 50, track: 'main', stage: 'lyric',
      },
      article: { volumeId: 18, chapterSn: 3, verseSn: 12, subPage: 2, subCount: 3 },
    };
    expect(validate(snapshotSchema, snapshot)).toBe(true);
    expect(validate(snapshotSchema, { ...snapshot, scene: 'bible' })).toBe(false);
  });
});

describe('outbox consistency helpers', () => {
  it('creates a D1-batchable insert with a dedupe key', () => {
    const event = makeOutboxEvent({
      id: 'o-01', aggregate: 'device_binding', aggregateId: 'dev_001',
      eventType: 'bind.approved', payload: { userId: 'u_001' },
      dedupeKey: 'bind.approved:dev_001:1',
    }, 1763350000);
    expect(event.state).toBe('pending');
    expect(event.attempts).toBe(0);
    const statement = outboxInsertStatement(event);
    expect(statement.sql).toContain('INSERT INTO outbox_events');
    expect(statement.binds).toHaveLength(9);
    expect(statement.binds[5]).toBe('bind.approved:dev_001:1');
  });

  it('backs off exponentially and dead-letters after the limit', () => {
    expect(computeBackoffSeconds(1)).toBe(3);
    expect(computeBackoffSeconds(2)).toBe(6);
    expect(computeBackoffSeconds(3)).toBe(12);
    expect(computeBackoffSeconds(20)).toBe(3600);
    expect(nextStateAfterFailure(7)).toBe('pending');
    expect(nextStateAfterFailure(8)).toBe('dead');
  });
});

describe('EMQX authn / ACL decisions', () => {
  const authn = { clientid: 'dev_001', username: 'dev_001', password: 'secret' };

  it('fails closed on invalid input or failed checks', () => {
    expect(parseAuthnRequest(null)).toBeNull();
    expect(parseAuthnRequest({ ...authn, password: '' })).toBeNull();
    expect(parseAclRequest({ ...authn, topic: 'cds/v1/u/u_001/cmd', action: 'read' })).toBeNull();
    expect(decideAuthn(authn, {
      callbackSignatureValid: true, tokenValid: true, clientidMatchesUsername: true,
    }).result).toBe('allow');
    expect(decideAuthn(authn, {
      callbackSignatureValid: false, tokenValid: true, clientidMatchesUsername: true,
    }).result).toBe('deny');
    expect(decideAuthn(authn, {
      callbackSignatureValid: true, tokenValid: false, clientidMatchesUsername: true,
    }).result).toBe('deny');
  });

  it('enforces per-device topic ACL', () => {
    const acl = (topic: string, action: 'publish' | 'subscribe', clientid = 'dev_001') =>
      decideAcl({ clientid, username: clientid, topic, action }, 'device').result;

    expect(acl('cds/v1/u/u_001/state/dev_001', 'publish')).toBe('allow');
    expect(acl('cds/v1/u/u_001/ack/dev_001', 'publish')).toBe('allow');
    expect(acl('cds/v1/u/u_001/presence/dev_001', 'publish')).toBe('allow');
    expect(acl('cds/v1/u/u_001/hello/dev_001', 'publish')).toBe('allow');
    expect(acl('cds/v1/u/u_001/state/dev_002', 'publish')).toBe('deny');
    expect(acl('cds/v1/u/u_001/cmd', 'publish')).toBe('deny');
    expect(acl('cds/v1/d/dev_001/bind', 'publish')).toBe('deny');
    expect(acl('cds/v1/u/u_001/cmd', 'subscribe')).toBe('allow');
    expect(acl('cds/v1/d/dev_001/bind', 'subscribe')).toBe('allow');
    expect(acl('cds/v1/d/dev_002/bind', 'subscribe')).toBe('deny');
    expect(acl('#', 'subscribe')).toBe('deny');
    expect(acl('$SYS/#', 'subscribe')).toBe('deny');
    expect(acl('cds/v1/u/+/cmd', 'subscribe')).toBe('deny');
    expect(decideAcl({ ...authn, topic: 'cds/v1/u/u_001/cmd', action: 'publish' }, 'worker').result).toBe('allow');
  });

  it('compares device token hashes without exposing plaintext', async () => {
    const hash = await hmacSha256Hex('pepper', 'secret');
    const db: D1Like = {
      prepare: () => ({ bind: () => ({ first: async () => ({ token_hash: hash }) }) }),
    };
    expect(await verifyDeviceToken(db, 'dev_001', hash)).toBe(true);
    expect(await verifyDeviceToken(db, 'dev_001', 'wrong')).toBe(false);
    expect(await verifyDeviceToken(undefined, 'dev_001', hash)).toBe(false);
  });
});

describe('Worker contract endpoints', () => {
  const env: Env = {
    EMQX_HOST: 'v25c7ec1.ala.cn-hangzhou.emqxsl.cn',
    EMQX_TOPIC_PREFIX: 'cds/v1',
    EMQX_HTTP_AUTHN_SECRET: 'callback-secret',
    DEVICE_TOKEN_PEPPER: 'pepper',
    CONTROL_CODE_PEPPER: 'code-pepper',
    JWT_ACCESS_SECRET: 'access-secret',
    JWT_REFRESH_SECRET: 'refresh-secret',
  };
  const store = () => new MemoryStore();

  it('reports the signed baseline at /api/v1/health', async () => {
    const response = await handleRequest(new Request('https://cds.test/api/v1/health'), env, store());
    const body = (await response.json()) as { code: number; data: Record<string, unknown> };
    expect(response.status).toBe(200);
    expect(body.code).toBe(0);
    expect(body.data.baseline).toBe(BASELINE);
    expect(body.data.endpointCount).toBe(74);
  });

  it('dispatches catalogued endpoints instead of 4113 (401 without JWT)', async () => {
    const response = await handleRequest(
      new Request('https://cds.test/api/v1/control/article/step', { method: 'POST' }),
      env,
      store(),
    );
    expect(response.status).toBe(401);
    expect(((await response.json()) as { code: number }).code).toBe(1001);
  });

  it('returns 1002 for unknown paths', async () => {
    const response = await handleRequest(new Request('https://cds.test/api/v1/nope'), env, store());
    expect(response.status).toBe(404);
    expect(((await response.json()) as { code: number }).code).toBe(1002);
  });

  it('denies EMQX authn when callback signature is missing', async () => {
    const response = await handleRequest(
      new Request('https://cds.test/internal/emqx/auth', {
        method: 'POST',
        body: JSON.stringify({ clientid: 'dev_001', username: 'dev_001', password: 'pw' }),
      }),
      env,
      store(),
    );
    expect(((await response.json()) as { result: string }).result).toBe('deny');
  });

  it('allows EMQX authn with a valid signature and matching device token', async () => {
    const memory = store();
    const raw = JSON.stringify({ clientid: 'dev_001', username: 'dev_001', password: 'pw' });
    const signature = await hmacSha256Hex('callback-secret', raw);
    memory.seed('devices', [
      { device_id: 'dev_001', token_hash: await deviceTokenHash('pepper', 'pw') },
    ]);
    const response = await handleRequest(
      new Request('https://cds.test/internal/emqx/auth', {
        method: 'POST',
        headers: { 'x-cds-callback-signature': signature },
        body: raw,
      }),
      env,
      memory,
    );
    const body = (await response.json()) as { result: string; is_superuser: boolean };
    expect(body.result).toBe('allow');
    expect(body.is_superuser).toBe(false);
  });
});

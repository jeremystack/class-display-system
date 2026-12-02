import type { Ctx } from '../types';
import { deviceTokenHash } from '../lib/auth';
import { hmacSha256Hex, timingSafeEqualHex } from '../lib/crypto';
import { decideAcl, decideAuthn, parseAclRequest, parseAuthnRequest } from '../lib/emqx-auth';
import type { HandlerMap } from '../lib/router';
import { envStr } from '../lib/util';

async function callbackSignatureValid(ctx: Ctx): Promise<boolean> {
  const secret = ctx.env.EMQX_HTTP_AUTHN_SECRET;
  const provided = ctx.request.headers.get('x-cds-callback-signature');
  if (!secret || !provided) {
    return false;
  }
  const expected = await hmacSha256Hex(secret, ctx.rawBody);
  return timingSafeEqualHex(expected, provided);
}

const deny = { result: 'deny' };

export const handlers: HandlerMap = {
  'POST /internal/emqx/auth': async (ctx) => {
    if (!(await callbackSignatureValid(ctx))) {
      return { data: deny };
    }
    let raw: unknown;
    try {
      raw = JSON.parse(ctx.rawBody) as unknown;
    } catch {
      return { data: deny };
    }
    const parsed = parseAuthnRequest(raw);
    const pepper = envStr(ctx.env, 'DEVICE_TOKEN_PEPPER', 'dev-device-pepper');
    if (!parsed || !ctx.env.DEVICE_TOKEN_PEPPER) {
      return { data: deny };
    }
    const tokenHash = await deviceTokenHash(pepper, parsed.password);
    const device = await ctx.store.get('devices', { device_id: parsed.clientid });
    const tokenValid = Boolean(device) && timingSafeEqualHex(String(device?.token_hash ?? ''), tokenHash);
    const decision = decideAuthn(parsed, {
      callbackSignatureValid: true,
      tokenValid,
      clientidMatchesUsername: parsed.username === parsed.clientid,
    });
    return { data: decision };
  },

  'POST /internal/emqx/acl': async (ctx) => {
    if (!(await callbackSignatureValid(ctx))) {
      return { data: deny };
    }
    let raw: unknown;
    try {
      raw = JSON.parse(ctx.rawBody) as unknown;
    } catch {
      return { data: deny };
    }
    const parsed = parseAclRequest(raw);
    if (!parsed) {
      return { data: deny };
    }
    return { data: decideAcl(parsed, 'device') };
  },
};

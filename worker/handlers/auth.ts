import type { Ctx, Row } from '../types';
import {
  hashPassword,
  pbkdf2Iterations,
  randomToken,
  refreshTokenHash,
  signJwt,
  verifyJwt,
} from '../lib/auth';
import { timingSafeEqualHex } from '../lib/crypto';
import { requireJwt } from '../lib/context';
import type { HandlerMap } from '../lib/router';
import { assertNotLocked, clearFailures, recordFailure } from '../lib/ratelimit';
import { asString, envInt, envStr, fail, requireFields } from '../lib/util';

function publicUser(row: Row): Row {
  return {
    username: row.username,
    role: row.role,
    status: row.status,
    displayName: row.display_name ?? null,
    lastLoginAt: row.last_login_at ?? null,
  };
}

async function issueTokens(ctx: Ctx, username: string, role: 'teacher' | 'admin') {
  const accessSecret = envStr(ctx.env, 'JWT_ACCESS_SECRET', 'dev-access-secret');
  const refreshSecret = envStr(ctx.env, 'JWT_REFRESH_SECRET', 'dev-refresh-secret');
  const accessTtl = envInt(ctx.env, 'JWT_ACCESS_TTL_SECONDS', 1800);
  const refreshTtl = envInt(ctx.env, 'JWT_REFRESH_TTL_SECONDS', 604800);
  const accessToken = await signJwt(accessSecret, username, role, 'access', accessTtl, ctx.nowSec);
  const refreshToken = await signJwt(refreshSecret, username, role, 'refresh', refreshTtl, ctx.nowSec);
  const pepper = envStr(ctx.env, 'REFRESH_TOKEN_PEPPER', 'dev-refresh-pepper');
  const tokenHash = await refreshTokenHash(pepper, refreshToken);
  ctx.ops.push({
    op: 'insert',
    table: 'refresh_tokens',
    row: {
      token_hash: tokenHash,
      user_id: username,
      created_at: ctx.nowSec,
      expires_at: ctx.nowSec + refreshTtl,
      revoked_at: null,
      replaced_by: null,
    },
  });
  return { accessToken, refreshToken, accessTokenExpiresIn: accessTtl, refreshTokenExpiresIn: refreshTtl, tokenHash };
}

export const handlers: HandlerMap = {
  'POST /auth/login': async (ctx) => {
    requireFields(ctx.body, ['username', 'password']);
    const username = asString(ctx.body.username);
    const password = asString(ctx.body.password);
    const lockSeconds = envInt(ctx.env, 'LOGIN_FAIL_LOCK_SECONDS', 60);
    const iterations = pbkdf2Iterations(ctx.env);
    await assertNotLocked(ctx, {
      scope: 'login', subject: username, maxFailures: 5, windowSeconds: 60, lockSeconds,
    });

    let user = await ctx.store.get('users', { username });
    let bootstrappedHash: string | null = null;
    // 首个管理员自助引导：仅当账号表为空且请求匹配运维注入的引导凭据时生效。
    if (!user && (await ctx.store.count('users')) === 0) {
      const bootUser = ctx.env.BOOTSTRAP_ADMIN_USERNAME;
      const bootPass = ctx.env.BOOTSTRAP_ADMIN_PASSWORD;
      if (bootUser && bootPass && username === bootUser && password === bootPass) {
        const salt = randomToken().slice(0, 32);
        const hash = await hashPassword(password, salt, iterations);
        bootstrappedHash = hash;
        user = {
          username, password_algo: 'pbkdf2-sha256', password_salt: salt, password_hash: hash,
          role: 'admin', status: 'active', display_name: null, created_at: ctx.nowSec,
          updated_at: ctx.nowSec, last_login_at: null, failed_login_count: 0, locked_until: null,
        };
        ctx.ops.push({ op: 'insert', table: 'users', row: user });
        ctx.audit('account.bootstrap', 'users', username);
      }
    }

    // 引导时复用刚算出的 hash，避免同一请求做两次 PBKDF2 派生。
    const valid = user
      ? timingSafeEqualHex(
          bootstrappedHash ?? (await hashPassword(password, String(user.password_salt), iterations)),
          String(user.password_hash),
        )
      : false;
    if (!user || !valid) {
      await recordFailure(ctx, {
        scope: 'login', subject: username, maxFailures: 5, windowSeconds: 60, lockSeconds,
      });
      fail(1001, '用户名或密码不正确');
    }
    if (user.status === 'disabled') {
      fail(4101);
    }

    await clearFailures(ctx, 'login', username);
    ctx.ops.push({
      op: 'update', table: 'users', where: { username },
      patch: { last_login_at: ctx.nowSec, failed_login_count: 0, locked_until: null, updated_at: ctx.nowSec },
    });
    const tokens = await issueTokens(ctx, username, user.role as 'teacher' | 'admin');
    return {
      data: {
        accessToken: tokens.accessToken,
        refreshToken: tokens.refreshToken,
        accessTokenExpiresIn: tokens.accessTokenExpiresIn,
        refreshTokenExpiresIn: tokens.refreshTokenExpiresIn,
        user: publicUser(user),
      },
    };
  },

  'POST /auth/refresh': async (ctx) => {
    requireFields(ctx.body, ['refreshToken']);
    const token = asString(ctx.body.refreshToken);
    const secret = envStr(ctx.env, 'JWT_REFRESH_SECRET', 'dev-refresh-secret');
    const payload = await verifyJwt(secret, token, ctx.nowSec);
    if (!payload || payload.typ !== 'refresh') {
      fail(4108);
    }
    const pepper = envStr(ctx.env, 'REFRESH_TOKEN_PEPPER', 'dev-refresh-pepper');
    const tokenHash = await refreshTokenHash(pepper, token);
    const row = await ctx.store.get('refresh_tokens', { token_hash: tokenHash });
    if (!row || row.revoked_at !== null || Number(row.expires_at) <= ctx.nowSec) {
      fail(4108);
    }
    const user = await ctx.store.get('users', { username: payload.sub });
    if (!user || user.status === 'disabled') {
      fail(4108);
    }
    const tokens = await issueTokens(ctx, payload.sub, payload.role);
    ctx.ops.push({
      op: 'update', table: 'refresh_tokens', where: { token_hash: tokenHash },
      patch: { revoked_at: ctx.nowSec, replaced_by: tokens.tokenHash },
    });
    return {
      data: {
        accessToken: tokens.accessToken,
        refreshToken: tokens.refreshToken,
        accessTokenExpiresIn: tokens.accessTokenExpiresIn,
        refreshTokenExpiresIn: tokens.refreshTokenExpiresIn,
      },
    };
  },

  'GET /auth/me': async (ctx) => {
    const username = requireJwt(ctx);
    const user = await ctx.store.get('users', { username });
    if (!user) {
      fail(1001);
    }
    return { data: publicUser(user) };
  },

  'POST /auth/logout': async (ctx) => {
    requireJwt(ctx);
    const token = asString(ctx.body.refreshToken);
    if (token) {
      const pepper = envStr(ctx.env, 'REFRESH_TOKEN_PEPPER', 'dev-refresh-pepper');
      const tokenHash = await refreshTokenHash(pepper, token);
      ctx.ops.push({
        op: 'update', table: 'refresh_tokens', where: { token_hash: tokenHash },
        patch: { revoked_at: ctx.nowSec },
      });
    }
    // 退出登录不踢屏、不换码、不撤绑定（CO-001 §3.3）
    return { data: { loggedOut: true } };
  },
};

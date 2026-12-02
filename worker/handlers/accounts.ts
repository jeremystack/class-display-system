import type { Ctx, Row } from '../types';
import { hashPassword, pbkdf2Iterations, randomToken } from '../lib/auth';
import { requireAdmin, requireJwt } from '../lib/context';
import type { HandlerMap } from '../lib/router';
import { asNumber, asString, clamp, fail, requireFields } from '../lib/util';

function publicUser(row: Row): Row {
  return {
    username: row.username,
    role: row.role,
    status: row.status,
    displayName: row.display_name ?? null,
    createdAt: row.created_at ?? null,
    lastLoginAt: row.last_login_at ?? null,
  };
}

async function activeAdminCount(ctx: Ctx): Promise<number> {
  const admins = await ctx.store.list('users', { role: 'admin' });
  return admins.filter((row) => row.status !== 'disabled').length;
}

async function assertCanDisableOrDelete(ctx: Ctx, username: string): Promise<Row> {
  const user = await ctx.store.get('users', { username });
  if (!user) {
    fail(1002);
  }
  if (user.role === 'admin' && user.status !== 'disabled' && (await activeAdminCount(ctx)) <= 1) {
    fail(4102);
  }
  if (username === requireJwt(ctx)) {
    fail(4102, '不能停用或删除当前登录账号');
  }
  return user;
}

export const handlers: HandlerMap = {
  'GET /accounts': async (ctx) => {
    requireAdmin(ctx);
    const pageNum = Math.max(1, asNumber(ctx.body.pageNum, 1));
    const pageSize = clamp(asNumber(ctx.body.pageSize, 50), 1, 200);
    const rows = await ctx.store.list('users', {}, { limit: pageSize, offset: (pageNum - 1) * pageSize });
    return {
      data: {
        total: await ctx.store.count('users'),
        pageNum,
        pageSize,
        rows: rows.map(publicUser),
      },
    };
  },

  'POST /accounts': async (ctx) => {
    const actor = requireAdmin(ctx);
    requireFields(ctx.body, ['username', 'password', 'role']);
    const username = asString(ctx.body.username);
    const role = asString(ctx.body.role);
    if (role !== 'teacher' && role !== 'admin') {
      fail(2001, 'role 只能是 teacher 或 admin');
    }
    if (await ctx.store.get('users', { username })) {
      fail(2001, '账号已存在');
    }
    const salt = randomToken().slice(0, 32);
    const iterations = pbkdf2Iterations(ctx.env);
    const hash = await hashPassword(asString(ctx.body.password), salt, iterations);
    ctx.ops.push({
      op: 'insert',
      table: 'users',
      row: {
        username,
        password_algo: 'pbkdf2-sha256',
        password_salt: salt,
        password_hash: hash,
        role,
        status: 'active',
        display_name: ctx.body.displayName ?? null,
        created_at: ctx.nowSec,
        updated_at: ctx.nowSec,
        last_login_at: null,
        failed_login_count: 0,
        locked_until: null,
      },
    });
    ctx.audit('account.create', 'users', username, { role, by: actor });
    return { data: { username, role, status: 'active' } };
  },

  'PUT /accounts/{username}': async (ctx) => {
    const actor = requireAdmin(ctx);
    const username = ctx.params.username;
    const user = await ctx.store.get('users', { username });
    if (!user) {
      fail(1002);
    }
    const patch: Row = { updated_at: ctx.nowSec };
    if (ctx.body.role !== undefined) {
      if (ctx.body.role !== 'teacher' && ctx.body.role !== 'admin') {
        fail(2001, 'role 只能是 teacher 或 admin');
      }
      patch.role = ctx.body.role;
    }
    if (ctx.body.status !== undefined) {
      if (ctx.body.status !== 'active' && ctx.body.status !== 'disabled') {
        fail(2001, 'status 只能是 active 或 disabled');
      }
      if (ctx.body.status === 'disabled') {
        await assertCanDisableOrDelete(ctx, username);
      }
      patch.status = ctx.body.status;
    }
    if (ctx.body.displayName !== undefined) {
      patch.display_name = ctx.body.displayName;
    }
    if (patch.role === 'teacher' && user.role === 'admin' && user.status !== 'disabled') {
      await assertCanDisableOrDelete(ctx, username);
    }
    ctx.ops.push({ op: 'update', table: 'users', where: { username }, patch });
    ctx.audit('account.update', 'users', username, { patch, by: actor });
    return { data: { username, ...patch } };
  },

  'DELETE /accounts/{username}': async (ctx) => {
    const actor = requireAdmin(ctx);
    const username = ctx.params.username;
    await assertCanDisableOrDelete(ctx, username);
    ctx.ops.push({ op: 'remove', table: 'users', where: { username } });
    ctx.ops.push({ op: 'remove', table: 'refresh_tokens', where: { user_id: username } });
    ctx.ops.push({ op: 'remove', table: 'preselections', where: { user_id: username } });
    ctx.audit('account.delete', 'users', username, { by: actor });
    return { data: { deleted: true, username } };
  },

  'POST /accounts/{username}/reset-password': async (ctx) => {
    const actor = requireAdmin(ctx);
    requireFields(ctx.body, ['newPassword']);
    const username = ctx.params.username;
    if (!(await ctx.store.get('users', { username }))) {
      fail(1002);
    }
    const salt = randomToken().slice(0, 32);
    const iterations = pbkdf2Iterations(ctx.env);
    const hash = await hashPassword(asString(ctx.body.newPassword), salt, iterations);
    ctx.ops.push({
      op: 'update', table: 'users', where: { username },
      patch: { password_salt: salt, password_hash: hash, updated_at: ctx.nowSec },
    });
    ctx.ops.push({
      op: 'remove', table: 'refresh_tokens', where: { user_id: username },
    });
    ctx.audit('account.reset_password', 'users', username, { by: actor });
    return { data: { reset: true } };
  },
};

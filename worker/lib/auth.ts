import { hmacSha256Hex, timingSafeEqualHex } from './crypto';
import { envInt, randomId } from './util';
import type { Env } from '../types';

const encoder = new TextEncoder();
const decoder = new TextDecoder();

/**
 * Cloudflare Workers 的 WebCrypto 对 PBKDF2 迭代次数有 100000 次硬上限：
 * 超过时 deriveBits 抛 NotSupportedError，且该限制只在真实线上运行时强制
 * （本地 workerd / miniflare 不强制）。配置曾误设为 210000，导致首个管理员
 * 引导与全部密码校验落入 3001 internal_error。此处统一收敛，避免误配复发。
 */
export const PBKDF2_MAX_ITERATIONS = 100_000;

export function pbkdf2Iterations(env: Env): number {
  return Math.min(envInt(env, 'PBKDF2_ITERATIONS', PBKDF2_MAX_ITERATIONS), PBKDF2_MAX_ITERATIONS);
}

function bytesToHex(bytes: Uint8Array): string {
  return Array.from(bytes).map((b) => b.toString(16).padStart(2, '0')).join('');
}

function hexToBytes(hex: string): Uint8Array<ArrayBuffer> {
  const buffer = new ArrayBuffer(Math.floor(hex.length / 2));
  const out = new Uint8Array(buffer);
  for (let i = 0; i < out.length; i += 1) {
    out[i] = parseInt(hex.slice(i * 2, i * 2 + 2), 16);
  }
  return out;
}

function base64url(bytes: Uint8Array): string {
  let binary = '';
  for (const byte of bytes) {
    binary += String.fromCharCode(byte);
  }
  return btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

function fromBase64url(value: string): Uint8Array {
  const padded = value.replace(/-/g, '+').replace(/_/g, '/');
  const binary = atob(padded + '='.repeat((4 - (padded.length % 4)) % 4));
  return Uint8Array.from(binary, (char) => char.charCodeAt(0));
}

export function randomToken(): string {
  const bytes = new Uint8Array(32);
  globalThis.crypto.getRandomValues(bytes);
  return bytesToHex(bytes);
}

export async function hashPassword(password: string, saltHex: string, iterations: number): Promise<string> {
  // 双保险：即使调用方绕过 pbkdf2Iterations() 传入超限配置也不会打挂线上登录。
  const rounds = Math.min(iterations, PBKDF2_MAX_ITERATIONS);
  const key = await globalThis.crypto.subtle.importKey(
    'raw', encoder.encode(password), 'PBKDF2', false, ['deriveBits'],
  );
  const bits = await globalThis.crypto.subtle.deriveBits(
    { name: 'PBKDF2', salt: hexToBytes(saltHex), iterations: rounds, hash: 'SHA-256' },
    key,
    256,
  );
  return bytesToHex(new Uint8Array(bits));
}

/** CO-001：服务端不存控制码明文，由 userId + rotatedAt 确定性派生 6 位数字。 */
export async function deriveControlCode(pepper: string, userId: string, rotatedAt: number): Promise<string> {
  const digest = await hmacSha256Hex(pepper, `cds:code:${userId}:${rotatedAt}`);
  return String(parseInt(digest.slice(0, 8), 16) % 1_000_000).padStart(6, '0');
}

export async function controlCodeHash(pepper: string, code: string): Promise<string> {
  return hmacSha256Hex(pepper, `cds:code-hash:${code}`);
}

export async function deviceTokenHash(pepper: string, token: string): Promise<string> {
  return hmacSha256Hex(pepper, `cds:device:${token}`);
}

export async function refreshTokenHash(pepper: string, token: string): Promise<string> {
  return hmacSha256Hex(pepper, `cds:refresh:${token}`);
}

export interface JwtPayload {
  sub: string;
  role: 'teacher' | 'admin';
  typ: 'access' | 'refresh';
  iat: number;
  exp: number;
  jti: string;
}

export async function signJwt(
  secret: string,
  subject: string,
  role: 'teacher' | 'admin',
  typ: 'access' | 'refresh',
  ttlSeconds: number,
  nowSec: number,
): Promise<string> {
  const header = base64url(encoder.encode(JSON.stringify({ alg: 'HS256', typ: 'JWT' })));
  const payload: JwtPayload = {
    sub: subject, role, typ, iat: nowSec, exp: nowSec + ttlSeconds, jti: randomId('jti'),
  };
  const body = base64url(encoder.encode(JSON.stringify(payload)));
  const signature = await hmacSha256Hex(secret, `${header}.${body}`);
  return `${header}.${body}.${signature}`;
}

export async function verifyJwt(
  secret: string,
  token: string,
  nowSec: number,
): Promise<JwtPayload | null> {
  const parts = token.split('.');
  if (parts.length !== 3) {
    return null;
  }
  const [header, body, signature] = parts;
  const expected = await hmacSha256Hex(secret, `${header}.${body}`);
  if (!timingSafeEqualHex(expected, signature)) {
    return null;
  }
  try {
    const payload = JSON.parse(decoder.decode(fromBase64url(body))) as JwtPayload;
    if (payload.exp <= nowSec || !payload.sub || !payload.typ) {
      return null;
    }
    return payload;
  } catch {
    return null;
  }
}

export function parseBearer(header: string | null): string | null {
  if (!header) {
    return null;
  }
  const match = /^Bearer\s+(.+)$/i.exec(header);
  return match ? match[1] : null;
}

export function parseDevice(header: string | null): string | null {
  if (!header) {
    return null;
  }
  const match = /^Device\s+(.+)$/i.exec(header);
  return match ? match[1] : null;
}

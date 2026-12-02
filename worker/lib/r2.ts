/**
 * Cloudflare R2（S3 兼容）预签名：AWS Signature V4，WebCrypto 实现，零依赖。
 * 只使用 publicConfig 等价的公开参数 + Workers secrets 中的 R2 凭据；凭据不进日志与响应。
 */
import type { Env } from '../types';
import { hexToBytes, hmacSha256Hex, hmacSha256HexBytes, sha256Hex } from './crypto';
import { fail } from './util';

const REGION = 'auto';
const SERVICE = 's3';

function rfc3986(value: string): string {
  return encodeURIComponent(value).replace(/[!'()*]/g, (char) =>
    `%${char.charCodeAt(0).toString(16).toUpperCase()}`,
  );
}

function encodeKey(key: string): string {
  return key.split('/').map(rfc3986).join('/');
}

function amzDate(now: Date): { short: string; long: string } {
  const iso = now.toISOString().replace(/[-:]/g, '').replace(/\.\d{3}/, '');
  return { short: iso.slice(0, 8), long: iso };
}

async function signingKey(secretAccessKey: string, dateStamp: string): Promise<string> {
  // SigV4 的派生链使用上一轮 HMAC 的**原始字节**作为下一轮密钥；
  // 直接把 hex 文本当密钥会得到完全不同的签名。
  const kDate = await hmacSha256Hex(`AWS4${secretAccessKey}`, dateStamp);
  const kRegion = await hmacSha256HexBytes(hexToBytes(kDate), REGION);
  const kService = await hmacSha256HexBytes(hexToBytes(kRegion), SERVICE);
  return hmacSha256HexBytes(hexToBytes(kService), 'aws4_request');
}

export interface PresignResult {
  url: string;
  expiresAt: number;
}

/** 生成 R2 私有对象的临时 GET URL（板书图片 / PDF 重签）。 */
export async function presignGet(
  env: Env,
  key: string,
  ttlSeconds: number,
  now = new Date(),
): Promise<PresignResult> {
  return presign(env, 'GET', key, ttlSeconds, now);
}

/** 生成 R2 对象的临时 PUT URL（待机背景 / 板书素材直传）。 */
export async function presignPut(
  env: Env,
  key: string,
  ttlSeconds: number,
  now = new Date(),
): Promise<PresignResult> {
  return presign(env, 'PUT', key, ttlSeconds, now);
}

async function presign(
  env: Env,
  method: 'GET' | 'PUT',
  key: string,
  ttlSeconds: number,
  now: Date,
): Promise<PresignResult> {
  const accountId = env.R2_ACCOUNT_ID;
  const accessKey = env.R2_ACCESS_KEY_ID;
  const secretKey = env.R2_SECRET_ACCESS_KEY;
  const bucket = env.CF_R2_BUCKET;
  if (!accountId || !accessKey || !secretKey || !bucket) {
    fail(3001, 'R2 credentials are not configured');
  }
  const endpoint = (env.R2_ENDPOINT || `https://${accountId}.r2.cloudflarestorage.com`).replace(/\/$/, '');
  const host = new URL(endpoint).host;
  const { short, long } = amzDate(now);
  const canonicalUri = `/${rfc3986(bucket)}/${encodeKey(key)}`;
  const scope = `${short}/${REGION}/${SERVICE}/aws4_request`;
  const canonicalQuery = [
    `X-Amz-Algorithm=AWS4-HMAC-SHA256`,
    `X-Amz-Credential=${rfc3986(`${accessKey}/${scope}`)}`,
    `X-Amz-Date=${long}`,
    `X-Amz-Expires=${ttlSeconds}`,
    `X-Amz-SignedHeaders=host`,
  ].join('&');
  const canonicalRequest = [
    method,
    canonicalUri,
    canonicalQuery,
    `host:${host}\n`,
    'host',
    'UNSIGNED-PAYLOAD',
  ].join('\n');
  const stringToSign = [
    'AWS4-HMAC-SHA256',
    long,
    scope,
    await sha256Hex(canonicalRequest),
  ].join('\n');
  const signingSecret = hexToBytes(await signingKey(secretKey, short));
  const signature = await hmacSha256HexBytes(signingSecret, stringToSign);
  return {
    url: `${endpoint}${canonicalUri}?${canonicalQuery}&X-Amz-Signature=${signature}`,
    expiresAt: Math.floor(now.getTime() / 1000) + ttlSeconds,
  };
}

/** 公开读地址（待机背景自定义域）；私有内容不要用此函数。 */
export function publicUrl(env: Env, prefix: string, key: string): string {
  const base = (env.R2_PUBLIC_BASE_URL || '').replace(/\/$/, '');
  return `${base}/${encodeKey(`${prefix}${key}`)}`;
}

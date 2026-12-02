/**
 * 屏端下行验签（`srvSig`）。
 *
 * 契约：`worker/lib/mqtt.ts` 的 `applySrvSig()` 用 Ed25519 对预映像
 * `msgId|type|ts` 签名，下行报文带 `kid` 与 `srvSig`（hex）。
 * 这里逐字复现同一预映像 —— 任何"顺手多加一个字段"的改动都会让全部屏端验签失败。
 *
 * 为什么预映像只有三个字段：契约冻结（CO-002 §2）。它不覆盖 `payload`/`to`，
 * 等于「签名证明了这条消息由服务端签发，但不证明内容未被替换」，这是已登记的
 * R-15，必须由 V3.1 变更单解决，不能在这里私自换算法。
 */

export type SrvSigReason =
  | 'ok'
  | 'missing_signature'
  | 'kid_mismatch'
  | 'public_key_missing'
  | 'invalid_public_key'
  | 'preimage_incomplete'
  | 'bad_signature';

export interface SrvSigResult {
  ok: boolean;
  reason: SrvSigReason;
}

export interface SrvSigConfig {
  publicKey: string | null | undefined;
  kid: string | null | undefined;
}

type Row = Record<string, unknown>;

/** 预映像：`msgId|type|ts`，缺任一字段返回 null（不允许退化成 `||`）。 */
export function srvSigPreimage(message: Row): string | null {
  for (const field of ['msgId', 'type', 'ts'] as const) {
    const value = message[field];
    if (value === undefined || value === null || value === '') {
      return null;
    }
  }
  return `${String(message.msgId)}|${String(message.type)}|${String(message.ts)}`;
}

function base64ToBytes(value: string): Uint8Array {
  const binary = atob(value);
  const out = new Uint8Array(binary.length);
  for (let index = 0; index < binary.length; index += 1) {
    out[index] = binary.charCodeAt(index);
  }
  return out;
}

function hexToBytes(hex: string): Uint8Array | null {
  if (hex.length === 0 || hex.length % 2 !== 0) return null;
  const out = new Uint8Array(hex.length / 2);
  for (let index = 0; index < out.length; index += 1) {
    const byte = Number.parseInt(hex.slice(index * 2, index * 2 + 2), 16);
    if (!Number.isFinite(byte)) return null;
    out[index] = byte;
  }
  return out;
}

/** 公钥指纹（前 16 hex），用于页面显示"我信任的是哪把钥匙"，不泄露完整公钥。 */
export function publicKeyFingerprint(publicKeyBase64: string): Promise<string> {
  // 直接对 base64 原文做 SHA-256 即可，避免再引一层字节转换。
  return globalThis.crypto.subtle
    .digest('SHA-256', new TextEncoder().encode(publicKeyBase64))
    .then((digest) => Array.from(new Uint8Array(digest))
      .slice(0, 8)
      .map((byte) => byte.toString(16).padStart(2, '0'))
      .join(''));
}

export async function verifySrvSigMessage(message: Row, config: SrvSigConfig): Promise<SrvSigResult> {
  if (!config.publicKey) {
    return { ok: false, reason: 'public_key_missing' };
  }
  const signature = typeof message.srvSig === 'string' ? message.srvSig.trim().toLowerCase() : '';
  if (!signature) {
    return { ok: false, reason: 'missing_signature' };
  }
  if (config.kid && String(message.kid ?? '') !== config.kid) {
    return { ok: false, reason: 'kid_mismatch' };
  }
  const preimage = srvSigPreimage(message);
  if (!preimage) {
    return { ok: false, reason: 'preimage_incomplete' };
  }
  const signatureBytes = hexToBytes(signature);
  if (!signatureBytes) {
    return { ok: false, reason: 'bad_signature' };
  }
  let key: CryptoKey;
  try {
    key = await globalThis.crypto.subtle.importKey(
      'raw',
      base64ToBytes(config.publicKey) as unknown as ArrayBuffer,
      { name: 'Ed25519' },
      false,
      ['verify'],
    );
  } catch {
    return { ok: false, reason: 'invalid_public_key' };
  }
  try {
    const ok = await globalThis.crypto.subtle.verify(
      'Ed25519',
      key,
      signatureBytes as unknown as ArrayBuffer,
      new TextEncoder().encode(preimage),
    );
    return ok ? { ok: true, reason: 'ok' } : { ok: false, reason: 'bad_signature' };
  } catch {
    return { ok: false, reason: 'bad_signature' };
  }
}

/** 屏端可读的中文原因，用于页面与日志（不含任何密钥材料）。 */
export const SRV_SIG_REASON_TEXT: Record<SrvSigReason, string> = {
  ok: '验签通过',
  missing_signature: '下行缺 srvSig，已拒收',
  kid_mismatch: 'kid 与本机公钥不匹配，已拒收',
  public_key_missing: '本机没有服务端公钥，拒绝渲染',
  invalid_public_key: '公钥格式非法（应为 raw Ed25519 的 base64）',
  preimage_incomplete: '预映像字段缺失（msgId/type/ts）',
  bad_signature: '签名不匹配，报文可能被篡改，已拒收',
};

/* -------------------------------------------------------------------------- */
/* 上行 dev/sig：屏端拒收时回 ack 也要带签名，否则服务端应当丢弃。            */
/* -------------------------------------------------------------------------- */

function toHex(bytes: ArrayBuffer | Uint8Array): string {
  const view = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes);
  return Array.from(view).map((byte) => byte.toString(16).padStart(2, '0')).join('');
}

/** 与 `worker/lib/mqtt.ts` 的 `devSigPayload()` 逐字一致：`msgId|type|ts`。 */
export function devSigPreimage(message: Row): string {
  return `${String(message.msgId ?? '')}|${String(message.type ?? '')}|${String(message.ts ?? '')}`;
}

/** 上行签名：`HMAC_SHA256(devSigKey, msgId|type|ts)`，`devSigKey` = devices.token_hash。 */
export async function signUplink(devSigKey: string, message: Row): Promise<string> {
  const key = await globalThis.crypto.subtle.importKey(
    'raw',
    new TextEncoder().encode(devSigKey) as unknown as ArrayBuffer,
    { name: 'HMAC', hash: 'SHA-256' },
    false,
    ['sign'],
  );
  const signature = await globalThis.crypto.subtle.sign(
    'HMAC',
    key,
    new TextEncoder().encode(devSigPreimage(message)),
  );
  return toHex(signature);
}

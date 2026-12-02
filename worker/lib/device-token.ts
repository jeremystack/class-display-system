import { timingSafeEqualHex } from './crypto';

/** 最小 D1 接口，避免把 Cloudflare 类型带进单元测试。 */
export interface D1Like {
  prepare(query: string): {
    bind(...values: unknown[]): {
      first(column?: string): Promise<{ token_hash: string } | null>;
    };
  };
}

/**
 * 设备凭据 = 身份。tokenHash 由调用方用 DEVICE_TOKEN_PEPPER 计算，
 * 这里只与 devices.token_hash 比对，绝不记录或返回明文口令。
 */
export async function verifyDeviceToken(
  db: D1Like | undefined,
  deviceId: string,
  tokenHash: string,
): Promise<boolean> {
  if (!db) {
    return false;
  }
  const row = await db
    .prepare('SELECT token_hash FROM devices WHERE device_id = ?')
    .bind(deviceId)
    .first();
  return row !== null && timingSafeEqualHex(row.token_hash, tokenHash);
}

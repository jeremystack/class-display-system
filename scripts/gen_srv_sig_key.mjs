#!/usr/bin/env node
/**
 * 生成 / 导出下行签名（srvSig）用的 Ed25519 密钥对。
 *
 * 用法：
 *   node scripts/gen_srv_sig_key.mjs                    # 生成新密钥对并打印注入命令
 *   node scripts/gen_srv_sig_key.mjs --kid cds-dev-20261201
 *   node scripts/gen_srv_sig_key.mjs --from-private <base64-pkcs8>   # 从现有私钥导出公钥
 *   node scripts/gen_srv_sig_key.mjs --out tmp/key.json --quiet       # 写文件，终端不留私钥
 *
 * 输出三项：
 *   SRV_SIG_PRIVATE_KEY  私钥（PKCS8 DER 的 base64）— 只写入 Workers Secret
 *   SRV_SIG_PUBLIC_KEY   公钥（raw 32 字节的 base64）— 由 /devices/me 下发屏端
 *   SRV_SIG_KEY_ID       kid — 随下行一起发送，屏端据此选择公钥
 *
 * `--quiet` 时终端只打印 kid 与公钥指纹，私钥仅落 `--out` 文件（权限 600），
 * 用于避免密钥出现在终端回滚缓冲区或会话记录里。
 * 私钥不落盘（除显式 --out）、不进日志；本脚本不联网。
 */
import { webcrypto as crypto } from 'node:crypto';
import { chmodSync, mkdirSync, writeFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';

const subtle = crypto.subtle;

function toBase64(buffer) {
  return Buffer.from(new Uint8Array(buffer)).toString('base64');
}

function fromBase64(value) {
  return Uint8Array.from(Buffer.from(value, 'base64'));
}

function arg(name, fallback = null) {
  const index = process.argv.indexOf(`--${name}`);
  return index >= 0 && process.argv[index + 1] ? process.argv[index + 1] : fallback;
}

async function main() {
  const kid = arg('kid', `cds-${new Date().toISOString().slice(0, 10).replace(/-/g, '')}`);
  const existing = arg('from-private');

  let privateKey;
  let publicKey;
  if (existing) {
    privateKey = await subtle.importKey(
      'pkcs8', fromBase64(existing), { name: 'Ed25519' }, true, ['sign'],
    );
    // Ed25519 私钥的 JWK 里 x 就是公钥原始 32 字节。
    const jwk = await subtle.exportKey('jwk', privateKey);
    if (!jwk.x) throw new Error('无法从该私钥导出公钥（jwk.x 缺失）');
    const raw = fromBase64(jwk.x.replace(/-/g, '+').replace(/_/g, '/'));
    publicKey = await subtle.importKey('raw', raw, { name: 'Ed25519' }, true, ['verify']);
  } else {
    const pair = await subtle.generateKey({ name: 'Ed25519' }, true, ['sign', 'verify']);
    privateKey = pair.privateKey;
    publicKey = pair.publicKey;
  }

  const privateB64 = toBase64(await subtle.exportKey('pkcs8', privateKey));
  const publicB64 = toBase64(await subtle.exportKey('raw', publicKey));
  const fingerprint = toBase64(await subtle.digest('SHA-256', fromBase64(publicB64)))
    .slice(0, 22);
  const outFile = arg('out');
  const quiet = process.argv.includes('--quiet');

  if (outFile) {
    const target = resolve(outFile);
    mkdirSync(dirname(target), { recursive: true });
    writeFileSync(target, JSON.stringify({ kid, privateKey: privateB64, publicKey: publicB64 }, null, 2), { mode: 0o600 });
    chmodSync(target, 0o600);
  }

  if (quiet) {
    console.log(`kid=${kid}`);
    console.log(`publicKey=${publicB64}`);
    console.log(`fingerprint=${fingerprint}`);
    if (outFile) console.log(`privateKey 已写入 ${resolve(outFile)}（600，用完请删除）`);
    return;
  }

  console.log('================ srvSig 密钥对 ================');
  console.log(`SRV_SIG_KEY_ID=${kid}`);
  console.log('');
  console.log('SRV_SIG_PRIVATE_KEY (仅注入 Workers Secret，勿入库):');
  console.log(privateB64);
  console.log('');
  console.log('SRV_SIG_PUBLIC_KEY (下发给屏端，可公开):');
  console.log(publicB64);
  console.log('');
  console.log('注入命令：');
  console.log(`  printf '%s' '${privateB64}' | npx wrangler secret put SRV_SIG_PRIVATE_KEY`);
  console.log(`  printf '%s' '${publicB64}'  | npx wrangler secret put SRV_SIG_PUBLIC_KEY`);
  console.log(`  printf '%s' '${kid}'        | npx wrangler secret put SRV_SIG_KEY_ID`);
  console.log('');
  console.log('本地联调（写入 .dev.vars，不要提交）：');
  console.log(`  SRV_SIG_KEY_ID=${kid}`);
  console.log(`  SRV_SIG_PRIVATE_KEY=${privateB64}`);
  console.log(`  SRV_SIG_PUBLIC_KEY=${publicB64}`);
  console.log('===============================================');
}

main().catch((error) => {
  console.error('[gen_srv_sig_key] failed:', error instanceof Error ? error.message : error);
  process.exit(1);
});

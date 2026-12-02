#!/usr/bin/env node
/**
 * 生成本地开发用的 `.dev.vars`（wrangler dev 读取，已在 .gitignore 里）。
 *
 * 目的：不碰线上就能把整条链路跑通 —— 控制码 KV、设备注册、realtime 下发、
 * 登录、绑屏、dev/sig 上行验签。所有值都是本地随机生成，与生产 secret 无关。
 *
 * 用法：
 *   node scripts/setup_local_dev.mjs            # 首次生成
 *   node scripts/setup_local_dev.mjs --force    # 覆盖重建（会让本地库里的旧凭据失效）
 *
 * 注意：EMQX_* 默认是占位值，只够让 `GET /devices/me` 下发 realtime 结构；
 * 想在本地真连 broker，把这两组值换成真实账号后再 `npm run local:dev`。
 */
import { randomBytes, webcrypto } from 'node:crypto';
import { existsSync, writeFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const TARGET = resolve(ROOT, '.dev.vars');
const force = process.argv.includes('--force');

if (existsSync(TARGET) && !force) {
  console.log('.dev.vars 已存在，未覆盖。需要重建请加 --force（注意：本地库里的设备凭据会随之失效）。');
  process.exit(0);
}

const b64url = (bytes) => randomBytes(bytes).toString('base64url');
const hex = (bytes) => randomBytes(bytes).toString('hex');

const pair = await webcrypto.subtle.generateKey({ name: 'Ed25519' }, true, ['sign', 'verify']);
const pkcs8 = Buffer.from(await webcrypto.subtle.exportKey('pkcs8', pair.privateKey)).toString('base64');
const rawPub = Buffer.from(await webcrypto.subtle.exportKey('raw', pair.publicKey)).toString('base64');
const kid = `cds-local-${new Date().toISOString().slice(0, 10).replace(/-/g, '')}`;

const lines = [
  '# 本地开发用（npm run local:dev 读取）。由 scripts/setup_local_dev.mjs 生成，已在 .gitignore。',
  '# 这些值只对本地 miniflare 生效，与 Cloudflare 上的 secrets 无关。',
  '',
  `JWT_ACCESS_SECRET=${b64url(32)}`,
  `JWT_REFRESH_SECRET=${b64url(32)}`,
  `REFRESH_TOKEN_PEPPER=${hex(24)}`,
  `CONTROL_CODE_PEPPER=${hex(24)}`,
  `DEVICE_TOKEN_PEPPER=${hex(24)}`,
  'PBKDF2_ITERATIONS=100000',
  '',
  '# 本地首管理员：users 表为空时生效，登录一次后即写入本地库。',
  'BOOTSTRAP_ADMIN_USERNAME=Admin',
  'BOOTSTRAP_ADMIN_PASSWORD=local-dev-1234',
  '',
  '# 下行签名（与线上不是同一对密钥）',
  `SRV_SIG_KEY_ID=${kid}`,
  `SRV_SIG_PRIVATE_KEY=${pkcs8}`,
  `SRV_SIG_PUBLIC_KEY=${rawPub}`,
  '',
  '# 占位 MQTT 账号：够让 GET /devices/me 下发 realtime 结构，真连 broker 需换真实值。',
  'EMQX_WSS_URL=wss://v25c7ec1.ala.cn-hangzhou.emqxsl.cn:8084/mqtt',
  'EMQX_USERNAME=local-publisher',
  'EMQX_PASSWORD=local-publisher-pass',
  'EMQX_SCREEN_USERNAME=local-screen',
  'EMQX_SCREEN_PASSWORD=local-screen-pass',
  '',
  '# 本地用默认前缀，避免把隔离前缀带进本地测试；切前缀的演练见 docs/工单-CO-003。',
  'EMQX_TOPIC_PREFIX=cds/v1',
  'DEV_SIG_MODE=strict',
  '',
];

writeFileSync(TARGET, lines.join('\n'), { mode: 0o600 });
console.log(`已写入 ${TARGET}`);
console.log(`  kid            : ${kid}`);
console.log(`  公钥指纹(前8)  : ${rawPub.slice(0, 11)}`);
console.log(`  首管理员       : Admin / local-dev-1234`);
console.log('');
console.log('下一步：');
console.log('  npm run local:db      # 迁移 + 灌入本地种子（只需一次，可重复执行）');
console.log('  npm run local:dev     # 启动 wrangler dev（http://127.0.0.1:8787）');
console.log('  npm run local:verify  # 另开终端跑全链路验证');

#!/usr/bin/env node
/**
 * 隔离前缀 + 共享口令轮换的「生成器 + 干跑器」。
 *
 * 设计原则：**默认不动线上**。它只做三件可复核的事：
 *   1. 校验当前 `wrangler.toml` 的 EMQX_TOPIC_PREFIX 是否合法（复用与 Worker 相同的规则）；
 *   2. 生成一个带日期与随机后缀的新前缀、以及一组新的共享口令；
 *   3. 打印需要人工执行的命令（EMQX 控制台改密 + wrangler secret put + deploy）。
 *
 * 用法：
 *   node scripts/prepare_isolation_cutover.mjs                 # 干跑：只打印
 *   node scripts/prepare_isolation_cutover.mjs --seed cds-v1   # 指定前缀基名
 *   node scripts/prepare_isolation_cutover.mjs --write-config  # 把新前缀写回 wrangler.toml
 *
 * **不做**的事（必须人工）：改 EMQX 内置数据库里的账号密码、清理旧前缀的 retained、
 * 在真实教室上做断网/重连验证。原因：本仓库没有 EMQX API Token（CO-002 已取消），
 * 用脚本偷偷改 broker 等于绕过变更单。
 */
import { randomBytes } from 'node:crypto';
import { readFileSync, writeFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const WRANGLER = resolve(ROOT, 'wrangler.toml');

// 与 worker/lib/topic.ts 的 PREFIX_PATTERN 逐字一致；两处必须同源，否则脚本放行的值 Worker 会拒发。
const PREFIX_PATTERN = /^[A-Za-z0-9][A-Za-z0-9_-]*(\/[A-Za-z0-9][A-Za-z0-9_-]*)*$/;

function arg(name, fallback = null) {
  const index = process.argv.indexOf(`--${name}`);
  return index >= 0 && process.argv[index + 1] ? process.argv[index + 1] : fallback;
}

function flag(name) {
  return process.argv.includes(`--${name}`);
}

const text = readFileSync(WRANGLER, 'utf8');
const current = (text.match(/^EMQX_TOPIC_PREFIX\s*=\s*"([^"]*)"/m) ?? [])[1] ?? '';

if (!PREFIX_PATTERN.test(current)) {
  console.error(`当前 EMQX_TOPIC_PREFIX 非法或缺失：${JSON.stringify(current)}`);
  console.error('Worker 会 fail-closed 拒绝一切下行；先修正 wrangler.toml。');
  process.exit(1);
}

const today = new Date().toISOString().slice(0, 10).replace(/-/g, '');
const seed = arg('seed', current.split('/')[0] || 'cds');
const nextPrefix = `${seed}/v1-${today}-${randomBytes(3).toString('hex')}`;

if (!PREFIX_PATTERN.test(nextPrefix)) {
  console.error(`生成的前缀不合法：${nextPrefix}`);
  process.exit(1);
}

const publisherPassword = randomBytes(24).toString('base64url');
const screenPassword = randomBytes(24).toString('base64url');

const lines = [];
lines.push('================ 隔离切换清单（干跑）================');
lines.push(`当前前缀      : ${current}`);
lines.push(`目标前缀      : ${nextPrefix}`);
lines.push(`前缀是否已隔离: ${current !== 'cds/v1' ? '是' : '否（仍是默认树，任何知道 cds/v1 的人都能猜中）'}`);
lines.push('');
lines.push('一、EMQX 侧（必须人工，控制台 → 访问控制 → 客户端认证 → 内置数据库）');
lines.push('  1) 用户 worker-publisher 改密为：');
lines.push(`     ${publisherPassword}`);
lines.push('  2) 用户 screen-subscriber 改密为：');
lines.push(`     ${screenPassword}`);
lines.push('  3) ACL 确认：订阅仅允许目标前缀，发布仅允许目标前缀（共享口令下 ACL 是唯一护栏）。');
lines.push('');
lines.push('二、Worker 侧（复制执行）');
lines.push(`  printf '%s' '${publisherPassword}' | npx wrangler secret put EMQX_PASSWORD`);
lines.push(`  printf '%s' '${screenPassword}'    | npx wrangler secret put EMQX_SCREEN_PASSWORD`);
lines.push('  # EMQX_USERNAME / EMQX_SCREEN_USERNAME 若一并改名，同样用 secret put 覆盖');
lines.push('');
lines.push('三、配置与部署');
if (flag('write-config')) {
  const updated = text.replace(/^EMQX_TOPIC_PREFIX\s*=\s*"[^"]*"/m, `EMQX_TOPIC_PREFIX = "${nextPrefix}"`);
  writeFileSync(WRANGLER, updated, 'utf8');
  lines.push(`  已写入 wrangler.toml：EMQX_TOPIC_PREFIX = "${nextPrefix}"（旧值 ${current}）`);
} else {
  lines.push(`  手动改 wrangler.toml：EMQX_TOPIC_PREFIX = "${nextPrefix}"（当前 ${current}）`);
  lines.push('  （或加 --write-config 让脚本改这一行）');
}
lines.push('  npx wrangler deploy');
lines.push('');
lines.push('四、验收（部署后 60 秒内）');
lines.push('  curl -s https://class-display-system.rt138.workers.dev/api/v1/health');
lines.push('  期望：topicPrefix = 目标前缀、topicIsolated = true、topicPrefixError = null');
lines.push('  旧前缀订阅者应当收不到任何新下行；旧 retained 需在 EMQX 控制台逐个清除。');
lines.push('');
lines.push('五、回滚（30 秒）');
lines.push(`  wrangler.toml 恢复 EMQX_TOPIC_PREFIX = "${current}" → npx wrangler deploy`);
lines.push('  注意：口令不要回滚（旧口令已泄露在工单外），只回滚前缀。');
lines.push('==================================================');
console.log(lines.join('\n'));

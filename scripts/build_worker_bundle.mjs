#!/usr/bin/env node
/** 把真实 Worker 代码打包成 Node HTTP 服务可直接 import 的 ESM bundle。 */
import { build } from 'esbuild';
import { mkdirSync, statSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const outfile = resolve(root, 'preview-app', 'worker.bundle.mjs');
mkdirSync(dirname(outfile), { recursive: true });

await build({
  entryPoints: [resolve(root, 'worker', 'dev-entry.ts')],
  outfile,
  bundle: true,
  platform: 'node',
  format: 'esm',
  target: 'node20',
  loader: { '.json': 'json' },
  logLevel: 'warning',
});

console.log(`WORKER_BUNDLE_OK ${outfile} ${statSync(outfile).size} bytes`);

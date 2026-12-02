# Cloudflare 部署 Runbook（CO-001 冻结方案）

- 日期：2026-11-30
- 目标：把已实现的 Worker / D1 / R2 / Queue / Cron 部署到 **Cloudflare**（不是 WorkBuddy 云服务）。
- 适用基线：`V3.0.1 / prototype V2.3.11 / CO-001`，D1 schema 唯一真相源 `migrations/0001_init.sql`。
- 安全：**任何密钥、token、密码都不写进仓库、聊天、日志或本文档**；只在本地 `.dev.vars` 或 `wrangler secret put` 中注入。

## 1. 现状

已就绪（本地代码，未连生产资源）：

- `worker/index.ts`：74 个 REST 端点、`queue` / `scheduled` 导出、~~EMQX authn/ACL 回调~~（CO-002：端点保留但不启用）。
- `worker/lib/store.ts`：D1Store（真实 D1 binding）/ MemoryStore（仅测试）。
- `worker/lib/r2.ts`：R2 S3 SigV4 预签名（PUT / GET），凭据缺失时 fail-closed 返回 `3001`。
- `worker/lib/mqtt.ts`：`dev/sig` 校验、`srvSig` Ed25519 签名、MQTT over WSS 发布器（CO-002）。
- `wrangler.toml`：D1 / R2 / Queue 生产消费 / 每分钟 Cron 绑定已登记。
- `migrations/0001_init.sql`：28 张表 / 27 索引，空库可执行。
- `scripts/import_worship.py`：真实经文 / 诗歌库导入 dry-run 与 staging。

未就绪（需要你的资源）：

- `wrangler.toml` 中 `database_id = "REPLACE_WITH_DEV_D1_ID"` 仍需替换为真实 D1 数据库 ID。
- Cloudflare 账号 / API token、R2 桶与 S3 凭据、EMQX HTTP API 地址与凭据、各 JWT / pepper 密钥均未提供。
- EMQX 目标态 14 条逐条实测未做（上线硬闸门）。

## 2. 需要你提供的资源（按安全方式注入）

| 项 | 注入方式 | 缺失后果 |
|---|---|---|
| Cloudflare Account ID / API Token | 本地 `wrangler login` 或 CI secrets | 无法 `wrangler deploy` / `d1 execute --remote` |
| D1 数据库 ID（dev / prod 各一） | 修改 `wrangler.toml` 的 `database_id`（ID 本身不是密钥） | 生产 Worker 无持久化 |
| R2 桶名 + S3 Access Key / Secret | `CF_R2_BUCKET` 写入 vars；Access Key / Secret 走 secrets | `/standby/presign`、`/cast/presign` 返回 `3001` |
| EMQX MQTT over WSS 地址 / 账号密码 | var `EMQX_WSS_URL` + secrets `EMQX_USERNAME` / `EMQX_PASSWORD` | outbox 事件重试并最终 dead-letter；**不再需要 HTTP API Token** |
| EMQX 认证回调 secret | ~~secret `EMQX_HTTP_AUTHN_SECRET`~~ **CO-002：首版不需要，不接线** | 无；`/internal/emqx/*` 端点保持未启用（缺 secret 即 deny） |
| JWT access / refresh secret、refresh / device / control-code pepper | secrets（见 §3） | 认证与绑定不可用 |
| 签名私钥（Ed25519 PKCS8 base64） | secret `SRV_SIG_PRIVATE_KEY` | 下行指令拒绝发布 |
| 初始管理员账号 / 密码 | secrets `BOOTSTRAP_ADMIN_USERNAME` / `BOOTSTRAP_ADMIN_PASSWORD` | 账号表为空时无法首次登录 |

> 不要在聊天里贴任何密钥。请在本地终端执行 `wrangler secret put <NAME>`，或由你在自己的密钥管理中配置。

## 3. 本地部署步骤

```bash
cd E:/237/live/class-display-system
npm ci
npm run validate:all

# 1) 登录 Cloudflare（或配置 CLOUDFLARE_API_TOKEN）
npx wrangler login

# 2) 创建 D1 数据库，把 ID 填进 wrangler.toml 的 database_id
npx wrangler d1 create cds-dev

# 3) 本地应用迁移并验证
npm run d1:migrate:local

# 4) 导入真实经文 / 诗歌数据（先 dry-run，再 staging，再远程）
python scripts/import_worship.py
python scripts/import_worship.py --write-target ./tmp/cds-seed.sqlite3 --overwrite
# 远程：把 staging 库导出 INSERT 语句后由运维执行，不在聊天传递源库

# 5) 创建 R2 桶与 Queue
npx wrangler r2 bucket create jiamingzh
npx wrangler queues create cds-outbox-dev

# 6) 注入 secrets（仅示例占位名，值由你本地输入）
npx wrangler secret put JWT_ACCESS_SECRET
npx wrangler secret put JWT_REFRESH_SECRET
npx wrangler secret put REFRESH_TOKEN_PEPPER
npx wrangler secret put DEVICE_TOKEN_PEPPER
npx wrangler secret put CONTROL_CODE_PEPPER
# CO-002：EMQX_HTTP_AUTHN_SECRET 首版不需要（不做 HTTP authn 回调）
npx wrangler secret put EMQX_USERNAME
npx wrangler secret put EMQX_PASSWORD
npx wrangler secret put SRV_SIG_PRIVATE_KEY
npx wrangler secret put R2_ACCESS_KEY_ID
npx wrangler secret put R2_SECRET_ACCESS_KEY
npx wrangler secret put BOOTSTRAP_ADMIN_USERNAME
npx wrangler secret put BOOTSTRAP_ADMIN_PASSWORD

# 7) 编译预检（不上传）
npm run deploy:dry-run

# 8) 正式部署
npm run deploy
```

## 4. 部署后验证

```bash
# 1) 健康检查
curl https://<your-worker-domain>/api/v1/health
# 期望 code=0、endpointCount=74、baseline=V3.0.1 / prototype V2.3.11 / CO-001

# 2) 首个管理员（仅 users 表为空时生效）
curl -X POST https://<your-worker-domain>/api/v1/auth/login \
  -H 'content-type: application/json' \
  -d '{"username":"<admin>","password":"<password>"}'
# 期望 code=0，拿到 accessToken / refreshToken

# 3) 带 JWT 调任意业务端点（控制码 / 设备 / 文章 / 板书）
curl https://<your-worker-domain>/api/v1/control-code \
  -H "authorization: Bearer <accessToken>"

# 4) R2 预签名（读 URL 必须含 X-Amz-Signature，且 ≤ TTL 过期）
curl -X POST https://<your-worker-domain>/api/v1/standby/presign \
  -H "authorization: Bearer <accessToken>" -H 'content-type: application/json' -d '{}'

# 5) D1 远程表与行数
npx wrangler d1 execute cds-dev --remote --command "SELECT COUNT(*) AS n FROM books;"

# 6) Queue / Cron
npx wrangler queues list
npx wrangler tail cds-app --format pretty
# 触发一次样式 / 场景写入后，outbox_events 应由 pending → done；失败进 dead 并写 audit_log。
```

生产验收硬约束：只走真实 REST、MQTT over WSS、D1、R2 与设备凭据；禁止 `BroadcastChannel` / `localStorage` / 注入 `cds.bound` 判通过。~~EMQX HTTP authn + 按 Topic ACL 与 14 条实测全部通过之前，不得开放真实教室。~~ **CO-002（2026-11-30）**：HTTP authn / ACL 目标态与 14 条实测不再是发布闸门；改按 CO-002 §2 落实共享口令轮换、隔离 topic 前缀与 `dev/sig` / `srvSig` 复核后，方可开放真实教室。

## 5. 与 WorkBuddy 云服务的区别

本方案**不使用** WorkBuddy 云服务（`workbuddy_cloud_service` / `workbuddy-cloud-sdk` / `publicConfig`）。那是平台托管的 Database / Auth / Storage / LLM；本项目冻结方案是 Cloudflare Workers + D1 + R2 + EMQX。当前仓库没有任何 WorkBuddy 云 SDK 代码，线上预览里的 `MemoryStore` 只是发布环境的进程内演示存储，不是生产持久化。

## 6. 本次实际部署记录（2026-11-30）

以下只记录非敏感标识，所有密钥仅通过 Workers Secrets 注入，未写入仓库或本文档。

| 项 | 实际值 / 状态 |
|---|---|
| Worker | `class-display-system`，URL `https://class-display-system.rt138.workers.dev` |
| Cloudflare Account | `fa6f7ab575dc3126dd994f0a7fdabe7d` |
| D1 | `cds-dev`，database_id `cff02644-202c-4b45-a9dc-b000a0df60b8` |
| R2 | 桶 `jiamingzh`；预览桶 `jiamingzh-preview` 已创建 |
| Queue | `cds-outbox-dev`，producer 与 consumer 均已绑定成功 |
| Cron | `*/1 * * * *`，已确认 `audit_log` 中有 `outbox.reconcile` 记录 |
| 迁移 | 远程 D1 旧库（18 张旧表）已重建为 CO-001 基线：28 张业务表 |
| 种子数据 | books 66、verses 31,103、music_items 876、import_issues 160，共 32,205 行 |
| Secrets | JWT / pepper / R2 S3 / bootstrap admin / SRV 签名私钥 / EMQX authn secret / EMQX MQTT 账号密码均已注入（名称见 §3，值不在文档中） |
| MQTT 发布 | 改为 `MqttWsPublisher` 直连 `wss://…:8084/mqtt`，不再依赖 EMQX HTTP API Token；已用真实 EMQX 完成 QoS1 发布并收到 PUBACK |
| 签名修复 | `worker/lib/r2.ts` 的 SigV4 派生链改用原始字节；预签名 GET 已对真实 R2 对象返回 HTTP 200 |
| 测试 | `npm run validate:all` 全绿，46 / 46 测试通过 |

根路径 `/` 现已返回轻量入口页（显示基线、端点数与常用链接）；API 仍在 `/api/v1/*`。此前直接访问 `/` 返回 `1002 not_found` 是因为 Worker 没有静态首页，现已修复。

**未完成 / 硬闸门（2026-11-30 按 CO-002 与配额排查更新）**：

- **无需 EMQX HTTP API Token / HTTP authn 回调**：发布已改为 MQTT over WSS；`EMQX_API_URL` / `EMQX_API_TOKEN` / `EMQX_HTTP_AUTHN_SECRET` 均不再是首版必需项（CO-002）。
- 直接 MQTT 发布已在真实 EMQX 上验证通过（QoS1 / PUBACK）；Cloudflare Queue/Cron 侧的完整消费链路仍需观察，但 **Cron 一直在正常触发**（见 §9 更正）。
- ~~EMQX 目标态安全仍是上线硬闸门：HTTP authn 回调 + 按 Topic ACL + 每设备独立凭据 + 14 条实测完成前，不开放真实教室。~~ **已由 CO-002 撤销**（2026-11-30）。改为：MQTT over WSS 共享账密直连，落实 CO-002 §2 的残余风险处置（轮换共享口令、隔离 topic 前缀、复核 `dev/sig` / `srvSig`）后开放真实教室。
- 用户提供的 EMQX 共享口令已在聊天中出现，应按 CO-002 §2 轮换（不再挂在「目标态改造后」）。
- ~~当前沙箱网络无法访问 `workers.dev`（代理 502、直连超时）~~ **已解决**：用户提供本机代理 `127.0.0.1:7897` 后，本机即可直连线上 Worker 做 HTTP 验证与 `wrangler tail` 实时日志；旧的 `127.0.0.1:61284` 对 `workers.dev` 返回 502。
- **D1 免费版每日写入配额（100000 行/日，账号级）已耗尽**，登录等所有写操作在 UTC 00:00 重置或升级 Workers Paid 前会返回 3001。见 §10。

## 7. 三端 UI 页面（2026-11-30）

根路径已由 Workers Static Assets 提供三端页面，API 仍由同一 Worker 的 `/api/v1/*` 与 `/internal/*` 处理：

- `src/App.tsx`：Preact + signals 实现的控制台 / 投屏端 / 单屏模式；所有状态来自真实 REST（登录、health、控制码、设备列表、绑定请求、曲库、经文卷、预选、场景快照），每 3 秒轮询 `/scene/snapshot`。
- 投屏端走真实 `/devices/register` → 6 位码 → `POST /devices/bind`（Device token）→ 控制台批准；设备凭据只存浏览器 localStorage。
- 控制台可真实播放曲库第一条、暂停/继续/停止、文章导航与下一节、板书发送、控制码轮换与绑定审批。
- `wrangler.toml` 的 `[assets]` 指向 `./dist`，`run_worker_first = ["/api/*", "/internal/*"]`；R2 绑定已改名 `R2_ASSETS`，避免与静态资源 binding 冲突。
- 本地验证：`wrangler dev` 根路径返回构建后的 HTML，`/api/v1/health` 仍由 Worker 返回。线上地址为 `https://class-display-system.rt138.workers.dev/`；当前部署版本 `9e90fe7c-159e-497a-b1f1-c5ae7f058c7a`。

该页面是**真实后端驱动的开发成果展示**，不是 `prototype/` 的 localStorage / BroadcastChannel 演示；但三端完整产品状态机与真机验收仍按既有硬闸门执行。

## 8. 故障复盘：登录 3001 internal_error（2026-11-30）

**现象**：三端 UI 用初始管理员登录返回 `{"code":3001,"msg":"服务器内部错误","error":"internal_error"}`。远程 D1 显示 `users` 表始终 0 行、`security_counters` 无失败记录、`audit_log` 只有 Cron 写入的 `outbox.reconcile`。

**根因**：`PBKDF2_ITERATIONS` 配置为 `210000`。Cloudflare Workers 的 WebCrypto 对 PBKDF2 迭代次数有 **100000 次硬上限**（workerd 常量），超过时 `crypto.subtle.deriveBits` 抛 `NotSupportedError: iteration counts above 100000 are not supported`。该限制**只在真实线上运行时强制**，本地 workerd / miniflare 不强制，因此本地测试与契约用例全绿但线上必挂。登录是 `users` 表为空时的首管理员引导路径，第一次调用 `hashPassword` 即抛异常，被 `handleRequest` 兜底为 3001，连 `recordFailure` 都来不及写——这解释了为什么限流表也是空的。

**修复**：

- `wrangler.toml` / `.env.example` 的 `PBKDF2_ITERATIONS` 收敛为 `100000`；`docs/契约-REST接口-V2.3.md` 同步记录平台约束与偏差。
- `worker/lib/auth.ts` 新增 `PBKDF2_MAX_ITERATIONS` 与 `pbkdf2Iterations(env)`，读取配置时强制 clamp；`hashPassword` 内部再做一次 `Math.min` 双保险，任何误配都不会再打挂登录。
- `worker/handlers/auth.ts` / `accounts.ts` 统一改用 `pbkdf2Iterations()`，移除散落的 `210000` 默认值；引导分支复用首次派生结果，单请求只做一次 PBKDF2，降低 CPU 开销。
- `worker/index.ts` 的兜底 catch 增加 `console.error` 留痕，并用 try/catch 包住 `errorOps` 提交，避免二次异常吞掉错误响应。
- `tests/worker.test.ts` 增加回归用例：超限配置被 clamp、超限值派生结果与上限值一致；既有 `bootstraps the first admin, logs in and rotates refresh tokens` 用例覆盖端到端引导登录。

**验证**：`npm run validate:all` 全绿；部署后从浏览器用引导凭据登录，预期返回 `code:0` + access/refresh token，D1 的 `users` 出现 1 行、`audit_log` 出现 `account.bootstrap`。

> **⚠ 结论更正（2026-11-30 14:50，见 §10）**：本节把 3001 归因于 PBKDF2 是**不完整的**。用本机代理打通 `wrangler tail` 后拿到线上真实堆栈，正确密码路径抛的是 `D1_ERROR: Your account has exceeded D1's free tier daily row write limit`，而非 `NotSupportedError`。PBKDF2 收敛到 100000 是必要且正确的平台合规修正（确实存在硬上限），但**不是当时 3001 的直接原因**；登录修复后仍报 3001 的真正原因是 D1 免费版写入配额耗尽。本节保留作为 PBKDF2 平台约束的追溯记录，不再作为 3001 的根因结论。

> 该限制是平台上限而非设计选择。现有 `password_algo` 只记录 `pbkdf2-sha256`、未记录迭代数，若 Cloudflare 未来放开上限并调高迭代数，须走变更单并对已有账号做口令重算/迁移。

## 9. Queue / Cron 对账健壮性（2026-11-30）

云端核验发现 `audit_log` 的 `outbox.reconcile` 停在 `03:15:34 UTC`，此后数小时无新增；`outbox_events` 残留一条 `selftest-mqtt-…` 的 pending 事件（`attempts=0`、`last_error=null`，说明从未被处理）。Cloudflare 侧 Cron 已注册（`GET /workers/scripts/class-display-system/schedules` 返回 `*/1 * * * *`），但本机 `wrangler tail` 的 WebSocket 被代理 502 阻断，无法读取线上 Cron 日志，因此不能确证是「投递未发生」还是「处理时抛异常」。

按「Cron 对账登记必须必达」的设计意图做了确定性加固：

- `worker/queue.ts`：`handleQueue` 对每条消息独立 try/catch，单条毒消息不再让整批失败并无限重试（事件仍 pending，由 Cron 兜底）；`handleScheduled` 把 outbox 扫描/重投、`cast_undo` 清理、对账审计拆成三个独立容错阶段，任一异常都记为 `failed` 并继续，最终仍写入 `outbox.reconcile`（`detail_json` 增加 `failed` 字段）。
- `worker/index.ts`：`scheduled()` 顶层加 try/catch + `console.error`，Cron 异常不再静默。
- `tests/worker.test.ts` 新增回归：模拟单条事件抛异常时仍写入对账审计且 `failed=1`。`npm run validate:all` 全绿，49/49 测试通过。
- 部署版本 `84013965-87dd-4e12-9a55-dd419d372db5`。

**实测结论（当时）**：部署该版本并再次 `PUT /schedules` 强制重设 `*/1 * * * *` 后，远程 D1 的 `audit_log` 仍为 12 条、最后时间仍是 `03:15:34 UTC`，残留事件 `attempts` 仍为 0。由于加固后的代码在任何前置异常下都会写入对账审计，当时推断为 **Cloudflare Cron 投递侧问题**（需从 Dashboard 的 Cron Events / Workers Logs 检查），本机 `wrangler tail` 被代理 502 阻断，无法进一步取证。

> **⚠ 结论更正（2026-11-30 14:50，见 §10）**：该推断**错误**。用户提供 `127.0.0.1:7897` 代理后 `wrangler tail` 打通，线上日志明确显示 Cron **`*/1 * * * *` 一直在正常触发**（14:48 / 14:49 均 `Ok`），只是每一轮的 `outbox.reconcile` 审计写入和毒事件重试都被 D1 写入配额拒绝：
> ```
> (error) [cds] cron outbox event failed selftest-mqtt-... Error: D1_ERROR: Your account has exceeded D1's free tier daily row write limit.
> (error) [cds] cron reconcile audit failed Error: D1_ERROR: ... daily row write limit ...
> ```
> 所以既不是投递侧故障，也不是 Worker 代码异常，而是**账号级 D1 每日写入配额耗尽**。上一轮的 Queue/Cron 健壮性加固本身有效且保留（逐条异常隔离、对账必达），但它无法对抗平台计费限制。本节保留作为排查过程追溯。

## 10. 故障复盘（权威结论）：登录 3001 = D1 免费版写入配额耗尽（2026-11-30 14:50）

**这是 §8 / §9 的更正与最终结论。**用户提供本机代理 `127.0.0.1:7897` 后，本机首次能直连 `workers.dev` 并打通 `wrangler tail`（旧的 `61284` 代理对 `workers.dev` 返回 502），从而拿到线上真实堆栈，而不是继续靠本地推断。

### 10.1 现象与证据链

| 观测 | 结果 |
|---|---|
| `GET /api/v1/health`（经 7897 代理） | `HTTP 200`，`mode=d1`、`endpointCount=74` → Worker / D1 读链路正常 |
| `GET /` 三端 UI 首页 | `HTTP 200` `text/html` → 静态资源正常 |
| `POST /auth/login` 错误密码 | `1001 unauthorized`（401）→ 校验逻辑正常 |
| `POST /auth/login` 正确引导凭据 | `3001 internal_error`（500）→ 仅成功/引导路径失败 |
| 远程 D1 `users` 表 | 0 行（引导写入从未成功） |
| `wrangler tail` 真实堆栈 | `[cds] unhandled request error Error: D1_ERROR: Your account has exceeded D1's free tier daily row write limit` |
| `wrangler d1 info cds-dev` | `rows_written_24h = 132,205`、`rows_read_24h = 38,622` |
| GraphQL `d1AnalyticsAdaptiveGroups` | 2026-11-30 `rowsWritten = 132205`（与 info 一致） |

关键推理：错误密码路径不写 D1（`recordFailure` 的 `errorOps` 提交失败被 catch 静默吞掉），所以返回正常 1001；正确密码路径要写 `users` + `refresh_tokens` + `audit_log` + `security_counters` 清理，`store.batch(ctx.ops)` 被 D1 拒绝后抛异常 → 兜底 3001。这解释了「只有正确密码才 3001」。

### 10.2 根因

Cloudflare D1 **Workers Free** 的写入配额是**账号级**（`Your account has exceeded`，不是单库）：

- 每日 **100,000 行写入**、5,000,000 行读取、5 GB 存储；**00:00 UTC（北京时间 08:00）重置**。
- 本账号当日写入 **132,205 行**，已超限。主要来源是把 32,205 行真实种子数据（books 66 + verses 31,103 + music_items 876 + import_issues 160）**重复全量导入约 4 次**（`write_queries_24h` 仅 21 次，说明是少数几次大批量导入），另有每分钟 Cron 审计与事件重试。
- 配额耗尽后**所有 INSERT / UPDATE / DELETE 一律被拒**，读取不受影响。因此登录、审计、Cron 对账全部失败，但 `health` 与只读接口正常。

**这是平台计费限制，不是应用缺陷，代码层面无法绕过。**§8 的 PBKDF2 收敛是本轮之前完成的正确合规修正（Workers WebCrypto 确有 100000 次硬上限），但当时 3001 的直接原因是配额，不是 PBKDF2；§9 的「Cron 投递侧问题」同样被线上日志推翻——Cron 一直在正常触发，只是写不进去。

### 10.3 恢复方式（二选一，需账号侧操作）

| 方式 | 操作 | 生效时间 |
|---|---|---|
| **A. 等待自动重置（免费）** | 无需操作 | UTC 00:00 / **北京时间 2026-12-01 08:00** 后配额清零，登录即可成功 |
| **B. 升级 Workers Paid** | Cloudflare Dashboard → Workers & Pages → Plans 升级（约 $5/月起） | 官方说明「typically within minutes」移除每日硬限，改为每月含额（写入 5,000 万行、读取 250 亿行） |

升级或重置后，用初始管理员凭据登录，D1 会出现 `users` 1 行 + `audit_log` 的 `account.bootstrap`。**此前不必重复部署**：Worker 代码无缺陷。

### 10.4 防复发与运维约束

- **禁止在同一 UTC 日重复全量导入种子数据**。导入前先查 `npx wrangler d1 info cds-dev` 的 `rows_written_24h`，确认余量 > 35,000 行再执行；需重建时用 Time Travel 或增量导入，不要 `DELETE` 全表再插（删除本身也计入写入行数）。
- **避免空闲 Cron 白写审计**：本轮已把 `handleScheduled` 改为「仅当 `due/dead/expiredUndo/failed` 有变化时才写 `outbox.reconcile`」，空闲轮次不再每分钟消耗 1 行写入额度（此前约 1440 行/日）。
- **配额错误短路**：`isD1WriteQuotaError()` 统一识别该错误；Queue / Cron 遇到配额耗尽立即停止本轮写入、不刷错误日志；HTTP 侧返回带诊断头的 3001（见 §10.5）。

### 10.5 本轮代码加固与验证

| 工件 | 改动 |
|---|---|
| `worker/lib/util.ts` | 新增 `isD1WriteQuotaError()`，统一识别 D1 每日写入配额错误 |
| `worker/index.ts` | 兜底 catch 识别配额错误：返回 `3001` + 明确中文 msg + 响应头 `x-cds-diagnostic: d1_daily_write_quota_exceeded` + `Retry-After`（距 UTC 00:00 秒数）；配额错误不再刷 `console.error`；`errorOps` 提交同样静默处理 |
| `worker/queue.ts` | Queue / Cron 遇配额错误短路；空闲 Cron 不写审计（仍保留异常时对账必达）；返回值增加 `quotaExceeded` |
| `worker/handlers/system.ts` | `/health` 增加 `dataset`：books / verses / musicItems / importIssues 的真实行数；只做 `SELECT COUNT`，不受写入配额影响，供未登录页面证明真实 D1 数据在响应 |
| `src/App.tsx` | 登录页新增「真实后端状态（未登录可读）」卡片：基线 / 端点 / 存储模式 / EMQX + 66 卷 / 31,103 节 / 876 首 / 160 条导入问题；health 改为挂载即加载，不再要求已登录 |
| `tests/worker.test.ts` | 新增 5 项回归：配额错误分类、登录返回可诊断 3001（含 Retry-After）、health 真实行数、空闲 Cron 不写审计、配额耗尽短路 |

`npm run validate:all` 全绿，**54/54 测试通过**，typecheck / lint / build / 迁移 / 契约 / 数据一致性全 PASS。部署版本 `6d1095c7-1350-41d3-9f07-834c08b75a77`。

线上验证（经 7897 代理）：

```
GET  /api/v1/health  → 200
     dataset: { books: 66, verses: 31103, musicItems: 876, importIssues: 160 }
GET  /               → 200 text/html
POST /auth/login（正确凭据）→ 500 {"code":3001,"msg":"Cloudflare D1 免费版每日写入配额已用尽…"}
     Retry-After: 59298
     x-cds-diagnostic: d1_daily_write_quota_exceeded
POST /auth/login（错误凭据）→ 401 code:1001 unauthorized
```

即：**错误不再是无信息量的「服务器内部错误」，而是明确告知配额原因、恢复时间与恢复方式**；且即使写入被拒，页面仍能从 `/health` 读到 66 卷 / 31,103 节的真实 D1 数据。配额恢复后登录自动成功，无需再改代码。

## 11. 签名与 topic 隔离复核（CO-002 §2，2026-11-30）

针对 CO-002 §2「复核 `dev/sig` / `srvSig` 在共享口令模型下仍按契约启用」与「隔离 topic 前缀核对」，逐项核对代码并补自测。

### 11.1 复核结论

| # | 发现 | 处置 | 线上可见性 |
|---|---|---|---|
| F1 | 缺 `dev/sig` 被判为通过（`return true`） | `DEV_SIG_MODE` 默认 `strict`，缺签名/摘要不符/设备不匹配一律 `4015` 丢弃 | `/health.devSigMode` |
| F2 | 验签失败用裸 `1001`，注册码 `4015` 从未生效 | 新增 `failMqtt()`，按 `errors.json` 的 `rest` 映射回 1001，machine 仍为 `signature_invalid` | 响应 `error` 字段 |
| F3 | 设备只拿到 `deviceToken`，无 `token_hash` ⇒ **无法计算** `dev/sig` | `POST /devices/register`、`POST /devices/screen-credential`、`GET /devices/me` 增加 `devSigKey` + `devSigAlg` | 响应体 |
| F4 | `EMQX_TOPIC_PREFIX` 未校验，`cds/#`、`cds//v1` 会静默生效 | 新增 `worker/lib/topic.ts`：前缀白名单 + 主题段校验，非法值 fail-closed 拒绝发布 | `/health.topicPrefix` / `topicIsolated` / `topicPrefixError` |
| F5 | `scene_snapshot.controller_session_id` 被写入 topic 前缀 | 置 `null`（会话标识未实现，在线判定仍用 `controller_online`） | 无 |

**R-15（登记，不在本期修复）**：`srvSig` 预映像只覆盖 `msgId|type|ts`，不含 `to` / `payload` / topic。共享口令下截获合法下行后替换载荷重放，签名仍有效。改预映像会破坏屏端验签兼容性，须另发变更单（V3.1）引入 `payloadHash`；本期只用测试固化事实，不宣称已消除。

### 11.2 自测

`tests/signature.test.ts`（16 项）：

- topic：默认值回落、尾斜杠归一、`#`/`+`/空段/首斜杠 fail-closed、隔离前缀识别、主题段禁止 `/`、非法前缀拒绝构造下行
- dev/sig：strict 缺签名拒绝、optional 显式放行、正确签名通过、改 `ts`/`type` 失败、未知设备、设备不匹配、HTTP 层 4015→1001
- srvSig：真实 Ed25519 密钥对签名 + 公钥验签、`kid` 下发、缺私钥拒绝签发、预映像字段缺失拒绝、R-15 事实固化
- health：`devSigMode` / `topicIsolated` / `srvSigConfigured` / `srvSigKid` 可见，且**不回显私钥原文**

`npm run validate:all` 全绿，**70/70 测试通过**（worker 31 + contract 20 + baseline 3 + signature 16），74 端点 / 33+17 错误码 / 28 表未变。

### 11.3 上线前仍需人工确认

1. EMQX 侧订阅列表核对：所有主题在 `{topicPrefix}/` 下，无跨树订阅（清单见 `docs/验收-真机执行清单.md` G7）。
2. 屏端实现 `srvSig` 验签后才可判 G5/G6 通过；未实现即记「未测」。
3. 共享口令轮换（CO-002 §2 第 1 项）仍未执行。

## 12. 控制码 KV 隔离与屏端验签（2026-11-30 17:00）

### 12.1 Workers KV：控制码读缓存

控制码是热读冷写数据，读写都放 D1 会把最贵的写配额用在最高频的读上。改造后：

| 路径 | 改造前 | 改造后 |
|---|---|---|
| `GET /control-code` | 每次都查 `control_codes`；hash 不符时还会写一次（`replace` = 2 行） | KV `cc:u:{userId}` 命中即零 D1 读；`cc:h:{codeHash}` 供按码反查 |
| `POST /devices/bind` | 按 `code_hash` 查 D1 | 同上，读 KV；miss 才回落 D1 并回填 |
| `POST /control-code/rotate` | 写 D1（权威） | 写 D1（权威）+ 提交后镜像到 KV、删除旧 hash 键 |

**一致性方向固定为 D1 → KV**：KV 写入挂在 `ctx.afterCommit`，只在 `store.batch()` 成功之后执行；D1 成功而 KV 失败时，下一次读 miss 会回落 D1 并回填，自愈。未绑定 KV 时全链路回落 D1。

启用步骤（需要已登录 Cloudflare）：

```bash
# 1) 创建命名空间（输出形如 id = "abc123..."）
npx wrangler kv namespace create CONTROL_CODES

# 2) 把 id 填进 wrangler.toml 的 [[kv_namespaces]]（该段已写好在 D1 绑定下方，默认注释）

# 3) 部署
npx wrangler deploy
```

部署后验证：

```bash
curl -s https://class-display-system.rt138.workers.dev/api/v1/health | grep -o '"controlCodeCache":"[a-z]*"'
# 期望 controlCodeCache":"kv"；未启用时为 "d1"（功能不变）
```

> 当前状态：**未启用**（本机 wrangler 未登录，未创建命名空间）。`wrangler.toml` 中该段保持注释，因此线上 `/health.controlCodeCache` 仍为 `d1`。

### 12.2 屏端 srvSig 验签

服务端原本只签发 `srvSig`，没有客户端验证，G5/G6 无从判定。本轮补齐两端：

1. **密钥对**：`node scripts/gen_srv_sig_key.mjs --kid cds-dev-20261201`，输出私钥（仅 secret）与公钥（raw 32B base64）。
2. **注入 secrets**：
   ```bash
   printf '%s' '<private-b64>' | npx wrangler secret put SRV_SIG_PRIVATE_KEY
   printf '%s' '<public-b64>'  | npx wrangler secret put SRV_SIG_PUBLIC_KEY
   printf '%s' '<kid>'         | npx wrangler secret put SRV_SIG_KEY_ID
   ```
3. **屏端 MQTT 账号**（与 Worker 发布账号分离）：
   ```bash
   printf '%s' '<screen-user>' | npx wrangler secret put EMQX_SCREEN_USERNAME
   printf '%s' '<screen-pass>' | npx wrangler secret put EMQX_SCREEN_PASSWORD
   ```
   这两个值需先在 EMQX 控制台建好账号（只给订阅权限，不给发布权限；ACL 见 CO-003 工单）。
   **具体主题与 ACL 规则见 `docs/EMQX-ACL-屏端账号.md`**：屏端只订阅 `{prefix}/d/${clientid}/bind` 与 `{prefix}/u/{userId}/cmd`，只发布 `state` / `ack` / `presence` 三条叶主题；`clientId` 等于 `deviceId`（不是 `screen-{deviceId}`），否则 `${clientid}` 占位符匹配不到。
4. **部署后验证**：投屏端页签 →「实时通道」→ 连接；控制台点一次播放，卡片应显示「验签通过」，并展示 `kid` 与公钥指纹。

**fail-closed 规则**：`SRV_SIG_PUBLIC_KEY`、`EMQX_SCREEN_*`、合法 `EMQX_TOPIC_PREFIX` 任一缺失，`GET /devices/me` 的 `realtime` 为 `null` 并给出 `realtimeReason`；页面上会直接显示缺哪一项，不会悄悄降级成"连上但不验签"。

**R-15 仍在**：预映像只有 `msgId|type|ts`，替换 `payload` 的签名仍有效。屏端验签能挡住"无签名伪造"，挡不住"截获后替换载荷重放"，后者需 V3.1 变更单。

### 12.3 本轮自测

| 测试文件 | 项数 | 覆盖 |
|---|---:|---|
| `tests/control-cache.test.ts` | 5 | 首次生成写 KV 双索引、二次读不打 D1、绑屏按码走 KV、错码 4092、rotate 删旧 hash 键且 D1 已提交、未绑定 KV 回落、health 暴露 |
| `tests/screen-realtime.test.ts` | 8 | 真实 Ed25519 签名→屏端验签、篡改 ts/msgId 失效、缺签名/kid 不符/无公钥拒收、R-15 固化、`/devices/me` 主题与账号下发、未绑定只订 bind、缺配置 fail-closed、health 与 me 前缀同源 |
| 既有 `tests/signature.test.ts` | 16 | topic / dev-sig / srvSig / health 不回显密钥 |

`npm run validate:all` 全绿，**83/83 测试通过**（新增 13 项）。74 端点 / 33+17 错误码 / 24 MQTT type / 9 Schema / 28 表未变。

### 12.4 执行状态（2026-11-30 18:10 更新）

| 项 | 状态 | 证据 |
|---|---|---|
| KV 命名空间创建并绑定 | **已完成** | `wrangler.toml` 的 `CONTROL_CODES` = `d692194fb3b840da9817a5e02931601b`；线上 `/health.controlCodeCache = "kv"` |
| `SRV_SIG_PRIVATE_KEY` / `SRV_SIG_PUBLIC_KEY` / `SRV_SIG_KEY_ID` | **已完成**（换了一套新密钥） | 线上 `srvSigPublicKeyConfigured=true`、`srvSigKid=cds-dev-20261130b` |
| `EMQX_SCREEN_USERNAME` / `EMQX_SCREEN_PASSWORD` | **未完成** | `wrangler secret list` 中无这两项 ⇒ 线上 `GET /devices/me` 的 `realtime` 仍为 `null`（fail-closed，符合设计） |
| 隔离前缀切换 + 共享口令轮换 | 未执行 | 等真实教室上线窗口，见 `docs/工单-CO-003-隔离前缀与口令轮换.md` |
| 真机 G1–G10 | 未执行 | 需真实设备 |

线上实测（18:06，经 7897 代理）：

```json
{"topicPrefix":"cds/v1","topicIsolated":false,"devSigMode":"strict",
 "srvSigConfigured":true,"srvSigPublicKeyConfigured":true,
 "srvSigKid":"cds-dev-20261130b","controlCodeCache":"kv","mode":"d1"}
```

**换密钥的影响**：旧 kid `cds-dev-20261130` 的私钥已被覆盖。屏端不缓存公钥（每次连通道都从 `/devices/me` 取），所以不受影响；但如果此前手工把旧公钥写进了屏端配置，必须删掉重取。切换期间 EMQX 上残留的旧签名 retained 消息会被新消息覆盖，且旧签名本就无法通过新公钥验签 —— 屏端会按设计拒收，不会误执行。

**D1 配额现状（第三次打满）**：`wrangler d1 info cds-dev` 显示 `rows_written_24h = 132,217`（上限 100,000），`write_queries_24h = 25` ⇒ 25 次写查询平均每次 5,288 行，典型是全量种子导入（32,205 行/次）。`Retry-After` 约 50,025 秒（明天 08:00 北京时间恢复）。配额满期间所有写端点（注册设备、登录引导、绑屏、审计）返回 3001 + `x-cds-diagnostic: d1_daily_write_quota_exceeded`，读端点不受影响。

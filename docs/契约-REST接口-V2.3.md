# REST 接口契约 V2.3 / CO-001

- 日期：2026-11-29
- 状态：**规范性契约**（CO-001 §3.1 的落地件）
- 效力：本文件与 `schemas/rest.endpoints.json`、`schemas/errors.json` 一起，覆盖 `docs/api.md` 历史正文中与之冲突的字段与路由。`docs/api.md` 保留追溯，不再作为新端点的实现依据。
- 依赖：`docs/变更单-CO-001.md`、`docs/统一错误码映射.md`、`docs/契约-实时协议-V2.3.md`、`migrations/0001_init.sql`

## 0. 通用约定

### 0.1 基础路径与凭据

| 项 | 规则 |
|---|---|
| 基础路径 | `/api/v1`；EMQX 回调在 `/internal/emqx/*`，不占 `/api/v1` |
| `public` | 无需认证：`/auth/login`、`/auth/refresh`、`/devices/register`、`/health` |
| `jwt` | `Authorization: Bearer <accessToken>`；控制端与管理员接口 |
| `device` | `Authorization: Device <deviceToken>`；屏端接口。凭据是**身份**，授权一律看 `device_bindings` |
| `internal` | EMQX → Worker 回调，用共享 HMAC 头校验，不面向浏览器 |

`deviceToken` 长期有效，不因移出接管或换码撤销。控制码**只能**出现在 `POST /devices/bind` 的 `{code}` 中；不得进 topic、日志、状态查询或屏端持久化。

### 0.2 响应包络

```json
{ "code": 0, "msg": "ok", "data": {}, "ts": 1763350000000 }
```

- `code = 0` 成功；其余见 `docs/统一错误码映射.md`，机器名放可选 `error` 字段。
- `ts` 为 Unix 毫秒；`data` 恒为对象或 `null`，不用裸数组。
- `4094` / `4097` / `2003` / `4109` 必须同时返回 `Retry-After`（秒）。
- 分页请求 `?pageNum=1&pageSize=50`（上限 200），响应 `{total,pageNum,pageSize,rows}`。

### 0.3 幂等与审计

- 所有会写 `scene_snapshot` 或 `device_bindings` 的 POST 支持 `Idempotency-Key`；服务端生成的 `msgId` 是 MQTT 侧幂等键。
- `styleVersion`、`castId`、`requestId`、`msgId` 是四类幂等键，不得互相复用。
- 账号、接管、换码、下架、撤销、删除操作必须写 `audit_log`；审计写入与业务写入在同一 D1 本地事务。

### 0.4 权限矩阵

| 能力 | teacher | admin | device |
|---|---|---|---|
| 搜索 / 选曲 / 加预选 / 播放控制 | ✅ | ✅ | ❌ |
| 打点、逐句改词（`lyric_timing` / `lyric_override`） | ✅ | ✅ | ❌ |
| 曲库 CRUD、同步、整段 LRC 替换、下架 / 上架 | ❌ | ✅ | ❌ |
| 账号管理、重置密码、停用 / 删除 | ❌ | ✅ | ❌ |
| 设备列表、移出、换码、接管审批 | ✅（本账号） | ✅（本账号） | ❌ |
| 绑定、自解绑、状态上报、`hello` | ❌ | ❌ | ✅ |

停用账号返回 `4101 account_disabled`；删除 / 停用最后一个管理员返回 `4102`。

## 1. 端点总表

机器可读清单见 `schemas/rest.endpoints.json`，共 **74 个端点**。`status` 字段区分：

- `existing`：沿用 `docs/api.md` 的形状，本文件不重复定义；
- `extended`：路径沿用，但字段或错误码按 CO-001 修订；
- `new`：本文件是唯一形状定义。

分组计数：system 1、auth 4、accounts 5、devices 16、styles 4、preselections 4、music 10、control 10、articles 8、cast 4、standby 3、playlists 3、security 2。状态分布：existing 34、extended 7、new 33。

每个下行 MQTT `type` 都有对应 REST 入口（`schemas/rest.endpoints.json` 的 `mqtt` 字段）；每条 V3.0 §10 验收判据至少映射一个端点（`acceptance` 字段）。

## 2. 新增 / 扩展端点形状

以下只写 `new` / `extended` 且会改变开发实现的关键形状；`existing` 端点以 `docs/api.md` 为准。

### 2.1 认证与 JWT

```
POST /auth/login        { username, password, rememberMe? }
→ 200 { accessToken, refreshToken, accessTokenExpiresIn: 1800,
        refreshTokenExpiresIn: 604800,
        user: { username, role, status, displayName } }
```

- `rememberMe=false` 时 refresh TTL 仍为 7 天，但浏览器会话结束即清除本地副本；服务端不区分。
- access 15–30 分钟，refresh 7 天；`POST /auth/refresh` **轮换** refresh token，旧 token 立即失效（`replaced_by` 留痕）。
- 密码哈希：Workers WebCrypto `PBKDF2-SHA256`，每账号独立 `password_salt`。迭代次数取 `PBKDF2_ITERATIONS`，**上限 100000**（Cloudflare Workers WebCrypto 硬限制：`deriveBits` 超过 100000 次即抛 `NotSupportedError`，且仅线上真实运行时强制，本地 workerd 不强制）；`worker/lib/auth.ts` 的 `pbkdf2Iterations()` 会强制 clamp。原设计值 210000 据此收敛为 100000，见 `docs/部署-Cloudflare.md` §8 故障复盘。不得引入 bcrypt / argon2，除非另走变更单。
- 登录失败 5 次锁 60 秒（`security_counters` scope=`login`）；与控制码输错 5 次锁 5 分钟（scope=`bind`）**两套计数互不相干**，但都返回 `4094` + `Retry-After`。

```
POST /auth/refresh      { refreshToken }
→ 200 { accessToken, refreshToken, accessTokenExpiresIn, refreshTokenExpiresIn }
→ 401 4108 refresh_token_invalid
```

```
POST /auth/logout       { refreshToken? }
→ 200 { loggedOut: true }
```

退出登录不踢屏、不换码、不撤绑定（CO-001 §3.3）。

### 2.2 账号管理

```
GET    /accounts?pageNum=1&pageSize=50
POST   /accounts                       { username, password, role, displayName? }
PUT    /accounts/{username}            { role?, status?, displayName? }
DELETE /accounts/{username}
POST   /accounts/{username}/reset-password { newPassword }
```

- 响应永不包含 `password_hash` / `password_salt`。
- `role ∈ {teacher, admin}`，`status ∈ {active, disabled}`；`users.username` 是主键。
- 重置密码后把该用户全部 `refresh_tokens` 置 `revoked_at`。
- 删除 / 停用最后一个 admin → `4102`；停用自身 → `4102`（防自锁）。

### 2.3 设备、接管与单屏凭据

```
POST /devices/screen-credential   Bearer JWT
→ 200 { deviceId, deviceToken, reused: boolean, connectedTerminals: number }
→ 409 4100 terminal_limit
```

- 按 `fingerprint + userId` 幂等签发或复用；首次创建 `devices` 行与 `device_presence` 行。
- 计入 4 台已连接终端；单屏也需要 `state.report` / `presence` / LWT 的设备凭据。
- 单屏快捷键仍为 1–3，4 无效；单屏不进入板书模块。

```
POST /devices/bind      Authorization: Device <deviceToken>
                        { code: "123456" }
→ 200 { state: "pending", requestId, expiresAt }   // 首次接管
→ 200 { state: "bound", userId, boundAt }          // 同户或已批准
→ 400 4092 / 409 4091 / 429 4094 / 409 4100 / 401 4107
```

- 统一文案「控制码不对，或这台屏暂时不能接管」，不区分码不存在 / 已轮换 / 冷却中。
- 服务端只存 `code_hash = HMAC(CONTROL_CODE_PEPPER, code)`，6 位数字，长期有效，只在 `rotate` 时更换。
- **读路径（CO-002 §5.1）**：`code_hash` 的读走 Workers KV `cc:h:{codeHash}` / `cc:u:{userId}`，未绑定 KV 时回落 D1；写仍以 D1 为权威，KV 只在提交后镜像（方向固定 D1 → KV）。
- 跨账号接管链路固定为：`POST /devices/me/release` → `POST /devices/bind` → `pending` → `POST /devices/bind-requests/{requestId} {action:"approve"}`（60 秒内）。**不允许** B 直接抢 A 的屏；屏端三击只清本地码回输码页。

```
GET /control-code       Bearer JWT
→ 200 { code: "123456", rotatedAt, cache: "kv" | "d1" }

POST /control-code/rotate   Bearer JWT
→ 200 { code, rotatedAt, revokedCount, cache: "kv" | "d1" }
```

- `cache` 只表示本次读路径落在哪一层，不是安全级别；未启用 KV 时为 `d1`，行为与改造前一致。
- `rotate` 的 `rotatedAt` 保证严格大于上一次（同秒连续轮换也会换码），否则码值不变等于没轮换。

```
GET /devices/me         Authorization: Device <deviceToken>
→ 200 { state: "bound" | "pending" | "unbound", deviceId, userId,
        devSigKey, devSigAlg: "HMAC-SHA256",
        realtime: {...} | null, realtimeReason: string | null }
```

`realtime` 是屏端实时通道配置（CO-002 §5.2），仅在三项配置齐备时下发，否则为 `null` 并给出 `realtimeReason`：

```
{
  wssUrl, username, password, clientId,
  topicPrefix, subscribe: ["{prefix}/u/{userId}/cmd", "{prefix}/d/{deviceId}/bind"],
  scope: "shared-prefix",
  srvSig: { alg: "Ed25519", kid, publicKey, preimage: "msgId|type|ts", required: true }
}
```

- `username` / `password` 是**屏端专用**账号（`EMQX_SCREEN_*`），绝不是 Worker 发布账号。
- 未绑定时只订阅 `d/{deviceId}/bind`，不出现任何 `u/*/cmd`。
- 缺 `SRV_SIG_PUBLIC_KEY` 时不下发通道：屏端拿不到公钥就无法验签，放行等于裸奔。

```
POST /devices/hello     Authorization: Device <deviceToken>
                        { deviceId, clientVersion? }
→ 200 { replayed: true, scene, version } | { replayed: false, scene: "standby" }
```

与 MQTT `device.hello` 同一重放语义，仅供 WSS 不可用时的降级；生产验收仍以 MQTT 为准。

```
POST /devices/state/report  Authorization: Device <deviceToken>
                            { pageMap?, layout?, nowPlaying? }
```

降级轮询上报；服务端按 `deviceId + ts` 丢弃乱序旧回报，与 MQTT `state.report` 共用一份去重逻辑。

### 2.4 按场景样式与快照

```
GET  /styles/{scene}   → { scene, styleJson, styleVersion, updatedAt }
PUT  /styles/{scene}   { styleJson } → { scene, styleVersion, msgId }
POST /control/style    { scene, styleJson, to? } → { msgId, styleVersion }
GET  /scene/snapshot   → { scene, version, controllerOnline, updatedAt }
```

- `scene ∈ {standby, music, article, cast}`；否则 `4104`。
- `scene_styles` 主键 `(user_id, scene)`；每次写入 `styleVersion + 1`，屏端按 `styleVersion` 幂等。
- `GET /scene/snapshot` 只读排障，**不下发**指令；控制端不在线时 `controllerOnline=0`，`hello` 重放应回 `standby`。

### 2.5 今日预选（三类）

```
GET    /preselections/{scene}
PUT    /preselections/{scene}          { items: [...] }
DELETE /preselections/{scene}/{itemId}
POST   /preselections/{scene}/reorder  { itemIds: [...] }
```

- `scene ∈ {music, article, cast}`，否则 `4106`。
- 按 `user_id` 隔离；`preselections` 主键 `(user_id, scene, item_id)`，`sort_order` 决定顺序。
- `cast` 预选条目 `item_type ∈ {text, image, pdf}`；图片 / PDF 必须带 `assetId` / `r2Key`，由 `/cast/presign` 签发。
- 点预选只切控制端，不改变投屏；只有显式「发送 / 播放」才上屏。

### 2.6 文章控制

```
POST /control/article/navigate { volumeId, chapterSn, verseSn?, mode? }
POST /control/article/step     { dir: "next" | "prev", to? }
POST /control/article/clear    { to? }
```

- `article.step` 先翻本节续屏，读完才跨节；`subPage` 从 1 起。
- 正文缺失（含导入时 82 条空经文）返回 `4111 article_content_missing`，不伪造内容。
- 分页验收按含悬挂缩进的 `c=8 → 23 行`、`c=16 → 13 行`；20 / 11 行口径作废。

### 2.7 板书、预签名与 3 秒撤销

```
POST /cast/presign  { contentType: "image" | "pdf", bytes, mime }
→ { assetId, uploadUrl, contentUrl, expiresAt }
POST /cast/start    { contentType, content?, contentUrl?, assetId?, to }
→ { castId, msgId, undoExpiresAt }
POST /cast/undo     { castId }
POST /cast/end      { to }
```

- 私有 / 只读 / ≤10 分钟 / 按 `deviceId + assetId` 授权；`cast.start` **不得** `to:"*"`。
- `cast_undo` 服务端令牌 TTL 3 秒，`castId` 幂等；撤销恢复到本次发送前的上一屏内容（含场景），**不回滚控制端草稿**。
- 过期返回 `4103 cast_undo_expired`；URL 过期 REST `4093` / MQTT `4007`；音频不可达专用 `4114` / MQTT `4004`。
- 板书超屏时竖向滚动（`overflow-y:auto` + `scrollbar-gutter:stable`），不裁切、不缩字、不降档。

### 2.8 曲库同步与歌词列

```
POST /admin/music/sync
POST /admin/music/items/{id}/delist
POST /admin/music/items/{id}/relist
PUT  /music/items/{id}/lyric-timing    { timing, baseUpdatedAt }
PUT  /music/items/{id}/lyric-override  { override, baseUpdatedAt }
```

- `music_items.source_state ∈ {active, stale, delisted}`；同步过滤 `delisted` 不复活，`stale` 只提示不自动删。
- 手动条目删除仍是永久删除 + 二次确认，并从预选移除。
- 列职责：`lrc` 接口素材、`lyric` 展示纯文本、`lyric_override` 教师逐句改词、`lyric_timing` 打点。同步按 `source_id` 对齐，本机 `lyric_override` / `lyric_timing` 非空时**只补空字段**，不覆盖；`4098` 乐观锁冲突时回包 `data.current`。

### 2.9 EMQX 内部回调

```
POST /internal/emqx/auth  { clientid, username, password, ... }
→ 200 { result: "allow" | "deny", is_superuser: false }
POST /internal/emqx/acl   { clientid, username, topic, action, ... }
→ 200 { result: "allow" | "deny" }
```

回调契约、ACL 规则表与逐条实测清单见 `docs/部署-EMQX-HTTP-authn与ACL.md`（**已由 CO-002 降级为历史参考**）。回调**不得**记录明文口令。

> **CO-002（2026-11-30）**：首版不部署 EMQX HTTP authn / ACL 回调，本节两个端点保留在 74 端点注册表中但**不接线、不启用**（缺少 `EMQX_HTTP_AUTHN_SECRET` 时 fail-closed 返回 deny）。认证统一走 MQTT over WSS 内置共享账密。共享口令轮换改由 CO-002 §2 的残余风险处置跟踪，不再挂在「目标态上线后」。

## 3. 与 MQTT 的对应

| REST | MQTT `type` | 幂等键 |
|---|---|---|
| `/control/*` | `player.play` / `pause` / `resume` / `seek` / `stop` / `volume` / `track` / `error` | `msgId` |
| `/control/article/*` | `article.navigate` / `step` / `clear` | `msgId` |
| `/control/style`、`PUT /styles/{scene}` | `display.style` | `msgId + styleVersion` |
| `/cast/*` | `cast.start` / `end` / `undo` | `msgId + castId` |
| `/devices/bind` 等 | `device.bindState`（retained 快照） | `msgId` |
| `/devices/reload`、`/restart` | `device.reload` / `device.restart` | `msgId + to` |
| `DELETE /standby/assets/{id}` | `standby.set` | `msgId` |
| `/devices/hello`（降级） | `device.hello`（上行） | `msgId + version` |

完整 `type` 字段表见 `docs/契约-实时协议-V2.3.md`。

## 4. 验收映射

- `schemas/rest.endpoints.json` 的 `acceptance` 字段把每条 V3.0 §10 判据映射到至少一个端点；新增判据（`#4A` 音量、`#4B` 音轨、`#4C` 音频锚点、`#26A` 3 秒撤销、`#39A` 音频失败）由本契约引入，需在 V3.0.2 验收正文回填。
- 错误码不得由开发自造；新增码必须同时改 `schemas/errors.json`、`docs/统一错误码映射.md` 与 `src/lib/errors.ts`。
- 生产验收禁用 `BroadcastChannel` / `localStorage` / 注入 `cds.bound`；必须走真实 REST、MQTT、D1、R2 与设备凭据。

## 5. 本契约未覆盖

三端 UI 状态机、生产 MQTT 发布实测、生产 seed apply 与 EMQX 侧配置不在本文件范围。

**实现状态（2026-11-29 21:10）**：74 个端点已由 `worker/handlers/` 全部实现，`worker/index.ts` 统一分发；`4113 not_implemented` 保留为未来新增端点未落地时的保留码，当前不再对任何端点返回。所有会改变绑定 / 场景 / 样式的写入都通过 `outbox_events` 与业务写入在同一 D1 本地事务提交，不伪造成功响应。

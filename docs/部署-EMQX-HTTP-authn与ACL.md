# 部署：EMQX HTTP authn 与按 Topic ACL V2.3 / CO-001

> **状态：历史方案 / 参考文档，已降级（2026-11-30，CO-002）**。用户决议 EMQX 采用 MQTT over WSS + 内置共享账密，**不部署 HTTP authn / ACL 回调**，本文 §6 的 14 条逐条实测**不再是首版上线硬闸门**。`/internal/emqx/*` 端点代码保留但不接线。本文保留作为日后需要多租户隔离时重新引入目标态的设计参考，效力以 `docs/变更单-CO-002.md` 为准。

- 依据：CO-001 §5；`docs/mqtt.md` §1.1 / §1.3 / §7；`docs/架构-一致性边界.md`
- 效力：~~`docs/mqtt.md` 中「目标态未实现」的陈述升级为**首版上线前硬闸门与验收项**~~（已由 CO-002 撤销）；共享口令只用于隔离联调，禁止接真实教室数据。
- 安全：本文件不记录任何明文口令。真实凭据只通过 `.env` / Workers secrets / EMQX 认证后端注入，占位名见 `.env.example`。

## 1. 现状与目标态

| 项 | 现状（隔离联调） | 目标态（上线前必须完成） |
|---|---|---|
| 认证 | 一组共享账密 | 每台设备独立短时凭据 + HTTP authn 回调到 Worker |
| 授权 | ACL 近似全放行 | 按 Topic 精确 ACL，逐条实测 |
| 上行完整性 | 无 | `dev/sig = HMAC_SHA256(devices.token_hash, msgId\|type\|ts)` |
| 下行完整性 | 无 | `srvSig = Ed25519`（私钥只在 Worker，`signing_keys.kid` 轮换） |
| retained | 任何持口令者可污染 | 仅 Worker 可写 `cmd` / `d/{deviceId}/bind` / 清 retained |

非敏感连接项：Host `v25c7ec1.ala.cn-hangzhou.emqxsl.cn`，MQTT/TLS `8883`，WSS `8084`、浏览器路径 `/mqtt`；2026-11-29 检查两个端口 TCP 可达。凭据占位名 `EMQX_USERNAME` / `EMQX_PASSWORD`。**共享口令在目标态上线后轮换**。

## 2. 两步工程节奏

| 步骤 | 内容 | 时点 |
|---|---|---|
| 步骤 1 | EMQX 切 HTTP authn 回调到 Worker（校验 deviceToken / JWT，废止全站共享口令）+ 按 Topic 精确 ACL + 新形状逐条实测 | **上线前硬闸门**，可与业务开发并行 |
| 步骤 2 | 每设备独立 MQTT 短时凭据、`dev/sig` 验上行、`srvSig` 签下行、密钥轮换、retained 清理补偿 | **同样在上线前完成**（用户已拍板不做风险接受） |

联调期若仍用共享口令：必须使用独立 topic 前缀或独立 EMQX 应用，**不得**用真实教室数据。

## 3. HTTP authn 回调契约

### 3.1 认证

```
POST /internal/emqx/auth
X-CDS-Callback-Signature: HMAC_SHA256(EMQX_HTTP_AUTHN_SECRET, raw_body)
Content-Type: application/json

{ "clientid": "dev_001", "username": "dev_001", "password": "<deviceToken>",
  "ip_address": "1.2.3.4", "protocol": "mqtt", "sockname": "..." }
```

| 响应 | 条件 |
|---|---|
| `{"result":"allow","is_superuser":false}` | `username` 与 `clientid` 一致；`HMAC(DEVICE_TOKEN_PEPPER, password)` 命中 `devices.token_hash`；设备未被停用 |
| `{"result":"deny"}` | 凭据无效 / 缺失 / 已停用 / 签名头校验失败 |

- Worker **不得**把 `password` 写日志、审计或错误响应；只比较哈希。
- 回调超时 / 5xx 一律 fail-closed（deny），不得降级放行。
- 单屏设备由 `POST /devices/screen-credential` 取得独立凭据；JWT 只在申请凭据时出现，不作为 MQTT 登录口令。

### 3.2 授权

```
POST /internal/emqx/acl
{ "clientid":"dev_001", "username":"dev_001",
  "topic":"cds/v1/u/u_001/state/dev_001", "action":"publish" }
→ { "result":"allow" | "deny" }
```

## 4. 按 Topic ACL 规则表

| 角色 | action | topic | 结果 |
|---|---|---|:---:|
| device | publish | `cds/v1/u/{userId}/state/{selfDeviceId}` | allow |
| device | publish | `cds/v1/u/{userId}/ack/{selfDeviceId}` | allow |
| device | publish | `cds/v1/u/{userId}/presence/{selfDeviceId}` | allow |
| device | publish | `cds/v1/u/{userId}/hello/{selfDeviceId}` | allow |
| device | publish | 任何其他 `.../state/...`、`.../ack/...`、`.../presence/...` | **deny** |
| device | publish | `cds/v1/u/+/cmd`、`cds/v1/d/+/bind` | **deny** |
| device | subscribe | `cds/v1/u/{userId}/cmd`、`cds/v1/d/{selfDeviceId}/bind` | allow |
| device | subscribe | `#`、`$SYS/#`、`cds/#`、其他用户 `u/+/...` | **deny** |
| worker | publish | `cds/v1/u/+/cmd`、`cds/v1/d/+/bind`、清 retained 的空 payload | allow |
| worker | subscribe | 全部业务主题 | allow |

要点：

1. `state` / `presence` / `ack` 必须每屏一条叶；LWT 每连接一条，共用会让一台断线把整户标离线。
2. `cmd` 是账户级共用一条，靠包络 `to` 定向；非目标屏不执行不回 ack。
3. `device.bindState` 在 ACL 收敛后仍保持「DB 为准」，快照只负责即时性。
4. `playback_state` 只由控制页 REST 写；`online` 不转抄 retained `state.online`。
5. 新形状 `cds/v1/u/+/...` 的实测**不能引用旧形状** `cds/v1/{deviceCode}/...` 的 12:28 结论；必须按本表逐条重测。

## 5. 签名与密钥

| 项 | 规则 |
|---|---|
| `dev/sig` | `HMAC_SHA256(devices.token_hash, msgId\|type\|ts)`，服务端验签后才采信上行 |
| `srvSig` | `Ed25519(srv_private, msgId\|type\|ts)`，私钥只在 Worker；`kid` 指向 `signing_keys` 表 |
| 公钥分发 | `signing_keys.public_key` 随设备凭据下发；`active=0` 的旧 kid 保留到在网设备全部轮换 |
| 轮换 | 新 kid → 双签过渡 → 屏端全部切换 → 旧 kid 置 `active=0`；`rotated_at` 记审计 |
| 口令轮换 | 目标态上线后立即轮换共享口令；旧口令只在隔离联调应用保留 |

## 6. 逐条实测清单（上线闸门）

| # | 用例 | 期望 |
|---:|---|---|
| 1 | 正确设备凭据登录 | allow，`is_superuser=false` |
| 2 | 错误 / 空口令登录 | deny，日志无明文 |
| 3 | 回调超时 / 500 | deny（fail-closed） |
| 4 | 设备 A 向设备 B 的 `state` 主题发布 | deny |
| 5 | 设备向 `u/{userId}/cmd` 发布 | deny |
| 6 | 设备向 `d/+/bind` 发布 / 清 retained | deny |
| 7 | 设备订阅 `#` / `$SYS/#` / `cds/#` | deny |
| 8 | 设备订阅其他用户 `u/+/cmd` | deny |
| 9 | Worker 发布 `cmd` / 覆盖 bind 快照 | allow |
| 10 | 上行缺 `dev/sig` 或签名错 | 丢弃，回 `4015` |
| 11 | 下行缺 `srvSig` 或签名错 | 屏端不执行 |
| 12 | LWT：单台断线 | 只有该 `presence` 叶变离线 |
| 13 | 旧 kid 轮换 | 在网设备平滑过渡，无指令丢失 |
| 14 | 共享口令轮换后 | 旧口令无法登录目标态应用 |

实测记录需写清 broker 版本、topic 形状、客户端库、时间与执行人，作为上线闸门禁入材料。

## 7. 配置项（只列占位名）

`EMQX_HOST`、`EMQX_TLS_PORT`、`EMQX_WSS_PORT`、`EMQX_WSS_PATH`、`EMQX_WSS_URL`、`EMQX_TOPIC_PREFIX`、`EMQX_HTTP_AUTHN_CALLBACK_URL`、`EMQX_HTTP_AUTHN_SECRET`、`EMQX_PER_DEVICE_CREDENTIALS`、`DEV_SIG_ALGORITHM`、`SRV_SIG_ALGORITHM`、`SRV_SIG_KEY_ID`、`SRV_SIG_PRIVATE_KEY_SECRET_NAME`、`DEVICE_TOKEN_PEPPER`、`EMQX_USERNAME`、`EMQX_PASSWORD`。

真实值由运维写入 Workers secrets / 本地 `.env`；`.env.example` 与仓库任何文件都不含明文。

## 8. 闸门判定

步骤 1 + 步骤 2 全部完成、§6 的 14 条实测逐条通过、`docs/架构-一致性边界.md` 的 outbox / 对账 Cron 就绪，方可开放真实教室使用。未完成前只能隔离联调。

## 9. 代码就绪状态（2026-11-29 21:10）

本阶段已实现但**尚未实测**的部分：

- `worker/handlers/security.ts`：`POST /internal/emqx/auth` 与 `/internal/emqx/acl`，HMAC 回调签名校验、设备 `token_hash` 比对、按 Topic ACL 纯决策，任一条件不满足即 deny。
- `worker/lib/emqx-auth.ts`：认证 / 授权决策函数，14 条规则中设备侧的可测部分已由 `tests/contract.test.ts` 覆盖。
- `worker/lib/mqtt.ts`：`dev/sig` 校验、`srvSig` Ed25519 签名、`EmqxHttpPublisher`（未配置私钥时拒绝发布并触发 outbox 重试，不静默下发无签名指令）。
- `wrangler.toml`：Queue 消费者与每分钟对账 Cron 已登记；`worker/index.ts` 导出 `queue` / `scheduled`。

**仍需运维在真实 EMQX 目标态环境完成**：切 HTTP authn 后端、导入 ACL 规则、注入每设备凭据与 `SRV_SIG_PRIVATE_KEY`、轮换共享口令，并逐条执行 §6 的 14 条实测、留存记录。CI 与本地测试使用 `MemoryStore` 和注入的假发布器，**不能替代上线闸门**。

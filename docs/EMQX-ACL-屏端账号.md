# EMQX ACL：屏端订阅账号的主题规则

- 适用对象：`EMQX_SCREEN_USERNAME`（共享的屏端订阅账号，与 Worker 发布账号 `EMQX_USERNAME` 分离）
- 目的：把「屏端能订什么、能发什么」写成可粘贴的 ACL 规则，避免为了连通而放开全前缀
- 关联：`docs/工单-CO-003-隔离前缀与口令轮换.md` 第 4 步、`docs/部署-Cloudflare.md` §12.2

## 1. 主题格式的唯一定义位置

屏端订阅/发布用到的主题**不是手写字符串**，只有两个来源：

| 来源 | 位置 | 作用 |
|---|---|---|
| 订阅清单 | `worker/handlers/devices.ts` → `screenRealtimeConfig()` 的 `subscribe` 字段 | 下发给屏端的就是这份数组，屏端照单订阅 |
| 主题构造器 | `worker/lib/topic.ts` → `topicFor.userCmd()` / `topicFor.deviceBind()` / `topicFor.deviceLeaf()` | 前缀校验与主题拼接的唯一入口 |

运行时的真值不看文档、看接口：

```bash
curl -s -H "Authorization: Device <deviceToken>" \
  https://class-display-system.rt138.workers.dev/api/v1/devices/me \
  | python -m json.tool | grep -A4 subscribe
```

已绑定状态的返回示例：

```json
"clientId": "dev_s_3f9a1c22b7d84e05",
"topicPrefix": "cds/v1-stage",
"subscribe": [
  "cds/v1-stage/u/root/cmd",
  "cds/v1-stage/d/dev_s_3f9a1c22b7d84e05/bind"
]
```

未绑定状态只有一条：`["cds/v1-stage/d/{deviceId}/bind"]` —— 那时屏端还不知道自己是哪一户的，不能订 `cmd`。

屏端**发布**的三条（上行）由 `topicFor.deviceLeaf()` 构造，分别为 `u/{userId}/state|ack|presence/{deviceId}`。

## 2. 四条 ACL 规则

把 `cds/v1-stage` 换成你的实际前缀，把 `root` 换成实际教师账号。

### 2.1 订阅（屏端只读）

| # | 主题过滤器 | 权限 | 说明 |
|---:|---|---|---|
| S1 | `cds/v1-stage/d/${clientid}/bind` | 订阅 | `clientId` 已改成等于 `deviceId`，所以这条**精确到单台屏**，收不到别的屏的绑定时快照 |
| S2 | `cds/v1-stage/u/root/cmd` | 订阅 | 用户级指令（一控制端控同户全部屏），实际订阅的就是这个具体值 |

### 2.2 发布（屏端上行）

| # | 主题过滤器 | 权限 | 说明 |
|---:|---|---|---|
| P1 | `cds/v1-stage/u/root/state/${clientid}` | 发布 | 状态上报，`retain=true` |
| P2 | `cds/v1-stage/u/root/ack/${clientid}` | 发布 | 回执 / 拒收回执 |
| P3 | `cds/v1-stage/u/root/presence/${clientid}` | 发布 | LWT 上下线，`retain=true` |

> `${clientid}` 是 EMQX 的整段占位符。它**只能整段替换**，不能取子串、不能和前缀拼接 —— 这也是 `clientId` 必须直接等于 `deviceId` 的原因（早期写的 `screen-{deviceId}` 会让这条规则永远匹配不到）。

### 2.3 同时把默认行为改成拒绝

EMQX 内置数据库授权的默认动作若是 `allow`，上面五条等于没写。在 Dashboard → 访问控制 → 授权 → 内置数据库 里确认 **default action = deny**，再逐条加规则。

## 3. `cmd` 为什么不能也精确到单台屏

`u/{userId}/cmd` 里的 `userId` 和 `clientId`（= `deviceId`）是**两段不同的标识**：一个账号下可以有多台屏，主题里只有 `userId`。

EMQX ACL 占位符只做整段替换，没有「从 clientId 里取前 8 位拼进主题」这种能力。所以：

- 用 `clientId = deviceId` ⇒ `bind` 精确、`cmd` 只能是具体 `userId` 或 `+`；
- 用 `clientId = userId` ⇒ `cmd` 精确，但同户多台屏会因 clientId 相同互相顶掉，不可用。

结论：**`cmd` 这一条只能按「具体 userId」写死，或退化成 `u/+/cmd`**。

| 部署形态 | 建议 | 代价 |
|---|---|---|
| 单账号（当前 `cds-dev` 只有一个 Admin） | 写死 `u/root/cmd`，收紧到底 | 新增教师账号时要同步加一条规则 |
| 多账号、教师数量少 | 每个教师一条 `u/{teacher}/cmd` | 每加一个账号改一次 ACL（可控） |
| 多账号、频繁变动 | 退回 `u/+/cmd` | 同前缀内可监听所有教室指令 = R-14 原样 |

前两种都不需要改代码。第三种接受的是「同前缀内可监听」，不是全站，但仍属 R-14 残余。

## 4. 验证

1. **订阅验证**：屏端连上后，在 EMQX Dashboard → 客户端 → 该 clientId 的订阅列表里应只看到两条，且不存在 `u/+/cmd`、`d/+/bind`、`#`。
2. **越权验证**：用同一账号另起一个 client（`mosquitto_sub` 或 MQTTX），clientId 换成一个不存在的 `dev_x`：
   - 订阅 `cds/v1-stage/d/dev_x/bind` → 应被拒（SUBACK 135 / not authorized）；
   - 订阅 `cds/v1-stage/u/root/cmd` → 允许（这是共享账号的固有边界：它属于该用户）；
   - 订阅 `cds/v1-stage/#` → 必须被拒。
3. **发布验证**：向 `cds/v1-stage/u/root/cmd` 发布一条伪造下行 → 应被拒（屏端账号没有发布 cmd 的权限）；这条把「共享口令可越权下发」从 ACL 层面挡掉一半。
4. **回归**：正常播放一次，屏端「实时通道」卡片应显示验签通过；`ack` 能到达服务端（`outbox_events` / 审计里有对应记录）。

## 5. 仍然存在的风险（不因 ACL 而消失）

| 风险 | 说明 |
|---|---|
| R-14 残余 | 共享账号下，同 `userId` 的多台屏互相可见；若 `cmd` 用 `+`，跨用户可见 |
| R-15 | `srvSig` 预映像不含 `payload`，截获合法下行后替换载荷重放仍能通过验签 |
| 账号泄露 | 屏端账号的密码存在每台教室设备上，物理接触即可取出；这也是必须限制「只能订阅、不能发布 cmd」的原因 |

## 6. 后续建议（需协议变更单，不在本轮）

把指令主题改成 per-device：`{prefix}/d/{deviceId}/cmd`，Worker 对同户 N 台屏各发一条（或由屏端在 `d/{deviceId}/cmd` 上收广播副本）。这样 `cmd` 也能用 `${clientid}` 精确匹配，共享账号下就能做到「一台屏只能看自己的指令」。

代价：下行消息数从 1 条变为 N 条；`to` 定向语义与 `u/{userId}/cmd` 的双写关系需要在新变更单里定清楚，不能两边各发一套。

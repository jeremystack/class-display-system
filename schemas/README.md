# Schemas / 契约机器可读件

- 版本：`V2.3 / CO-001`
- 日期：2026-11-29
- 用途：本目录是接口、错误码、MQTT 类型与消息形状的**机器可读唯一真相源**；Markdown 契约是它的说明与效力声明，二者冲突时以本目录 + `docs/变更单-CO-001.md` 为准。

## 文件清单

| 文件 | 类型 | 说明 |
|---|---|---|
| `errors.json` | 注册表 | REST 33 条 + MQTT 17 条错误码、HTTP 状态、`error` 机器名、双向映射、`retryAfter` 标志 |
| `rest.endpoints.json` | 注册表 | 74 个 REST 端点：方法、路径、凭据、分组、MQTT type、错误码、状态、验收判据 |
| `mqtt.types.json` | 注册表 | 24 个 MQTT type（下行 20 / 上行 4）：方向、主题、QoS、retain、REST 入口、幂等键、ack 码 |
| `rest.schema.json` | JSON Schema | REST 响应包络 `{code,msg,data,ts,error?}` |
| `mqtt.cmd.schema.json` | JSON Schema | 下行 `cmd` 包络；强制 `to`，拒绝 `to:"all"`，`device.bindState` 例外 |
| `mqtt.ack.schema.json` | JSON Schema | 上行 `ack` 形状 |
| `mqtt.article-step.schema.json` | JSON Schema | `article.step` 指令（`dir = next \| prev`） |
| `mqtt.state-report.schema.json` | JSON Schema | `state.report` + `pageMap` 10 字段（旧 7 字段兼容） |
| `mqtt.device-hello.schema.json` | JSON Schema | 重连 `device.hello` 上行 |
| `mqtt.cast-undo.schema.json` | JSON Schema | 3 秒撤销下行 |
| `mqtt.player-error.schema.json` | JSON Schema | 音频失败下行 |
| `scene-snapshot.schema.json` | JSON Schema | `scene_snapshot.payload_json` 整份重放形状 |

所有 `.schema.json` 使用 **JSON Schema draft-07**（`http://json-schema.org/draft-07/schema#`），由 `ajv@8` 在 `tests/contract.test.ts` 编译校验。

## 校验方式

```bash
npm run validate:contracts     # Python 交叉一致性校验
npm test                       # Vitest + Ajv 形状校验
```

`scripts/check_contracts.py` 强制：

1. 三份注册表都是合法 JSON，字段齐备、主键唯一。
2. `rest.endpoints.json` 的 `errors` 只引用 `errors.json` 中存在的 REST 码。
3. `mqtt.types.json` 的 `ackCodes` 只引用 `errors.json` 中存在的 MQTT 码（含 0）。
4. 每个 MQTT type 的 `rest` 字符串能解析到 `rest.endpoints.json` 的真实端点。
5. 每个 `cmd` 下行 type 在 `mqtt.cmd.schema.json` 的枚举中。
6. `docs/统一错误码映射.md` 的 §2 / §3 表格覆盖 `errors.json` 的每一条码。
7. `docs/契约-实时协议-V2.3.md` 提到全部 4 个新增 type 与 `pageMap` 10 字段。
8. 全部交付件不含明文凭据。

## 演进规则

- 新增端点：先改 `rest.endpoints.json`，再补 `docs/契约-REST接口-V2.3.md` 与 Worker handler。
- 新增 type：先改 `mqtt.types.json`，再补 JSON Schema、`docs/契约-实时协议-V2.3.md` 与契约测试。
- 新增 / 改义错误码：同时改 `errors.json`、`docs/统一错误码映射.md`、`src/lib/errors.ts`；禁止在 handler 里写裸数字。
- 任何影响产品口径的改动必须走变更单，不得直接改 CO-001 已签字的裁决。

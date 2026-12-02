# Class Display System

> **在线入口（真实后端驱动的三端页面）**：https://class-display-system.rt138.workers.dev/ ——根域名直接打开控制台 / 投屏端 / 单屏模式，数据来自 Cloudflare Worker + D1，不是原型演示。

教堂 / 教室课堂显示系统：音乐播放与歌词同步、圣经经文人工阅读导航、板书投屏、单控模式设备管理。

- **技术栈**: Preact + TypeScript + Tailwind · Cloudflare Workers · Cloudflare D1 (SQLite) · Cloudflare R2 · EMQX MQTT over WebSocket
- **当前阶段**: `V3.0.1 / prototype V2.3.11 / CO-001` 已签字冻结；研发准入基线、V2.3 契约包、Worker 74 端点、outbox Queue/Cron、**三端 UI 页面**已完成；**已部署到 Cloudflare Workers**（`class-display-system.rt138.workers.dev`），根路径为真实 API 驱动的页面，接入真实 D1 / R2 / EMQX WSS
- **需求基线**: 2026-11-29，用户代表四方签字；冲突以 `docs/变更单-CO-001.md` 为唯一裁决
- **冻结提交**: `2ec48be`（冻结前快照；后续修订走 CO-001 与正式版本文件）

---

## 📌 唯一需求文档

**[Class Display System - 需求规格说明书 V3.0.1](./Class%20Display%20System%20-%20需求规格说明书%20V3.0.1.md)**

V3.0.1 由 V3.0 与已签字的 `docs/变更单-CO-001.md` 合并而成，是当前唯一现行需求件。V3.0.1 开头的「覆盖裁决」与 CO-001 具有最高效力；保留的历史正文与之冲突时一律作废。

> 2026-11-29：原 PRD V1.8、前端设计 6 代版本、9 轮原型调整记录先合并进 V3.0；随后用户确认全部签字，CO-001 把 13 项 P0 统一裁决并发布 V3.0.1 / prototype V2.3.11。历史件移入 `docs/archive/`，只读。

---

## 📚 文档索引

| 文档 | 内容 |
|------|------|
| [**需求规格说明书 V3.0.1**](./Class%20Display%20System%20-%20需求规格说明书%20V3.0.1.md) | **唯一现行需求件**：功能需求、交互设计、状态机、参数总表、验收要点、CO-001 覆盖裁决 |
| [**基线冻结清单**](./docs/基线-冻结清单.md) | 冻结版本、SHA-256、优先级、外部资源锚点、四方签字、开工闸门 |
| [**变更单 CO-001**](./docs/变更单-CO-001.md) | 13 项 P0 的唯一生效裁决；已签字 |
| [**正式修订索引**](./docs/正式修订索引.md) | V3.0.1 / V2.3.11 / API / MQTT / database 修订件及 SHA-256 |
| [API 接口文档 V2.3](./docs/api.md) | HTTP `/api/v1` 接口；历史正文保留，冲突以 CO-001 为准 |
| [MQTT 通信协议 V2.3](./docs/mqtt.md) | Topic、包络、指令/回执/状态；历史正文保留，冲突以 CO-001 为准 |
| [数据库设计 V3.0](./docs/database.md) | 表关系、索引策略、D1 限制；不再承载可执行 DDL |
| [初始迁移 0001](./migrations/0001_init.sql) | **D1 schema 唯一真相源** |
| [迁移说明](./migrations/README.md) | 校验和、Apply / 验证 / 回滚约定 |
| [数据导入契约](./docs/契约-数据导入.md) | `worship.sqlite3` → D1 的字段映射、异常与验收计数 |
| [导入脚本](./scripts/import_worship.py) | 只读源库、dry-run / staging 双模式 |
| [**REST 接口契约 V2.3**](./docs/契约-REST接口-V2.3.md) | 74 个端点、权限矩阵、JWT / 账号 / 预选 / 样式 / 撤销形状 |
| [**统一错误码映射**](./docs/统一错误码映射.md) | REST 33 条 + MQTT 17 条，双向映射与 `Retry-After` 规则 |
| [**实时协议契约 V2.3**](./docs/契约-实时协议-V2.3.md) | `to` 唯一包络、24 个 type、`article.step` / `hello` 重放 / `cast.undo` / `player.error` |
| [领域契约](./docs/契约-音乐状态机.md) | 音乐状态机、文章节内续显、板书与预选、终端上限、曲库同步五份一页件 |
| [一致性与安全边界](./docs/架构-一致性边界.md) | outbox / 补偿 / 幂等 / 对账 Cron；[EMQX authn 与 ACL](./docs/部署-EMQX-HTTP-authn与ACL.md) |
| [验收矩阵](./docs/验收-异常与真机矩阵.md) | 真机设备、18 条异常用例、生产验收硬约束 |
| [工程实现说明](./docs/工程脚手架说明.md) | Worker 分层、目录约定、验证结果与下一阶段 |
| [**契约机器可读件**](./schemas/README.md) | `errors.json` / `rest.endpoints.json` / `mqtt.types.json` + 9 份 JSON Schema |
| [环境模板](./.env.example) | 只含配置项占位名，无真实密钥 |
| [**Cloudflare 部署 Runbook**](./docs/部署-Cloudflare.md) | D1 / R2 / Queue / Cron 绑定、secrets 清单、迁移与验证步骤 |
| [**本地开发与验证**](./docs/本地开发与验证.md) | `npm run local:setup/dev/verify`：miniflare + 本地 SQLite，不碰线上、不耗 D1 配额 |
| [EMQX 屏端账号 ACL](./docs/EMQX-ACL-屏端账号.md) | 屏端订阅/发布主题与可直接粘贴的 ACL 规则、越权验证方法 |
| [归档目录](./docs/archive/) | 全部被取代的历史文档与历史原型（只读，不作依据） |

> 优先级：`CO-001 / V3.0.1 覆盖裁决` → V3.0.1 红线与正文 → API / MQTT / database 修订版 → prototype 已画出的 UI → 归档只读。`migrations/0001_init.sql` 对表结构具有唯一权威性。

### 本地跑起来（不碰线上）

```bash
npm ci
npm run local:setup    # 生成本地 .dev.vars + 建本地 D1 + 灌真实种子（约 2 分钟）
npm run local:dev      # http://127.0.0.1:8787，页面与 API 同源
npm run local:verify   # 另开终端：20 项全链路验证（KV / realtime / dev-sig / rotate）
```

本地 D1 无每日写入配额，控制码 KV、设备注册、绑屏、签名验签都能完整跑通。详见 [本地开发与验证](./docs/本地开发与验证.md)。

---

## 🎯 当前口径要点（完整版见 V3.0.1 / CO-001）

1. **音乐播放器**：播放 / 暂停 / 继续 / 进度拖动 / 音量 / 歌词同步 / 播放列表 / 主音轨与伴奏切换。
2. **文章模块是"阅读导航器"，不是播放器**：书卷 → 章 → 节的人工导航、文本浏览、字号缩放、查找；没有朗读、语速、音量或文章音频。
3. **三类内容一律「点了发送 / 播放才上屏」**：点预选只切控制端，投屏不动。
4. **控制码 6 位数字**、用户级、长期有效；首次接管需控制端确认；服务端只存 `code_hash`。
5. **终端状态两义**：在线＝注册在册；已连接＝MQTT 会话在线；4 台上限按当前已连接终端计。
6. **投屏端严格无状态**：不缓存最后一帧；重连由 `device.hello` + `scene_snapshot` 整份重放。
7. **板书溢出可竖向滚动**，不裁切、不缩字、不自动降档；首版含图片 / PDF、板书预选与 3 秒撤销。
8. **下行包络只用 `to`**；`target` / `all` 作废。
9. **EMQX 目标态安全**（HTTP authn、按 Topic ACL、每设备凭据、签名）是首版上线前硬闸门。
10. **控制码在控制台生成，投屏端只执行**；音频锚点在控制页 / 单屏电脑，投屏端永不发声。

---

## 🗂 目录结构

```
.
├── README.md
├── Class Display System - 需求规格说明书 V3.0.1.md  # 唯一现行需求件
├── Class Display System - 需求规格说明书 V3.0.md    # 冻结前快照
├── index.html                                      # 根域名 0 秒跳转到 /prototype/
├── .env.example                                    # 环境变量占位模板
├── docs/
│   ├── 基线-冻结清单.md
│   ├── 变更单-CO-001.md
│   ├── 正式修订索引.md
│   ├── 契约-数据导入.md
│   ├── 契约-REST接口-V2.3.md
│   ├── 统一错误码映射.md
│   ├── 契约-实时协议-V2.3.md
│   ├── 契约-{音乐状态机,文章节内续显,板书与预选,终端状态与上限,曲库同步}.md
│   ├── 架构-一致性边界.md
│   ├── 部署-EMQX-HTTP-authn与ACL.md
│   ├── 验收-异常与真机矩阵.md
│   ├── 工程脚手架说明.md
│   ├── 本地开发与验证.md
│   ├── EMQX-ACL-屏端账号.md
│   ├── 工单-CO-003-隔离前缀与口令轮换.md
│   ├── api.md                                       # V2.3 / CO-001 修订版
│   ├── mqtt.md                                      # V2.3 / CO-001 修订版
│   ├── database.md                                  # V3.0 / CO-001 修订版
│   └── archive/                                     # 历史文档与历史原型（只读）
├── schemas/                                        # 契约机器可读件 + 9 份 JSON Schema
├── migrations/
│   ├── 0001_init.sql                                # D1 schema 唯一真相源
│   └── README.md
├── scripts/
│   ├── import_worship.py                            # 真实资源导入 dry-run / staging
│   ├── check_migrations.py                          # 空库 DDL 校验
│   └── check_contracts.py                           # 契约交叉一致性 + 明文凭据扫描
├── prototype/                                      # 原型 V2.3.11（唯一现行）
│   ├── login.html
│   ├── console.html
│   ├── display.html
│   ├── screen.html
│   └── index.html
├── src/                                            # Preact 页面 + CO-001 常量 / 错误码
├── worker/                                         # 74 端点 handlers + lib/ + queue.ts
│   ├── index.ts                                    # fetch / queue / scheduled 入口
│   ├── handlers/                                   # 13 个域模块
│   └── lib/                                        # Store / auth / scene / mqtt / router
└── tests/                                          # 39 项契约与业务链路测试
```

`src/`、`worker/`、`tests/`、`schemas/`、`package.json`、`package-lock.json`、`wrangler.toml` 与构建配置已建立；`wrangler.toml` 已登记 Queue 消费者与每分钟对账 Cron。生产 D1 / R2 / EMQX 不在此阶段写入。

---

## 🔗 仓库访问说明

`github.com` 在本项目环境直连可能超时，读操作用代理前缀：

| 用途 | 地址 |
|------|------|
| 网页浏览 | `https://xget.242500.xyz/gh/jeremystack/class-display-system` |
| 单个文件 | `https://xget.242500.xyz/gh/jeremystack/class-display-system/blob/main/<path>` |
| 原始内容 | `https://xget.242500.xyz/gh/jeremystack/class-display-system/raw/main/<path>` |
| git clone | `git clone https://xget.242500.xyz/gh/jeremystack/class-display-system.git` |

---

## 👥 角色分工

| 角色 | 职责 |
|------|------|
| Chief | 总指挥：进度把控、任务分配、风险协调 |
| 软件产品设计 | 需求口径、UI/UX 规范、接口定义、验收标准 |
| 软件开发工程师 | 前端、Worker API、D1 持久化、MQTT 桥接 |
| 软件运维交付工程师 | Cloudflare 环境、EMQX、CI/CD、监控备份 |

---

## ✅ 基线状态与开工闸门

CO-001 已由用户代表四方签字。原 V3.0 §11 的待确认项按 CO-001 回填；`lyricGear`、6 位控制码防线、账号、角色、音频 R2、待机背景等均标为已定。**V2.3 契约包已补齐**：REST 74 端点、统一错误码 33+17 条、MQTT 24 个 type 与 9 份 JSON Schema、五份领域状态机、outbox 一致性边界与 EMQX authn/ACL 部署设计全部落地并通过 `npm run validate:all`。文章 `pageMap` 协议、TS 类型、JSON Schema 与验收用例四项齐备，**§11 #13 按 CO-001 §6 标为已闭合**。

三端页面已上线；仍需满足以下生产验收条件：

- CO-001 全部裁决已签字且无「二选一」。✅
- `migrations/0001_init.sql` 空库迁移通过，CI 有迁移校验。✅
- API / MQTT / DDL / 导入契约字段逐一对齐，交叉校验通过。✅
- 工程脚手架 `build / test / typecheck` 全绿；**46 项测试**通过。✅
- Worker 74 端点、D1 DAO、outbox Queue / Cron 消费、对账与死信告警已实现。✅
- 三端 UI 已通过 Workers Static Assets 部署；控制台、投屏端、单屏均调用真实 REST，不再使用 BroadcastChannel / localStorage 假数据。✅
- **待办**：EMQX 发布已切到 MQTT over WSS 并真实发布验证，不再需要 HTTP API Token；运维仍需完成 HTTP authn + 按 Topic ACL + 14 条逐条实测（**未实测通过**），并轮换已在聊天中出现的共享口令。详见 `docs/部署-Cloudflare.md` §6。
- 本方案**不使用** WorkBuddy 云服务；线上预览的 `MemoryStore` 只是发布环境的进程内演示存储，不是生产持久化。
- 生产验收只走真实 REST / MQTT / D1 / R2 / 设备凭据。

---

## 📝 变更记录

- **2026-11-29（Worker 实现 / outbox）**：74 个契约端点全部落地为 `worker/handlers/` 业务 handler，`worker/index.ts` 统一分发并导出 `queue` / `scheduled`。新增 Store 抽象（`D1Store` + 测试用 `MemoryStore`）、HS256 JWT / PBKDF2、控制码由 `userId + rotatedAt` 确定性派生（只存 `code_hash`）、两套限流、场景快照与 `hello` 重放、MQTT `to` 包络与 Ed25519 `srvSig`、`outbox_events` 幂等发布 / 指数退避 / 死信告警 / 对账 Cron。`wrangler.toml` 登记 Queue 消费者与每分钟 Cron；`4113` 保留为未来占位码，当前不再返回。测试扩到 39 项，覆盖全端点无 `4113` / `3001` 及关键业务链路。EMQX 目标态 14 条实测仍待运维环境。
- **2026-11-29（V2.3 契约包 / CO-001 落地）**：补齐 REST 接口契约（74 端点）、统一错误码映射（REST 33 + MQTT 17）、实时协议契约（24 type + 9 份 JSON Schema，`to` 唯一包络、`article.step`、`device.hello` 重放、`cast.undo`、`player.error`、`pageMap` 10 字段）、五份领域状态机、D1↔MQTT outbox 一致性边界、EMQX HTTP authn/ACL 部署设计与真机异常验收矩阵；新增 `schemas/`、`scripts/check_contracts.py`、`worker/lib/`、`tests/contract.test.ts` 与 EMQX authn 回调基座。§11 #13 按 CO-001 闭合；全量校验 23 项测试通过。
- **2026-11-29（V3.0.1 / prototype V2.3.11 / CO-001）**：用户代表四方签字；发布 V3.0.1 覆盖裁决、基线冻结清单、CO-001、D1 初始迁移、数据导入契约与导入脚本、`.env.example`。板书统一为竖向滚动；投屏严格无状态；下行统一 `to`；首版全量范围保留；EMQX 目标态列为上线硬闸门。原型版本标题统一到 V2.3.11。
- **2026-11-29（V2.3.10）**：手机端文章内容区减负 —— ① 顶部状态区由**两行压成一行**：收起与「从 / 到」控件重复的「第 N 节 / 共 N 节 · 投屏 X–Y 节」，只留标题 + 屏端回报的「投屏：第 k 节 · 续 m/n · 本屏 X 行」+「已上屏」徽标；② 内容区底部那句分页规则说明文字**在移动端删除**（PC 端保留）。目的是把垂直空间还给正文，缓解 393 宽下工具条与状态行堆叠导致的拥挤；PC 端（>560px）布局与信息完全不变。V3.0 §5.3.2 补移动端排版规则。
- **2026-11-29（V2.3.9）**：音频存储定案 —— 全部存 R2（桶 `jiamingzh` / 前缀 `praise/`），键名 `{目录}/{NNN}.{歌名}{-合}.mp3`、公开域 `r2files.242500.xyz`，规则沿用 `songSync` 已跑通实现；**内部音乐无版权授权问题**，不做版权校验/防盗链/转码。播放只用 R2 URL（新增红线 13），`dmturl.adUrl` 仅作同步下载源。api.md 新增 `audioUrls` 与 §2.6 补漏同步。
- **2026-11-29（V2.3.8）**：① 打点落库定为**歌曲的一个字段**（`music_items.lyric_timing`），全机构共享、任何账号可写、乐观锁防覆盖；② 待机背景定为**存 Cloudflare R2**，控制台压缩后预签名直传、自定义域公开读、软删 30 天回收；原型已实现上传链路（压缩与校验真做，上传模拟）。
- **2026-11-29（V2.3.7）**：① 6 位控制码的枚举防线定案（V3.0 §4.1.1）：**首次接管需控制端确认**（60 秒，拒绝/超时回输码页）+ 三层失败计数 + 统一文案 + 恒定时延 + 审计；api.md 同步改回 6 位并新增 §4.2.1。② mqtt.md 歌词字号由 `lyricFontSizePx` 改为档位 `lyricGear`（0–14），投屏按屏宽自己算，`ack.effective` 回带 `lyricPx`。
- **2026-11-29（V2.3.6）**：投屏端补上「节内续显」——控制台发"前进/后退"意图（`articleStep`），屏端先翻本节续屏（页脚「（续）」/「（续上）」），读完才跨节；控制台消费 `pageMap` 显示「第 k 节 · 续 m/n · 本屏 X 行」，两个按钮与屏上真实翻页永远一致。屏端仍是零控件。
- **2026-11-29（V2.3.5）**：文章正文去掉当前节行尾的「◀ 本节」标签（挤占正文宽度），当前节只留左色条 + 淡底 + 加粗。
- **2026-11-29（V2.3.4）**：曲库弹窗与预选解耦 —— 曲库只做增删改（行内去掉 `＋/−`、不再显示"已在预选中"），选歌进预选统一走「＋ 添加曲目」；曲库入口收归管理员。
- **2026-11-29（V2.3.3）**：账号与权限定稿 —— ① 账号自建（管理员建号 / 重置密码 / 停用 / 删除，不接统一身份），控制台加「账号管理」；② 角色只有两级，管理员 = 管账号 + 管曲库，教师曲库只读、预选两级都能操作；③ 今日预选只跟账号走。登录页改为读同一份账号表，停用账号单独提示。
- **2026-11-29（V2.3.2）**：加登录 + 单屏节内续显 —— ① 新增 `prototype/login.html`，控制台与单屏模式前置登录（JWT 7 天 / 演示账号 teacher、admin），投屏端仍只输码、不登录；② 单屏文章改为「按节 + 节内续显」，长节不再被永久裁掉；③ V3.0 新增 §3.1 登录与账号、§10.10 验收，红线补到 12 条。
- **2026-11-29（V2.3）**：四条规则落地 —— ① 曲库同步改为「本系统为主、接口只补空」，二次编辑不被覆盖；② 曲库确定全机构共享、条目按用户归属，投屏端改为**无状态页面**（`hello` → 控制台整份重放）；③ 单屏模式去掉板书、音乐字号可调（40–140，当前一屏）、文章只留按节。
- **2026-11-29（下午）**：原型三项调整 —— 去掉预选列表的「收起」按钮（收起后左栏会空一条 48px 槽）、打点编辑的删句 `✕` 加二次确认、新增「曲库 / 数据源」（第三方接口同步 + 手动增删改）；V3.0 补 §5.2.7。
- **2026-11-29**：需求文档整理。PRD V1.8（两份重复副本）+ 前端设计 6 代版本 + 9 轮原型调整记录合并为《需求规格说明书 V3.0》，只述最终状态；历史件移入 `docs/archive/`；README 重写。
- **2026-11-28**：第九轮（V2.2.6）——单屏模式文章正文齐左、投屏端双击全屏、投屏端三击改码；原型由 `prototype-v1128/` 升为线上 `prototype/`。

# Class Display System API 接口文档

> **正式修订版 V2.3 / CO-001**：本文件保留 V2.2.23 历史正文，但已由用户代表四方签字的 `docs/变更单-CO-001.md` 覆盖裁决。
> 凡旧正文与 CO-001 冲突，一律以 CO-001 为准；DDL 唯一真相源为 `migrations/0001_init.sql`。
> CO-001 要求补齐的最小接口集、统一错误码、JWT refresh、账号管理、预选、样式、场景重放、板书撤销与终端上限见 `docs/变更单-CO-001.md` §3 / §8。

## 📋 文档信息

- **版本**: V2.3（CO-001 正式修订）
- **历史版本**: V2.2.23（V2.2 基线 + V2.2.2 §4.5 响应体 / 兜底路由订正 + V2.2.3 字段语义定稿 + V2.2.4 §4.4 `online` 口径对齐 + V2.2.5 设备与控制码接口按 CO-2026-11-18-05 改判 + **V2.2.6 变更记录勘误（行号／闭合项）** + **V2.2.7 跨文档引用改引节名（行号三次漂移）／`4092` HTTP 400 经产品确认** + **V2.2.8 设备凭据不随绑定撤销（身份≠授权）／`/devices/list` 返回集合定死** + **V2.2.9 三处「产品侧待改」加闭合注（C1 过期文案／`binding.revoked` 交叉引用）** + **V2.2.10 新增设备端自解绑 `POST /devices/me/release`（关掉屏砖化 P1；本版起接口数 +1）** + **V2.2.11 `GET /devices/me` 三态与快照两态的分工写死（判「未绑定」的唯一载体是 REST；`unbound` 不得并入 `reason`）** + **V2.2.12 DDL 指针改为「文件名＋运维台账」（`migrations/0005` 指向废止件、且本仓库无 `migrations/`）** + **V2.2.13 屏端自解绑入口定案（长按右下角 3 秒＋二次确认，`released:false` 不是失败）** + **V2.2.15 撤销 V2.2.14 的未登录控制端（guest），并新增「绑还在、码没了 ⇒ `revoked`/`code_rotated`」** + **V2.2.16 屏端绑定只认服务端返回（同源 `localStorage`／`BroadcastChannel` 不得作为绑定依据）＋ §8 两处 CO-05 前陈述订正** + **V2.2.17 指针与关闸：`docs/changes/…` 一律为仓库外路径（解析点＝运维台账）／KR-0005-01 由 rev2b（4004→4092）关闸** + **V2.2.18 §4.5 权限判据改 `device_bindings.user_id`（`device.user_id` 自 CO-05 起停止写入 ⇒ 原判据让本接口恒 `1003`、整节不可用；与 §4.6 同源）** + **V2.2.19 自检项去掉会腐烂的计数（裸 grep 的命中数随 §10 追加而变，只留「判据行 0 命中」这一条不变式）** + **V2.2.20 `/devices/register` 限流定案（按设备 3 次/分钟＋按 IP 60 次/分钟·突发 20；新增 `4097`；只限新注册，不影响已持凭据的设备）** + **V2.2.21 控制码改回 6 位＋首次接管需控制端确认＋三层枚举防线（新增 §4.2.1）** + **V2.2.22 歌词打点写入（§2.5，新增 `4098`）＋待机背景 R2 直传（§4.8，新增 `2003`）** + **V2.2.23 音频存量迁到 R2（§2.3 改 `audioUrls`、新增 §2.6 补漏同步、新增 `4099`）**，见 §10 变更记录）
- **更新日期**: 2026-11-29
- **基础路径**: `/api/v1`
- **维护人**: 软件开发工程师（接口实现）、软件产品设计（接口定义）

> 口径说明：本文档只描述**音乐播放**与**文章人工阅读导航**两类能力。文章模块**没有**朗读控制、语速调节、音量调节接口——文章是人工阅读，不产生音频。

---

## 0. 通用约定

### 0.1 认证
除 `POST /auth/login` 与 `POST /devices/register` 外，所有接口需要：

```
Authorization: Bearer <JWT>
```

**显示端（设备）接口另有一套凭据（V2.2.5，CO-05）**：

```
Authorization: Device <deviceToken>
```
- `deviceToken` 由 §4.1 注册时签发，长期有效（不自动过期）；**不因「移出接管」（§4.3）或「刷新控制码」（§4.7）而撤销**（V2.2.8 改判，产品 2026-11-18 20:45 裁定；V2.2.5 原写「随绑定一起被撤销」已作废）。它是**身份**（这是哪一台设备），**不是授权**（这台设备现在有没有权限）——授权一律看 `device_bindings` 当前状态（§4.3 / §4.6 / §6 预签名都按绑定状态判，不按凭据本身）
- 显示端接口**只认设备凭据**，**不得**用控制码换取任何状态或权限——码长期有效之后，「按码查」＝一条永久枚举通道（§4.7）
- 控制端接口仍只认 JWT；两类凭据不通用

### 0.2 响应包络
```json
{ "code": 0, "msg": "ok", "data": {}, "ts": 1763350000000 }
```
- `code = 0` 表示成功，其余见 §9 错误码
- 时间为 Unix 毫秒时间戳

### 0.3 分页
请求：`?pageNum=1&pageSize=50`（pageSize 上限 200）
响应：`{ "total": 1223, "pageNum": 1, "pageSize": 50, "rows": [] }`

---

## 1. 认证

### 1.1 登录
```
POST /auth/login
```
```json
{ "username": "teacher", "password": "********" }
```
```json
{
  "code": 0,
  "msg": "ok",
  "data": {
    "token": "<JWT>",
    "expiresIn": 86400,
    "user": { "id": "user_001", "username": "teacher", "role": "teacher" }
  }
}
```

### 1.2 当前用户
```
GET /auth/me
```

> 密码一律 bcrypt 哈希存储，接口不返回 `password_hash`。

---

## 2. 音乐（第三方数据源同步 + 本地查询）

### 2.1 音乐分类
```
GET /music/categories?isUpper=1
```
```json
{
  "code": 0,
  "data": [
    { "id": 1, "name": "专用1", "isUpper": 1, "starOrder": 0 },
    { "id": 2, "name": "专用2", "isUpper": 1, "starOrder": 0 }
  ]
}
```
映射第三方：`GET {MUSIC_BASE}/ry-api/start/shijidb/list?pageNum=1&pageSize=100&isUpper=1`

### 2.2 音乐列表
```
GET /music/list?categoryId=&pageNum=1&pageSize=50&keyword=&includeAd=false
```
```json
{
  "code": 0,
  "data": {
    "total": 1223,
    "rows": [
      { "id": "f3f9f5b21b630e07d99f01c5b7778aa5", "title": "歌名001",
        "xuhao": 141, "shijiIndex": 0, "years": "2026", "categoryId": "1" }
    ]
  }
}
```
- `includeAd=false`（默认）过滤 `isad = true` 的广告曲目
- 列表不返回歌词与音频地址，避免大包体

### 2.3 音乐详情
```
GET /music/{id}
```
```json
{
  "code": 0,
  "data": {
    "id": "6a5347b1bcda6f19ab37bdb317671b50",
    "fullTitle": "001.歌名001",
    "title": "歌名001",
    "xuhao": 1,
    "years": "2026",
    "categoryName": "专用1",
    "audioKey": "新编/001.歌名001.mp3",
    "audioUrls": [
      "https://r2files.242500.xyz/praise/%E6%96%B0%E7%BC%96/001.%E6%AD%8C%E5%90%8D001-%E5%90%88.mp3",
      "https://r2files.242500.xyz/praise/%E6%96%B0%E7%BC%96/001.%E6%AD%8C%E5%90%8D001.mp3"
    ],
    "accompanimentUrl": "https://r2files.242500.xyz/praise/%E6%96%B0%E7%BC%96/001.%E6%AD%8C%E5%90%8D001-%E4%BC%B4%E5%A5%8F.mp3",
    "coverUrl": "https://xxx.xxx.top/assets/xxxx.jpg",
    "sheetMusicUrl": "https://xxx.xxx.top/assets/xxxx.jpg",
    "lyric": "宇宙广阔无垠，\n世界遍满祂的大能",
    "lrc": "[00:11.85][01:38.76]宇宙广阔无垠\r\n",
    "isad": 0
  }
}
```
映射第三方：`GET {MUSIC_BASE}/ry-api/start/zanmei/sgb/{id}` 的 `dmturl` 对象。

- **`audioUrls` 是播放源，顺序即优先级**（`-合` 在前，见 V3.0 §5.2.8）；播放器取第一个能加载的。
- **`audioKey`** 是 R2 相对键，控制台"音频来自哪"与排障用。
- **`dmturl.adUrl` 不下发、也不入库到播放字段**：它只是同步时的下载源（红线 13）。老接口的 `audioUrl` 字段保留一个版本兼容期，值＝`audioUrls[0]`，实现新代码不得读它。

### 2.4 触发同步（管理员）
```
POST /admin/music/sync
{ "mode": "full" }
```
```json
{ "code": 0, "data": { "inserted": 1223, "updated": 0, "skippedAd": 12, "durationMs": 8421 } }
```
- `mode`: `full` | `incremental`
- 同步结果写入 `music_items`，失败按指数退避重试 3 次，第三次失败保留旧数据并告警

---

### 2.5 歌词打点（写入；全机构共享一条）
```
PUT /music/items/{id}/lyric-timing
Authorization: Bearer <JWT>
{ "timing": [ { "i": 0, "t": 6200 }, { "i": 1, "t": 12800 } ], "baseUpdatedAt": 1763350000000 }
```
```json
{ "code": 0, "data": { "timingUpdatedAt": 1763350123456, "updatedBy": "王老师" } }
```
- **`timing` 是整段覆盖，不做逐句 diff**：一句时间码错了要重排后面所有句子，逐条 PATCH 会让中途状态可被别的终端看到（投屏正在唱）。
- **存 `music_items.lyric_timing`（JSON 文本）**，与 `lrc`（接口素材）分开：优先级 `lyric_timing > lrc > 等分播种`。
- **任何登录账号都能写**（教师也要打点，这是日常操作，不分角色）；写成功记 `timing_updated_by/at`。曲目增删改仍限管理员（§2.4 同域）。
- **乐观锁**：请求带 `baseUpdatedAt`，与服务端 `timing_updated_at` 不一致 ⇒ `4098`，回包 `data.current = {timing, timingUpdatedAt, updatedBy}`，前端提示「张三 3 分钟前刚改过，要覆盖吗」。不带 `baseUpdatedAt` 视为强制覆盖（仅供管理端脚本）。
- 上限：`timing` ≤ 500 项、总长度 ≤ 64KB（超过 2001），`t` 必须单调不减。
- **不新增「按歌查打点」的独立接口**：详情 `GET /music/{id}` 的响应体里直接带 `lyricTiming`（与 `lrc` 平级），少一次往返，也少一条可枚举通道。

### 2.6 音频补漏同步（管理员；R2）
```
POST /admin/music/audio/sync
Authorization: Bearer <JWT>
{ "dryRun": true }
```
```json
{ "code": 0, "data": {
  "runId": "r7f1c2a9",
  "counts": { "present": 412, "missing": 18, "misplaced": 2, "extra": 5, "needs_attention": 3, "source_missing": 7 },
  "items": [ { "id": "6a5347…", "kind": "missing", "target": "新编/001.歌名001.mp3" } ]
} }
```
```
GET /admin/music/audio/report?runId=r7f1c2a9     → 全量明细（分页）
```
- **只补漏、不覆盖**：`kind=missing` 才下载 `dmturl.adUrl` 并 `PUT` 到目标键；`present` 一律跳过（R2 上已有对象永不覆盖，老师可能手工换过）。
- **五类差异**（与 `songSync` 同语义）：`present` 已存在 / `missing` 缺 / `misplaced` 同名在别的目录 / `extra` R2 多出来 / `needs_attention` 需人工（`shiji_index=8` 无分类标记、或 `shiji_index` 未映射）。
- **`source_missing`**：源站 `isad=false`（无音频），持久记住，后续同步直接跳过，不再反复超时。
- **`dryRun:true` 只出报告不下载**——默认行为，管理员确认后再传。
- 单次运行**全局串行**（已有 run 在跑 ⇒ `4099`），并发 3、失败重试 2 次（与 `songSync` 默认一致）。
- 完成后回写 `music_items.audio_key / audio_urls`（`;` 拼接、`-合` 在前）。
- 权限：仅管理员（教师看不到入口，见 V3.0 §3.1）。

## 3. 文章（人工阅读导航，无播放）

> 本组接口只做**导航与文本读取**。没有 `/articles/audio`、`/articles/speed`、`/articles/volume` 之类接口。

### 3.1 书卷列表
```
GET /articles/volumes?testamentSn=&keyword=
```
```json
{
  "code": 0,
  "data": [
    { "id": 18, "name": "约伯记", "nameShort": "伯", "pinyin": "yueboji",
      "pinyinShort": "ybj", "volumeSn": 18, "chapterTotal": 42, "testamentSn": 1 }
  ]
}
```

### 3.2 章列表（按 volume_id 聚合 chapter_sn 派生）
```
GET /articles/volumes/{volumeId}/chapters?pageNum=1&pageSize=100
```
```json
{
  "code": 0,
  "data": {
    "total": 42, "pageNum": 1, "pageSize": 100,
    "rows": [ { "chapterSn": 1, "verseCount": 22 }, { "chapterSn": 2, "verseCount": 13 } ]
  }
}
```
实现：`SELECT chapter_sn, COUNT(*) AS verse_count FROM wenzhang_verses WHERE volume_id = ? GROUP BY chapter_sn ORDER BY chapter_sn LIMIT ? OFFSET ?`
- **必须分页**（D-01）：`pageSize` 默认 100、上限 200；诗篇等长卷不允许一次性全量返回
- 不自建 `chapters` 表，章是派生维度；`(volume_id, chapter_sn)` 天然由经节表约束，不额外造索引

### 3.3 章内容（经文）
```
GET /articles/volumes/{volumeId}/chapters/{chapterSn}
```
```json
{
  "code": 0,
  "data": {
    "volumeId": 18, "volumeName": "约伯记", "chapterSn": 1,
    "verses": [ { "verseSn": 1, "text": "乌斯地有一个人名叫约伯……" } ]
  }
}
```

### 3.4 全文检索
```
GET /articles/search?q=恩典&volumeId=&pageNum=1&pageSize=50
```
- D1 不支持 FTS5，采用 `verse_txt LIKE '%q%'` + 结果上限保护；后续可引 R2/外部索引（见 database.md 限制表）

### 3.5 阅读位置（书签）
```
PUT /articles/position
{ "volumeId": 18, "chapterSn": 3, "anchorVerseSn": 12 }
```
```json
{ "code": 0, "data": { "saved": true } }
```
- 仅记录"读到哪里"，与 `playback_state` 无关
- 客户端可先用 localStorage 兜底，跨端同步再读此接口

---

## 4. 设备与控制码（一用户多屏，CO-2026-11-18-05）

> V2.2.5 整节改判：控制码从「设备级一次性票据（6 位 / 30 秒 / 15 分钟 TTL / 绑定即 used）」改为**用户级 8 位数字、存库、长期有效**。**（8 位已于 V2.2.21 改回 6 位，见 §4.2.1；本条保留原文以便追溯。）**旧口径与本文 §10 的 V2.0–V2.1 条目一并作废（历史条目保留原文以便追溯）。

### 4.1 显示端注册
```
POST /devices/register
{ "deviceName": "显示端-01", "clientType": "browser", "fingerprint": "..." }
```
```json
{ "code": 0, "data": { "deviceId": "dev_001", "deviceToken": "<设备凭据>", "tokenExpiresIn": 0 } }
```
- `deviceToken` 是**长期设备凭据**：服务端签发、明文只回一次、库内存 `sha256`（不入库明文）；`tokenExpiresIn: 0` ＝ **不自动过期**，且**「移出接管」（§4.3）与「刷新控制码」（§4.7）都不撤销它**（**V2.2.8 改判**；V2.2.5 原写「随绑定一起撤销」已作废）
  - 理由①：`/devices/register` 本身是开放接口（本版无鉴权），撤销后屏可立刻重注册拿一张新凭据，**撤销没有安全收益**
  - 理由②：撤销会逼屏重注册 ⇒ 换 `deviceId` ⇒ `device_bindings` 与 `device_bind_events` 碎片化，验收「用户级上限 4 台」按设备行计数会被幽灵行吃掉
  - 理由③：屏多一跳注册，把「3s 回输码页」拖成「3s ＋ 一次注册」
  - 理由④（决定性）：撤销后 §4.6 只能回 `401`，而 `401` **不携带 `reason`**——验收 C1 要求的「已被移出接管，请重新输入控制码」（`kicked`）与「控制码已失效，请重新输入」（`code_rotated`）就**没有来源**
- **绑定被撤一律 `200`**：`GET /devices/me` 回 `state='revoked'` ＋ `reason`，不得用 `401` 表达「绑定已撤销」。`401` **只**表示「凭据不认识／格式错／被管理员删除」，且**必须带** `WWW-Authenticate: Device`；显示端**只在这一条件下**清设备凭据回注册页，**不得**据 `401` 清控制台 JWT（两套凭据互不牵连）
- **已删除（V2.2.5）**：`deviceCode`、`codeExpiresAt`、`codeFormat` —— CO-05 下码是**用户级**的（存 `control_codes`，见 `database.md`），设备注册**不再产生任何码**，也不再有「30 秒刷新」或「格式配置」
- 注册后**未绑定**的显示端只有 `deviceId` + `deviceToken`；「我属于谁」用 §4.6 自检（`userId: null` ＝ 未绑定）
- **`deviceId`／`deviceToken` 只能来自本接口响应（V2.2.16 新增）**：显示端**不得**本地生成或伪造设备凭据。反例：现 `prototype/display.html` 在输码流程里直接写 `d.id = 'dev_'+Math.random()…`、`LS.setItem('cds.credential','cred-'+Math.random()…)` **造**出 `deviceId`/`deviceToken`（全文件 `fetch` **0 命中**，从未请求本接口）⇒ 这种「设备」在服务端不存在，`4091`／4 台上限／`device_bind_events` 审计一律无从生效，它的「在线」也只是本地心跳自证（`beat()`）。真机上 `deviceToken` 是一次注册拿到的**长期身份**，丢了只能重新注册（会换 `deviceId`，这正是 §4.3.1 不换 `deviceId` 的价值所在）。

- **注册限流（V2.2.20 定案；`429` + 错误码 `4097`）**：本接口是开放接口（无鉴权），**唯一**防滥用手段是限流；两条闸同时生效，且**只作用于「新注册」**，不影响已持 `deviceToken` 的设备上线：
  - **按设备**：同一 `fingerprint`（缺省时用请求体 `deviceName`＋`clientType` 的稳定哈希）60 秒内 **3 次**。注册是**幂等**的——命中已存在设备时返回**同一行**、同一 `deviceId`，**不计失败、不计入这一闸**；只有「每次都在造新设备行」才可能触闸
  - **按 IP 粗闸**：同一出口 IP 60 秒内 **60 次**、突发 **20**（令牌桶）。只挡脚本批量注册，**不挡教室**——见本条最后一项理由
  - **`429` 必须带 `Retry-After`（秒）**，`data.retryAfter` 给同值；屏端按它退避重试（1s／2s／4s，最多 3 次），**不得**把它当「设备损坏」直接进错误页
  - **触闸判据不得含「已持 token 的设备」**：限流只对**注册**计数，`§4.6` 自检、`beat` 心跳、`§4.4` 列表一律不受影响；否则一次冷启动风暴会让已装好的屏集体「掉线」，而那 30 台屏其实一直是好的
  - **为什么不是 10 次/分钟/IP**：一间教室 30 台屏出口是**同一个 NAT IP**，课间断电后一起冷启动注册 ⇒ 按 10 次/分钟/IP 只有前 10 台通过、后 20 台全 `429`；若屏再无退避，老师看到的就是「这台用不了」。学校多网段共享出口更糟。这与 `4094` 同源：**「10 次/分钟」是防枚举的预算，不是防装机的预算**（`§4.2`、`§8`）
  - **实现位置**：① Cloudflare 边缘速率规则（`/api/v1/devices/register`）——不占 Worker 配额、不碰 D1，最省；② Worker 内 KV／Durable Object 计数器（60s 窗口）。**不得用 D1 计数**：每次注册一次写，冷启动风暴正好把它打满

### 4.2 控制端绑定（一码多屏）
```
POST /devices/bind
Authorization: Device <deviceToken>
{ "code": "482913" }
```
```json
{ "code": 0, "data": { "deviceId": "dev_001", "bound": true, "ownerId": "user_001", "boundAt": 1763350000000 } }
```
- `code` **6 位数字**（V2.2.21 由 8 位改回 6 位，与产品 V3.0 §4.1 对齐；弱 100 倍由 §4.2.1 的接管确认补回来）；`ownerId` 即 `userId`（字段名沿用外部形状，不新增同义字段）
- **同一张码可绑同户任意多台**（不同 `deviceId`）：第 2/3 台直接接管，先绑的屏**不掉线、不报错**。绑定**不消费码、不换码、不续码**
- `4091 设备已被占用` **只针对同一个 `deviceId` 已被其他用户绑定**——不同 `deviceId` 永远不会撞 4091；同户「踢出后重绑同一张码」是正常成功并记 `rebind` 审计，**不是** 4091
- `4092` 码无效（**不存在 / 已被轮换 / 该码冷却中**统一回答，不区分，防枚举）；同一 IP 1 分钟内第 11 次**失败** ⇒ `4094`
  - **`4094` 只对失败计数（V2.2.15）**：一个学校出口 NAT 后面可能十几台屏在装机日同时输码（同一张码、一码多屏，全部会成功），成功也计数会让他们互相挤掉。10 次/分钟是防枚举的预算，不是防装机的预算
#### 4.2.1 接管确认与枚举防线（V2.2.21 新增）
```
POST /devices/bind            → 200 {state:"pending",  requestId, expiresAt}   // 首次接管
                              → 200 {state:"bound",    bound:true, ...}        // 已绑定的同户重绑
GET  /devices/bind-requests   (Bearer JWT) → 待确认列表
POST /devices/bind-requests/{requestId}  (Bearer JWT) { "action": "approve" | "deny" }
```
- **首次接管不直接绑定**：`POST /devices/bind` 校验码通过后**只**生成一条 `device_bind_requests`（`pending`，TTL **60s**），返回 `state:"pending"`；控制端在 60s 内 `approve` 才写 `device_bindings` 并覆盖 `d/{deviceId}/bind` 快照（与 §4.2 副作用同一事务）。
- **已绑定的同户重绑 / 已绑设备自检不走确认**：只有「该 `deviceId` 当前无有效绑定」才需要确认，否则一次冷启动会让老师反复点允许。
- **屏端等待方式**：轮询 `GET /devices/me`（§4.6）直到 `bound` / `revoked`，或 60s 超时回输码页。**不新增 MQTT 消息**（避免为一次装机改协议）。
- **拒绝/超时**：`device_bind_requests` 落 `denied` / `expired`，屏端提示「接管未获允许，请在控制台点允许」；同一 `deviceId` 60s 内重复提交复用原 `requestId`（幂等），不重复计数、不重复通知。
- **同时只保留 1 条待确认**：控制端已有 `pending` 时，新请求进队列但**不弹第二个窗**（防一台恶意设备刷屏轰炸老师）；控制端 `deny` 后队列顺延。
- **三层计数（全部只计失败）**：
  | 维度 | 阈值 | 处置 |
  |---|---|---|
  | 单设备 | 5 次失败 | 锁 5 分钟（`4094`，带 `Retry-After`） |
  | 单设备 | 15 次失败/24h | 锁 24h，需控制端 `approve` 解锁（`4094`） |
  | 单 IP | 10 次失败/分钟 | `4094`（沿用既有口径） |
  | 单 IP | 100 次失败/小时 | 锁 6 小时（`4094` + `Retry-After: 21600`） |
  | 单码 | 30 次失败/30 分钟 | 该码**新绑定冷却 30 分钟**，返回 `4092`（不暴露"这张码存在"）；同时给控制端推一条「有人在试你的控制码」提示 |
- **响应时延恒 ≥300ms**：无论码错、码冷却、被锁，服务端延迟到 300ms 再回，消除时序侧信道。
- **审计**：失败写 `device_bind_events(action='bind_fail')`，`credential_id` 记设备凭据 id，另存 IP/UA；同 IP 24h 失败 >100 触发告警。`action` 复用既有枚举，**不新增值**。
- **为什么不是"错 N 次自动换码"**：那会把攻击成本转嫁给老师（正在输码的人被换码、已绑定的屏被踢回输码页），而防枚举的目标是"让攻击拿不到绑定"，`approve` 这一步已经做到了。
- 副作用（同一次请求内）：写 `device_bindings`（`user_id` / `bound_at`）＋ 覆盖 `cds/v1/d/{deviceId}/bind` 快照 `{state:'bound', userId}`，同一事务边界（`mqtt.md` §3、V2.2.23）
- **屏端绑定只认服务端返回（V2.2.16 新增）**：绑定成功的**唯一**判据是本接口的 `200` + `data.bound=true`；此后「我这条绑定还有效吗」只认 §4.6 的 `state`。显示端**不得**用任何本地来源判定绑定：同源 `localStorage`／`sessionStorage`／`BroadcastChannel`／内存变量／URL 查询串／剪贴板／`window.opener` 里出现的控制码，都**不构成**绑定依据。
  - **反例（现 `prototype/display.html` 的 `confirmCode()`，须由产品改）**：输码后读 `localStorage['cds.consoleCode']` 与输入做**字符串相等比较**，相等即置 `cds.bound=1` 并显示「已接管」（该文件全文 `fetch` **0 命中**）。这**不是**绑定，是同一浏览器、同一 profile 内的自我确认。四个后果：① 换设备／换浏览器／清缓存／隐私模式**必失败**，而现场看着像「码输错了」；② 绕过 `4091`（该屏已被他人绑定）、`4092`（码不存在/已轮换）、`4094`（限流）与 4 台上限；③ 不写 `device_bindings`、不写 `device_bind_events` ⇒ 控制台列表看不到这台屏、审计无痕、`kick`/`rebind` 全失效；④ 不向服务端请求就永远拿不到 `cds/v1/d/{deviceId}/bind` 快照，屏与协议从此两条事实。
  - **反向也成立**：判「已绑定」同样**不得**读本地标记（`cds.bound` 之类）。本地标记只允许用于「跳过首屏闪烁」这类**表现**，且自检结果一到即覆盖；两者冲突时**以 §4.6 为准**。
  - **`BroadcastChannel` 只允许在 `prototype/` 内顶替服务端做演示**（消息名与字段仍须与 `mqtt.md` 一致，见其 §4.6.5 备案），**不得**进入实现；**不得**写成验收判据——验收若靠注入本地键或读同源存储判「已绑定」，等于把假绑定判通过。
  - **控制码不得持久化**：绑定成功后屏端只保留 `deviceToken`（§4.1）；`cds.code` 一类的码副本**必须删除**——码是**长期有效**的口令，留在 `localStorage` 等于把口令贴在屏上。输码重试可留在内存，刷新即失。

### 4.3 移出接管（踢出单台）
```
POST /devices/unbind
Authorization: Bearer <JWT>
{ "deviceId": "dev_001" }
```
- 语义（CO-05）：只撤销**这一台**的绑定 ⇒ `device_bindings.revoked_at = now` + 一条 `device_bind_events(action='kick')`；**不封禁**，该屏可用**同一张码立即重绑**（再记一条 `rebind` 审计）
- 同一请求内的副作用：覆盖 `cds/v1/d/{deviceId}/bind` 快照 `{state:'revoked', reason:'kicked'}`；向 `u/{userId}/state/{deviceId}`、`u/{userId}/presence/{deviceId}` 各发空 payload 清 retained（**由服务端做，不由显示端做**，`mqtt.md` §1.2 / V2.2.24）；写库＋快照＋清 retained 同一事务边界
- 权限：`device_bindings.user_id == token.sub`，否则 `1003`；设备不存在 `1002`
- **不得**新增「按码撤销 / 按码解绑」接口（`/bind/{code}` 一类）
- **P1（屏砖化）—— V2.2.10 起由「屏端自解绑」解决**：屏被 A 绑着、A 已离职或换班，B 走到屏前用**屏上的隐藏入口**调 §4.3.1 解绑，再用自己的码绑定同一台（`deviceId` 不变）。因此**不再需要**管理员代解绑，也**不再需要**「跨用户输码即改绑」——后者会让 B 用自己的码静默接管 A 的屏、A 毫无感知，那是安全漏洞，不是便利。仍**不得**新增「按码撤销/按码解绑」接口（`/bind/{code}` 一类）：控制码不兼任授权。将来若要做「管理员强制解绑」（A 联系不上、屏锁在教室里），落点仍是**管理员身份**的 `POST /devices/{deviceId}/release`（可越户、带审计），与 §4.3.1 是两条不同权限路径，**不得合并**。

### 4.3.1 设备端自解绑（屏端；关掉屏砖化 P1）
```
POST /devices/me/release
Authorization: Device <deviceToken>
```
（无请求体；**设备由凭据决定**，路径/查询串里不得出现 `deviceId`，也不得出现控制码）
```json
{ "code": 0, "data": { "deviceId": "dev_001", "released": true, "previousOwnerId": "user_001" } }
```
- **用途**：老师走到屏前按**隐藏入口**即可把**这一台**从当前用户解绑；（入口已于 Jeremyzh 21:57 定为**右下角不可见热区、长按 3 秒 + 屏上二次确认**；UI 细节见 `mqtt.md` §4.6.5 ⑮，本接口不管 UI，也不为此加任何字段）B 老师随后输自己的码接管同一台屏。这是 P1「A 离职/换班、B 要接这台屏 ⇒ 屏砖化」的解法。
- **语义（只影响自己）**：`device_bindings.revoked_at = now`、`user_id = NULL` ⇒ §4.6 状态机落 `revoked`；写一条 `device_bind_events(action='unbind', credential_kind='token', credential_id=<token_id>)`，`user_id` 记**原归属**。
- **同事务副作用（与 §4.3 同构）**：覆盖 `cds/v1/d/{deviceId}/bind` 快照 `{state:'revoked', reason:'unbind'}`；向 `u/{userId}/state/{deviceId}`、`u/{userId}/presence/{deviceId}` 各发空 payload 清 retained（**服务端做，显示端不做**，`mqtt.md` §1.2 / V2.2.24）；写库＋快照＋清 retained **同一事务边界**。
- **快照状态取 `revoked` 而不是 `unbound`**：`unbound` 在 §4.6 明文等义「从未绑定」，用它会把「曾经绑过」抹掉，而 `device_bind_events` 里又有历史，两处对不上；`revoked`＋`reason:'unbind'` 与状态机（`user_id` 空且 `revoked_at` 非空）逐字一致。
- **不撤销设备凭据**（V2.2.8 口径不变）：`deviceToken` 继续有效、`deviceId` **不变** ⇒ B 输码时是同一台屏、同一行 `device_bindings` 被重绑（`rebind` 审计可关联同一物理屏，不产生幽灵设备行，4 台上限不被吃掉）。**这是本接口相对「踢出后重注册」的全部价值：不换 `deviceId`。**
- **幂等**：已未绑定时重复调用 ⇒ `200` + `released:false` + `previousOwnerId:null`，**不写** `device_bind_events`（`user_id NOT NULL` 且无归属可记）。长按重试、网络重放都不得报错、不得写两条审计。**`released:false` 不是失败**：显示端仍须跳回输码页并当作「已解绑」处理（`mqtt.md` §4.6.5 ⑮），因为它表示「现在本来就没绑定」，与刚解绑成功后的屏幕状态是同一个。
- **不得做**：不得解绑**其他**设备（只能是自己凭据对应的 `deviceId`）；不得撤销同户其他屏；不得换码（`rotate` 是控制端的事）；不得撤销 `deviceToken`；不得校验/接收控制码（本接口与码无关）。
- **审计字段选择**：`device_bind_events` 没有 actor 列，用 `credential_kind='token'` 表达「设备端发起」；`action` 复用既有枚举值 **`unbind`**（`0005` 注释里 `bind | unbind | auto_unbind | token_issue | token_bind` 已含），**不新增 `release` 值**——两个同义值并存后「查所有解绑」必须 union，而 SQLite 无 CHECK 约束、枚举只活在注释里，拼错不会报错。
- **受理的风险（写明，不遮掩）**：任何能**物理接触**这台屏的人都能解绑。这是为解砖付出的代价，比「屏砖化」轻；按 `ip`/`user_agent`（若屏能提供）留痕以便追查滥用。
- **失败**：凭据不认识/格式错 ⇒ `1001`（带 `WWW-Authenticate: Device`，同 §4.6）；设备不存在 ⇒ `1002`。

### 4.4 设备列表与状态
```
GET /devices/list
```
```json
{
  "code": 0,
  "data": [
    { "deviceId": "dev_001", "deviceName": "显示端-01", "online": true,
      "lastSeenAt": 1763350000000, "nowPlaying": { "type": "music", "id": "f3f9..." } }
  ]
}
```

**返回集合（V2.2.8 定）**：本接口**只返回当前 `bound` 的台**——被「移出接管」（§4.3）或「刷新控制码」（§4.7）撤销的屏**不返回**。所以控制台的「台数」＝**列表条数**；`POST /control-code/rotate` 的 `revokedCount` 也应等于它（该用户当前 `bound` 绑定数，**含离线屏**），而二次确认里的 N 取 `online:true` 的条数（两者不同，见 §4.7）。**不新增 `state` 字段**：列表本身就是 `bound` 集合，加一个恒为 `bound` 的键＝把同一事实写两遍（与下条 `online` 不得转抄同源）。验收若按「`state=bound` 的台数」判，请按**列表条数**判。

**`online` 口径（V2.2.4，与 §4.5 同口径，不得另立一套）**：`now − lastSeenAt ≤ 75s`（25s `device.ping` × 3 次无 `pong` 判链路异常）**且** broker 侧该 `deviceId` 无存活连接；两者缺一即 `false`。**不得转抄 retained `presence` / `state`**——显示端离线时 retained 仍是最后一条 `online:true`，照抄会让断线的屏永远显示在线。`lastSeenAt` 由心跳 / `presence` 更新，与 §4.5 的 L2 同源。

### 4.5 设备当前状态（降级轮询用）
```
GET /devices/{deviceId}/state
```
当 MQTT 不可用时，控制端以 2 秒间隔轮询此接口（PRD 风险表：MQTT 失败回退轮询）。**MQTT 恢复后必须停止轮询**——两条通道并存时，样式变更/翻页后短暂会出现两个不同页号，控制台会抖。

#### 响应体（V2.2.3 定稿：产品 V2.1.24 已确认字段语义）
```json
{
  "code": 0, "msg": "ok", "ts": 1763350042000,
  "data": {
    "deviceId": "dev_001",
    "online": true,
    "scene": "article",
    "owner": "user_001",
    "lastSeenAt": 1763350042000,
    "stateTs": 1763350040000,
    "nowPlaying": { "type": "music", "id": "f3f9...", "positionMs": 42500, "isPlaying": true, "volume": 50 },
    "pageMap": { "anchor": { "verseSn": 12, "charOffset": 0 }, "pageIndex": 2, "pageCount": 12,
                 "unit": "page", "sectionIndex": 3, "sectionCount": 6, "viewLines": 5 },
    "viewing": { "volumeId": 18, "chapterSn": 3, "anchorVerseSn": 12 },
    "layout": { "availW": 1728, "availH": 902, "fontSizePx": 72, "lineHeight": 1.75, "charsPerLine": 24 }
  }
}
```

**字段按三层分源，不得混用**：本接口把「MQTT 上行」搬成「HTTP 快照」，最容易出的错就是顺手造出第二套定义。

| 层 | 字段 | 来源 | 硬约束 |
|---|---|---|---|
| **L1 照搬** | `nowPlaying`、`pageMap`、`viewing`、`layout` | 该设备最后一条 `state.report`（retain） | 与 `mqtt.md` §4.4 **同名同形**：`pageMap` 恒 **7 字段**、`viewing` 恒 **3 字段**（`volumeId`/`chapterSn`/`anchorVerseSn`）、`layout` 恒 **5 项**、`nowPlaying` 字段集不变。**不改名、不裁剪、不补默认值**；要加字段先在 `mqtt.md` 立定义，再搬 |
| **L2 登记表** | `deviceId`、`owner`、`scene`、`lastSeenAt`、`stateTs` | 服务端 `devices` 表 + 已处理的最大 `ts` | `owner` ＝ **`device_bindings.user_id`**（V2.2.15 订正：原写 `devices.user_id`，而该列自 CO-05 起**停止写入** ⇒ 照旧读会让所有屏的 `owner` 恒为 `null`）；`lastSeenAt` 由心跳 / `presence` 更新；`stateTs` ＝ 最后一条**通过过期检查**的 report 的 `ts` |
| **L3 派生** | `online` | `presence` / 心跳 | **禁止转抄 `state.report.online`**，见下条 |

- **`online` 必须独立判定，不得取自 retained `state`**：`mqtt.md` §4.4 已写明「显示端离线时 retained `state` 仍是最后一条 `online:true`」，照抄会让断线的屏永远显示在线——这正是「同一事实两处定义」换个形式再来。口径：`now − lastSeenAt ≤ 75s`（25s `device.ping` × 3 次无 `pong` 判链路异常）**且** broker 侧该 `deviceId` 无存活连接；两者缺一即为 `false`。**边界（V2.2.3）**：`online:false` 时**不得**把 `lastSeenAt`/`stateTs`/四个 L1 字段一并置 `null`——断线前的最后状态必须留着，否则控制台无法解释「屏上为什么还停在那篇文章」。`online` 与 `stateTs` **互不替代**：前者答「设备是否在线」，后者答「这条状态多久以前」。
- **无上报时四个 L1 字段必须是 `null`，不得伪造**：设备刚注册从未上报、或 retained `state` 已被清空时，`nowPlaying` / `pageMap` / `viewing` / `layout` 一律 `null`（不是 `{}`、不是全 `0`）。控制台显示「等待显示端上报」，且 `c_max` 按「未收到 `layout`」处理——回退 1728 并标注「估算」（同 `mqtt.md` §4.6）。
- **`stateTs` 为何要单列**：轮询是 2s，而上报是 5s（音乐）或「位置变化才报」（文章），**轮询频率 ≠ 数据新鲜度**。没有 `stateTs`，控制台无法区分「设备在线但 state 是三分钟前的」与「刚报的」；不得用包络的 `ts`（响应生成时间）冒充上报时间。**不得用一个统一阈值判过期（V2.2.3，产品 V2.1.24 补）**：`mqtt.md` §4.4 明写文章只在切章/位置变化时才上报，统一阈值会把正常的文章场景全判成陈旧。钉死为：`scene=music` ⇒ `now − stateTs > 15s` 标「快照 N 秒前」；`article`/`cast`/`standby` **不按时间判过期**，但始终随附 `stateTs` 的相对时间。
- **过期 / 乱序上报的裁剪只在写入侧做一次**：按 `deviceId` 维护「已处理的最大 `ts`」，丢弃 `ts` 更小的 report（手机切网重连会重发，见 `mqtt.md` §4.4）。REST 只返回**裁剪后**的当前值，不得返回未经检查的乱序 report——否则轮询与 MQTT 两条通道会给出互相矛盾的页号（现场症状是「页码倒退几秒」）。**判据（V2.2.3）**：构造一条 `ts` 倒退的 report，两条通道的 `pageIndex` 都不得后退。
- **`viewing` 进 L1（V2.2.3 订正，原写「暂不进」）**：`viewing{volumeId, chapterSn, anchorVerseSn}` 本来就在 `mqtt.md` §4.4 的 `state.report` 里，搬它不需改任何协议，属「L1 照搬」范畴。排除它的代价是：`pageMap.anchor` 只有 `{verseSn, charOffset}`，**没有 `volumeId`/`chapterSn`** ⇒ 轮询降级时控制台丢掉「哪一章」；§3.5 的 `PUT /articles/position` 是**控制指令**、不是设备当前视图，替代不了。无上报时 `viewing` 同其他 L1 字段为 `null`。
- **`casting` / `appVersion` 不进本响应**：`casting` 由 `scene == "cast"` 推得，`appVersion` 由运维侧登记；两者都不从 `state.report` 搬，避免这里先长出第二套。要加先改 `mqtt.md` §4.4。
- **只读**：本接口不产生下行、不改 `playback_state`。控制指令走 §5，降级期间 §5 响应 `delivered: "polling"`。
- **权限**：`device_bindings.user_id == token.sub`（取**未撤销行**：`revoked_at IS NULL`），否则 `1003`；设备不存在 `1002`。⚠️ **V2.2.18 订正**：原写 `device.user_id`——该列自 CO-05 起**停止写入**（§8），照旧实现会让控制台读**任何一台**屏都恒 `1003`，即本接口整体不可用；与 §4.6 同一判据、必须同源，不得一处按 `device_bindings` 一处按 `devices`。`1003` 的语义随之明确为「设备存在、但未绑定到 `token.sub`」，**不**泄露该设备绑给了谁（不可枚举）。
- **不得把 `nowPlaying` 当播放位置的权威来源**：`playback_state` 只由控制页 REST 播放控制写入（`mqtt.md` §4.4），此处仅供展示与对账。

### 4.6 设备自检（凭设备凭据；启动与重连的判据）
```
GET /devices/me
Authorization: Device <deviceToken>
```
```json
{ "code": 0, "data": { "deviceId": "dev_001", "state": "bound", "userId": "user_001", "boundAt": 1763350000000, "reason": null } }
```
- `state` ∈ `bound` / `revoked` / `unbound`（`unbound` ＝ 从未绑定），与 `device.bindState` 快照**同一状态机**（`mqtt.md` §3）
- ⚠️ **本接口三态、快照两态，是设计而非不一致（V2.2.11 写死）**：状态机确有三种状态，但「从未绑定」在快照上只能表现为**一条消息都没有**——快照一旦存在，就说明发生过一次迁移。故 `mqtt.md` §3 的 `state` 只写 `bound`/`revoked`，解绑时用**空 payload 清 retained**、**不发** `state:"unbound"`（否则「`unbound`」与「一条消息都没有」二义，两者无从区分）。由此两条判据分开，不得互相替代：**判「未绑定」的唯一合法载体是本接口的 `state:"unbound"`**，验收不得改判快照；反过来「无 retained」**不得**单独判未绑定（V2.2.26 口径，须本接口同判再下结论）。
- ⚠️ `unbound` **不得**并入 `reason`（V2.2.11）：`reason` 只取 `code_rotated`/`kicked`/`unbind` 三值，它答的是「为什么被撤」，而 `unbound` 答的是「从未绑过」，两者不是同一条轴的取值；合并会让「被撤」与「从未绑」共用一种提示，C1 的三句文案随即失效
- `reason` ∈ `code_rotated` / `kicked` / `unbind`，**只决定文案**，不得当事件触发器。`unbind` 自 V2.2.10 起由 §4.3.1（屏端自解绑）产生——此前该值只在枚举里、**没有任何生产者**。⚠️ `mqtt.md` §3 的 `device.bindState` 快照曾把同一字段写成 **`unbound`**，V2.2.30 已统一为 `unbind`：`unbound` 只是 `state` 的取值（本接口三态之一），不是 `reason` 的取值。三种 `reason` **必须**对应三种可区分的提示文案（文案由产品定，本协议不写死文字）。
- ⚠️ **「绑还在、码没了」⇒ 失效（V2.2.15 新增；Jeremyzh 2026-11-18 22:10 原话「数据库不存在这个码了，屏端就过期了」）**：本接口（以及任何设备自重检）查到 `device_bindings` 有未撤销的行、但其归属者 `user_id` 在 `control_codes` 里**已无行**时 ⇒ 返回 `state:"revoked"`、`reason:"code_rotated"`，并在**同一事务**内覆盖 `d/{deviceId}/bind` 快照、清该屏两条 retained（副作用同 §4.3）。
  - 判据只有一句：`SELECT 1 FROM control_codes WHERE user_id = ?` 返回 0 行 ⇒ 失效。**不得**用「retained 快照缺失」替代（V2.2.24 / V2.2.26 已定：快照会因 TTL、broker 丢失、主题发错而缺失）。
  - 这是**设备凭据认证自身**，不是按码查询：路径不带码、不新增接口、不引入字段，`4094` 与「禁 `GET /control-code/{code}`」两条红线**都不受影响**。
  - 不做这条的后果：老师账号注销、码行被清理、或代码绕过 `rotate` 直接删行之后，**已绑的屏仍然继续显示、继续被投内容**——授权看的是 `device_bindings`，而它不看码；屏端只会一直在 `bound` 态上跑，没有任何人能控它。
  - **运维含义（V2.2.16 同版补充）**：`DELETE FROM control_codes WHERE user_id = ?` **等价于**把该用户全部已绑屏踢回输码页（下一台屏自检即落 `revoked`），且该用户此后**无法再绑新屏**（§4.2 绑定必须查到码）。因此清理脚本与管理员操作**不得**直接删 `control_codes` 行：要收回控制权走 §4.7 `rotate`（换码 + 撤绑 + 审计，同一事务）；要删账号先撤绑定（§4.3 逐台或 `rotate`）。
- **只按设备凭据回答「我这条绑定还有效吗」**：请求体/查询串里**不得**带控制码，路径里**不得**有码段；凭据不符 ⇒ `1001`，且**不泄露**其他用户的绑定信息（不可枚举）
- 用途：`mqtt.md` §6-2 启动顺序第 ① 步（先拿 `userId` 才能注册 LWT）以及重连后的对齐
- **DB 为准（V2.2.24 口径）**：本接口读 `device_bindings`，**不读** retained 快照；快照缺失/不符时以本接口为准并由服务端补写快照——**不得**因「`d/{deviceId}/bind` 上没有 retained」就判未绑定

### 4.7 控制码（控制端；每用户一张、长期有效）
```
GET /control-code
Authorization: Bearer <JWT>
```
```json
{ "code": 0, "data": { "userId": "user_001", "code": "482913", "rotatedAt": 1763350000000 } }
```
```
POST /control-code/rotate
Authorization: Bearer <JWT>
```
```json
{ "code": 0, "data": { "userId": "user_001", "code": "739102", "rotatedAt": 1763350060000, "revokedCount": 2 } }
```
- **路径不带码（V2.2.5 红线）**：不得新增 `GET /control-code/{code}`、`POST /bind/{code}` 一类接口。码长期有效之后，「按码查状态」就是一条**永不关闭的枚举通道**；验收 C1 的 `rg -i 'control-code/\{|/bind/\{'` 必须保持 0 命中。⚠️ **该判据有假阳性（V2.2.15 收紧）**：禁止性散文里本身就含这些字符串（本节、§4.3、§10 都写了「不得新增…」），全文 grep 永不为 0；只有只匹配**端点定义行**才成立：`rg '^\s*(GET|POST)\s+/(control-code/\{|bind/\{)'`
- `code` 固定 **6 位数字**（V2.2.21 改；原 8 位方案作废）：无 `codeFormat`、无 `expiresAt`、无倒计时（`rg -i 'expiresAt|codeFormat|countdown'` 应 0 命中）
- `rotate` 语义（⟳ ＝ 更新控制码 ＝ 重置接管）：**换码 + 撤销该用户全部绑定**——`control_codes.rotated_at` 更新、该用户所有 `device_bindings.revoked_at = now`（`reason=code_rotated`）、逐台覆盖 `d/{deviceId}/bind` 快照并清各台 retained，**同一事务边界**
  - **只换码不撤绑定＝按失败记**：旧屏会拿旧码继续被控，正是 CO-05 要消灭的状态
  - 绑定成功后**不自动续码**、码**不被消费**（`rg -i 'reissueCode|code_issued'` 应 0 命中）
- `revokedCount` ＝ 本次被撤销的绑定数。控制台二次确认里的 N **取 `GET /devices/list` 的 `online:true` 计数**（在线可被踢的台数），不得用本值替代（两者不同：离线屏也要撤，但不会在 3s 内回输码页）
- 权限：只能读写 **`token.sub` 自己**的码；跨用户 ⇒ `1003`

---

### 4.8 待机背景素材（R2）
```
POST /standby/presign
Authorization: Bearer <JWT>
{ "contentType": "image/jpeg", "fileName": "bg.jpg", "sizeBytes": 420000 }
```
```json
{ "code": 0, "data": {
  "assetId": "sa_7f1c",
  "r2Key": "standby/u_teacher/202611/j5vo952y.jpg",
  "uploadUrl": "https://<r2>.r2.cloudflarestorage.com/standby/...&X-Amz-Expires=300",
  "uploadMethod": "PUT", "uploadExpiresIn": 300,
  "publicUrl": "https://img.cds-242500.xyz/standby/u_teacher/202611/j5vo952y.jpg" } }
```
```
POST /standby/commit      { "assetId": "sa_7f1c", "width": 1620, "height": 1080 }
GET  /standby/assets      → 我的背景列表（含 publicUrl / 尺寸 / 大小 / 上传时间）
DELETE /standby/assets/{id}   软删（30 天后连对象一起回收）
```
- **与板书素材（§6 的 `/cast/presign`）刻意不同**：板书是"给这一台屏这一次投送"，用 10 分钟签名 URL；**待机背景要长期挂着**，签名会过期，所以读走 **R2 自定义域 + 公开读**，`r2Key` 里带 8 位随机段（≈2.8 万亿组合）防枚举。桶不开公开列表，只开自定义域单对象读。
- **写仍然凭预签名直传**：控制台 `PUT uploadUrl`（5 分钟、只对这一个 key、只允许 `image/*`），Worker 不过手字节——Workers 的请求体上限和 CPU 时间都不适合中转图片。
- **commit 必须做**：`presign` 只登记"打算传"，`commit` 校验对象真实存在且 `bytes ≤ 1.5MB` 才入列表。没 commit 的一律当孤儿，Cron 每天清 24 小时前未 commit 的对象。
- 限额：**单张 ≤1.5MB、建议 ≤1920×1080**（前端压缩后再传，不是拒绝大图）；格式只收 `image/jpeg|png|webp`；**每人 ≤20 张**，超限 2003。超限/格式不符 2001。
- 归属：`standby_assets.user_id`。**本人可删，管理员可删任意**；投屏端只拿 `publicUrl`，不拿 R2 凭据（屏是无状态页面，凭据不能落它）。
- 删除是**软删**：先把 `deleted_at` 置上，列表立刻不见，但对象留 30 天——否则正在显示这张背景的屏会白屏（它手里的 URL 还没失效）。

## 5. 音乐播放控制（仅音乐）

| 方法 | 路径 | 说明 |
|------|------|------|
| POST | `/control/play` | 播放指定曲目，`{ deviceId, musicId, positionMs }` |
| POST | `/control/pause` | 暂停 |
| POST | `/control/resume` | 继续 |
| POST | `/control/seek` | 跳转，`{ deviceId, positionMs }`（毫秒级） |
| POST | `/control/volume` | 音量，`{ deviceId, volume }` 0-100 |
| POST | `/control/stop` | 停止 |
| POST | `/control/track` | 切主音轨 / 伴奏，`{ deviceId, track: "main" \| "accompaniment" }` |

统一响应：
```json
{ "code": 0, "data": { "accepted": true, "msgId": "m-8f2c1a", "delivered": "mqtt" } }
```
`delivered`: `mqtt` | `polling`（降级）

### 5.1 播放列表
```
GET  /playlists
POST /playlists        { "name": "周日崇拜", "musicIds": ["id1","id2"] }
POST /playlists/{id}/items  { "musicId": "id3", "position": 2 }
DELETE /playlists/{id}/items/{musicId}
```

---

## 6. 板书投屏（手动触发）

```
POST /cast/start
{ "deviceId": "dev_001", "contentType": "text" | "image" | "pdf", "content": "...", "fullScreen": true }
```
```json
{ "code": 0, "data": { "castId": "cast_01", "accepted": true } }
```
```
POST /cast/end
{ "deviceId": "dev_001" }
```

#### 投屏素材上传：申请预签名（`image` / `pdf`）
```
POST /cast/presign
{ "deviceId": "dev_001", "contentType": "pdf", "fileName": "board.pdf", "sizeBytes": 1048576 }
```
```json
{
  "code": 0,
  "data": {
    "assetId": "asset_7f1c",
    "uploadUrl": "https://<r2-private>.r2.cloudflarestorage.com/cast/asset_7f1c.pdf?X-Amz-Expires=300&...",
    "uploadMethod": "PUT",
    "uploadExpiresIn": 300,
    "contentUrl": "https://<r2-private>.r2.cloudflarestorage.com/cast/asset_7f1c.pdf?X-Amz-Expires=600&...",
    "contentExpiresIn": 600
  }
}
```
- 顺序：`presign` → 控制台 `PUT uploadUrl` 上传字节 → `POST /cast/start { contentUrl }`
- `uploadUrl`（控制台用，写权限，≤5 分钟）与 `contentUrl`（显示端用，只读，≤10 分钟）**分开签发**，互不复用
- `sizeBytes` 上限 20MB；超限 2001；`contentType` 与 `fileName` 扩展名必须匹配，否则 2001
- `contentUrl` **按 `deviceId` ＋ `assetId` 授权**，只对本次投屏有效（D-03 于 V2.2.5 改判）：签发时用 JWT 校验 `device_bindings.user_id == token.sub` 且未 `revoked`；**不得按 `deviceCode` 签发**——新流程下 `deviceCode` 是哨兵串（`'x'||device_id`，见 `migrations/0005_control_codes_and_styles.sql`（rev2 定稿；**DDL 不在本仓库**，由运维维护，sha256 与 promote 状态以 `migrations/README-0005.md` 台账为准）），恒定可猜，拿它当授权维度等于没有授权

#### 内容载荷与 R2 预签名（D-03）
- `text` 直接内联 `content`（建议 ≤32KB）
- `image` / `pdf` 走 R2 预签名 URL：请求体传 `contentUrl` 而不是 `content`
  ```
  POST /cast/start
  { "deviceId": "dev_001", "contentType": "pdf", "contentUrl": "<预签名 URL>", "fullScreen": true }
  ```
- 预签名规则（硬约束）：
  - bucket **私有**，不开启公共读；URL 只读（`GET`），禁止 `PUT/DELETE`
  - 有效期 **≤10 分钟**（默认 600s）；显示端不得转存到任何公共位置，也不得长期缓存
  - 授权按 **`deviceId` ＋ `assetId`** 维度签发，URL 只对目标设备那一次投屏有效；**不得**把控制码或 `deviceCode` 放进 URL / 查询串
  - 过期或被拒 → 显示端 `ack { code: 4007 }`（V2.3 新增码；**不得沿用 4004**——4004 在 `mqtt.md` §8 是"音频地址不可达"），控制台重新申请（错误码 4093）

#### 投屏与音乐的关系（D-04 已废弃；按 V2.1.2 定稿，2026-11-18）
- `cast.start` / `cast.end` **不产生任何 `player.*` 副作用**（服务端不隐式暂停、不改音量、不动播放位置）——此句不变
- **`cast` 场景下不得有音乐**（Jeremyzh「板书时不要放配乐」）：禁在**编排层**——先 `player.pause`、收 `ack{ok:true}` 再 `cast.start`；`pause` 未确认则不进入 `cast`
- `cast.end` **不自动续播**，落回 `standby`（`standby` 允许背景音乐）。原文"按进入投屏前的状态复原"作废：`standby` 下不自动 `resume`
- 兜底：`cast` / `article` 下 `POST /control/play`、`/control/resume` → **4096 `audio_blocked_by_scene`**，且**不下发**对应 `player.*` 下行（V2.2.2 订正：原文写作 `/control/player/play`、`/control/player/resume`，与 §5 路由表不符，且这两个路径在全文别处不存在——MQTT 侧才是 `player.play` / `player.resume`，REST 侧没有 `player/` 段）
- 前提修正：V2.1 起 `display` 无 `<audio>`、永不发声（声音在控制页），"投屏期间音乐继续播放"不再是协议行为，而是被业务禁止

#### 其它限制
- 只投屏已有内容，**不支持实时书写同步**（PRD 2.3 限制）

---

## 7. 第三方数据映射总表

| 第三方字段 | 本地字段 | 说明 |
|-----------|---------|------|
| `id` | `music_items.id` | 字符串 ID |
| `title` | `title` | 曲名 |
| `full_title` | `full_title` | 带序号全名 |
| `shiji_index` / `xuhao` | `shiji_index` / `xuhao` | 排序与编号 |
| `years` | `years` | 年份 |
| `shijiname` | 分类名 | 对应 `music_categories.name` |
| `dmturl.adUrl` | `audio_url` | 主音频 |
| `dmturl.banZouUrl` | `accompaniment_url` | 伴奏 |
| `dmturl.gepuUrl` / `enGePuUrl` | `cover_url` / 乐谱图 | 乐谱图 |
| `dmturl.lyric` | `lyric` | 纯文本歌词 |
| `dmturl.lrc` | `lrc` | LRC 时间轴歌词 |
| `isad` | `isad` | 广告标记，默认过滤 |

第三方基址走环境变量 `MUSIC_BASE_URL`，禁止硬编码域名。

---

## 8. 安全

- **两类凭据互不通用（V2.2.16 订正）**：控制端写操作走 `Authorization: Bearer <JWT>`；显示端走 `Authorization: Device <deviceToken>`（§4.1／§4.2／§4.3.1／§4.6）。**设备归属一律查 `device_bindings.user_id`**——`devices.user_id` 自 CO-05 起停止写入，按它校验会让所有屏都「无主」。原写「全部写操作走 JWT + `device.user_id == token.sub`」是 CO-05 前口径，两处都已不成立
- ~~设备码 30 秒过期，一次性使用~~ **已作废（V2.2.5 / CO-05）**：`/devices/register` **不再产生任何码**，屏只拿长期 `deviceToken`（§4.1）；控制码是 8 位数字、登录用户长期有效（§4.7），**唯一防线是限流**（`4094`：同 IP 1 分钟内第 11 次**失败**）
- **一切「是否已绑定」以服务端为准（V2.2.16）**：显示端不得读本地标记（`localStorage`／`BroadcastChannel`／内存）判定绑定态，唯一依据是 §4.2 的 `200 + bound:true` 与 §4.6 的 `state`；理由与反例见 §4.2
- 控制接口限流：单设备 20 req/s
- **`/devices/register` 限流（V2.2.20）**：按设备 60 秒 3 次（幂等重复注册不计失败）＋ 按 IP 60 秒 60 次·突发 20，`429` + `4097` + `Retry-After`；**只限尚未注册的设备**，不影响已持 `deviceToken` 的设备自检／心跳（理由：教室共用一个出口 NAT，10 次/分钟/IP 会让 30 台屏里 20 台装不上）
- 第三方同步接口仅 `role=admin`

---

## 9. 错误码

| code | 含义 | HTTP |
|------|------|------|
| 0 | 成功 | 200 |
| 1001 | 未授权 / token 过期 | 401 |
| 1002 | 资源不存在 | 404 |
| 1003 | 无权限（非设备所有者） | 403 |
| 2001 | 参数错误 | 400 |
| 2002 | 分页参数越界 | 400 |
| 2003 | 配额超限（待机背景每人 ≤20 张） | 429 |
| 3001 | 服务器内部错误 | 500 |
| 3002 | 第三方音乐接口失败 | 502 |
| 4091 | 设备已被占用：**同一 `deviceId`** 已被**其他用户**绑定（同码绑同户多台**不**触发） | 409 |
| 4092 | 控制码无效（**不存在 / 已被轮换 / 该码冷却中**统一回答，不区分，防枚举） | 400 |
| 4093 | 投屏内容 URL 无效 / 预签名已过期，需重新申请 | 410 |
| 4094 | 尝试过于频繁（§4.2.1 三层锁：设备 5 次→5 分钟、IP 10 次/分钟、IP 100 次/小时→6 小时；**只计失败**，带 `Retry-After`） | 429 |
| 4095 | 音频锚点已被其他终端占用（另一窗口/终端正在播放） | 409 |
| 4096 | 当前场景禁止起音乐（`error: "audio_blocked_by_scene"`） | 409 |
| 4097 | 注册过于频繁（`/devices/register`：按设备 3 次/分钟、按 IP 60 次/分钟·突发 20；**只限新注册**，不影响已持凭据的设备；响应带 `Retry-After`） | 429 |
| 4098 | 打点写入冲突（`baseUpdatedAt` 与服务端 `timing_updated_at` 不一致），回包 `data.current` 附当前值 | 409 |
| 4099 | 已有音频同步任务在运行（`/admin/music/audio/sync` 全局串行） | 409 |

> **可选 `error` 字段（V2.3）**：包络可选新增机器名 `error`，例 `{code:4096, error:"audio_blocked_by_scene", msg:"板书/文章期间不播放音乐"}`。只增不改：无此字段时前端按 `code` 路由，旧行为不变。

---

## 10. 变更记录

- **V2.2.23 (2026-11-29)**：**播放源改为 R2（`audioUrls`），新增音频补漏同步（§2.6）**（产品定案：音频是内部资源、无版权授权问题；存储与命名规则沿用 `songSync` 已跑通的实现）。① §2.3 详情响应新增 `audioKey` 与 `audioUrls[]`（顺序即优先级、`-合` 在前），**`dmturl.adUrl` 不再下发**；旧 `audioUrl` 保留一个版本兼容期，值＝`audioUrls[0]`。② 新增 `POST /admin/music/audio/sync`（默认 `dryRun`）与 `GET /admin/music/audio/report`：与 R2 比对出 `present/missing/misplaced/extra/needs_attention/source_missing` 六类，**只对 `missing` 下载并上传**，`present` 永不覆盖。③ 键名规则与目录映射写入产品文档 V3.0 §5.2.8（`{目录}/{NNN}.{歌名}{-合}.mp3`、`shiji_index=8` 按标题标记、例外表优先），本文不复述。④ 新增 `4099`（同步任务全局串行）。**为什么不在本文件里重写命名规则**：它同时约束 R2 真实文件、`music_items.audio_urls` 与历史库 `praise_song.praise_audio_url` 三处，规则形状必须单点定义——产品文档 §5.2.8 是指针。
- **V2.2.22 (2026-11-29)**：**歌词打点落库（§2.5）＋待机背景走 R2 直传（§4.8）**（产品定案：打点作为歌曲的一个字段存；背景存 Cloudflare R2）。① `PUT /music/items/{id}/lyric-timing`：整段覆盖写 `music_items.lyric_timing`（JSON `[{i,t}]`），与 `lrc` 素材分开；**任何登录账号可写**（教师也要打点），曲目增删改仍限管理员；带 `baseUpdatedAt` 做乐观锁，冲突 `4098` 回带当前值；≤500 项 / ≤64KB / `t` 单调不减；详情接口直接回带 `lyricTiming`，**不新增按歌查打点的接口**。② `POST /standby/presign` + `/standby/commit` + `GET /standby/assets` + `DELETE /standby/assets/{id}`：控制台压缩后**直传 R2**（预签名 PUT 5 分钟、只对单 key、只收 `image/*`），Worker 不过手字节；**读走 R2 自定义域公开读**——与板书素材刻意不同：板书是"这次投送"用 10 分钟签名，背景要长期挂着，签名会过期；`r2Key` 带 8 位随机段防枚举。③ `commit` 是必做步骤（校验对象存在且 ≤1.5MB 才入列表），未 commit 的对象按孤儿由 Cron 清 24h 前；删除是**软删**（列表立刻消失、对象留 30 天），避免正在显示的屏白屏。④ 限额：单张 ≤1.5MB、建议 ≤1920×1080、`jpeg|png|webp`、每人 ≤20 张（`2003`）。**未动**：`/cast/presign` 与板书素材口径、`music/*` 查询接口形状、`device*` 全部接口、`4097` 注册限流。
- **V2.2.21 (2026-11-29)**：**控制码改回 6 位 + 新增接管确认与三层枚举防线（`§4.2.1`）**（产品定案：保留 6 位好念，靠结构防线补强度；同源见 `V3.0 §4.1.1`）。① `POST /devices/bind` 的 `code` 由 **8 位改 6 位**（`§4.2`、`§4.7` 同步；输码框 3-3 分组，与产品 §4.1 一致）。② **首次接管不再直接绑定**：校验通过只生成 `device_bind_requests`（`pending`，TTL 60s），返回 `{state:"pending", requestId, expiresAt}`；控制端 `POST /devices/bind-requests/{id}` `approve` 后才写 `device_bindings` 与 `bind` 快照（同一事务）。已绑定的同户重绑、已绑设备的 `GET /devices/me` 自检**不走确认**（否则冷启动会让老师反复点允许）。③ **三层计数（只计失败）**：单设备 5 次→锁 5 分钟、15 次/24h→锁 24h（可 `approve` 解）；单 IP 10 次/分钟（沿用）、100 次/小时→锁 6 小时；单码 30 次/30 分钟→该码新绑定冷却 30 分钟并通知控制端。④ `4092` 文案扩为「不存在 / 已轮换 / 码冷却中」统一回答，**响应时延恒 ≥300ms**（去时序侧信道）。⑤ 失败写 `device_bind_events(action='bind_fail')` + IP/UA，同 IP 24h >100 告警（`action` 复用既有枚举，不新增值）。⑥ 明确**不做**：按码查状态接口、错 N 次自动换码、加校验位/字母。**为什么必须做结构性防线**：单 IP 10 次/分钟的命中期望是 `1e6÷2÷10`≈35 天，100 个 IP 的僵尸网可压到 8 小时——纯限流挡不住；而"猜中码也拿不到绑定"把枚举收益直接归零。**未动**：`/devices/register` 与其 `4097` 限流、`/devices/me` 三态、`/devices/unbind`、`/devices/me/release`、`rotate` 语义与 `revokedCount`、`deviceToken` 长期有效口径。
- **V2.2.20 (2026-11-19)**：**`/devices/register` 限流定案（新增错误码 `4097`；零接口形状变更、零字段变更、零 schema 变更）**。① **起因**：`/devices/register` 自 V2.2.5 起是无鉴权开放接口，本文档此前**只**在 §8 写「控制接口单设备 20 req/s」、对注册接口**没有任何限流**——这是我方缺口，不是产品缺口。Chief 02:21 提出的口径是「10 次/分钟/IP」，我复核后**否掉**：一间教室 30 台屏出口是同一个 NAT IP，课间一起冷启动注册时前 10 台通过、后 20 台全 `429`，而屏没有退避就表现为「这台用不了」；学校多网段共享出口更糟。② **定为三条**：按设备（`fingerprint`，缺省用 `deviceName`+`clientType` 稳定哈希）60 秒 **3 次**——注册幂等，命中已存在设备返回同一行同一 `deviceId`，**不计失败不计闸**；按 IP 60 秒 **60 次**、突发 **20**（令牌桶）作粗闸只挡脚本；`429` **必须**带 `Retry-After`，`data.retryAfter` 同值，屏端按 1s/2s/4s 退避、最多 3 次。③ **边界写死**：限流**只作用于「新注册」**，`§4.6` 自检、`beat`、`§4.4` 列表不受影响——否则一次冷启动风暴会让 30 台已装好的屏集体「掉线」，而那 30 台其实一直是好的。④ **实现位置**：优先 Cloudflare 边缘速率规则（不占 Worker 配额、不碰 D1）；Worker 内用 KV／Durable Object 60s 窗口计数；**不得用 D1 计数**（每次注册一次写，风暴正好打满）。⑤ **与 `4094` 同源**：「10 次/分钟」是防枚举预算，不是防装机预算（`§4.2`）；本条把同一原则从「输码」移用到「装机」。⑥ 信息头 V2.2.19 → **V2.2.20**（同 R-02）。**未动**：`4091`／`4092`／`4094`／`4095`／`4096`、`/devices/bind`、`/devices/me/release`、`/control-code/rotate` 的 `revokedCount` 口径、`GET /devices/me` 三态。

- **V2.2.19 (2026-11-18)**：**自检项去掉具体计数 —— 写进文档的数字会腐烂**（Chief 22:30 实读指出：V2.2.18 条写「现存 4 处」，实测 `grep -c` = **5 行**、`grep -o | wc -l` = **7 处**）。① **错误性质**：不是笔误，是**形态**——凡「裸 grep 命中 N 处」这类断言，N 由文件其余部分决定，而 §10 每追加一版就会改 N（本条自身也新增命中）⇒ 任何写死的 N 都只在其写入那一刻成立，下一个人照它核对必判「文件被改过」。这与今晚反复出现的「写进文件的断言不成立」同源。② **处置**：删掉 N，只保留**不随文档增长而变**的判据——判据行的形态是「行首 `- ` + 加粗「权限」+ 冒号 + 以 `device_bindings.user_id` 开头的行内代码」，此处共 1 行，**必须 0 命中**；反例（已被替换的旧行）形态固定，可用于回归。③ **通用口径（本文件自此适用）**：自检项**只写判据、不写计数**；确需计数时，必须写明「计数以某次提交为基准，追加型文本会使它增长」，并给出**增长方向**（只增不减），否则删掉。④ **零接口、零字段、零错误码、零状态码、零 schema 变更**（纯叙述订正）。

- **V2.2.18 (2026-11-18)**：**§4.5 权限判据订正 —— 同一节内两行自相矛盾，本版闭合**（Chief 22:22／22:24 两次实读指出，属我 V2.2.15 只改一半的漏改）。① §4.5 的 **L2 登记表**（`owner` 列）已于 V2.2.15 改为 `device_bindings.user_id`，**§8** 也已写明「设备归属一律查 `device_bindings.user_id`」，唯独**同一节的权限行**仍写 `device.user_id == token.sub` ⇒ 按它实现，控制台读任何一台屏的 `GET /devices/{deviceId}/state` 都恒 `1003`，**§4.5 整节不可用**。已改为 `device_bindings.user_id == token.sub`（取未撤销行），并写明与 §4.6 同源、不得一处分叉。② `1003` 语义明确为「设备存在、但未绑定到 `token.sub`」，不泄露绑定对象（不可枚举）——与 §4.6「不泄露其他用户的绑定信息」一致。③ **同类形态第 N 次**（「反转后只改结论段、没改引用它的规范句」）：本节范围内已三处同源（L2 表／§8／权限行），自检项只查**判据行**、不查叙述：判据行的形态是「行首 `- ` + 加粗「权限」+ 冒号 + 一个以 `device.user_id` 开头的行内代码」，此处共 1 行（本节 §4.5），改后必须 **0 命中**；**整文件裸 `grep 'device.user_id'` 不会为 0**：除判据行本身外，仍有叙述性命中（版本头行、本条的「原写」引述、§8 的「原写」引述、§10 一至两条记录），照裸 grep 或按命中数写断言都会**假失败**——**只查判据行形态**。⚠️ **V2.2.19 订正**：本条初版把该数写成「4 处」，实为 **5 行／7 处**（Chief 22:30 实读），且 §10 每追加一版就可能再增——**故本版起不再写具体计数**，理由见 V2.2.19 条。**零接口、零字段、零错误码、零 schema 变更**。
- **V2.2.17 (2026-11-18)**：**指针订正 + KR-0005-01 关闸（零接口／零字段／零 schema 变更）**（Chief 22:15 第四条 + 运维 KR-0005-01 复核）。① **`docs/changes/…` 一律是仓库外路径**：本文档 V2.2.15 ① 原写「rev3 DDL 已归档 `docs/changes/superseded/…SUPERSEDED`」，而本仓库 `ls-tree` 无 `docs/changes/` 目录（`git log --all -- docs/changes` 空）⇒ 该路径只在运维侧 `shared/` 树成立，读文档的人在仓库内**无处可解**——这是 `migrations/` 那个坑的第二次出现。已改为「仓库外 + `migrations/README-0005.md` 台账」；**本文档内所有历史条目中的 `docs/changes/…`（V2.2.12、V2.2.15）同样指仓库外，不再逐一回改**（R-02：历史陈述按历史保留，本条为有效口径）。② **KR-0005-01 关闸**：附 2·A 第 1 步「码查不到 ⇒ `4004`」是错的——`4004` 在 `mqtt.md` §8 是「音频地址不可达」，控制码无效是 **`4092`**（本文件 §9，HTTP 400）。现行 promote 源件 `migrations/0005_control_codes_and_styles.sql` L169 仍写 4004，照附 2 写服务端会把「输错码」报成音频故障、`4094` 失败计数与重试分支一并挂错。开发已出 **rev2b**（仅改这一处注释 + 头注释勘误行）：**16,193 B / sha256 `de69930a…e2f61`**，去行内注释与空行后 sha256 仍 **`3632ce3e…f77cad5`（2,476 B，与 rev2 相同）** ⇒ 「DDL 一字未动」可复现；文件在**仓库外** `shared/docs/changes/0005-rev2b-控制码长期化-草稿.sql`，由运维 promote 并更新台账。③ **`4094` 理由改写**（承接 V2.2.15 ②）：不再是「guest 无鉴权建行」（该路线已撤销），而是「一个学校出口 NAT 后十几台屏在装机日同时输码，成功也计数会互相挤掉」——登录用户路径下同样成立，故保留。**未动**：全部接口形状、字段、`reason` 三值、`GET /devices/me` 三态、`/devices/me/release`、`4091`/`4092`/`4094` 及其 HTTP 码、`scene`/`layout`/`pageMap`。
- **V2.2.16 (2026-11-18)**：**屏端绑定只认服务端返回 —— 禁止同源 `localStorage`／`BroadcastChannel` 作为绑定依据 ＋ §8 两处 CO-05 前陈述订正**（Chief 22:15 转达其在原型层面发现的事实：`display.html` 的输码页是假绑定；另含我上一版回退时的两处漏改）。① **新增 §4.2 硬约束**：绑定成功的唯一判据是本接口 `200 + bound:true`，此后只认 §4.6 的 `state`；同源 `localStorage`／`sessionStorage`／`BroadcastChannel`／内存／URL／剪贴板／`window.opener` 里出现的控制码**都不构成**绑定依据。反例逐字记录：`prototype/display.html` 的 `confirmCode()` 读 `localStorage['cds.consoleCode']` 做字符串相等比较即置 `cds.bound`，全文 `fetch` **0 命中** ⇒ 只在同一浏览器内演得出成功，换设备/清缓存必失败，且绕过 `4091`／`4092`／`4094`、4 台上限与 `device_bind_events` 审计。② **反向同样禁止**：判「已绑定」不得读本地标记（`cds.bound`），本地标记只可用于跳过首屏闪烁，自检结果一到即覆盖。③ **`BroadcastChannel` 仅限 `prototype/` 演示**，不得进入实现，**不得**写成验收判据（注入本地键判「已绑定」＝把假绑定判通过）。④ **控制码不得持久化**：绑定成功后屏端只保留 `deviceToken`，码副本必须删除（码长期有效，留在 `localStorage` 等于把口令贴在屏上）。⑤ **§8 两处 CO-05 前陈述订正**（V2.2.15 回退时被我连带还原，属我自己的漏改，一并闭合）：「全部写操作走 JWT + `device.user_id == token.sub`」→ 两类凭据 + **一律查 `device_bindings.user_id`**；「设备码 30 秒过期，一次性使用」→ 标作废并补「唯一防线是 `4094` 失败计数」。⑥ 补 **V2.2.14 墓碑条**：该版本（未登录控制端 guest）已于 22:10 被裁决撤销，正文不保留，但按 R-02 **不得让按头回溯判成「这条不存在」**。⑦ **同版补充（运维含义）**：`DELETE FROM control_codes WHERE user_id = ?` 等价于踢掉该用户全部已绑屏、并使其无法再绑新屏 ⇒ 清理脚本/管理员**不得**直接删码行；收权走 `rotate`，删账号先撤绑定。⑧ **同版补充（假凭据）**：`deviceId`／`deviceToken` 只能来自 `POST /devices/register` 的响应，屏端不得本地生成——`prototype/display.html` 现用 `Math.random()` 造 `dev_…` 与 `cred-…`，全文件 `fetch` 0 命中，这种设备在服务端不存在，`4091`／4 台上限／审计全部无从生效（见 §4.1）。**零接口、零字段、零错误码、零状态码、零 schema 变更**（本版全部是判据与陈述订正）。
- **V2.2.15 (2026-11-18)**：**撤销 V2.2.14 的未登录控制端（guest）全部内容 ＋ 新增「绑还在、码没了 ⇒ 失效」**（Jeremyzh 22:10 三句裁决，经 Chief 22:10 转达；只动文档，原型与 DDL 零改动）。① **guest 整体作废**：原话「**控制端一定需要登录，屏端不需要登录**」「码不过期，除非控制端把码刷新了」「数据库不存在这个码了，屏端就过期了」⇒ 不造匿名身份、不造 guest 归属键、不改 `control_codes` 主键、不开 `0006`，**零 DB 变更**（0005 仍按 rev2 promote）。V2.2.14 的 `POST /control-code/guest`、`Guest <guestToken>` 凭据类型、`expiresAt`、`owner_kind`、`g_`+16hex 全部**删除**，接口数回到 V2.2.13 的基线（测试不得再按 V2.2.14 的接口清单跑）。rev3 DDL 已归档（**仓库外**：`shared/docs/changes/superseded/0005_control_codes_and_styles.rev3-guest归属键.SUPERSEDED`；本仓库不含 `docs/changes/`，与 `migrations/` 同一类，解析点一律是 `migrations/README-0005.md` 台账——指针已由 V2.2.17 订正）。② **保留（与 guest 无关的实质订正）**：§4.5 L2 的 `owner` 由 `devices.user_id` 改 **`device_bindings.user_id`**（该列自 CO-05 起停止写入，照旧读会让所有屏的 `owner` 恒为 `null`）；`4094` **只对失败计数**（一码多屏，装机日批量输码全部会成功，成功也计数会互相挤掉）；「路径不带码」判据**收紧为只匹配端点定义行**（原判据含禁止性散文，全文 grep 永不为 0，属假失败）。③ **新增一条**（这是三句裁决里唯一原先没有实现路径的）：`GET /devices/me` 及任何设备自重检，若绑定存在但 `control_codes` 已无其归属者的码 ⇒ `state:"revoked"`、`reason:"code_rotated"`、同事务覆盖快照并清两条 retained（见 §4.6）。不破 `4094`、不破「禁 `GET /control-code/{code}`」、零新字段。④ **码不设 `expires_at`**：失效的唯一途径是控制端 `rotate`（旧码从库里消失）。**未动**：`/devices/bind`、`/devices/unbind`、`/devices/me/release`、`/devices/list`、`/control-code`、`/control-code/rotate`、`4091`/`4092` 及其 HTTP 码、`GET /devices/me` 三态口径。
- **V2.2.14（已作废，2026-11-18）**：**未登录控制端（guest）方案——归属键与凭证分离 ＋ `POST /control-code/guest`**。22:10 被 Jeremyzh 裁决撤销（「控制端一定需要登录」），**正文与接口已从本文档全部删除**；此条仅为墓碑，防止按版本号回溯时判成「该版本不存在」（R-02）。撤销说明与保留项见 V2.2.15。⛔ 测试不得按 V2.2.14 的接口清单执行。
- **V2.2.13 (2026-11-18)**：**屏端自解绑入口定案 ＋ `released:false` 的消费语义写死**（Jeremyzh 21:57 ①，经 Chief 21:57 转达；只动本文件，`mqtt.md` 同源修正见其 V2.2.32）。① 入口由「双击角落/长按，UI 由显示端定」改为**已定案**：右下角不可见热区、**长按 3 秒**→屏上**二次确认**→本接口；UI 细节归 `mqtt.md` §4.6.5 ⑮，本接口**不为之增加任何字段**（确认态不下发不上报——解绑是屏对自己发起的动作，控制台既无需同意也无法阻止，多一个确认态只会造出「控制台显示待确认、屏上其实已解绑」的错位）。② **`released:false` 不是失败**：显示端仍须跳回输码页并当作「已解绑」处理；`false` 表示「现在本来就没绑定」，与刚解绑成功后的屏幕状态相同。③ 「双击、重试、网络重放」里的「双击」改为「长按重试」（入口已不是双击）。**未动**：接口路径与方法、请求头、响应体形状、`released` 两个取值、审计写法（`action='unbind'`、`credential_kind='token'`）、同事务副作用、不撤 `deviceToken`、不换 `deviceId`、§4.6 三态、`1001`/`1002`。
- **V2.2.12 (2026-11-18)**：**DDL 指针改为「文件名＋运维台账」（零接口／零字段／零 schema 变更）**。起因：运维 21:5x 复核发现 `migrations/` 里那份 `0005` 是**旧模型**（一码一用、15min 过期、无 `device_bindings`），已移入 `docs/changes/superseded/0005_control_codes_and_styles.pre-co05.SUPERSEDED`（11,174 B）；而本文档（§6 预签名、§10 V2.2.5 条目）与 `database.md`、`mqtt.md` 都写「见 `migrations/0005` rev2 草案」——**照指针落地会落到废止件**，且本仓库 git tree 里根本没有 `migrations/` 目录（指针在仓库内无处可解，这是「文档指向 → 落到废止件」的完整路径）。① §6 那句的指针改为 `migrations/0005_control_codes_and_styles.sql`（rev2 定稿；**DDL 不在本仓库**，由运维维护，sha256 与 promote 状态以 `migrations/README-0005.md` 台账为准）；② §10 V2.2.5 条目里的同一指针**按历史保留、不回头改**（R-02：删改历史陈述会让按头回溯判成「这条不存在」），以本条为有效指针；③ 同源修正 `database.md` V2.2.2、`mqtt.md` V2.2.31。**未动**：任何接口、字段、状态码、错误码、schema、`device_bindings` 五列与「两态判定」。
- **V2.2.11 (2026-11-18)**：**`GET /devices/me` 三态 vs `device.bindState` 两态的分工写死**（产品 22:06 提问：她验收里「判未绑定＝`state:"unbound"`」三处要不要跟着快照一起改）。**结论：不改，也不把 `unbound` 并进 `reason`。** ① 状态机三态不变（`bound`/`revoked`/`unbound`），`reason` 仍只有 `code_rotated`/`kicked`/`unbind`——`unbound` 从来不是 `reason` 的取值（拼写统一见 V2.2.10 ⑤）。② 快照只承载 `bound`/`revoked` 的理由写进 §4.6：快照存在即「发生过迁移」，「从未绑定」等价于「没有消息」；若再发一条 `state:"unbound"`，就出现「`unbound`」与「一条消息都没有」的二义。③ 判据分工：判「未绑定」只认本接口；「无 retained」单独不得判未绑定（V2.2.26）。④ 新增一句硬约束：`unbound` **不得**并入 `reason`——两者不是同一条轴的取值，合并会让「被撤」与「从未绑过」共用一种提示，C1 的三句文案随即失效。⑤ 信息头 V2.2.10 → **V2.2.11**（同 R-02）。**零接口变更、零 schema 变更、零错误码变更、零状态码变更**。
- **V2.2.10 (2026-11-18)**：**新增设备端自解绑 `POST /devices/me/release`（本版起接口数 +1）＋关掉屏砖化 P1 ＋`reason` 拼写统一**（Jeremyzh 21:40 第四条，经 Chief 21:40 转达）。背景：§4.3 的 `POST /devices/unbind` 是 **JWT（用户侧）**，设备侧没有自解绑通道 ⇒ A 离职后屏只能靠 A 的账号解绑，P1 砖化。① 新接口凭 `deviceToken`，只解绑自己这一台；写 `device_bind_events(action='unbind', credential_kind='token')`；快照取 `{state:'revoked', reason:'unbind'}`（不取 `unbound`：那是「从未绑定」）；**不撤销 `deviceToken`、不换 `deviceId`** ⇒ B 输码时同一行被重绑，不产生幽灵设备行。② 幂等：未绑定时 `released:false`、不写审计。③ `action` 复用既有枚举 `unbind`，**不新增 `release`**（同义两值会让「查所有解绑」必须 union，而枚举只活在注释里）。④ §4.3 的 P1 护栏改为「已由屏端自解绑解决」，并写明仍**不得**放开「跨用户输码即改绑」（那是 B 静默接管 A 的屏）、仍**不得**新增按码解绑；管理员 `POST /devices/{deviceId}/release` 保留为将来另一条权限路径。⑤ **`reason` 拼写统一为 `unbind`**：`mqtt.md` §3 快照原写 `unbound`，与本节冲突，已由 mqtt V2.2.30 订正；`unbound` 只是 `state` 取值。⑥ 信息头 V2.2.9 → **V2.2.10**（同 R-02）。**未动**：`/devices/bind`、`4091`/`4092`/`4094`、`/devices/list` 返回集合、`/control-code/rotate` 的 `revokedCount` 口径、`GET /devices/me` 三态与 `401` 带 `WWW-Authenticate` 的硬约束、所有状态码。
- **V2.2.9 (2026-11-18)**：**变更记录内三处「产品侧待改」加闭合注，零接口／零 schema 变更**（产品 21:00 指出 §10 有一句已过期；起因同 R-02：只改对方文档不改本文档记录，读 §10 的人会以为还有一条待改）。① **V2.2.5 子条目**里「同一节仍留一行旧文案判据，与紧邻禁令自相矛盾」**已不成立**——产品 V2.1.32（`380a576`，20:47）删除了「过期文案＝『控制码已过期…』」半句，「C1 输码态」改为按 `reason` 分派两句（`code_rotated` ⇒「控制码已失效，请重新输入」／`kicked` ⇒「已被移出接管，请重新输入控制码」，不得混用），并明写该半句「已删、不得再作为判据」；**本条目把它标为已闭合，不删除历史陈述**。② **V2.2.7 ②**（C1 仍剩一处矛盾）与 **③**（`binding.revoked{scope,reason}` 缺「已作废」交叉引用）**同批加闭合注**：后者由产品 V2.1.32 在验收「变更记录」补「该名已作废：协议从未采用，V2.2.23 起载体为 `device.bindState` 快照」＋V2.1.33 在变更单 §4.26 第 12/15 条加 inline 注。③ **V2.2.6 ③**（「仍在产品侧待改的只剩 C1 一处 ＋ `binding.revoked` 交叉引用」）按同一口径加注：**两条均已闭合**，保留原句作历史。④ 口径重申：**跨文档引用一律引条目标题（「C1 输码态」「B2 绑定」），不引行号**；历史条目里的行号保留作回溯，不视为有效定位。⑤ 信息头 V2.2.8 → **V2.2.9**（同 R-02：改正文不回头，按头回溯会判成「这条不存在」）。
- **V2.2.8 (2026-11-18)**：**设备凭据不随绑定撤销（身份≠授权）＋ `/devices/list` 返回集合定死（零接口形状变更、零 schema 变更）**。起因：产品 2026-11-18 20:45 对 V2.2.5「`deviceToken` 随移出接管/刷新码一起撤销」提出异议，我复核后**接受**——原设计有个我没算到的后果：撤销后 §4.6 只能回 `401`，`401` 不带 `reason`，而验收 C1 明确要求区分「已被移出接管」（`kicked`）与「控制码已失效」（`code_rotated`）两种文案，**撤销会把文案的来源一起删掉**。① §0.1 / §4.1：`deviceToken` 长期有效，移出接管与刷新控制码**均不撤销**；它是**身份**不是**授权**，授权一律看 `device_bindings`（§4.3 / §4.6 / §6 presign 同源）；理由四条（注册开放故撤销无收益／重注册换 `deviceId` 致绑定与审计碎片化且 4 台上限被幽灵行吃掉／多一跳注册／毁掉 `reason` 文案来源）。② 新增硬约束：**绑定被撤一律 `200` + `state='revoked'` + `reason`**，不得用 `401` 表达；`401` 只表示凭据不认识，且**必须**带 `WWW-Authenticate: Device`，显示端只在此条件下清设备凭据、不得据 401 清控制台 JWT。③ §4.3 加 P1 护栏：屏砖化（A 离职、B 要接这台屏）未裁决前**不得**自行实现「跨用户输码即改绑」，也不得为解砖新增按码接口，按 `4091` fail-closed；将来放开应走管理员 `POST /devices/{deviceId}/release`。④ §4.4：`GET /devices/list` **只返回当前 `bound` 的台**，故「台数＝列表条数」，`revokedCount` 对齐它；**不新增 `state` 字段**（恒为 `bound` 的键＝同一事实两处定义）。产品验收 V2.1.31 那条「`revokedCount` ＝ `GET /devices/list` 里 `state=bound` 的台数」按**列表条数**判（该接口响应里本就没有 `state` 键，见 §4.4 响应示例）。⑤ 信息头 V2.2.7 → **V2.2.8**。
- **V2.2.7 (2026-11-18)**：**跨文档引用改引节名 + `4092` 状态码确认（零接口／零 schema 变更）**。起因：V2.2.5/V2.2.6 用行号引用 `验收清单-V2.1.md`，而对方每版都在变更记录区插行——同一判据三次漂移（V2.1.25–2.1.28 = L177/L178 → V2.1.29 = L178/L179 → **V2.1.30 = L179/L180**）。**自本版起，本文档引用验收清单一律引条目标题，不再引行号**；历史条目里的行号保留作回溯，不视为有效定位（行号引用被对方文档的编辑行为污染，属 R-02 的同类问题：按位置回溯会判成「这条判据不存在」）。① 产品 V2.1.30（`4be9d58`）已闭合 C1 两处：输码框改 **8 位数字、4-4 分组**；提示改中性句；明写**不得**出现「15 分钟内有效 / 已过期 / 已使用」；失效文案按 `reason ∈ {code_rotated, kicked}` 分派。② **C1 仍剩一处自相矛盾**（⚠️ **已于产品 V2.1.32 闭合**，见 V2.2.9）：「过期文案 =『控制码已过期，请在控制台刷新后重新输入』；失效/撤销文案 =『控制码已失效，请重新输入』（两者不可混用）」紧接在“不得出现过期/已使用”的下一行——CO-05 下**不存在过期状态**，按该行验收会把带过期文案的实现判为通过、把正确实现（无过期文案）判为缺失。③ 验收 V2.1.26 变更记录里「新增 `binding.revoked{scope,reason}`」仍缺「已作废」交叉引用（协议自 V2.2.23 起只有 `device.bindState`），按旧名 `rg` 会假阴性。**（⚠️ 已由产品 V2.1.32/V2.1.33 闭合，见 V2.2.9）**④ `4092` 的 HTTP 状态码**取 400**，产品 2026-11-18 20:40 确认（不用 410／401／404，与 §9 一致）。⑤ 信息头 V2.2.6 → **V2.2.7**。
- **V2.2.6 (2026-11-18)**：**变更记录勘误，零接口／零 schema 变更**（Chief 20:36 复核 V2.2.5 时发现，只动 §10 与文档信息头）。① V2.2.5 条目把验收 C1 的行号写成 L175–L177：产品 V2.1.25–V2.1.28 的 `验收清单-V2.1.md` 里实际是 **L177/L178**，V2.1.29（`e0c838c`）插入一条变更记录后为 **L178/L179**；**该行号写法已于 V2.2.7 作废**（行号在 V2.1.30 再次漂到 L179/L180），改为引用条目标题「C1 输码态」。② V2.2.5 条目里「B2 引用不存在的列 `devices.revoked_at`」**已被产品 V2.1.28 闭合**（验收 L54 改为 `device_bindings.revoked_at`，并明写 `devices` 不加列）；本条目仅把它标为已闭合，**不删除历史陈述**。③ 仍在产品侧待改的只剩 C1 一处（「6 位数字 / 8 位 Base32 按配置」「控制码 15 分钟内有效」「`reason=expired`」），以及验收 V2.1.26 变更记录里 `binding.revoked{scope,reason}` 缺「已作废」交叉引用（协议自 V2.2.23 起只有 `device.bindState`，按旧名 grep 会假阴性）。**（⚠️ 两条均已闭合：C1 由产品 V2.1.30＋V2.1.32、`binding.revoked` 交叉引用由 V2.1.32＋V2.1.33；见 V2.2.9——本项记录保留作历史，不视为仍待改。）**④ 文档信息头同步 V2.2.5 → V2.2.6（同 R-02：改正文不回头，按头回溯会判成「这条不存在」）。
- **V2.2.5 (2026-11-18)**：**设备与控制码接口按 CO-2026-11-18-05 改判**（Jeremyzh 20:11 定案；产品 V2.1.26/2.1.27 已把验收与原型改成同一口径，commit `63e9468`）。① **§4.1 注册**：删 `deviceCode`/`codeExpiresAt`/`codeFormat`，改发**长期设备凭据** `deviceToken`（`tokenExpiresIn: 0`）——设备注册不再产生任何码。② **§4.2 绑定**：请求体 `{code}`（**8 位数字**），**同码可绑同户任意多台**、不消费/不换码/不续码；明确 `4091` **只针对同一 `deviceId` 被其他用户绑定**，同户重绑不是 4091。③ **§4.3 解绑→「移出接管」**：只撤单台、不封禁、可立即用同码重绑、记 `kick`/`rebind` 审计；副作用（覆盖 `bind` 快照 + 服务端清两条 retained）与写库同事务。④ **新增 §4.6 `GET /devices/me`**：显示端**只凭设备凭据**问「我这条绑定还有效吗」，不带码、不可枚举、以 DB 为准（快照缺失不得判未绑定）——这是 `mqtt.md` §6-2 启动顺序第 ① 步的载体。⑤ **新增 §4.7 `GET /control-code` / `POST /control-code/rotate`**：每用户一张 8 位数字、长期有效；`rotate` ＝ 换码 + 撤销该用户全部绑定；**路径不带码**（红线：`control-code/{code}`、`bind/{code}` 一律不得新增）。⑥ **§6 预签名授权维度改判（D-03）**：`contentUrl` 按 `deviceId`＋`assetId` 签发，**不再按 `deviceCode`**（哨兵串恒定可猜）。⑦ **§9**：`4091` 语义收窄、`4092` 改为「控制码无效」且 HTTP `410 → 400`（码不再过期，Gone 不成立）；**`4092` 的 HTTP 状态码取 400（产品 2026-11-18 20:40 已确认：不用 410（码不再过期，无「曾存在且永久消失」语义）、不用 401（前端普遍当登录失效清 JWT，输错一张码就把控制台踢下线）、不用 404（会泄露码是否存在））**。**零数据库形状变更于本文件**：表结构见 `database.md` 与 `migrations/0005` rev2 草案。
  - **本文档外仍待改（不在本版授权范围，已报产品）**：验收 **C1「输码态」** 的三处旧票据残留（「6 位数字 / 8 位 Base32 按配置」「控制码 15 分钟内有效」「`reason=expired`」）**已由产品 V2.1.30（`4be9d58`，验收 61,920 B）闭合**——改为 8 位数字 4-4 分组 + 中性提示「控制码长期有效 · 需要更换时由控制端更新，旧码随即失效」，并明写**不得**出现「15 分钟内有效 / 已过期 / 已使用」、失效文案按 `reason ∈ {code_rotated, kicked}` 分派；**该项已于产品 V2.1.32（`380a576`，20:47）全部闭合**（见 V2.2.9）：同一节曾留的那行旧文案判据（「过期文案 =『控制码已过期，请在控制台刷新后重新输入』」）**已删除**，「C1 输码态」现为按 `reason` 分派两句（`code_rotated`/`kicked`，不得混用），并明写该半句「已删、不得再作为判据」。B2 里「`devices.revoked_at = now`」引用了不存在的列，按 `database.md` V2.2.1 应改为 `device_bindings.revoked_at`——**此项已由产品 V2.1.28（`a3ec179`）闭合**，验收 **B2「绑定」** 已改并写明「`devices` 不加列（SQLite 无 `ADD COLUMN IF NOT EXISTS`，不可幂等）」。**自 V2.2.7 起，本文档引用验收清单一律引条目标题（如「C1 输码态」「B2 绑定」），不引行号。**
- **V2.2.4 (2026-11-18)**：**§4.4 `GET /devices/list` 的 `online` 口径对齐 §4.5**（产品 V2.1.25，commit `706e2f5` 要求：控制台取「台数 N」用本接口，两处 `online` 不得各说各话）。① §4.4 补口径句：`now − lastSeenAt ≤ 75s` **且** broker 侧无存活连接，两者缺一即 `false`；**不得转抄 retained `presence`/`state`**。② 文档信息头版本回填 **V2.2.2 → V2.2.4**（V2.2.3 已改正文与变更记录但漏改头，按头回溯会判成「这条口径不存在」，同 R-02）。**零 schema 变更**：`/devices/list` 响应形状不动，不新增错误码。
- **V2.2.3 (2026-11-18)**：**§4.5 响应体按产品 V2.1.24 确认定稿**（变更单 §4.24，commit `dfe423a`）。① `viewing` **进 L1**（原写「暂不进」）：`viewing` 本来就在 `mqtt.md` §4.4 的 `state.report` 里，而 `pageMap.anchor` 缺 `volumeId`/`chapterSn`，轮询降级会丢「哪一章」；`casting`（由 `scene=="cast"` 推得）/ `appVersion`（运维登记）**仍不进**。② `stateTs` **不得用统一阈值判过期**：`scene=music` ⇒ `>15s` 标「快照 N 秒前」，`article`/`cast`/`standby` 不按时间判、只附相对时间（文章只在切章/位置变化时上报，统一阈值会把正常场景判成陈旧）。③ `online:false` 时**不得清空** `lastSeenAt`/`stateTs`/L1 字段，且 `online` 与 `stateTs` 互不替代。④ 乱序裁剪补判据：构造 `ts` 倒退的 report，两条通道 `pageIndex` 都不得后退。⑤ 无上报时 **四个** L1 字段为 `null`（含 `viewing`）。**零 schema 变更**，`state.report` 形状不动，不新增错误码。
- **V2.2.2 (2026-11-18)**：**`GET /devices/{deviceId}/state` 补齐响应体 + 兜底路由订正**（Chief 19:28 分工：开发起草 / 产品确认字段语义 / 运维出断言；起因：产品 V2.1.18 核实「`layout` 缺口在 REST 不在协议」，本文件 `layout` 曾 0 命中、§4.5 只有路由无响应体）。① 响应体字段**三层分源**：L1 `nowPlaying`/`pageMap`/`layout` 从 `state.report` **同名同形照搬**（`pageMap` 恒 7 字段、`layout` 恒 5 项；不改名/不裁剪/不补默认值），L2 `deviceId`/`owner`/`scene`/`lastSeenAt`/`stateTs` 由服务端登记表给出，L3 `online` 由 `presence`/心跳派生；② 明令 **`online` 不得转抄 `state.report.online`**（retained `state` 离线仍是 `online:true`），口径 `now − lastSeenAt ≤ 75s` **且** broker 侧无存活连接；③ 无上报时 L1 三字段为 `null`（不得伪造 `{}`/`0`），控制台 `c_max` 回退 1728 并标「估算」；④ 新增 `stateTs`（轮询 2s ≠ 上报 5s，无它无法判新鲜度，且不得用包络 `ts` 冒充）；⑤ 过期/乱序 report 的丢弃在写入侧做一次，REST 只返回裁剪后的当前值；⑥ `viewing`/`casting`/`appVersion` 暂不进本响应（要加先改 `mqtt.md` §4.4）；⑦ 订正 §4「投屏与音乐的关系」兜底行：`/control/player/play`、`/control/player/resume` → **`/control/play`、`/control/resume`**（与 §5 路由表一致；REST 侧没有 `player/` 段，`player.*` 是 MQTT 术语）。**零 schema 变更**，`state.report` 形状不动，不新增错误码。
- **V2.2.1 (2026-11-18)**：错误码与 D-04 口径订正。① §4 投屏 URL 过期 `ack 4004` → **4007**（4004 是"音频地址不可达"）；② §9 新增 4094 限流 / 4095 音频锚点被占 / 4096 `audio_blocked_by_scene`，包络新增可选 `error`；③「投屏与音乐的关系」按 V2.1.2 反转（编排层 pause-first、`cast.end` 不续播）；④ 文档信息头由 V2.2 / 2026-11-17 更正为 **V2.2.1 / 2026-11-18**（此前正文已改、头未改，属 R-02：按头回溯会判成「这条口径不存在」）。
- **V2.2 (2026-11-17)**：落地裁决 D-01~D-04。补 `POST /cast/presign`（上传/播放两类 URL 分开签发，供 `docs/前端设计.md` §7.5 使用）；章列表强制分页；`cast.start` 补充 `contentUrl` 与 R2 预签名四条硬约束（私有/只读/≤10 分钟/按 deviceCode 授权）＋错误码 4093；**删除"投屏期间音乐自动暂停"**，明确投屏与音乐相互独立、`cast.start` 无 `player.*` 副作用，控制台仅提示"音乐播放中"。
- **V2.1 (2026-11-17)**：与 PRD V1.1 对齐，删除文章朗读/语速/音量相关接口；文章改为书卷→章→节导航 + 检索 + 阅读位置；补全第三方映射与错误码
- **V2.0 (2026-11-17)**：初版，含音乐/文章/设备三组接口

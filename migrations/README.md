# D1 初始迁移说明

- 文件：`0001_init.sql`
- 基线：`V3.0 / prototype 2ec48be / CO-001`
- 状态：可在空库执行；尚未应用到生产 D1
- SHA-256：`15aecd1bddcce514422e6f382f9cc739332f68b833e4afc2dc3b82f7d9287387`
- 大小：14,400 bytes

## 1. 验证结果

2026-11-29 使用 Python `sqlite3` 对内存空库执行 `0001_init.sql`：

- `DDL_OK`
- 创建 28 张表、27 个业务索引
- `schema_meta.baseline = V3.0 / prototype 2ec48be / CO-001`
- `playback_state` 单例初始化为 `standby / volume=50 / is_playing=0`
- `PRAGMA integrity_check = ok`

本地复核命令：

```bash
python - <<'PY'
import sqlite3, pathlib
sql = pathlib.Path('migrations/0001_init.sql').read_text(encoding='utf-8')
con = sqlite3.connect(':memory:')
con.executescript(sql)
print(con.execute('PRAGMA integrity_check').fetchone()[0])
PY
```

Wrangler / D1 本地应用示例（数据库名按实际配置替换）：

```bash
npx wrangler d1 execute <D1_DATABASE_NAME> --local --file=./migrations/0001_init.sql
```

生产应用前应另行执行：

1. 空库本地迁移。
2. `scripts/import_worship.py --write-target <staging.db>` 生成并校验种子库。
3. 对照 `docs/契约-数据导入.md` 核对 66 / 31,103 / 876 / 82 / 40 等计数。
4. 由运维在隔离环境 apply，并记录实际数据库 ID、时间与执行日志。
5. 只有在 CO-001 全部 P0 签字后才允许业务代码读写这些表。

## 2. 设计约定

- 所有时间戳为 Unix 秒；需要毫秒的 MQTT 字段在应用层转换。
- 不使用外键约束。`D1 → outbox → MQTT retained` 的一致性由 Worker 应用层、幂等键、重试、补偿与对账 Cron 保证。
- `users.password_hash` 使用 PBKDF2-SHA256 与独立 `password_salt`；不存储明文。
- `control_codes.code_hash = HMAC(pepper, code)`；控制码不存明文。
- `devices.token_hash` 用于 `dev/sig`；设备凭据明文只在签发响应中出现一次。
- `scene_snapshot` 是整份重放的服务端真相源；`playback_state` 仅兼容旧的音乐单例状态。
- `scene` 允许值固定为 `standby / music / article / cast`。
- `source_state` 允许值固定为 `active / stale / delisted`；下架条目不参与同步复活。
- `books.volume_sn` 由源库 `bible_volume.id` 回填；`books.source_volume_id` 保留原始 ID 以便对账。
- `verses.is_empty=1` 表示源库经文文本为空，导入脚本不得补写经文。
- `import_issues` 保存空 URL、非 R2 URL、需人工匹配、空经文等数据问题，不自动静默修复。
- `outbox_events.dedupe_key` 与 MQTT `msgId`、`styleVersion` 共同支撑幂等。
- `signing_keys.private_key_secret_name` 只保存密钥名称，不保存私钥内容。

## 3. 表分组

| 组 | 表 |
|---|---|
| 身份 | `users`、`refresh_tokens` |
| 设备与绑定 | `devices`、`control_codes`、`device_bindings`、`device_bind_requests`、`device_bind_events`、`device_presence` |
| 场景 | `scene_snapshot`、`scene_styles`、`preselections`、`playback_state`、`audio_leases` |
| 经文 | `books`、`verses` |
| 音乐 | `music_categories`、`music_items`、`playlists`、`playlist_items` |
| 素材与板书 | `standby_assets`、`cast_assets`、`cast_undo` |
| 可靠性与安全 | `outbox_events`、`audit_log`、`security_counters`、`signing_keys` |
| 导入与元信息 | `import_issues`、`schema_meta` |

## 4. 回滚

这是首版初始迁移，没有向前数据库可回滚。若需要撤销，只能删除并重建目标空库；禁止在有业务数据后重跑本文件。后续变更必须使用递增编号的迁移文件与独立变更单。

## 5. 禁止事项

- 不得从 `docs/database.md` 复制旧 CREATE TABLE 覆盖本文件。
- 不得恢复仓库外 `migrations/README-0005.md` 或 `/home/rakazo/chk260/` 指针作为 schema 真相源。
- 不得把 `config.toml`、EMQX 口令、R2 密钥或 Ed25519 私钥写入迁移、种子库或本目录。
- 不得在没有 `scene_snapshot`、`outbox_events`、`audit_log` 的情况下实现设备撤销 / 重放逻辑。

#!/usr/bin/env python3
"""把 staging SQLite 转成本地 D1 可执行的纯数据 SQL（只保留 INSERT）。

用法：
  python scripts/import_worship.py --write-target tmp/local-staging.db --overwrite
  python scripts/build_local_sql.py tmp/local-staging.db tmp/local-seed.sql
  npx wrangler d1 execute cds-dev --local --file=tmp/local-seed.sql

为什么不直接 `sqlite3 .dump`：dump 会带 CREATE TABLE / PRAGMA / BEGIN，
而本地 D1 已经跑过 migrations/0001_init.sql，重复建表会整批中断。
这里只保留 INSERT，表结构交给迁移脚本，口径与线上一致。
"""
from __future__ import annotations

import sqlite3
import sys
from pathlib import Path

SKIP_PREFIXES = (
    "BEGIN TRANSACTION",
    "COMMIT",
    "PRAGMA",
    "CREATE TABLE",
    "CREATE INDEX",
    "CREATE UNIQUE INDEX",
    "CREATE TRIGGER",
    "CREATE VIEW",
    "ANALYZE",
    "DELETE FROM sqlite_sequence",
)


def main() -> int:
    if len(sys.argv) < 3:
        print(__doc__)
        return 2
    source = Path(sys.argv[1]).resolve()
    target = Path(sys.argv[2]).resolve()
    if not source.exists():
        print(f"ERROR: source not found: {source}")
        return 2

    target.parent.mkdir(parents=True, exist_ok=True)
    kept = 0
    skipped = 0
    with sqlite3.connect(str(source)) as conn, target.open("w", encoding="utf-8", newline="\n") as out:
        out.write("PRAGMA defer_foreign_keys = ON;\n")
        for line in conn.iterdump():
            upper = line.lstrip().upper()
            if any(upper.startswith(prefix) for prefix in SKIP_PREFIXES):
                skipped += 1
                continue
            if not upper.startswith("INSERT INTO"):
                skipped += 1
                continue
            # 改成 OR REPLACE：本地反复灌库不会因主键冲突中断（迁移脚本已 seed 了
            # playback_state 一行，直接 INSERT 会撞 UNIQUE）。
            out.write("INSERT OR REPLACE INTO" + line[len("INSERT INTO"):] + "\n")
            kept += 1

    size_mb = target.stat().st_size / 1024 / 1024
    print(f"kept_inserts   : {kept}")
    print(f"skipped_lines  : {skipped}")
    print(f"target         : {target} ({size_mb:.1f} MB)")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())

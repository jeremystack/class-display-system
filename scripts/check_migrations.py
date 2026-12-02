#!/usr/bin/env python3
"""Validate that the CO-001 DDL runs from an empty SQLite/D1-shaped database."""
from __future__ import annotations

import sqlite3
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
DDL = ROOT / 'migrations' / '0001_init.sql'
REQUIRED_TABLES = {
    'schema_meta',
    'users',
    'devices',
    'control_codes',
    'device_bindings',
    'scene_snapshot',
    'scene_styles',
    'preselections',
    'books',
    'verses',
    'music_items',
    'standby_assets',
    'cast_assets',
    'cast_undo',
    'outbox_events',
    'audit_log',
    'import_issues',
}


def main() -> int:
    sys.stdout.reconfigure(encoding='utf-8')
    if not DDL.exists():
        print(f'ERROR: missing {DDL}')
        return 2

    con = sqlite3.connect(':memory:')
    try:
        con.executescript(DDL.read_text(encoding='utf-8'))
        cur = con.cursor()
        tables = {
            row[0]
            for row in cur.execute(
                "SELECT name FROM sqlite_master WHERE type='table' AND name NOT LIKE 'sqlite_%'"
            )
        }
        missing = REQUIRED_TABLES - tables
        baseline = cur.execute(
            "SELECT value FROM schema_meta WHERE key='baseline'"
        ).fetchone()
        integrity = cur.execute('PRAGMA integrity_check').fetchone()[0]
        playback = cur.execute(
            'SELECT COUNT(*) FROM playback_state WHERE id=1'
        ).fetchone()[0]

        print('tables          :', len(tables))
        print('required_missing:', sorted(missing))
        print('baseline        :', baseline[0] if baseline else None)
        print('playback_seed   :', playback)
        print('integrity       :', integrity)

        ok = (
            not missing
            and baseline is not None
            and baseline[0] == 'V3.0 / prototype 2ec48be / CO-001'
            and playback == 1
            and integrity == 'ok'
        )
        print('RESULT          :', 'PASS' if ok else 'FAIL')
        return 0 if ok else 1
    finally:
        con.close()


if __name__ == '__main__':
    raise SystemExit(main())

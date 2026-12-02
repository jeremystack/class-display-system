#!/usr/bin/env python3
"""Read-only import from whlive/worship.sqlite3 into the CO-001 D1-shaped schema.

By default this performs an in-memory dry-run. Use --write-target to create a
staging SQLite file. The source database is opened with query_only=ON and is
never modified. Cloudflare, R2, EMQX and production D1 are never contacted.
"""
from __future__ import annotations

import argparse
import json
import os
import sqlite3
import sys
from collections import Counter
from pathlib import Path
from urllib.parse import unquote, urlsplit

ROOT = Path(__file__).resolve().parents[1]
# 源库与人工修订报告都不入库（第三方版权数据），默认指向本机路径，
# 可用 CDS_WORSHIP_DB / CDS_WORSHIP_MANUAL 覆盖；CI 上没有这两个文件时跳过该项校验。
DEFAULT_SOURCE = Path(
    os.environ.get("CDS_WORSHIP_DB") or "E:/237/live/whlive/database/worship.sqlite3"
)
DEFAULT_MANUAL = Path(
    os.environ.get("CDS_WORSHIP_MANUAL") or "E:/237/live/whlive/songSync/reports/praise_fix_manual.json"
)
DEFAULT_MIGRATION = ROOT / "migrations" / "0001_init.sql"
R2_ORIGIN = "https://r2files.242500.xyz"
R2_PREFIX = R2_ORIGIN + "/praise/"
LEGACY_R2_PREFIX = R2_ORIGIN + "/praise%2F"
BOOK_TO_INDEX = {
    "Bible_Praise": 2,
    "Praise_V1": 1,
    "Praise_V1_appendix": 0,
    "Children_Praise": 3,
    "Other_Praise": 14,
}


def parse_args() -> argparse.Namespace:
    ap = argparse.ArgumentParser(description=__doc__)
    ap.add_argument("--source-db", type=Path, default=DEFAULT_SOURCE)
    ap.add_argument("--manual-report", type=Path, default=DEFAULT_MANUAL)
    ap.add_argument("--migration", type=Path, default=DEFAULT_MIGRATION)
    ap.add_argument("--write-target", type=Path,
                    help="Create a staging SQLite file. Omit for in-memory dry-run.")
    ap.add_argument("--overwrite", action="store_true",
                    help="Allow replacing an existing --write-target file.")
    return ap.parse_args()


def json_text(value: dict) -> str:
    return json.dumps(value, ensure_ascii=False, sort_keys=True)


def clean_lyric(value: str | None) -> str:
    return (value or "").replace("\r\n", "\n").replace("\r", "\n")


def decode_r2_key(url: str) -> str | None:
    path = unquote(urlsplit(url).path)
    marker = "/praise/"
    if marker not in path:
        return None
    return path.split(marker, 1)[1]


def canonicalize_r2_url(url: str) -> tuple[str | None, bool]:
    """Return (canonical_url, was_legacy) for R2 public URLs."""
    if url.startswith(R2_PREFIX):
        return url, False
    if url.lower().startswith(LEGACY_R2_PREFIX.lower()):
        return R2_PREFIX + url[len(LEGACY_R2_PREFIX):], True
    return None, False


def split_audio_urls(raw: str | None) -> tuple[list[str], list[str], int]:
    parts = [p.strip() for p in (raw or "").split(";") if p.strip()]
    r2: list[str] = []
    non_r2: list[str] = []
    legacy_count = 0
    for part in parts:
        canonical, was_legacy = canonicalize_r2_url(part)
        if canonical is None:
            non_r2.append(part)
        else:
            r2.append(canonical)
            legacy_count += int(was_legacy)
    chorus = [p for p in r2 if "-合" in (decode_r2_key(p) or "")]
    plain = [p for p in r2 if "-合" not in (decode_r2_key(p) or "")]
    return chorus + plain, non_r2, legacy_count


def main() -> int:
    args = parse_args()
    sys.stdout.reconfigure(encoding="utf-8")

    source_path = args.source_db.resolve()
    manual_path = args.manual_report.resolve()
    migration_path = args.migration.resolve()
    for label, path in (("source-db", source_path), ("manual-report", manual_path),
                        ("migration", migration_path)):
        if not path.exists():
            print(f"ERROR: {label} not found: {path}")
            return 2

    target_path: Path | None = None
    if args.write_target:
        target_path = args.write_target.resolve()
        if target_path.exists():
            if not args.overwrite:
                print(f"ERROR: target exists, use --overwrite: {target_path}")
                return 2
            target_path.unlink()
        target_path.parent.mkdir(parents=True, exist_ok=True)

    source = sqlite3.connect(str(source_path))
    source.row_factory = sqlite3.Row
    source.execute("PRAGMA query_only = ON")

    target = sqlite3.connect(str(target_path) if target_path else ":memory:")
    target.execute("PRAGMA foreign_keys = OFF")
    target.executescript(migration_path.read_text(encoding="utf-8"))

    issues: list[tuple[str, str, str, str, str]] = []

    # Books: source id is the only usable volume_sn.
    volumes = source.execute(
        "SELECT id, kind_sn, volume_sn, chapter_total, testament_sn, "
        "pinyin, pinyin_short, name, name_short FROM bible_volume ORDER BY id"
    ).fetchall()
    book_rows = []
    for r in volumes:
        sid = int(r["id"])
        book_rows.append((
            sid, sid, sid, int(r["kind_sn"]), int(r["chapter_total"]),
            int(r["testament_sn"]), r["pinyin"], r["pinyin_short"],
            r["name"], r["name_short"],
        ))
    with target:
        target.executemany(
            "INSERT INTO books "
            "(id, volume_sn, source_volume_id, kind_sn, chapter_total, testament_sn, "
            " pinyin, pinyin_short, name, name_short) "
            "VALUES (?,?,?,?,?,?,?,?,?,?)",
            book_rows,
        )

    # Verses: preserve text exactly; blank text is flagged, never fabricated.
    verses = source.execute(
        "SELECT id, volume_id, chapter_sn, verse_sn, verse_txt "
        "FROM bible_verses ORDER BY id"
    ).fetchall()
    verse_rows = []
    for r in verses:
        text = r["verse_txt"] if r["verse_txt"] is not None else ""
        is_empty = 1 if not str(text).strip() else 0
        verse_rows.append((
            int(r["volume_id"]), int(r["chapter_sn"]), int(r["verse_sn"]),
            str(text), is_empty, int(r["id"]),
        ))
        if is_empty:
            issues.append((
                "bible_verses",
                f'{r["volume_id"]}:{r["chapter_sn"]}:{r["verse_sn"]}',
                "empty_verse_text",
                json_text({
                    "volume_id": r["volume_id"],
                    "chapter_sn": r["chapter_sn"],
                    "verse_sn": r["verse_sn"],
                    "source_id": r["id"],
                }),
                "open",
            ))
    with target:
        target.executemany(
            "INSERT INTO verses "
            "(book_id, chapter_sn, verse_sn, verse_txt, is_empty, source_id) "
            "VALUES (?,?,?,?,?,?)",
            verse_rows,
        )

    # Music: plain lyrics and R2 URLs only; anomalies go to import_issues.
    songs = source.execute(
        "SELECT id, praise_id, praise_no, praise_name, praise_book, praise_lyric, "
        "praise_pu_url, praise_audio_url, publish_year, praise_name_pinyin "
        "FROM praise_song ORDER BY id"
    ).fetchall()
    id_to_source: dict[int, str] = {}
    music_rows = []
    seen_source_ids: set[str] = set()
    audio_counts = Counter()

    for r in songs:
        db_id = int(r["id"])
        praise_id = str(r["praise_id"])
        id_to_source[db_id] = praise_id
        if praise_id in seen_source_ids:
            issues.append((
                "praise_song", praise_id, "duplicate_source_id",
                json_text({"source_db_id": db_id}), "open",
            ))
            continue
        seen_source_ids.add(praise_id)

        raw_url = r["praise_audio_url"] or ""
        r2_urls, non_r2_urls, legacy_count = split_audio_urls(raw_url)
        audio_urls = ";".join(r2_urls) if r2_urls else None
        audio_url = r2_urls[0] if r2_urls else (raw_url or None)
        audio_key = decode_r2_key(r2_urls[0]) if r2_urls else None
        if legacy_count:
            audio_counts["legacy_r2_url_format"] += legacy_count

        if not raw_url.strip():
            audio_counts["empty_audio_url"] += 1
            issues.append((
                "praise_song", praise_id, "empty_audio_url",
                json_text({"source_db_id": db_id, "praise_no": r["praise_no"],
                           "praise_name": r["praise_name"], "old_url": raw_url}),
                "open",
            ))
        if non_r2_urls:
            audio_counts["non_r2_audio_url"] += 1
            issues.append((
                "praise_song", praise_id, "non_r2_audio_url",
                json_text({"source_db_id": db_id, "praise_no": r["praise_no"],
                           "praise_name": r["praise_name"], "old_url": raw_url,
                           "non_r2_urls": non_r2_urls}),
                "open",
            ))

        book = r["praise_book"]
        shiji_index = BOOK_TO_INDEX.get(book)
        if shiji_index is None:
            issues.append((
                "praise_song", praise_id, "unknown_book",
                json_text({"source_db_id": db_id, "praise_book": book}), "open",
            ))

        xuhao = int(r["praise_no"]) if str(r["praise_no"]).isdigit() else None
        music_rows.append((
            f"song_{praise_id}", praise_id, r["praise_name"], r["praise_name"],
            r["praise_no"], book, shiji_index, xuhao, r["publish_year"], book,
            r["praise_name_pinyin"], clean_lyric(r["praise_lyric"]),
            audio_key, audio_urls, audio_url, r["praise_pu_url"], 0, "active",
            "import:worship.sqlite3",
        ))

    with target:
        target.executemany(
            "INSERT INTO music_items "
            "(id, source_id, title, full_title, praise_no, praise_book, shiji_index, "
            " xuhao, years, category_id, pinyin, lyric, audio_key, audio_urls, "
            " audio_url, cover_url, isad, source_state, created_by) "
            "VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)",
            music_rows,
        )

    # 40 manual audio-matching records from songSync.
    manual = json.loads(manual_path.read_text(encoding="utf-8"))
    for item in manual:
        db_id = item.get("id")
        try:
            db_id_int = int(db_id)
        except (TypeError, ValueError):
            db_id_int = None
        source_id = id_to_source.get(db_id_int) if db_id_int is not None else None
        if source_id is None:
            source_id = f"manual:{db_id}"
        issues.append((
            "praise_song", source_id, "manual_audio_match",
            json_text({
                "source_db_id": db_id,
                "book": item.get("book"),
                "praise_no": item.get("praise_no"),
                "praise_name": item.get("praise_name"),
                "reason": item.get("reason"),
                "old_url": item.get("old_url"),
                "url_new": item.get("url_new"),
            }),
            "open",
        ))

    with target:
        target.executemany(
            "INSERT OR REPLACE INTO import_issues "
            "(dataset, source_id, issue_code, detail_json, status) "
            "VALUES (?,?,?,?,?)",
            issues,
        )

    # Validation.
    cur = target.cursor()
    counts = {
        "books": cur.execute("SELECT COUNT(*) FROM books").fetchone()[0],
        "verses": cur.execute("SELECT COUNT(*) FROM verses").fetchone()[0],
        "empty_verses": cur.execute("SELECT COUNT(*) FROM verses WHERE is_empty=1").fetchone()[0],
        "music_items": cur.execute("SELECT COUNT(*) FROM music_items").fetchone()[0],
        "import_issues": cur.execute("SELECT COUNT(*) FROM import_issues").fetchone()[0],
    }
    issue_counts = dict(cur.execute(
        "SELECT issue_code, COUNT(*) FROM import_issues GROUP BY issue_code ORDER BY issue_code"
    ).fetchall())
    chapter_mismatches = cur.execute(
        "SELECT COUNT(*) FROM ("
        " SELECT b.id, b.chapter_total, COUNT(DISTINCT v.chapter_sn) actual "
        " FROM books b LEFT JOIN verses v ON v.book_id=b.id GROUP BY b.id"
        " HAVING actual <> chapter_total"
        ")"
    ).fetchone()[0]
    orphan_verses = cur.execute(
        "SELECT COUNT(*) FROM verses v LEFT JOIN books b ON v.book_id=b.id WHERE b.id IS NULL"
    ).fetchone()[0]
    integrity = cur.execute("PRAGMA integrity_check").fetchone()[0]

    expected = {
        "books": 66,
        "verses": 31_103,
        "empty_verses": 82,
        "music_items": 876,
        "import_issues": 160,
    }
    passed = (
        counts == expected
        and issue_counts.get("empty_audio_url") == 23
        and issue_counts.get("non_r2_audio_url") == 15
        and issue_counts.get("manual_audio_match") == 40
        and audio_counts.get("legacy_r2_url_format") == 21
        and chapter_mismatches == 0
        and orphan_verses == 0
        and integrity == "ok"
    )

    print("== IMPORT SUMMARY ==")
    print("source_db       :", source_path)
    print("manual_report   :", manual_path)
    print("migration       :", migration_path)
    print("target          :", target_path if target_path else ":memory: dry-run")
    print("counts          :", counts)
    print("issue_counts    :", issue_counts)
    print("audio_counts    :", dict(audio_counts))
    print("manual_rows     :", len(manual))
    print("chapter_mismatch:", chapter_mismatches)
    print("orphan_verses   :", orphan_verses)
    print("integrity       :", integrity)
    print("RESULT          :", "PASS" if passed else "FAIL")

    source.close()
    target.close()
    if target_path and passed:
        print("staging_db      :", target_path)
    return 0 if passed else 1


if __name__ == "__main__":
    raise SystemExit(main())

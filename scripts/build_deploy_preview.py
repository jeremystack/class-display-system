#!/usr/bin/env python3
"""把 preview-app/（真实 Worker 服务）同步到 preview/（已发布的部署目录）。

发布目录保持 `preview/` 不变，分享链接因此不会被替换成新链接；
线上内容由静态原型改为真实运行 74 个 Worker handler 的 Node HTTP 服务。
"""
from __future__ import annotations

import shutil
import subprocess
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
SRC = ROOT / "preview-app"
DST = ROOT / "preview"


def main() -> int:
    # 每次都用最新 Worker 源码重新打包，避免线上跑过时 bundle。
    subprocess.run(
        ["node", str(ROOT / "scripts" / "build_worker_bundle.mjs")],
        cwd=ROOT,
        check=True,
    )
    bundle = SRC / "worker.bundle.mjs"
    if not bundle.exists():
        print("DEPLOY_PREVIEW_FAIL worker bundle 未生成")
        return 1
    required = ["package.json", "server.mjs", "public/index.html", "public/app.js", "public/style.css"]
    for rel in required:
        if not (SRC / rel).is_file():
            print(f"DEPLOY_PREVIEW_FAIL 缺少 {rel}")
            return 1

    if DST.exists():
        entries = sorted(DST.rglob("*"), key=lambda p: len(p.parts), reverse=True)
        for path in entries:
            if path.is_file():
                path.unlink()
            elif path.is_dir():
                try:
                    path.rmdir()
                except OSError:
                    pass
    DST.mkdir(parents=True, exist_ok=True)

    copied = []
    for path in sorted(SRC.rglob("*")):
        if not path.is_file():
            continue
        rel = path.relative_to(SRC)
        target = DST / rel
        target.parent.mkdir(parents=True, exist_ok=True)
        shutil.copy2(path, target)
        copied.append(rel.as_posix())

    print("DEPLOY_PREVIEW_OK")
    print(f"  src : {SRC}")
    print(f"  dst : {DST}")
    print(f"  files: {len(copied)} -> {', '.join(copied)}")
    print(f"  bytes: {sum((DST / f).stat().st_size for f in copied):,}")
    return 0


if __name__ == "__main__":
    sys.exit(main())

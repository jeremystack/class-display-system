#!/usr/bin/env python3
"""生成可发布的静态预览副本（只读 prototype/ 与 dist/，不改动冻结基线文件）。

产物目录 preview/：
  index.html      原型入口（注入版本说明，修正过时的「研发仍在冻结」文案）
  login/console/display/screen.html  原型四页（原样复制）
  app.html        Vite 工程脚手架状态页（资产路径改为相对路径）
  assets/         Vite 构建 CSS / JS
"""
from __future__ import annotations

import shutil
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
PROTO = ROOT / "prototype"
DIST = ROOT / "dist"
OUT = ROOT / "preview"

PAGES = ["index.html", "login.html", "console.html", "display.html", "screen.html"]

BANNER = """  <div style="margin:0 0 18px;padding:12px 16px;border:1px solid #2d4b7c;border-radius:12px;background:rgba(20,40,80,.55);color:#cfe0ff;font-size:13px;line-height:1.6">
    <b>预览版 · 原型 V2.3.11</b>（CO-001 已签字）—— 这是产品页面与交互演示，<b>不是生产版本</b>。
    页面间同步由浏览器本地 <code>BroadcastChannel</code> / <code>localStorage</code> 模拟，不连接 D1 / R2 / EMQX；
    演示账号 teacher / 123456、admin / admin123 只存在于本页脚本中，不是真实账号。
  </div>
"""

OLD_WARN = """    <div class="warn">
      <b>本轮范围</b>：原型与需求文档（<code>需求规格说明书 V3.0</code>）。研发仍在冻结——<code>main</code> 上只有 <code>prototype/</code> 与 <code>docs/</code> 的改动，没有代码。
    </div>
"""

NEW_WARN = """    <div class="warn">
      <b>研发状态</b>：CO-001 已签字；V2.3 契约包、D1 初始迁移、Worker 74 端点与 outbox Queue / Cron 已实现并通过本地全量校验。
      但<b>三端核心状态机尚未实现</b>，生产 D1 / R2 / EMQX 未接入，EMQX 目标态安全实测待运维环境。
      本预览只能看页面与已画出的交互，<b>不能作为生产功能验收</b>。
    </div>
    <p style="margin:14px 0 0;font-size:.86rem">
      <a href="./app.html" style="color:#8ab4f8">查看工程脚手架状态页 →</a>
      （Preact + Vite 构建产物，证明 build / typecheck / test 已跑通）
    </p>
"""


def main() -> int:
    for required in [PROTO, DIST / "index.app.html", DIST / "assets"]:
        if not required.exists():
            print(f"PREVIEW_FAIL missing {required}")
            return 1

    if OUT.exists():
        for path in OUT.rglob("*"):
            if path.is_file():
                path.unlink()
    else:
        OUT.mkdir()
    (OUT / "assets").mkdir(exist_ok=True)

    for name in PAGES:
        shutil.copy2(PROTO / name, OUT / name)

    index = (OUT / "index.html").read_text(encoding="utf-8")
    if "<div class=\"wrap\">" not in index or OLD_WARN not in index:
        print("PREVIEW_FAIL 原型 index.html 结构与预期不符，未注入说明")
        return 1
    index = index.replace('<div class="wrap">', '<div class="wrap">\n' + BANNER, 1)
    index = index.replace(OLD_WARN, NEW_WARN, 1)
    (OUT / "index.html").write_text(index, encoding="utf-8")

    app = (DIST / "index.app.html").read_text(encoding="utf-8")
    app = app.replace('src="/assets/', 'src="./assets/').replace('href="/assets/', 'href="./assets/')
    (OUT / "app.html").write_text(app, encoding="utf-8")
    for asset in (DIST / "assets").iterdir():
        if asset.is_file():
            shutil.copy2(asset, OUT / "assets" / asset.name)

    files = sorted(p.relative_to(OUT).as_posix() for p in OUT.rglob("*") if p.is_file())
    print("PREVIEW_OK")
    print(f"  dir  : {OUT}")
    print(f"  files: {len(files)} -> {', '.join(files)}")
    print(f"  bytes: {sum((OUT / f).stat().st_size for f in files):,}")
    return 0


if __name__ == "__main__":
    sys.exit(main())

#!/usr/bin/env python3
"""Build the real-backend single-screen page from the frozen V2.3.11 prototype.

Same rule as build_real_console.py / build_real_display.py: prototype/ is frozen;
we copy <style> + DOM + IIFE verbatim and patch ONLY the data boundary.
Local navigation still works, but content state is never transported through
BroadcastChannel / localStorage in production (contract §8.9).
"""
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
PROTOTYPE = ROOT / "prototype" / "screen.html"
OUT_PAGE = ROOT / "screen.html"
OUT_SCRIPT = ROOT / "src" / "screen.js"

patches = []


def patch(name, old, new, count=1):
    patches.append((name, old, new, count))


def apply(text, name, old, new, count=1):
    found = text.count(old)
    if found != count:
        raise SystemExit(f"[build-real-screen] {name}: expected {count} occurrence(s), found {found}")
    return text.replace(old, new, count)


def main():
    proto = PROTOTYPE.read_text(encoding="utf-8")
    head = proto.split("<script>")[0]          # doctype + head/style + body DOM, verbatim

    # 原型 IIFE：第 137 行 `(function(){` … 第 700 行 `})();`（1-based）
    lines = proto.splitlines()
    script = "\n".join(lines[136:699])
    script = "// REAL-BACKEND SCREEN — generated from frozen prototype V2.3.11 (DO NOT EDIT BY HAND)\n" + script + "\n})();\n"

    # ── 1. async IIFE + 桥接引用；生产禁用 BroadcastChannel ──
    patch("async-iife", """(function(){
  'use strict';
  var LS=window.localStorage, BC=('BroadcastChannel' in window)? new BroadcastChannel('cds-proto') : null;
  var $=function(id){return document.getElementById(id);};
""", """(async function(){
  'use strict';
  var LS=window.localStorage, BC=null;   // 生产不广播内容态（契约 §8.9）
  var $=function(id){return document.getElementById(id);};
  var REAL=window.__CDS_DEVICE__;
  var ME=null;
""")

    # ── 2. 演示 JWT 门禁 → 真实设备身份 ──
    patch("login-gate", """  // ── 登录门禁（V2.3.2）──
  // 单屏模式走 JWT，与控制台同一登录态；它不用控制码（控制码是给陌生设备的）。
  var USER=null;
  (function(){
    try{ USER=JSON.parse(LS.getItem('cds.v1128.user')||'null'); }catch(e){ USER=null; }
    var sess=null; try{ sess=sessionStorage.getItem('cds.v1128.user.tmp'); }catch(e){}
    if(USER && USER.exp && Date.now()>USER.exp) USER=null;
    if(USER && !USER.exp && !sess) USER=null;
    if(USER){
      var accs=null;
      try{ accs=JSON.parse(LS.getItem('cds.v1128.accounts')||'null'); }catch(e){ accs=null; }
      if(accs && accs.length){
        var me=null;
        accs.forEach(function(x){ if(x.id===USER.id) me=x; });
        if(me && me.disabled) USER=null;      // 被停用 → 立即失效，与"下次登录才管用"无关
      }
    }
    if(!USER){ try{ LS.removeItem('cds.v1128.user'); }catch(e){} }
  })();
  if(!USER){ location.replace('login.html?next=screen'); return; }
  (function(){
    var c=$('chip');
    if(c) c.textContent='🔊 声音从本机输出 · 单屏模式 · '+(USER.name||USER.id)+(USER.role?('（'+USER.role+'）'):'');
  })();""", """  // ── 设备身份：真实 deviceToken / deviceId（不再使用演示账号门禁）──
  try{ ME=await REAL.ready; }
  catch(e){ sys('设备初始化失败：'+((e&&e.message)||e)); return; }
  (function(){
    var c=$('chip');
    if(c) c.textContent='🔊 声音从本机输出 · 单屏模式 · '+(ME&&ME.deviceId||'未注册');
  })();""")

    # ── 3. 删除演示曲库 / 预选：真实内容只由下行注入 ──
    patch("demo-items", """    music:{ idx:0, playing:false, pos:0, fs:null, items:[
      {t:'我心灵得安宁', dur:245000},{t:'奇异恩典', dur:222000},{t:'靠近主', dur:310000}]},
    article:{ idx:0, page:0, cast:false, items:[{t:'诗篇 23 章',ch:23},{t:'约伯记 3 章',ch:3}]},""", """    music:{ idx:0, playing:false, pos:0, fs:null, items:[]},
    article:{ idx:0, page:0, cast:false, items:[]},""")

    # ── 4. 删除 localStorage 快照恢复；send() 改为真实上行 ──
    patch("local-state", """  try{
    var sv=JSON.parse(LS.getItem('cds.consoleState')||'null');
    if(sv){ if(sv.music) S.music.items=sv.music; if(sv.article) S.article.items=sv.article; }
    var st=JSON.parse(LS.getItem('cds.screenState')||'null');
    if(st){
      S.standby=st.standby||S.standby; S.styles=st.styles||S.styles;
      if(st.musicFs){ S.music.fs=Math.max(40,Math.min(140,+st.musicFs||S.music.fs)); S.music.autoFs=false; }
    }
  }catch(e){}
  function save(){ LS.setItem('cds.screenState', JSON.stringify({standby:S.standby,styles:S.styles,musicFs:S.music.fs})); }
  function send(m){ if(BC) BC.postMessage(m); }""", """  // 演示快照恢复已移除：内容态只由 MQTT 下行 / 真实 API 提供（契约 §8.9）
  function save(){ /* 生产不落盘内容态 */ }
  function send(m){ if(REAL && REAL.onLocal) REAL.onLocal(m); }""")

    # ── 5. 演示歌词 / 经文常量 → 下行注入的数据源 ──
    patch("lyrics-verses", """  var LYRICS=['宇宙广阔无垠','我心灵得安宁','如海洋般深沉','主恩典够我用','我安然躺卧','直到永远',
    '他使我灵魂苏醒','引我走义路','我虽行过死荫幽谷','也不怕遭害','因你与我同在','你的杖你的竿',
    '都安慰我','在我敌人面前','你为我摆设筵席','你用油膏了我的头','使我的福杯满溢','我一生一世',
    '必有恩惠慈爱随着我','我且要住在','耶和华的殿中','哈利路亚','赞美主名','阿们'];
  var VERSES={
    23:[['1','耶和华是我的牧者，我必不致缺乏。'],['2','他使我躺卧在青草地上，领我在可安歇的水边。'],['3','他使我的灵魂苏醒，为自己的名引导我走义路。'],
        ['4','我虽然行过死荫的幽谷，也不怕遭害，因为你与我同在；你的杖，你的竿，都安慰我。'],['5','在我敌人面前，你为我摆设筵席；你用油膏了我的头，使我的福杯满溢。'],['6','我一生一世必有恩惠慈爱随着我，我且要住在耶和华的殿中，直到永远。']],
    3:[['1','此后，约伯开口咒诅自己的生日。'],['2','说：愿我生的那日和说怀了男胎的那夜都灭没。'],['3','愿那日变为黑暗；愿神不从上面寻找它。']]
  };""", """  var LYRICS = window.__CDS_LYRICS__ || [];   // 演示歌词已移除，真实歌词由下行注入
  var VERSES = window.__CDS_VERSES__ || {};   // 演示经文已移除，真实经文按需从后端读取""")

    # ── 6. 文章标题 / 经文缺省值：无真实内容时为空，不伪造 ──
    patch("article-fallback", "var a=S.article.items[S.article.idx]||{t:'诗篇 23 章',ch:23};",
          "var a=S.article.items[S.article.idx]||{t:window.__CDS_ARTICLE_TITLE__||'',ch:window.__CDS_ARTICLE_CHAPTER__||23};", count=2)
    patch("verse-fallback", "var vs=VERSES[a.ch]||VERSES[23]; A.verses=vs;",
          "var vs=VERSES[a.ch]||VERSES[23]||[]; A.verses=vs;", count=2)

    # ── 7. pageMap / styleApplied / layoutMetrics 走真实 state.report ──
    patch("page-map", "    if(!BC || !A.ready) return;", "    if(!A.ready) return;")
    patch("page-map-send", "    BC.postMessage({kind:'pageMap', anchor:anchorAt(startLine), unit:'section',",
          "    send({kind:'pageMap', src:'screen', anchor:anchorAt(startLine), unit:'section',")
    patch("style-applied-guard", """  function sendStyleApplied(note){
    if(!BC) return;
    var r=getComputedStyle(document.documentElement);""", """  function sendStyleApplied(note){
    var r=getComputedStyle(document.documentElement);""")
    patch("style-applied-send", "    BC.postMessage({kind:'styleApplied',", "    send({kind:'styleApplied',")
    patch("metrics-guard", """  function postMetrics(){
    if(!BC) return;
    clearTimeout(_mt);
    _mt=setTimeout(function(){
      if(!BC) return;""", """  function postMetrics(){
    clearTimeout(_mt);
    _mt=setTimeout(function(){""")
    patch("metrics-send", "      BC.postMessage({kind:'layoutMetrics', availW:usableW(b), availH:b.clientHeight,",
          "      send({kind:'layoutMetrics', availW:usableW(b), availH:b.clientHeight,")

    # ── 8. 下行入口命名化，供桥接层复用（原型 handle 逻辑逐字保留）──
    patch("downlink-head", """  if(BC) BC.onmessage=function(ev){
    var d=ev.data||{};""", """  function onDownlink(ev){
    var d=ev.data||{};""")
    patch("downlink-tail", """  };

  // ── 启动 ──""", """  }
  if(BC) BC.onmessage=onDownlink;
  REAL.onCommand(function(d){ onDownlink({data:d}); });

  // ── 启动 ──""")

    # ── 9. music 下行带真实曲名/时长（仅补数据字段，不改渲染）──
    patch("music-title", """    if(d.kind==='music'){ if(typeof d.idx==='number') S.music.idx=d.idx; if(typeof d.pos==='number') S.music.pos=d.pos;
      if(typeof d.playing==='boolean') S.music.playing=d.playing; render(); }""", """    if(d.kind==='music'){ if(typeof d.idx==='number') S.music.idx=d.idx; if(typeof d.pos==='number') S.music.pos=d.pos;
      if(typeof d.playing==='boolean') S.music.playing=d.playing;
      if(d.title){ S.music.items=[{t:d.title,dur:d.dur||245000}]; S.music.idx=0; }
      render(); }""")

    # ── 10. 退出回到真实控制台入口 ──
    patch("exit", "    if(t.id==='exitBtn'){ location.href='console.html'; }",
          "    if(t.id==='exitBtn'){ location.href='/'; }")

    # ── 11. 启动：真实通道 + fail-closed，无演示深链 ──
    patch("boot", """  // ── 启动 ──
  render();
  // 演示深链：?scene=standby|music|article&blank=1
  var m=/[?&]scene=(standby|music|article)/.exec(location.search);
  if(m){ S.scene=m[1]; }
  if(/[?&]blank=1/.test(location.search)) S.standby.mode='blank';
  render();
  if(S.scene==='article') afterLayout();""", """  // ── 启动：真实设备身份 + 实时通道（无演示深链、无假内容）──
  render();
  if(ME && ME.state==='bound'){
    REAL.connect();
    if(!REAL.channelReady()) sys('实时通道未配置：'+(ME.realtimeReason||'未知原因')+'，仅本机交互可用');
  } else if(ME && ME.realtimeReason){
    sys('实时通道未配置：'+ME.realtimeReason);
  }
  if(S.scene==='article') afterLayout();""")

    for name, old, new, count in patches:
        script = apply(script, name, old, new, count)

    # 只给最外层 IIFE 加 catch，原型内部的 IIFE 结尾必须原样保留。
    head_part, sep, tail = script.rpartition("})();\n")
    if not sep:
        raise SystemExit("[build-real-screen] outer IIFE closing not found")
    script = head_part + "})().catch(function(e){ if(window.console) console.error('[cds] screen init failed', e); });\n"

    OUT_SCRIPT.write_text(script, encoding="utf-8")

    page = (head
            + '<script>window.__CDS_ROLE__="screen";</script>\n'
            + '<script type="module" src="/src/device-bridge.js"></script>\n'
            + '<script type="module" src="/src/screen.js"></script>\n'
            + '</body>\n</html>\n')
    OUT_PAGE.write_text(page, encoding="utf-8")

    print(f"[build-real-screen] OK: {len(patches)} patches applied")
    print(f"  screen.js   {len(script.splitlines())} lines")
    print(f"  screen.html {len(page.splitlines())} lines (prototype CSS/DOM verbatim)")


if __name__ == "__main__":
    main()

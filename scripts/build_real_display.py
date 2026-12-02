#!/usr/bin/env python3
"""Build the real-backend display page from the frozen V2.3.11 prototype.

CO-001: prototype/ is frozen design truth; we NEVER edit it here. We copy its
exact <style> + DOM + IIFE and apply surgical string patches that replace ONLY
the demo data boundary (identity, bind, downlink, uplink, demo seeds).
Every render function and every CSS rule stays byte-identical.
"""
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
PROTOTYPE = ROOT / "prototype" / "display.html"
OUT_PAGE = ROOT / "display.html"
OUT_SCRIPT = ROOT / "src" / "display.js"

patches = []


def patch(name, old, new, count=1):
    patches.append((name, old, new, count))


def apply(text, name, old, new, count=1):
    found = text.count(old)
    if found != count:
        raise SystemExit(f"[build-real-display] {name}: expected {count} occurrence(s), found {found}")
    return text.replace(old, new, count)


def main():
    proto = PROTOTYPE.read_text(encoding="utf-8")
    head = proto.split("<script>")[0]          # doctype + head/style + body DOM, verbatim

    # 原型 IIFE：第 230 行 `(function(){` … 第 882 行 `})();`（1-based）
    lines = proto.splitlines()
    script = "\n".join(lines[229:881])
    script = "// REAL-BACKEND DISPLAY — generated from frozen prototype V2.3.11 (DO NOT EDIT BY HAND)\n" + script + "\n})();\n"

    # ── 1. async IIFE + 真实桥接引用；生产禁用 BroadcastChannel ──
    patch("async-iife", """(function(){
  'use strict';
  var LS = window.localStorage;
  var BC = null; try{ if('BroadcastChannel' in window) BC = new BroadcastChannel('cds-proto'); }catch(e){ BC = null; }
""", """(async function(){
  'use strict';
  var LS = window.localStorage;
  var BC = null;   // 生产不广播内容态：只走 MQTT/REST（契约 §8.9）
  var REAL = window.__CDS_DEVICE__;
  var BOUND = false;
  var ME = null;
""")

    # ── 2. 输码 → 真实 POST /devices/bind ──
    patch("confirm-code", """  function confirmCode(){
    if(lockLeft()>0){ $('err').textContent='尝试次数过多，请 '+lockLeft()+' 秒后再试'; return; }
    var v=codeValue();
    if(v.length!==6){ $('err').textContent='请输入 6 位数字'; return; }
    var real=LS.getItem('cds.v1128.code');
    if(!real || v!==real){ bindFail(); return; }
    requestBind();                            // 码对了也只"请求接管"，不自己认定绑定成功
  }""", """  async function confirmCode(){
    if(lockLeft()>0){ $('err').textContent='尝试次数过多，请 '+lockLeft()+' 秒后再试'; return; }
    var v=codeValue();
    if(v.length!==6){ $('err').textContent='请输入 6 位数字'; return; }
    try{
      var r=await REAL.bind(v);                // 真实后端：统一错误文案，不区分码不存在/冷却中
      if(r.state==='bound'){ onBound(r.userId); return; }
      requestBind(r.requestId, r.expiresAt);   // pending：轮询 /devices/me 等控制台批准
    }catch(e){ bindFail(); }
  }""")

    # ── 3. 等待批准 → 轮询 GET /devices/me，直到 bound 才 showContent ──
    patch("request-bind", """  function requestBind(){
    $('err').textContent='';
    $('bindwait').hidden=false;
    $('go').disabled=true;
    bwLeft=60; $('bwLeft').textContent=bwLeft;
    post({kind:'bindRequest', deviceId:deviceId(), label:'教室屏幕', ts:Date.now()});
    clearInterval(bwTimer);
    bwTimer=setInterval(function(){
      bwLeft--;
      $('bwLeft').textContent=Math.max(0,bwLeft);
      if(bwLeft<=0){
        clearBindWait();
        $('err').textContent='等待超时：请在控制台点「允许接管」后重试';
      }
    },1000);
  }""", """  function requestBind(requestId, expiresAt){
    $('err').textContent='';
    $('bindwait').hidden=false;
    $('go').disabled=true;
    bwLeft=Math.max(1, Math.min(60, Math.floor((expiresAt||Date.now()/1000+60)-Date.now()/1000)));
    $('bwLeft').textContent=bwLeft;
    var poll=setInterval(async function(){
      try{
        var me=await REAL.api('GET','/devices/me');
        if(me.state==='bound'){ clearInterval(poll); clearBindWait(); onBound(me.userId); return; }
        if(me.state==='unbound' || bwLeft<=0){ clearInterval(poll); clearBindWait();
          $('err').textContent='等待超时：请在控制台点「允许接管」后重试'; return; }
      }catch(e){}
    },1500);
    clearInterval(bwTimer);
    bwTimer=setInterval(function(){
      bwLeft--;
      $('bwLeft').textContent=Math.max(0,bwLeft);
      if(bwLeft<=0){
        clearInterval(poll); clearBindWait();
        $('err').textContent='等待超时：请在控制台点「允许接管」后重试';
      }
    },1000);
  }
  function onBound(userId){
    clearBindWait(); BOUND=true; ME=ME||{}; ME.userId=userId;
    showContent();
    REAL.connect();                            // 进入实时通道；未配置则显示原因，不假连
    sys('已接管', false, 1600);
  }""")

    # ── 4. deviceId 来自桥接层的 cds.deviceId ──
    patch("device-id", """  function deviceId(){
    try{
      var id=LS.getItem('cds.v1128.deviceId');
      if(!id){ id='dev_'+Math.random().toString(36).slice(2,8); LS.setItem('cds.v1128.deviceId', id); }
      return id;
    }catch(e){ return 'dev_local'; }
  }""", """  function deviceId(){ return REAL.deviceId || ''; }   // 真实 deviceId（持久化于 cds.deviceId）""")

    # ── 5. post()：不再 BroadcastChannel，改为带 dev/sig 的上行 ──
    patch("post-uplink", "  function post(msg){ try{ if(BC) BC.postMessage(msg); }catch(e){} }", """  function post(msg){
    if(!msg) return;
    if(msg.kind==='presence') REAL.presence();
    else if(msg.kind==='ackBound') REAL.stateReport();
    else if(msg.kind==='unbound') REAL.release();
    else if(msg.kind==='rebind') REAL.rebind(msg.code);
  }""")

    # ── 6. hello → MQTT device.hello（REST 降级由桥接层完成）──
    patch("hello", """  var gotSnapshot=false;
  function hello(){
    gotSnapshot=false;
    post({kind:'hello', deviceId:deviceId()});
    setTimeout(function(){
      if(!gotSnapshot) sys('未收到控制台的画面：投屏端不保存内容，请确认控制台在线', true, 3200);
    }, 1600);
  }""", """  var gotSnapshot=false;
  function hello(){
    gotSnapshot=false;
    REAL.hello('boot');
    setTimeout(function(){
      if(!gotSnapshot && REAL.channelReady()) sys('未收到服务端画面：投屏端不保存内容，请确认控制台在线且通道已配置', true, 4200);
    }, 2400);
  }""")

    # ── 7. render 门禁：未绑定不渲染任何内容态（fail-closed）──
    patch("render-guard", """  function render(){
    if(LS.getItem('cds.bound')===null) return;""", """  function render(){
    if(!BOUND) return;   // 未绑定不渲染内容态""")

    # ── 8. 下行：把 type 翻译后的 kind 喂给原型 handle() ──
    patch("downlink", "  if(BC) BC.onmessage=function(ev){ handle(ev.data); };", """  if(BC) BC.onmessage=function(ev){ handle(ev.data); };   // 生产 BC=null，此行不生效
  REAL.onCommand(function(d){ if(d && d.kind) handle(d); });
  REAL.onNotice(function(text,bad){ sys(text, !!bad, bad?6000:2200); });""")

    # ── 9. 删除 localStorage 内容态通道 ──
    patch("local-poll", """  // 无 BroadcastChannel 时（file:// 等）用 localStorage 顶替
  var lastT=0;
  setInterval(function(){
    try{
      var raw=LS.getItem('cds.v1128.last'); if(!raw) return;
      var o=JSON.parse(raw); if(o && o.t>lastT){ lastT=o.t; handle(o.msg); }
    }catch(e){}
  }, 420);""", """  // 生产禁用 localStorage 内容态通道：所有内容只由 MQTT 下行驱动（契约 §8.9）""")

    # ── 10. 心跳 → 真实 presence ──
    patch("presence", """  setInterval(function(){
    if(LS.getItem('cds.bound')===null) return;
    post({kind:'presence', deviceId:deviceId()});
    try{ LS.setItem('cds.v1128.presence', String(Date.now())); }catch(e){}
  }, 2000);""", """  setInterval(function(){
    if(!BOUND) return;
    REAL.presence();
  }, 2000);""")

    # ── 11. 自解绑 ──
    patch("self-release", """      try{ LS.removeItem('cds.bound'); }catch(e){}
      post({kind:'unbound'}); showEntry(); sys('已解除接管，请输码', false, 2500);""", """      BOUND=false; ME=null;
      post({kind:'unbound'}); showEntry(); sys('已解除接管，请输码', false, 2500);""")

    # ── 12. bindAllowed ──
    patch("bind-allowed", """    if(d.kind==='bindAllowed' && d.deviceId===deviceId()){
      clearBindWait();
      $('err').textContent='';
      try{ LS.setItem('cds.bound','1'); }catch(e){}
      showContent();""", """    if(d.kind==='bindAllowed' && (!d.deviceId || d.deviceId===deviceId())){
      clearBindWait();
      $('err').textContent='';
      BOUND=true; ME=ME||{}; ME.userId=d.userId||ME.userId;
      showContent();
      REAL.connect();""")

    # ── 13. bindState revoked ──
    patch("bind-revoked", """    if(d.kind==='bindState' && d.state==='revoked'){
      try{ LS.removeItem('cds.bound'); }catch(e){}
      showEntry();""", """    if(d.kind==='bindState' && d.state==='revoked'){
      BOUND=false; ME=null;
      showEntry();""")

    # ── 14. 三击改码 → 真实 release + bind ──
    patch("rebind", """      var cur=LS.getItem('cds.v1128.code');
      if(cur===v){ $('rerr').textContent='这就是当前控制码，屏幕已经连着这台控制端'; return; }
      try{ LS.setItem('cds.v1128.code', v); LS.setItem('cds.bound','1'); }catch(e){}
      // 切换控制端：屏上内容一律清回待机，避免残留上一台控制端的歌/文章/板书
      S.scene='standby';
      S.music.playing=false; S.music.pos=0; S.music.stage='bg';
      S.article.cast=false; S.cast.active=false;
      rbClose(); showContent();
      post({kind:'rebind', code:v, deviceId:deviceId()});
      sys('已切换到新的控制端', false, 2200);""", """      // 切换控制端：先自解绑，再用新码走真实 POST /devices/bind
      S.scene='standby';
      S.music.playing=false; S.music.pos=0; S.music.stage='bg';
      S.article.cast=false; S.cast.active=false;
      rbClose(); showEntry();
      post({kind:'rebind', code:v, deviceId:deviceId()});
      sys('正在请求接管新控制台，请在控制台点「允许接管」', false, 2600);""")

    # ── 15. 删除演示歌词种子：无真实歌词时不显示假内容 ──
    patch("lyrics-const", """  var LYRICS = ['宇宙广阔无垠','我心灵得安宁','如海洋般深沉','主恩典够我用','我安然躺卧',
    '他使我灵魂苏醒','引我走义路','我虽行过死荫幽谷','也不怕遭害','因你与我同在',
    '你的杖你的竿','都安慰我','在我敌人面前','你为我摆设筵席','你用油膏了我的头',
    '使我的福杯满溢','我一生一世','必有恩惠慈爱随着我','我且要住在','耶和华的殿中',
    '直到永远','哈利路亚','赞美主名','阿们'];""", """  var LYRICS = window.__CDS_LYRICS__ || [];   // 演示歌词种子已移除，真实歌词只由下行注入""")
    patch("lyrics-seed", "  S.music.ly=seedLy(S.music.dur);", "  S.music.ly=null;   // 无真实歌词时不渲染假内容")
    patch("lyrics-render", "        var L=S.music.ly||seedLy(dur);", "        var L=S.music.ly||[];")
    patch("lyrics-longest", "    var n=1, L=S.music.ly||seedLy(S.music.dur);", "    var n=1, L=S.music.ly||[];")
    patch("lyrics-cur", "    var L=S.music.ly||seedLy(S.music.dur), pos=S.music.pos||0, k=0;", "    var L=S.music.ly||[], pos=S.music.pos||0, k=0;")

    # ── 16. pageMap 上报改为带 dev/sig 的 state.report ──
    patch("page-map", """    if(!BC || !out.length) return;""", """    if(!out.length) return;""")
    patch("page-map-send", """    BC.postMessage({kind:'pageMap', src:'display', unit:'section',""", """    if(REAL.onLocal) REAL.onLocal({kind:'pageMap', src:'display', unit:'section',""")

    # ── 17. 启动：真实身份 + 绑定态，无演示深链/假内容 ──
    patch("boot", """  // ── 演示深链 ──
  (function(){
    var m=/[?&]scene=(standby|music|article|cast)/.exec(location.search);
    try{ if(!LS.getItem('cds.bound') && /[?&]bound=1/.test(location.search)) LS.setItem('cds.bound','1'); }catch(e){}
    if(LS.getItem('cds.bound')!==null) showContent();
    if(m){
      S.scene=m[1];
      if(S.scene==='article' && !S.article.sections.length){
        S.article.sections=(VERSES[23]).map(function(v){ return {sn:v[0],text:v[1]}; });
        S.article.title='诗篇 23 章';
      }
      if(S.scene==='cast' && !S.cast.text) S.cast.text='耶和华是我的牧者\\n我必不致缺乏\\n他使我躺卧在青草地上';
      try{ LS.setItem('cds.bound','1'); }catch(e){}
      showContent();
    }
    if(/[?&]blank=1/.test(location.search)){ S.standby={mode:'blank',bg:{kind:'black'}}; }
    if(/[?&]theme=day/.test(location.search)) setTheme('day');
    if(/[?&]theme=night/.test(location.search)) setTheme('night');
    if(LS.getItem('cds.bound')!==null){ showContent(); hello(); }
    else inputs[0].focus();
  })();""", """  // ── 启动：真实设备身份 + 绑定状态（无深链注入、无假内容）──
  (async function(){
    var me=null;
    try{ me=await REAL.ready; }
    catch(e){ sys('设备初始化失败：'+((e&&e.message)||e), true, 0); return; }
    ME=me||null;
    if(!ME || !ME.deviceId){ sys('设备身份未就绪，无法进入实时通道', true, 0); return; }
    if(ME.state==='bound'){
      BOUND=true; showContent();
      REAL.connect();                      // realtime=null 时不连、不假连
      if(!REAL.channelReady()) sys('实时通道未配置：'+(ME.realtimeReason||'未知原因')+'，屏端保持待机且不渲染旧内容', true, 0);
    } else {
      showEntry(); inputs[0].focus();
      if(ME.realtimeReason) sys('实时通道未配置：'+ME.realtimeReason, true, 0);
    }
  })();""")

    for name, old, new, count in patches:
        script = apply(script, name, old, new, count)

    # 只给最外层 IIFE 加 catch：原型内部还有别的 `(function(){...})();`，不能误伤。
    head_part, sep, tail = script.rpartition("})();\n")
    if not sep:
        raise SystemExit("[build-real-display] outer IIFE closing not found")
    script = head_part + "})().catch(function(e){ if(window.console) console.error('[cds] display init failed', e); });\n"

    OUT_SCRIPT.write_text(script, encoding="utf-8")

    page = (head
            + '<script>window.__CDS_ROLE__="display";</script>\n'
            + '<script type="module" src="/src/device-bridge.js"></script>\n'
            + '<script type="module" src="/src/display.js"></script>\n'
            + '</body>\n</html>\n')
    OUT_PAGE.write_text(page, encoding="utf-8")

    print(f"[build-real-display] OK: {len(patches)} patches applied")
    print(f"  display.js   {len(script.splitlines())} lines")
    print(f"  display.html {len(page.splitlines())} lines (prototype CSS/DOM verbatim)")


if __name__ == "__main__":
    main()

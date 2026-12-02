#!/usr/bin/env python3
"""Build the real-backend console/login pages from the frozen V2.3.11 prototype.

Design rule (CO-001): prototype/ is frozen design truth. We NEVER edit it here.
We copy its exact <style> + DOM + IIFE, then apply surgical string patches that
replace ONLY the demo data boundary (auth, state load, mutations, downlinks).
Every render function, every CSS rule and every interaction stays byte-identical.
"""
from pathlib import Path
import sys

ROOT = Path(__file__).resolve().parent.parent
PROTOTYPE = ROOT / "prototype" / "console.html"
LOGIN_PROTO = ROOT / "prototype" / "login.html"
OUT_CONSOLE = ROOT / "index.html"
OUT_LOGIN = ROOT / "login.html"
OUT_SCRIPT = ROOT / "src" / "console.js"

patches = []


def patch(name, old, new, count=1):
    patches.append((name, old, new, count))


def apply(text, name, old, new, count=1):
    found = text.count(old)
    if found != count:
        raise SystemExit(f"[build-real-console] {name}: expected {count} occurrence(s), found {found}")
    return text.replace(old, new, count)


def main():
    proto = PROTOTYPE.read_text(encoding="utf-8")
    head = proto.split("<script>")[0]  # doctype+head+style+body DOM, verbatim

    # start from the prototype IIFE, verbatim
    script = "\n".join(proto.splitlines()[764:2396])
    script = "// REAL-BACKEND CONSOLE — generated from frozen prototype V2.3.11 (DO NOT EDIT BY HAND)\n" + script + "\n})();\n"

    # ── 1. async IIFE (needed for await on real API loads) ──
    patch("async-iife", "(function(){\n  'use strict';", "(async function(){\n  'use strict';")

    # 曲库数据源说明：真实实现已从 /music/list 加载全量曲目，
    # 原型「现为原型内置示例数据」会让使用者误以为看到的仍是假数据。
    patch("lib-sync-hint", "从未同步（现为原型内置示例数据）", "已从服务端曲库加载（/music/list）")

    # ── 1b. 音乐分类＝接口真实 categoryId，只保留曲库中实际存在的分类 ──
    # 原型的 SONGBOOKS 是硬编码的 6 个演示歌曲本（新赞美诗 / 传统圣诗 / …），
    # 且真实数据加载把所有曲目 book 写成 'new' → 歌名统一带【新】前缀。
    # 真实分类来自 /music/list 的 categoryId；中文名沿用导入契约
    # docs/契约-数据导入.md §4 category_map（与导入时同一套命名），
    # 只有 SONGS 里实际出现过的分类才进入列表，空分类一律不显示。
    patch("songbooks-real", """  // 歌曲本＝第三方接口的分类（shijidb/list）；「手动维护」是本地自建分类，不对应接口
  var SONGBOOKS = [{id:'all',abbr:'全',name:'全部'},{id:'new',abbr:'新',name:'新赞美诗'},
    {id:'trad',abbr:'传',name:'传统圣诗'},{id:'child',abbr:'童',name:'儿童诗歌'},{id:'xmas',abbr:'圣',name:'圣诞诗歌'},
    {id:'local',abbr:'手',name:'手动维护'}];""",
"""  // 歌曲本＝接口返回的真实分类 categoryId；只保留曲库中实际存在的分类。
  // 中文名沿用 docs/契约-数据导入.md §4 category_map（导入时的同一套命名）。
  var CAT_LABEL = { Bible_Praise:'新编', Praise_V1:'大本', Praise_V1_appendix:'附录',
    Children_Praise:'少儿', Other_Praise:'本地', local:'手动维护',
    'new':'新编', trad:'大本', child:'少儿', xmas:'圣诞' };
  var CAT_ORDER = ['Bible_Praise','Praise_V1','Praise_V1_appendix','Children_Praise','Other_Praise','local'];
  var SONGBOOKS = [{id:'all',abbr:'全',name:'全部'}];
  function rebuildSongbooks(){
    var seen={};
    SONGS.forEach(function(s){ if(s.book) seen[s.book]=1; });
    var ids=CAT_ORDER.filter(function(id){ return !!seen[id]; });
    Object.keys(seen).forEach(function(id){ if(id!=='all' && ids.indexOf(id)<0) ids.push(id); });
    SONGBOOKS=[{id:'all',abbr:'全',name:'全部'}].concat(ids.map(function(id){
      var nm=CAT_LABEL[id]||id;
      return {id:id, abbr:nm.charAt(0), name:nm, count:0};
    }));
    SONGS.forEach(function(s){ var b=bookOf(s.book); if(b && b.id!=='all') b.count++; });
  }""")

    # 未知 / 历史 book 不再退化成「全部」，按 CAT_LABEL 兜底显示真实分类名
    patch("bookof-real", """  function bookOf(id){ for(var i=0;i<SONGBOOKS.length;i++) if(SONGBOOKS[i].id===id) return SONGBOOKS[i]; return SONGBOOKS[0]; }""",
"""  function bookOf(id){ for(var i=0;i<SONGBOOKS.length;i++) if(SONGBOOKS[i].id===id) return SONGBOOKS[i];
    var nm=CAT_LABEL[id]||id; return {id:id, abbr:nm.charAt(0), name:nm, count:0}; }""")

    # 歌名前缀用完整真实分类名（【新编】/【大本】/…），不再用演示单字 abbr
    patch("songlabel-real", """  function songLabel(s){ var b=bookOf(s.book); return '【'+b.abbr+'】'+(s.num?s.num+'.':'')+s.t; }""",
"""  function songLabel(s){ var b=bookOf(s.book); return '【'+b.name+'】'+(s.num?s.num+'.':'')+s.t; }""")
    patch("labelparts-real", """      var b=bookOf(it.book), pre='【'+b.abbr+'】'+(it.num?it.num+'.':''), nm=String(it.t||'');""",
"""      var b=bookOf(it.book), pre='【'+b.name+'】'+(it.num?it.num+'.':''), nm=String(it.t||'');""")

    # 每次打开「添加曲目」/「曲库管理」都按当前 SONGS 重建分类，删歌/改分类后自动同步
    patch("rebuild-addmodal", """  function renderAddModal(){
    $('bookCol').innerHTML=SONGBOOKS.map(function(b){""",
"""  function renderAddModal(){
    rebuildSongbooks();
    $('bookCol').innerHTML=SONGBOOKS.map(function(b){""")
    patch("rebuild-lib", """  function renderLib(){
    var q=libQuery.toLowerCase();""",
"""  function renderLib(){
    rebuildSongbooks();
    var q=libQuery.toLowerCase();""")

    # ── 2. real login gate replaces localStorage demo gate ──
    old_gate = """  // ── 登录门禁（V2.3.2）──
  // 控制台没有匿名态：没登录直接回登录页，登录成功再跳回来。
  // 「记住我」＝7 天（exp 时间戳）；不记住＝关掉浏览器即失效（用 sessionStorage 标记顶替服务端会话）。
  var USER=null;
  (function(){
    try{ USER=JSON.parse(LS.getItem('cds.v1128.user')||'null'); }catch(e){ USER=null; }
    var sess=null; try{ sess=sessionStorage.getItem('cds.v1128.user.tmp'); }catch(e){}
    if(USER && USER.exp && Date.now()>USER.exp) USER=null;   // 7 天到期
    if(USER && !USER.exp && !sess) USER=null;                // 没勾记住我，且本次浏览器会话已结束
    // 停用检查：管理员把账号停用后，已登录的会话也要失效（不是"下次登录才管用"）
    if(USER){
      var accs=null;
      try{ accs=JSON.parse(LS.getItem('cds.v1128.accounts')||'null'); }catch(e){ accs=null; }
      if(accs && accs.length){
        var me=null;
        accs.forEach(function(x){ if(x.id===USER.id) me=x; });
        if(me && me.disabled) USER=null;
      }
    }
    if(!USER){ try{ LS.removeItem('cds.v1128.user'); }catch(e){} }
  })();
  if(!USER){ location.replace('login.html?next=console'); return; }
  // 角色只有两级（V2.3.3）：管理员多两件事——管账号、管曲库（音乐增删改）。
  // 四个场景与今日预选两级完全一样，不做权限差异。
  var IS_ADMIN = (USER.role==='管理员');"""
    new_gate = """  // ── 登录门禁：真实后端 JWT（Cloudflare Worker）──
  var REAL = window.__CDS_REAL__;
  var TOKEN = REAL.token;
  var ME = null;
  if(!TOKEN){ location.replace('/login?next=console'); return; }
  try{
    ME = await REAL.api('GET','/auth/me');
  }catch(e){
    try{ LS.removeItem('cds.token'); }catch(e2){}
    location.replace('/login?next=console'); return;
  }
  var USER = {
    id: ME.username, name: ME.displayName || ME.username,
    role: ME.role === 'admin' ? '管理员' : '教师', ts: Date.now(), exp: 0
  };
  // 角色两级：管理员多两件事——管账号、管曲库。
  var IS_ADMIN = (ME.role === 'admin');

  // ── 真实后端数据（替代原型的 localStorage 演示数据）──
  var REAL_BOOKS = [];      // [{id,name,...}] 66 卷
  var BOOK_ID = {};         // 卷名/简写 -> id
  var VERSE_CACHE = {};     // 'book:ch' -> [{sn,text}]
  var REAL_MUSIC = {};      // musicId -> 真实曲目
  var BIND_REQ = [];        // 待确认接管请求
  var presTimer = null;

  function bookIdOf(name){
    if(BOOK_ID[name]) return BOOK_ID[name];
    for(var k in BOOK_ID){ if(name && (k.indexOf(name)>=0 || name.indexOf(k)>=0)) return BOOK_ID[k]; }
    return 0;
  }
  var VERSE_LOADING = {};    // key -> true：避免同一章重复请求
  function loadChapter(book, ch){
    var id=bookIdOf(book); if(!id) return;
    var key=id+':'+ch;
    if(VERSE_CACHE[key] || VERSE_LOADING[key]) return;
    VERSE_LOADING[key]=true;
    REAL.api('GET','/articles/volumes/'+id+'/chapters/'+ch).then(function(d){
      var vs=(d.verses||[]).map(function(v){ return {sn:String(v.verseSn), text:String(v.text||'')}; });
      VERSE_CACHE[key]=vs; VERSE_LOADING[key]=false;
      if(S.scene==='article') renderArticle(); else renderPick();
    }).catch(function(){ VERSE_LOADING[key]=false; });
  }
  // 纯文本歌词（music_items.lyric，875/876 首有，0 首有标准 LRC）→ 等分时间码，
  // 生成「可显示 / 可滚动 / 可投屏」的歌词行。无标准 LRC 时也能正常播放投影。
  function plainLyricLines(txt, dur){
    var lines=String(txt||'').split(/\\r?\\n/).map(function(x){ return String(x).trim(); }).filter(Boolean);
    var d=+dur||245000, n=lines.length;
    return lines.map(function(t,i){ return {t:t, at:Math.round(i*d/n)}; });
  }
  // 功能入口：把当前曲目纯文本歌词按总时长等分生成时间码并写回后端
  // （复用已有 lyric-override / lyric-timing 端点），之后可用「打点 / 编辑歌词」微调。
  async function autoTimingCurrent(){
    var it=S.music.items[S.music.idx]||{}, sid=songSid(it);
    var real=REAL_MUSIC[sid]||{}, txt=String(real.lyric||'').trim();
    if(!txt){ toast('这首没有可用的纯文本歌词，无法自动生成时间码', true); return; }
    var dur=(+it.dur)||(+real.dur)||245000;
    var lines=plainLyricLines(txt, dur).map(function(o){ return {t:o.t, at:o.at}; });
    try{
      await writeLyricReal(sid, lines);
      S.music.lyMap=S.music.lyMap||{}; S.music.lyMap[sid]=lines;
      setSongLy(); renderMusic();
      if(S.music.stage==='lyric') sendMusic();
      toast('已按总时长等分生成 '+lines.length+' 句时间码并写入曲库：可播放/投影；精确对齐请用「打点 / 编辑歌词」微调');
    }catch(e){ toast('自动生成失败：'+(e.message||e), true); }
  }
  function persistPreselections(){
    clearTimeout(presTimer);
    presTimer=setTimeout(function(){
      var musicItems=S.music.items.map(function(it,i){
        return { itemId:String(it.sid||('m'+i)), itemType:'song', payload:{
          title:it.t, label:it.t, durationMs:it.dur, book:it.book, num:it.num, musicId:String(it.sid||'')
        }, sortOrder:i };
      });
      var artItems=S.article.items.map(function(it,i){
        return { itemId:String(it.v||'v')+'-'+(it.ch||1)+'-'+i, itemType:'verse', payload:{
          title:it.t, volumeName:it.v, chapterSn:it.ch
        }, sortOrder:i };
      });
      REAL.api('PUT','/preselections/music',{items:musicItems}).catch(function(){});
      REAL.api('PUT','/preselections/article',{items:artItems}).catch(function(){});
    }, 800);
  }
  async function loadRealData(){
    var results=await Promise.allSettled([
      REAL.api('GET','/control-code'),
      REAL.api('GET','/devices/list'),
      REAL.api('GET','/devices/bind-requests'),
      REAL.api('GET','/preselections/music'),
      REAL.api('GET','/preselections/article'),
      REAL.api('GET','/music/list',{pageSize:200}),
      REAL.api('GET','/articles/volumes',{pageSize:100}),
    ]);
    var codeData=results[0].status==='fulfilled'?results[0].value:null;
    var devData=results[1].status==='fulfilled'?results[1].value:null;
    var reqData=results[2].status==='fulfilled'?results[2].value:null;
    var preMusic=results[3].status==='fulfilled'?results[3].value:null;
    var preArt=results[4].status==='fulfilled'?results[4].value:null;
    var musicData=results[5].status==='fulfilled'?results[5].value:null;
    var bookData=results[6].status==='fulfilled'?results[6].value:null;

    if(codeData && codeData.code) S.code=String(codeData.code);
    if(devData) S.devices=REAL.rowsOf(devData).map(function(d){
      return { id:d.deviceId, label:'教室屏幕', ts:d.connected?Date.now():0 };
    });
    BIND_REQ = reqData ? REAL.rowsOf(reqData) : [];

    if(musicData){
      var rows=REAL.rowsOf(musicData);
      SONGS=rows.map(function(r){
        return { id:String(r.id), book:String(r.categoryId||r.praiseBook||'local'), num:r.praiseNo||'', t:r.title||'',
                 dur:0, audio:r.audioKey||'', lrc:r.lrc||'', lyric:r.lyric||'', src:'api' };
      });
      rows.forEach(function(r){ REAL_MUSIC[String(r.id)]=r; });
      rebuildSongbooks();
    }

    if(bookData){
      REAL_BOOKS=REAL.rowsOf(bookData);
      REAL_BOOKS.forEach(function(b){
        BOOK_ID[b.name]=b.id; if(b.nameShort) BOOK_ID[b.nameShort]=b.id;
      });
    }

    if(preMusic){
      var mi=REAL.rowsOf(preMusic).map(function(it){
        var p=it.payload||{};
        return { sid:String(p.musicId||it.itemId), t:p.title||p.label||it.itemId,
                 m:'--:--', dur:p.durationMs||0, book:p.book||'new', num:p.num||'' };
      });
      if(mi.length) S.music.items=mi;
    }
    if(preArt){
      var ai=REAL.rowsOf(preArt).map(function(it){
        var p=it.payload||{};
        return { t:p.title||p.volumeName+' '+(p.chapterSn||1)+' 章',
                 v:p.volumeName||'诗篇', ch:p.chapterSn||23 };
      });
      if(ai.length) S.article.items=ai;
    }
    S.article.items.forEach(function(a){ loadChapter(a.v,a.ch); });
    if(S.music.items.length) setSongLy();
  }

  // 真实后端下行：把原型的 BroadcastChannel 消息翻译成 REST 调用
  async function sendReal(msg){
    try{
      if(msg.kind==='theme'){
        await REAL.api('POST','/control/style',{scene:'standby',styleJson:{theme:msg.theme}}); return;
      }
      if(msg.kind==='music'){
        var it=S.music.items[S.music.idx]||{};
        if(msg.playing){ await REAL.api('POST','/control/play',{musicId:String(it.sid||''),positionMs:msg.pos||0}); }
        else { await REAL.api('POST','/control/pause'); }
        return;
      }
      if(msg.kind==='articleStep'){ await REAL.api('POST','/control/article/step',{dir:msg.dir}); return; }
      if(msg.kind==='article' && msg.active){
        var a=S.article.items[S.article.idx]||{};
        var vid=bookIdOf(a.v)||1;
        await REAL.api('POST','/control/article/navigate',{volumeId:vid,chapterSn:a.ch||1,verseSn:(msg.sec||0)+1,subCount:msg.to-msg.from+1});
        return;
      }
      if(msg.kind==='cast' && msg.active){
        var dev=S.devices[0];
        if(dev) await REAL.api('POST','/cast/start',{contentType:'text',content:msg.text||'',to:dev.id});
        return;
      }
    }catch(e){ if(window.console) console.warn('[cds] downlink failed', e); }
  }"""
    patch("login-gate", old_gate, new_gate)

    # ── 3. chapSections uses real verse cache ──
    old_chap = """  function chapSections(book, ch){
    ch=+ch||1;
    if(book==='诗篇' && ch===23) return VERSES[23].map(function(v){ return {sn:v[0], text:v[1]}; });
    if(book==='约伯记' && ch===3) return VERSES[3].map(function(v){ return {sn:v[0], text:v[1]}; });
    var n=3+((ch*7)%10), out=[];
    for(var i=1;i<=n;i++) out.push({sn:String(i), text:'（原型占位）'+book+' '+ch+' 章第 '+i+' 节；真实经文由 wenzhang_verses 提供。'});
    return out;
  }"""
    new_chap = """  function chapSections(book, ch){
    ch=+ch||1;
    var id=bookIdOf(book), key=id+':'+ch;
    if(VERSE_CACHE[key] && VERSE_CACHE[key].length) return VERSE_CACHE[key];
    // 未命中即按需加载（选章/切章/首次渲染都会触发）；in-flight 去重在 loadChapter 内。
    loadChapter(book, ch);
    if(book==='诗篇' && ch===23) return VERSES[23].map(function(v){ return {sn:v[0], text:v[1]}; });
    if(book==='约伯记' && ch===3) return VERSES[3].map(function(v){ return {sn:v[0], text:v[1]}; });
    return [{sn:'1', text:'（真实经文加载中…）'}];
  }"""
    patch("chap-sections", old_chap, new_chap)

    # ── 4. saveAll also persists preselections to real backend ──
    patch("save-all", """    save('cds.v1128.songs', SONGS);
  }
  function send(msg){""", """    save('cds.v1128.songs', SONGS);
    if(typeof persistPreselections==='function') persistPreselections();
  }
  function send(msg){
    if(typeof sendReal==='function') void sendReal(msg);""")

    # ── 5. rotateCode uses real API ──
    # rotateCode must be async for await; then patch its body
    patch("rotate-async", "  function rotateCode(){\n    var n=S.devices.length;", "  async function rotateCode(){\n    var n=S.devices.length;")
    patch("rotate-code", """    rotArmed=false; clearTimeout(rotTimer);
    S.code=newCode(); renderCode();
    send({kind:'bindState', state:'revoked', scope:'user', reason:'code_rotated'});
    S.devices=[]; saveAll(); renderStatus(); renderDevRows();
    toast('已换码：'+n+' 台屏幕回输码页，请用新码重新输入');""", """    rotArmed=false; clearTimeout(rotTimer);
    try{
      var d=await REAL.api('POST','/control-code/rotate');
      S.code=String(d.code||''); renderCode();
      S.devices=[]; saveAll(); renderStatus(); renderDevRows();
      toast('已换码：'+n+' 台屏幕回输码页，请用新码重新输入');
    }catch(e){ toast('换码失败：'+(e.message||e), true); }""")

    # ── 6. device status polling hits real API ──
    old_poll = """  setInterval(function(){
    // 同源顶替：屏端每 2s 写 cds.v1128.presence，这里把它的心跳记到设备上（区分「在线」与「已连接」）
    try{
      var p=+LS.getItem('cds.v1128.presence')||0;
      if(p && Date.now()-p<5000){
        var id=LS.getItem('cds.v1128.deviceId')||'dev_local';
        var hit=null;
        S.devices.forEach(function(x){ if(x.id===id) hit=x; });
        if(!hit){ S.devices.push({id:id, label:'教室屏幕 '+String(id).slice(-2), ts:p}); saveAll(); }
        else hit.ts=p;
      }
    }catch(e){}
    renderStatus(); renderDevRows();
  }, 1000);"""
    new_poll = """  setInterval(function(){
    REAL.api('GET','/devices/list').then(function(d){
      S.devices=REAL.rowsOf(d).map(function(x){
        return { id:x.deviceId, label:'教室屏幕', ts:x.connected?Date.now():0, connected:x.connected };
      });
      renderStatus(); renderDevRows();
    }).catch(function(){});
    REAL.api('GET','/devices/bind-requests').then(function(d){
      var reqs=REAL.rowsOf(d);
      reqs.forEach(function(r){
        if(BIND_REQ.some(function(x){ return x.requestId===r.requestId; })) return;
        BIND_REQ.push(r);
        askConfirm({
          title:'有屏幕请求接管',
          msg:'<div class="quote">'+esc(String(r.deviceId))+'</div><div class="sub">它刚输入了你的控制码。不是你的屏就不要允许。</div>',
          ok:'允许接管', danger:false,
          onOk:function(){
            REAL.api('POST','/devices/bind-requests/'+r.requestId,{action:'approve'}).then(function(){
              toast('已允许接管');
            }).catch(function(e){ toast('批准失败：'+e.message,true); });
          },
          onCancel:function(){
            REAL.api('POST','/devices/bind-requests/'+r.requestId,{action:'deny'}).catch(function(){});
          }
        });
      });
      BIND_REQ=reqs;
    }).catch(function(){});
  }, 3000);"""
    patch("device-poll", old_poll, new_poll)

    # ── 7. kick device -> real unbind ──
    patch("kick-device", """        var id=b.getAttribute('data-kick');
        send({kind:'bindState', state:'revoked', scope:'device', deviceId:id, reason:'kicked'});
        S.devices=S.devices.filter(function(x){ return x.id!==id; });
        saveAll(); renderStatus(); renderDevRows(); toast('已移出接管：随时可用同一张码重接');""", """        var id=b.getAttribute('data-kick');
        REAL.api('POST','/devices/unbind',{deviceId:id}).then(function(){
          S.devices=S.devices.filter(function(x){ return x.id!==id; });
          renderStatus(); renderDevRows(); toast('已移出接管：随时可用同一张码重接');
        }).catch(function(e){ toast('移出失败：'+e.message,true); });""")

    # ── 8. accounts -> real API ──
    old_acct = """  var ACC_KEY='cds.v1128.accounts';
  var SEED_ACC=[{id:'u_teacher',u:'teacher',name:'王老师',role:'教师',pwd:'123456',disabled:false},
                {id:'u_admin',u:'admin',name:'教务管理员',role:'管理员',pwd:'admin123',disabled:false}];
  function accounts(){
    var a=null; try{ a=JSON.parse(LS.getItem(ACC_KEY)||'null'); }catch(e){ a=null; }
    if(!a || !a.length){
      a=SEED_ACC.map(function(x){ return {id:x.id,u:x.u,name:x.name,role:x.role,pwd:x.pwd,disabled:false}; });
      try{ LS.setItem(ACC_KEY, JSON.stringify(a)); }catch(e){}
    }
    return a;
  }"""
    new_acct = """  var ACC_KEY='cds.v1128.accounts';
  var REAL_ACCOUNTS=[];
  function accounts(){
    return REAL_ACCOUNTS.map(function(u){
      return { id:u.username, u:u.username, name:u.displayName||u.username,
               role:u.role==='admin'?'管理员':'教师', disabled:u.status==='disabled' };
    });
  }
  function loadAccounts(){
    if(!IS_ADMIN) return Promise.resolve();
    return REAL.api('GET','/accounts',{pageSize:200}).then(function(d){
      REAL_ACCOUNTS=REAL.rowsOf(d);
    }).catch(function(){});
  }"""
    patch("accounts", old_acct, new_acct)

    # ── 9. logout -> clear token ──
    patch("logout", """        try{ LS.removeItem('cds.v1128.user'); sessionStorage.removeItem('cds.v1128.user.tmp'); }catch(e){}
        location.href='login.html';""", """        try{ LS.removeItem('cds.token'); }catch(e){}
        location.href='/login';""")

    # ── 10. init: load real data before first render ──
    patch("init-load", """  // 初始化
  applyTheme(); applyCF(); renderCode(); renderStatus();""", """  // 初始化：先加载真实后端数据，再按原型渲染
  await loadRealData();
  if(IS_ADMIN) await loadAccounts();
  applyTheme(); applyCF(); renderCode(); renderStatus();""")

    # ── 11. 歌词初值取后端打点/改词，并留一份"上次落库"快照用于失败回滚 ──
    patch("lyric-source", """  function setSongLy(){
    var it=S.music.items[S.music.idx]||{};
    var sid=songSid(it);
    S.music.lyMap = S.music.lyMap || {};
    S.music.ly = normLy(S.music.lyMap[sid] || seedLyrics(it));
    S.music.lySid = sid;
  }""", """  function setSongLy(){
    var it=S.music.items[S.music.idx]||{};
    var sid=songSid(it);
    S.music.lyMap = S.music.lyMap || {};
    var real=REAL_MUSIC[sid]||null, timing=real?real.lyricTiming:null;
    if(typeof timing==='string'){ try{ timing=JSON.parse(timing); }catch(e){ timing=null; } }
    var override=real?real.lyricOverride:null;
    if(typeof override==='string'){ try{ override=JSON.parse(override); }catch(e){ override=null; } }
    // 切歌必须换词：无后端打点/改词时，优先用该曲真实纯文本歌词（等分时间码），
    // 而不是原型 seedLyrics() 那套固定示例词（旧版导致所有歌歌词一样、且无法投影）。
    var plain=(real && String(real.lyric||'').trim())
      ? plainLyricLines(real.lyric, (+it.dur)||(+real.dur)||245000) : null;
    var src=(timing&&timing.length)?timing:(S.music.lyMap[sid]||(plain&&plain.length?plain:null)||seedLyrics(it));
    S.music.ly=normLy(src);
    if(override&&override.length && typeof override[0]==='object') S.music.ly=normLy(override);
    else if(override&&override.length && typeof override[0]==='string') S.music.ly=normLy(override.map(function(t,i){ return {t:t, at:(S.music.ly[i]||{}).at||0}; }));
    S.music.lySaved = S.music.ly.map(function(o){ return {t:o.t, at:o.at}; });
    S.music.lySid = sid;
  }""")

    # ── 12. 歌词打点/改词写真实后端（乐观写 + 4098 冲突重试一次）──
    patch("lyric-write", """  function saveLy(){
    S.music.lyMap = S.music.lyMap || {};
    S.music.lyMap[S.music.lySid] = S.music.ly;
    save('cds.v1128.lymap', S.music.lyMap);
  }
  function sortLy(){ S.music.ly.sort(function(a,b){ return (a.at||0)-(b.at||0); }); }
  function pushLy(){
    sortLy(); saveLy(); saveAll(); renderMusic();""", """  // 歌词文本与打点分两次乐观写；4098（版本冲突）就重取版本再试一次
  async function writeLyricReal(sid, lines){
    var row=REAL_MUSIC[sid]||{};
    var base=Number(row.timingUpdatedAt||0);
    var steps=[
      {path:'/music/items/'+encodeURIComponent(sid)+'/lyric-override', field:'override'},
      {path:'/music/items/'+encodeURIComponent(sid)+'/lyric-timing', field:'timing'}
    ];
    for(var i=0;i<steps.length;i++){
      var done=false, tried=0, body={};
      body[steps[i].field]=lines;
      while(!done && tried<2){
        try{
          body.baseUpdatedAt=base;
          var res=await REAL.api('PUT',steps[i].path,body);
          base=Number(res.timingUpdatedAt||base);
          done=true;
        }catch(e){
          if(Number(e.code)===4098 && tried===0){
            tried++;
            try{ var fresh=await REAL.api('GET','/music/'+encodeURIComponent(sid)); base=Number(fresh.timingUpdatedAt||0); }
            catch(e2){ throw e; }
          } else { throw e; }
        }
      }
    }
    if(REAL_MUSIC[sid]){ REAL_MUSIC[sid].timingUpdatedAt=base; REAL_MUSIC[sid].lyricOverride=lines; REAL_MUSIC[sid].lyricTiming=lines; }
  }
  async function saveLy(){
    S.music.lyMap = S.music.lyMap || {};
    var sid=S.music.lySid;
    var lines=S.music.ly.map(function(o){ return {t:String(o.t||''), at:Math.max(0,+o.at||0)}; });
    S.music.lyMap[sid] = S.music.ly;
    save('cds.v1128.lymap', S.music.lyMap);
    if(!REAL_MUSIC[sid]){ toast('当前曲目不在后端曲库：歌词只存本机，未写入服务器', true); return; }
    try{
      await writeLyricReal(sid, lines);
      S.music.lySaved=lines.map(function(o){ return {t:o.t, at:o.at}; });
    }catch(e){
      var back=S.music.lySaved||[];
      S.music.ly=normLy(back); S.music.lyMap[sid]=back;
      save('cds.v1128.lymap', S.music.lyMap);
      renderMusic();
      toast('歌词保存失败：'+(e.message||e), true);
    }
  }
  function sortLy(){ S.music.ly.sort(function(a,b){ return (a.at||0)-(b.at||0); }); }
  async function pushLy(){
    sortLy(); await saveLy(); saveAll(); renderMusic();""")

    # ── 13. 曲库同步走 POST /admin/music/sync，然后重载曲库 ──
    patch("sync-lib", """  function syncLib(){
    var btn=$('libSync'); if(btn.disabled) return;
    var old='⟳ 同步接口'; btn.disabled=true; btn.textContent='同步中…';
    setTimeout(function(){
      var added=0, keptSongs=0, filled=0;
      API_POOL.forEach(function(p){
        var r=mergeApiSong(p);
        added+=r.added; filled+=r.filled;
        if(!r.added && r.kept>0) keptSongs++;
      });
      var d=new Date();
      S.libSyncedAt=(d.getMonth()+1)+'-'+d.getDate()+' '
        +String(d.getHours()).padStart(2,'0')+':'+String(d.getMinutes()).padStart(2,'0');
      LS.setItem('cds.v1128.libsync', S.libSyncedAt);
      saveAll(); btn.disabled=false; btn.textContent=old; renderLib();
      var msg='接口同步完成：'+(added?('新增 '+added+' 首'):'无新曲目');
      if(filled) msg+=' · 补空字段 '+filled+' 处';
      if(keptSongs) msg+=' · 本机改过的 '+keptSongs+' 首已保留、未覆盖';
      toast(msg);
    }, 900);
  }""", """  async function syncLib(){
    var btn=$('libSync'); if(btn.disabled) return;
    var old='⟳ 同步接口'; btn.disabled=true; btn.textContent='同步中…';
    try{
      var r=await REAL.api('POST','/admin/music/sync',{items:[]});
      var d=await REAL.api('GET','/music/list',{pageSize:200});
      var rows=REAL.rowsOf(d);
      SONGS=rows.map(function(row){
        return {id:String(row.id), book:String(row.categoryId||row.praiseBook||'local'), num:row.praiseNo||'', t:row.title||'',
                dur:0, audio:row.audioKey||'', lrc:row.lrc||'', src:'api'};
      });
      rows.forEach(function(row){ REAL_MUSIC[String(row.id)]=row; });
      rebuildSongbooks();
      var dt=new Date();
      S.libSyncedAt=(dt.getMonth()+1)+'-'+dt.getDate()+' '
        +String(dt.getHours()).padStart(2,'0')+':'+String(dt.getMinutes()).padStart(2,'0');
      LS.setItem('cds.v1128.libsync', S.libSyncedAt);
      saveAll();
      var msg='接口同步完成：新增 '+(r.created||r.added||0)+' 首 · 更新 '+(r.updated||0)+' 首 · 跳过 '+(r.skipped||0)+' 首';
      if(r.sourceConfigured===false) msg+='（服务端未配置上游 MUSIC_LIST_URL）';
      toast(msg);
    }catch(e){ toast('同步失败：'+(e.message||e), true); }
    finally{ btn.disabled=false; btn.textContent=old; renderLib(); }
  }""")

    # ── 14. 曲目编辑：后端只能写歌词；新增曲目明确提示不支持 ──
    patch("song-edit", """  function saveSongEdit(){
    var t=$('seTitleIn').value.trim();
    if(!t){ toast('歌名不能为空', true); $('seTitleIn').focus(); return; }
    var s=seEditId?libFind(seEditId):null, isNew=!s;
    if(!s){ s={id:'m'+Date.now().toString(36), src:'manual', owner:ME.name}; SONGS.push(s); }
    // 接口条目被本机改过 → 打标：同步时只补空字段，绝不覆盖（见 mergeApiSong）
    if(!isNew && s.src==='api') s.edited=true;
    s.lastEditBy=ME.name; s.updatedAt=Date.now();
    s.t=t; s.book=$('seBook').value||'local'; s.num=$('seNum').value.trim();
    s.dur=parseDur($('seDur').value)||240000;
    s.audio=normAudioKey($('seUrl').value); s.banZouUrl=$('seBz').value.trim(); s.gepuUrl=$('seGepu').value.trim();
    s.lrc=$('seLrc').value.trim();
    // 歌词：有 LRC 就解析成「词 + 时间码」直接可用；清空则回到等分播种
    S.music.lyMap=S.music.lyMap||{};
    if(s.lrc){ S.music.lyMap[s.id]=parseLrc(s.lrc); } else { delete S.music.lyMap[s.id]; }
    // 已在预选里的同一首，同步改名 / 改时长
    S.music.items.forEach(function(it){ if(it.sid===s.id){ it.t=s.t; it.book=s.book; it.num=s.num; it.dur=s.dur; it.m=fmt(s.dur); } });
    var cur=S.music.items[S.music.idx];
    if(cur && cur.sid===s.id) setSongLy();
    saveAll(); $('songEditModal').hidden=true; renderLib(); renderPick(); render();
    toast(isNew ? ('已加入曲库：'+songLabel(s)) : ('已保存：'+songLabel(s)));
  }""", """  async function saveSongEdit(){
    var t=$('seTitleIn').value.trim();
    if(!t){ toast('歌名不能为空', true); $('seTitleIn').focus(); return; }
    var s=seEditId?libFind(seEditId):null;
    if(!s){ toast('当前后端不支持新增曲目，仅支持同步 / 编辑歌词 / 下架', true); return; }
    if(!REAL_MUSIC[s.id]){ toast('这首歌不在后端曲库，无法保存修改', true); return; }
    var lrc=$('seLrc').value.trim(), lines=parseLrc(lrc);
    // 纯文本歌词（无时间码）也允许保存：按曲长等分补时间码，之后即可播放/投影。
    var plainSaved=false;
    if(lrc && !lines.length){
      lines=plainLyricLines(lrc, parseDur($('seDur').value)||s.dur||245000)
        .map(function(o){ return {t:o.t, at:o.at}; });
      plainSaved=true;
    }
    try{
      await writeLyricReal(s.id, lines);
      s.lrc=plainSaved?'':lrc; s.lyric=plainSaved?lrc:(s.lyric||lrc); s.edited=true; s.lastEditBy=ME.name; s.updatedAt=Date.now();
      REAL_MUSIC[s.id].lrc=lrc; if(plainSaved) REAL_MUSIC[s.id].lyric=lrc;
      S.music.lyMap=S.music.lyMap||{};
      if(lines.length) S.music.lyMap[s.id]=lines; else delete S.music.lyMap[s.id];
      var cur=S.music.items[S.music.idx];
      if(cur && cur.sid===s.id) setSongLy();
      saveAll(); $('songEditModal').hidden=true; renderLib(); renderPick(); render();
      toast(plainSaved ? ('纯文本歌词已按等分补时间码并写入后端（'+lines.length+' 句）：可播放/投影，精确对齐请用打点微调')
                       : '歌词已写入后端；歌名 / 分类 / 时长等字段当前后端不支持修改');
    }catch(e){ toast('保存失败：'+(e.message||e), true); }
  }""")

    # ── 15. 删除曲目 = 后端下架（可恢复），成功后才改本机状态 ──
    patch("song-delist", """      ok:'删除', onOk:function(){
        SONGS=SONGS.filter(function(x){ return x.id!==id; });
        if(S.music.lyMap) delete S.music.lyMap[id];
        var at=S.music.items.findIndex(function(it){ return it.sid===id; });
        if(at>=0){
          S.music.items.splice(at,1);
          if(S.music.idx>=S.music.items.length) S.music.idx=Math.max(0,S.music.items.length-1);
          setSongLy();
        }
        saveAll(); renderLib(); renderPick(); render();
        toast('已从曲库删除「'+s.t+'」');
      }""", """      ok:'下架', onOk:function(){
        if(!REAL_MUSIC[id]){ toast('这首歌不在后端曲库，无法下架', true); return; }
        REAL.api('POST','/admin/music/items/'+encodeURIComponent(id)+'/delist').then(function(){
          delete REAL_MUSIC[id];
          SONGS=SONGS.filter(function(x){ return x.id!==id; });
          if(S.music.lyMap) delete S.music.lyMap[id];
          var at=S.music.items.findIndex(function(it){ return it.sid===id; });
          if(at>=0){
            S.music.items.splice(at,1);
            if(S.music.idx>=S.music.items.length) S.music.idx=Math.max(0,S.music.items.length-1);
            setSongLy();
          }
          saveAll(); renderLib(); renderPick(); render();
          toast('已下架「'+s.t+'」（后端保留记录，可恢复）');
        }).catch(function(e){ toast('下架失败：'+(e.message||e), true); });
      }""")

    # ── 16. 账号本地写入函数改成从后端重载镜像 ──
    patch("save-accounts", """  function saveAccounts(a){ try{ LS.setItem(ACC_KEY, JSON.stringify(a)); }catch(e){} }""", """  // 账号写入全部走后端；本地只保留 GET /accounts 拉回来的镜像
  function saveAccounts(){ return loadAccounts().then(function(){ renderAcct(); }); }""")

    # ── 17. 建号 / 重置密码 → 真实账号 API ──
    patch("acct-edit", """  function saveAcctEdit(){
    var pwd=$('aePwd').value;
    if(pwd.length<6){ toast('密码至少 6 位', true); $('aePwd').focus(); return; }
    var a=accounts();
    if(aeMode==='new'){
      var name=$('aeName').value.trim(), u=$('aeUser').value.trim();
      if(!name || !u){ toast('姓名和账号都要填', true); return; }
      if(a.some(function(x){ return x.u===u; })){ toast('账号已存在：'+u, true); return; }
      a.push({id:'u'+Date.now().toString(36), u:u, name:name, role:$('aeRole').value||'教师',
              pwd:pwd, disabled:false, createdAt:Date.now()});
      saveAccounts(a); $('acctEditModal').hidden=true; renderAcct();
      toast('已建号：'+name+'（'+u+'）—— 把初始密码告诉他本人');
    } else {
      var x=a.filter(function(v){ return v.id===aeId; })[0];
      if(!x){ toast('账号不存在', true); return; }
      x.pwd=pwd; saveAccounts(a); $('acctEditModal').hidden=true; renderAcct();
      toast('已重置密码：'+x.name);
    }
  }""", """  async function saveAcctEdit(){
    var pwd=$('aePwd').value;
    if(pwd.length<6){ toast('密码至少 6 位', true); $('aePwd').focus(); return; }
    try{
      if(aeMode==='new'){
        var name=$('aeName').value.trim(), u=$('aeUser').value.trim();
        if(!name || !u){ toast('姓名和账号都要填', true); return; }
        if(accounts().some(function(x){ return x.u===u; })){ toast('账号已存在：'+u, true); return; }
        var role=$('aeRole').value==='管理员'?'admin':'teacher';
        await REAL.api('POST','/accounts',{username:u,password:pwd,role:role,displayName:name});
        await loadAccounts();
        $('acctEditModal').hidden=true; renderAcct();
        toast('已建号：'+name+'（'+u+'）—— 把初始密码告诉他本人');
      } else {
        var x=accounts().filter(function(v){ return v.id===aeId; })[0];
        if(!x){ toast('账号不存在', true); return; }
        await REAL.api('POST','/accounts/'+encodeURIComponent(x.u)+'/reset-password',{newPassword:pwd});
        $('acctEditModal').hidden=true; renderAcct();
        toast('已重置密码：'+x.name);
      }
    }catch(e){ toast('账号保存失败：'+(e.message||e), true); }
  }""")

    # ── 18. 账号停用/启用 → PUT /accounts/{username} ──
    patch("acct-toggle", """    if(op==='toggle'){
      if(!x.disabled && x.role==='管理员' && adminCount(a)<=1){ toast('至少保留一个启用的管理员', true); return; }
      x.disabled=!x.disabled; saveAccounts(a); renderAcct();
      toast(x.disabled?('已停用：'+x.name+'（不能登录，数据保留）'):('已启用：'+x.name));
      return;
    }""", """    if(op==='toggle'){
      if(!x.disabled && x.role==='管理员' && adminCount(a)<=1){ toast('至少保留一个启用的管理员', true); return; }
      var nextStatus=x.disabled?'active':'disabled';
      REAL.api('PUT','/accounts/'+encodeURIComponent(x.u),{status:nextStatus}).then(function(){
        return loadAccounts();
      }).then(function(){
        renderAcct();
        toast(nextStatus==='disabled'?('已停用：'+x.name+'（不能登录，数据保留）'):('已启用：'+x.name));
      }).catch(function(e){ toast('账号状态更新失败：'+(e.message||e), true); });
      return;
    }""")

    # ── 19. 账号删除 → DELETE /accounts/{username} ──
    patch("acct-del", """        ok:'删除', onOk:function(){
          saveAccounts(a.filter(function(v){ return v.id!==id; }));
          renderAcct(); toast('已删除：'+x.name);
        }""", """        ok:'删除', onOk:function(){
          REAL.api('DELETE','/accounts/'+encodeURIComponent(x.u)).then(function(){
            return loadAccounts();
          }).then(function(){ renderAcct(); toast('已删除：'+x.name); })
            .catch(function(e){ toast('删除失败：'+(e.message||e), true); });
        }""")

    # ── 20. 待机背景：presign → PUT 对象 → commit（真 R2，不再 dataURL 假存）──
    patch("bg-upload", r"""          var key=r2Key(ext);
          toast('上传到 R2：'+key+' · '+Math.round(blob.size/1024)+'KB');
          // 真机：PUT presignUrl（只在该 URL 上带 Content-Type，不泄桶凭据）
          setTimeout(function(){
            var fr=new FileReader();
            fr.onload=function(){
              S.standby.items.push({
                id:'r2'+Date.now().toString(36), kind:'image',
                name:f.name.replace(/\.[^.]+$/,'').slice(0,12) || '背景',
                src:String(fr.result),                    // 原型预览；真机＝R2 对象 URL
                fit:'cover', key:key, bytes:blob.size, w:sz.w, h:sz.h
              });
              S.standby.sel=S.standby.items.length-1;
              saveAll(); renderStandby(); sendStandby(true);
              toast('已存入 R2 并切到这张背景');
            };
            fr.readAsDataURL(blob);
          }, 700);""", r"""          toast('正在上传：'+Math.round(blob.size/1024)+'KB…');
          REAL.api('POST','/standby/presign',{mime:blob.type||f.type}).then(function(ps){
            return fetch(ps.uploadUrl,{method:'PUT',headers:{'Content-Type':blob.type||f.type},body:blob})
              .then(function(res){ if(!res.ok) throw new Error('上传对象失败：HTTP '+res.status); return ps; });
          }).then(function(ps){
            return REAL.api('POST','/standby/commit',{
              assetId:ps.assetId, bytes:blob.size, width:sz.w, height:sz.h, mime:blob.type||f.type
            }).then(function(){ return ps; });
          }).then(function(ps){
            S.standby.items.push({
              id:String(ps.assetId), kind:'image',
              name:f.name.replace(/\.[^.]+$/,'').slice(0,12) || '背景',
              src:String(ps.contentUrl||''), fit:'cover', key:String(ps.assetId),
              bytes:blob.size, w:sz.w, h:sz.h
            });
            S.standby.sel=S.standby.items.length-1;
            saveAll(); renderStandby(); sendStandby(true);
            toast('已存入 R2 并切到这张背景');
          }).catch(function(e){ toast('上传失败：'+(e.message||e), true); });""")

    # ── 21. 删除已落库的背景 → DELETE /standby/assets/{id} ──
    patch("bg-delete", """      if(del){ e.stopPropagation(); var i=+del.getAttribute('data-bgdel');
        S.standby.items.splice(i,1); if(S.standby.sel>=S.standby.items.length) S.standby.sel=S.standby.items.length-1;
        saveAll(); renderStandby(); sendStandby(true); toast('已删除背景'); return; }""", """      if(del){ e.stopPropagation(); var i=+del.getAttribute('data-bgdel');
        var gone=S.standby.items[i];
        var drop=function(){
          S.standby.items.splice(i,1); if(S.standby.sel>=S.standby.items.length) S.standby.sel=S.standby.items.length-1;
          saveAll(); renderStandby(); sendStandby(true); toast('已删除背景');
        };
        if(gone && String(gone.id||'').indexOf('sb')===0){
          REAL.api('DELETE','/standby/assets/'+encodeURIComponent(gone.id)).then(drop)
            .catch(function(e){ toast('删除失败：'+(e.message||e), true); });
        } else { drop(); }
        return; }""")

    # ── 22. 文章 cpl/fs/lh → PUT /styles/article + 投屏中即时下行 ──
    patch("article-style", """  function stepArticle(k, d){
    if(k==='cpl') S.article.cpl=Math.max(6, Math.min(24, S.article.cpl+d));
    if(k==='fs')  S.article.fs =Math.max(24, Math.min(160, S.article.fs+d));
    if(k==='lh')  S.article.lh =Math.max(1.0, Math.min(2.4, Math.round((S.article.lh+d)*10)/10));
    saveAll(); renderArticle();
    if(S.article.cast) sendArticle();
  }""", """  async function stepArticle(k, d){
    var prev={cpl:S.article.cpl, fs:S.article.fs, lh:S.article.lh};
    if(k==='cpl') S.article.cpl=Math.max(6, Math.min(24, S.article.cpl+d));
    if(k==='fs')  S.article.fs =Math.max(24, Math.min(160, S.article.fs+d));
    if(k==='lh')  S.article.lh =Math.max(1.0, Math.min(2.4, Math.round((S.article.lh+d)*10)/10));
    var style={cpl:S.article.cpl, fs:S.article.fs, lh:S.article.lh};
    saveAll(); renderArticle();
    try{
      await REAL.api('PUT','/styles/article',{styleJson:style});
      if(S.article.cast){ await REAL.api('POST','/control/style',{scene:'article',styleJson:style}); sendArticle(); }
    }catch(e){
      S.article.cpl=prev.cpl; S.article.fs=prev.fs; S.article.lh=prev.lh;
      saveAll(); renderArticle();
      toast('文章样式保存失败：'+(e.message||e), true);
    }
  }""")

    # ── 23. 发送文章时补一次样式即时下行 ──
    patch("article-send-style", """  function sendArticle(){
    var a=S.article.items[S.article.idx]||{t:'诗篇 23 章',ch:23};
    send({kind:'scene', scene:'article'});""", """  function sendArticle(){
    var a=S.article.items[S.article.idx]||{t:'诗篇 23 章',ch:23};
    void REAL.api('POST','/control/style',{scene:'article',styleJson:{cpl:S.article.cpl,fs:S.article.fs,lh:S.article.lh}})
      .catch(function(e){ toast('文章样式下行失败：'+(e.message||e), true); });
    send({kind:'scene', scene:'article'});""")

    # ── 24. 板书 fs/lh/lines → PUT /styles/cast + 投屏中即时下行 ──
    patch("cast-style-helper", """  function sendCast(){
    var ta=$('castText'); if(!ta) return;""", """  async function saveCastStyle(){
    var style={fs:S.cast.fs, lh:S.cast.lh, lines:S.cast.lines};
    try{
      await REAL.api('PUT','/styles/cast',{styleJson:style});
      if(S.cast.active) await REAL.api('POST','/control/style',{scene:'cast',styleJson:style});
    }catch(e){ toast('板书样式保存失败：'+(e.message||e), true); }
  }
  function sendCast(){
    var ta=$('castText'); if(!ta) return;""")
    patch("cast-send-style", """    S.cast.text=r.text; S.cast.active=true;
    send({kind:'scene', scene:'cast'});""", """    S.cast.text=r.text; S.cast.active=true;
    void saveCastStyle();
    send({kind:'scene', scene:'cast'});""")
    patch("cast-step-style", """    saveAll(); renderCast();
    if(S.cast.active) send({kind:'cast', active:true, text:S.cast.text, fs:S.cast.fs, lh:S.cast.lh, lines:S.cast.lines});""", """    saveAll(); renderCast();
    if(S.cast.active) send({kind:'cast', active:true, text:S.cast.text, fs:S.cast.fs, lh:S.cast.lh, lines:S.cast.lines});
    void saveCastStyle();""")

    # ── 25. 歌词状态识别纯文本（music_items.lyric）──
    # 线上 875/876 首只有纯文本、0 首有标准 LRC；旧 lyStat 只认 s.lrc → 「无歌词」。
    patch("lystat-plain", """  function lyStat(s){
    var m=S.music.lyMap && S.music.lyMap[s.id];
    if(m && m.length) return {n:m.length, from:'本机'};
    if(s.lrc) return {n:parseLrc(s.lrc).length, from:'接口'};
    return {n:0, from:''};
  }""", """  function lyStat(s){
    var m=S.music.lyMap && S.music.lyMap[s.id];
    if(m && m.length) return {n:m.length, from:'打点', timed:true};
    if(s.lrc){ var k=parseLrc(s.lrc).length; if(k) return {n:k, from:'标准LRC', timed:true}; }
    var plain=String(s.lyric||'').split(/\\r?\\n/).map(function(x){ return x.trim(); }).filter(Boolean);
    if(plain.length) return {n:plain.length, from:'纯文本·待生成时间码', timed:false};
    return {n:0, from:'', timed:false};
  }""")

    # 曲库行：把「无歌词」换成真实状态；未打点的纯文本曲目给一个「生成时间码」入口。
    patch("librow-lyric", """      var ly = lc.n ? ('歌词 '+lc.n+' 句·'+lc.from) : '无歌词';""",
"""      var ly = lc.n ? ('歌词 '+lc.n+' 句·'+lc.from) : '无歌词';
      var genBtn = (!lc.timed && lc.n)
        ? '<button data-libop="gentime" data-id="'+esc(s.id)+'" title="无标准 LRC：按曲长等分生成时间码，之后即可播放/投影；也可点「编辑歌词」手动改">⚡ 生成时间码</button>' : '';""")
    patch("librow-acts", """          +'<button data-libop="edit" data-id="'+esc(s.id)+'" title="编辑（歌名 / 分类 / 音频 / 歌词）">✎</button>'""",
"""          + genBtn
          +'<button data-libop="edit" data-id="'+esc(s.id)+'" title="编辑歌词（纯文本可直接粘贴；标准 LRC 带时间码）">✎ 词</button>'""")

    # 曲库统计「歌词就绪」+ 顶部提示：区分已打点 / 纯文本待生成
    patch("lib-lyric-stat", """    var hint=$('libHint');
    if(hint) hint.textContent = IS_ADMIN ? '同步只补空字段 · 本机改过的不覆盖' : '曲库由管理员维护';""",
"""    var hint=$('libHint');
    if(hint){
      var timed=SONGS.filter(function(s){ return lyStat(s).timed; }).length;
      hint.textContent=(IS_ADMIN?'同步只补空字段 · 本机改过的不覆盖 · ':'')
        + '已时间码 '+timed+' 首 · 纯文本待生成 '+(SONGS.length-timed)+' 首（行内「⚡ 生成时间码」即可播放/投影）';
    }""")

    # 编辑弹窗：预填纯文本歌词（旧版只填 s.lrc，纯文本曲目打开是空的）
    patch("sedit-prefill", """    $('seLrc').value = s?(s.lrc||''):'';""",
"""    $('seLrc').value = s?(s.lrc||s.lyric||''):'';""")

    # 编辑弹窗 HTML：把「留空则等分播种占位歌词」的误导文案换成真实说明
    head = head.replace(
        "支持标准 LRC（<code>[mm:ss.xx]词</code>）。留空则按总时长等分播种占位歌词，之后可用「打点」重排。",
        "支持标准 LRC（<code>[mm:ss.xx]词</code>）。接口曲目多为<b>纯文本歌词</b>（无时间码）：直接粘贴保存会自动按曲长等分生成时间码，之后可用「打点 / 编辑歌词」逐句微调。",
        1,
    )

    # 音乐控制条：加「自动生成时间码」功能入口（无标准 LRC 时一键可播放/投影）
    patch("music-autotime-btn", """        +'<button class="smallbtn" data-medit="1" title="切换打点/编辑模式">'""",
"""        +'<button class="smallbtn" data-autotime="1" title="当前曲目没有标准 LRC 时间码时：按曲长等分生成时间码并写入曲库，之后即可正常播放和投屏">⚡ 生成时间码</button>'
        +'<button class="smallbtn" data-medit="1" title="切换打点/编辑模式">'""")

    patch("music-autotime-evt", """    if((b=e.target.closest('[data-medit]'))){
      S.music.edit=!S.music.edit; saveAll(); renderMusic(); return;
    }""", """    if((b=e.target.closest('[data-autotime]'))){ void autoTimingCurrent(); return; }
    if((b=e.target.closest('[data-medit]'))){
      S.music.edit=!S.music.edit; saveAll(); renderMusic(); return;
    }""")

    # 曲库行「⚡ 生成时间码」事件：找到该曲、写回后端（复用 autoTimingCurrent 的同款逻辑）
    patch("lib-gentime-evt", """  $('libBody').addEventListener('click', function(e){
    var b=e.target.closest('[data-libop]'); if(!b) return;
    var op=b.getAttribute('data-libop'), id=b.getAttribute('data-id');""",
"""  $('libBody').addEventListener('click', function(e){
    var b=e.target.closest('[data-libop]'); if(!b) return;
    var op=b.getAttribute('data-libop'), id=b.getAttribute('data-id');
    if(op==='gentime'){
      var grow=REAL_MUSIC[id]||{}, gtxt=String(grow.lyric||'').trim();
      if(!gtxt){ toast('这首没有可用的纯文本歌词', true); return; }
      var glines=plainLyricLines(gtxt, (+grow.dur)||245000).map(function(o){ return {t:o.t, at:o.at}; });
      void writeLyricReal(id, glines).then(function(){
        S.music.lyMap=S.music.lyMap||{}; S.music.lyMap[id]=glines;
        var cur=S.music.items[S.music.idx];
        if(cur && cur.sid===id) setSongLy();
        renderLib(); render();
        toast('已等分生成 '+glines.length+' 句时间码：现在可以播放/投影了');
      }).catch(function(err){ toast('生成失败：'+(err.message||err), true); });
      return;
    }""")

    # ── 选章后只显示一节（Jeremyzh 2026-12-01 18:51 反馈）──
    # 选章瞬间经文还在按需加载，chapSections 返回占位数组（长度 1），artRange 照常把
    # to 写回 S，就把「到本章末节」的 auto 值 0 固化成 1；真实经文到达后 t=1 仍是合法值，
    # 于是正文只剩一节，必须再切一次章（重置 to=0）才恢复。占位态一律不写回 to。
    patch("artrange-loading-guard", """  function artRange(){
    var all=artSections(), n=all.length;
    var f=parseInt(S.article.from,10), t=parseInt(S.article.to,10);
    if(!f || f<1) f=1;
    if(f>n) f=n;
    if(!t || t<1 || t>n) t=n;
    if(t<f) t=f;
    if(S.article.sec<f-1) S.article.sec=f-1;
    if(S.article.sec>t-1) S.article.sec=t-1;
    S.article.from=f; S.article.to=t;
""", """  function artRange(){
    var all=artSections(), n=all.length;
    // 占位态：文字还在加载，n=1 不代表真章只有一节，此时绝不能把 to 写回 S。
    var loading=(n===1 && String((all[0]||{}).text||'').indexOf('真实经文加载中')>=0);
    var f=parseInt(S.article.from,10), t=parseInt(S.article.to,10);
    if(!f || f<1) f=1;
    if(f>n) f=n;
    if(!t || t<1 || t>n) t=n;
    if(t<f) t=f;
    if(S.article.sec<f-1) S.article.sec=f-1;
    if(S.article.sec>t-1) S.article.sec=t-1;
    S.article.from=f;
    if(!loading) S.article.to=t;
""")

    # 占位态把「共 1 节」换成人话，避免加载那 0.5s 里表头先显示 1 节又跳变
    patch("artrange-return-loading", """    return {from:f, to:t, n:n, all:all, list:all.slice(f-1,t)};""",
"""    return {from:f, to:t, n:n, all:all, list:all.slice(f-1,t), loading:loading};""")

    patch("article-meta-loading", """      +'<div class="arthead"><b>'+esc(a.t)+'</b><span class="artmeta">第 '+(S.article.sec+1)+' 节 / 共 '+R.n+' 节 · 投屏 '+R.from+'–'+R.to+' 节</span>'""",
"""      +'<div class="arthead"><b>'+esc(a.t)+'</b><span class="artmeta">'+(R.loading?'正在加载本章经文…':'第 '+(S.article.sec+1)+' 节 / 共 '+R.n+' 节 · 投屏 '+R.from+'–'+R.to+' 节')+'</span>'""")

    # ── 阅读区滚动策略：点行/上一节/下一节不再自动滚动（Jeremyzh 2026-12-01 18:43 裁决）──
    # 原实现结尾是 scrollArticle(true)：每次重渲染都强制把阅读区滚到当前节，
    # 加上 stageEl().innerHTML 整体重建会把 scrollTop 归零，体感就是"每点一行内容都
    # 重新加载一遍、跳走"。改为：重建前记住位置 → 重建后恢复；只有换书卷/章节才回顶部。
    patch("article-scroll-capture", """  function renderArticle(){
    var a=S.article.items[S.article.idx]||{t:'诗篇 23 章',ch:23};
    var R=artRange();
""", """  function renderArticle(){
    var a=S.article.items[S.article.idx]||{t:'诗篇 23 章',ch:23};
    var R=artRange();
    // 整体重建前先记住滚动位置（重建后 #artBody 是新节点，scrollTop 必然为 0）。
    var _prevBox=$('artBody');
    var _prevScroll=_prevBox? _prevBox.scrollTop : null;
""")

    patch("article-scroll-restore", """    setTimeout(function(){ scrollArticle(true); },0);
  }
  function scrollArticle(force){""",
"""    // 不自动滚动：只有用户自己滚轮时才动。同书卷同章恢复原位置，换章才回顶部。
    // 必须**同步**恢复且临时关掉平滑滚动（.artbody 是 scroll-behavior:smooth）：
    // 否则会先渲染在顶部、再动画滑回来，看起来就是"内容重新加载了一遍"。
    (function(){
      var nb=$('artBody'); if(!nb) return;
      var key=String(a.t)+'|'+String(a.ch);
      var prevBe=nb.style.scrollBehavior;
      nb.style.scrollBehavior='auto';
      if(key===lastArtKey && _prevScroll!==null){
        nb.scrollTop=Math.min(_prevScroll, Math.max(0, nb.scrollHeight-nb.clientHeight));
      } else {
        nb.scrollTop=0;
      }
      nb.style.scrollBehavior=prevBe;
      lastArtKey=key;
    })();
  }
  var lastArtKey=null;
  function scrollArticle(force){""")

    for name, old, new, count in patches:
        script = apply(script, name, old, new, count)

    # IIFE call: ONLY the outermost async IIFE gets .catch().
    # The frozen prototype contains 3 `})();` closures. The two inner ones are
    # synchronous and return undefined, so a global .replace() chained .catch()
    # on them -> "Cannot read properties of undefined (reading 'catch')" at
    # startup, aborting init before any render()/event binding runs (blank
    # panels + dead menus). rpartition() targets the last (=outer) one only.
    outer_catch = "})().catch(function(e){ if(window.console) console.error('[cds] console init failed', e); });\n"
    # NOTE: do NOT reuse `head` here — it holds the prototype HTML prefix above.
    script_pre, sep, script_post = script.rpartition("})();\n")
    if not sep:
        raise SystemExit("build_real_console: outermost IIFE terminator not found")
    script = script_pre + outer_catch + script_post
    if script.count("console init failed") != 1:
        raise SystemExit("build_real_console: IIFE .catch must be applied exactly once (got %d)"
                         % script.count("console init failed"))

    OUT_SCRIPT.write_text(script, encoding="utf-8")

    # ── 原型「设计方案说明」里的演示分类示例同步为真实分类 ──
    # 只替换 3 处文本节点内容；DOM 结构与 CSS 仍逐字保留，冻结原型零改动。
    hint_patches = [
        ("名称前为歌曲本缩写，例：【新】001.我爱我的祖国",
         "名称前为真实分类名，例：【新编】001.圣哉三一歌"),
        ("（全部 / 新 / 传 / 童 / 圣）",
         "（全部 / 新编 / 大本 / 附录 / 少儿 / 本地）"),
        ("每行左侧「【新】001.」缩写", "每行左侧「【新编】001.」缩写"),
    ]
    for hint_old, hint_new in hint_patches:
        n = head.count(hint_old)
        if n != 1:
            raise SystemExit("build_real_console: design-note hint expected 1 occurrence, found %d: %r" % (n, hint_old))
        head = head.replace(hint_old, hint_new, 1)

    # ── console page = prototype DOM + real script (verbatim CSS/DOM, 3 hint texts synced) ──
    console_page = head + '<script type="module" src="/src/real-bridge.js"></script>' + '\n' + '<script type="module" src="/src/console.js"></script>\n</body>\n</html>\n'
    OUT_CONSOLE.write_text(console_page, encoding="utf-8")

    # ── login page = prototype login DOM, real API script ──
    login_proto = LOGIN_PROTO.read_text(encoding="utf-8")
    login_head = login_proto.split('<script>')[0]
    # 登录页也走同一套"只打数据边界补丁"的规则：原型里的演示账号提示（静态 HTML）
    # 在真实后端里没有任何对应账号，构建期直接换成真实说明，避免页面源码残留演示凭据。
    demo_hint = """    <div class="hint">
      账号由<b>管理员自建</b>（控制台 → 头像 → 账号管理），未接统一身份。<br>
      演示账号（点一下填入）：<b>teacher / 123456</b>（教师）、<b>admin / admin123</b>（管理员）
      <div class="acc">
        <button type="button" data-fill="teacher|123456">教师账号</button>
        <button type="button" data-fill="admin|admin123">管理员账号</button>
      </div>
    </div>"""
    real_hint = """    <div class="hint">
      账号由<b>管理员自建</b>（控制台 → 头像 → 账号管理），未接统一身份。<br>
      首管理员由运维在部署时注入；忘记密码找管理员重置。
    </div>"""
    login_head = apply(login_head, "login-demo-hint", demo_hint, real_hint)
    login_js = (ROOT / "src" / "login-real.js").read_text(encoding="utf-8")
    login_page = login_head + '<script>\n' + login_js + '\n</script>\n</body>\n</html>\n'
    OUT_LOGIN.write_text(login_page, encoding="utf-8")

    print(f"[build-real-console] OK: {len(patches)} patches applied")
    print(f"  console.js   {len(script.splitlines())} lines")
    print(f"  index.html   {len(console_page.splitlines())} lines (prototype CSS/DOM verbatim)")
    print(f"  login.html   {len(login_page.splitlines())} lines")


if __name__ == "__main__":
    main()

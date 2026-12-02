// REAL-BACKEND DISPLAY — generated from frozen prototype V2.3.11 (DO NOT EDIT BY HAND)
(async function(){
  'use strict';
  var LS = window.localStorage;
  var BC = null;   // 生产不广播内容态：只走 MQTT/REST（契约 §8.9）
  var REAL = window.__CDS_DEVICE__;
  var BOUND = false;
  var ME = null;
  var $ = function(id){ return document.getElementById(id); };
  var DEBUG = /[?&]debug=1/.test(location.search);
  function esc(s){ return String(s).replace(/[&<>"]/g,function(c){return {'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;'}[c];}); }
  function fmt(ms){ var s=Math.max(0,Math.floor(ms/1000)); return String(Math.floor(s/60)).padStart(2,'0')+':'+String(s%60).padStart(2,'0'); }
  function sys(text,bad,ms){ var el=$('sys'); el.textContent=text; el.className='show'+(bad?' bad':'');
    clearTimeout(sys._t); if(ms) sys._t=setTimeout(function(){ el.className=''; },ms); }

  var LYRICS = window.__CDS_LYRICS__ || [];   // 演示歌词种子已移除，真实歌词只由下行注入
  // 歌词对象：{t 词, at 起始毫秒}；控制端会把逐句时间码一起发来（未打点则按等分兜底）
  function normLy(arr, dur){
    if(!arr || !arr.length) return null;
    var n=arr.length, d=dur||245000;
    return arr.map(function(o,i){
      return (typeof o==='string') ? {t:o, at:Math.round(i*d/n)} : {t:String(o.t||''), at:Math.max(0,+o.at||0)};
    }).sort(function(a,b){ return a.at-b.at; });
  }
  function seedLy(dur){
    var d=dur||245000, n=LYRICS.length;
    return LYRICS.map(function(t,i){ return {t:t, at:Math.round(i*d/n)}; });
  }
  var VERSES = {
    23:[['1','耶和华是我的牧者，我必不致缺乏。'],['2','他使我躺卧在青草地上，领我在可安歇的水边。'],['3','他使我的灵魂苏醒，为自己的名引导我走义路。'],['4','我虽然行过死荫的幽谷，也不怕遭害，因为你与我同在。'],['5','在我敌人面前，你为我摆设筵席；你用油膏了我的头，使我的福杯满溢。'],['6','我一生一世必有恩惠慈爱随着我，我且要住在耶和华的殿中，直到永远。']],
    3:[['1','此后，约伯开口咒诅自己的生日。'],['2','说：愿我生的那日和说怀了男胎的那夜都灭没。'],['3','愿那日变为黑暗；愿神不从上面寻找它。']]
  };

  // 注：这里刻意没有 load()/本地快照恢复——投屏端无状态，内容一律由控制台重放（见 hello()）

  // 原型经文样例：仅诗篇 23 / 约伯记 3 为真实文本，其余按章号生成占位节
  function chapSections(book, ch){
    ch=+ch||1;
    if(book==='诗篇' && ch===23) return VERSES[23].map(function(v){ return {sn:v[0], text:v[1]}; });
    if(book==='约伯记' && ch===3) return VERSES[3].map(function(v){ return {sn:v[0], text:v[1]}; });
    var n=3+((ch*7)%10), out=[];
    for(var i=1;i<=n;i++) out.push({sn:String(i), text:'（原型占位）'+book+' '+ch+' 章第 '+i+' 节；真实经文由 wenzhang_verses 提供。'});
    return out;
  }

  var S = {
    // V2.3：投屏端是**无状态页面** —— 主题、场景、曲目、经文、进度、字号全部不落盘，
    // 一律由控制台按「控制码 ↔ 屏幕」的绑定关系下发；本机只存 deviceId 与"已接管"标记。
    theme: 'night',
    scene: 'standby',
    standby: { mode:'theme', bg:{kind:'image', src:'', fit:'cover'} },
    music: { idx:0, playing:false, pos:0, dur:245000, title:'', label:'', fs:24, lyrics:LYRICS, at:0,
             ly:null, stage:'bg', lastStage:'', bg:null },
    article: { active:false, idx:0, sec:0, fromLine:0, title:'', sections:[], cpl:14, fs:72, lh:1.75 },
    cast: { active:false, text:'', fs:72, lh:1 }
  };
  // 只做"没收到指令时也别崩"的兜底：等宽歌词用于首帧占位，收到 music 指令即被真实歌词替换。
  // 注意这里**没有**从 localStorage 恢复控制台快照——那是控制台的事，屏端无权自己拿出来显示。
  S.music.ly=null;   // 无真实歌词时不渲染假内容

  function setTheme(t){
    S.theme = (t==='day'?'day':'night');
    document.body.className = S.theme;
    // 不落盘：主题也是控制台下发的场景样式，屏端不留记忆
  }
  setTheme(S.theme);

  // ── 绑定 / 输码 ──
  var inputs=[].slice.call(document.querySelectorAll('#digits input'));
  function codeValue(){ return inputs.map(function(i){ return i.value; }).join(''); }
  inputs.forEach(function(inp,i){
    inp.addEventListener('input', function(){
      inp.value=inp.value.replace(/\D/g,'').slice(0,1);
      if(inp.value && i<inputs.length-1) inputs[i+1].focus();
      if(codeValue().length===6) confirmCode();
    });
    inp.addEventListener('keydown', function(e){
      if(e.key==='Backspace' && !inp.value && i>0){ inputs[i-1].focus(); inputs[i-1].value=''; e.preventDefault(); }
      if(e.key==='Enter') confirmCode();
    });
    inp.addEventListener('paste', function(e){
      var t=(e.clipboardData||window.clipboardData).getData('text').replace(/\D/g,'').slice(0,6);
      if(t){ e.preventDefault(); t.split('').forEach(function(ch,k){ if(inputs[k]) inputs[k].value=ch; }); (inputs[Math.min(t.length,5)]||inputs[5]).focus(); }
    });
  });
  // ── 输码（V2.3.7：枚举防线 + 首次接管需控制端确认）──
  // 三层：① 本机连错 5 次锁 60 秒（防现场乱试，可清缓存绕过，故不算安全边界）
  //      ② 文案统一——不区分"码不存在 / 码冷却中"，不给攻击者反馈
  //      ③ 码对了也**不直接绑定**：等服务端（这里由控制台代演）确认
  var fails=0, lockUntil=0, lockTimer=null, bwTimer=null, bwLeft=60;
  function lockLeft(){ return Math.max(0, Math.ceil((lockUntil-Date.now())/1000)); }
  function startLock(){
    clearInterval(lockTimer);
    $('go').disabled=true;
    var tick=function(){
      var l=lockLeft();
      if(l<=0){
        clearInterval(lockTimer); $('go').disabled=false; fails=0;
        $('err').textContent='';
        return;
      }
      $('go').textContent='锁定中（'+l+'s）';
      $('err').textContent='尝试次数过多，请 '+l+' 秒后再试';
    };
    $('go').textContent='锁定中';
    tick(); lockTimer=setInterval(tick,500);
  }
  function bindFail(){
    fails++;
    if(fails>=5){ lockUntil=Date.now()+60000; startLock(); return; }
    $('err').textContent='控制码不对，或这台屏暂时不能接管';
  }
  function clearBindWait(){
    clearInterval(bwTimer); bwTimer=null;
    $('bindwait').hidden=true;
    $('go').disabled=false; $('go').textContent='确认';
  }
  function requestBind(requestId, expiresAt){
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
  }
  async function confirmCode(){
    if(lockLeft()>0){ $('err').textContent='尝试次数过多，请 '+lockLeft()+' 秒后再试'; return; }
    var v=codeValue();
    if(v.length!==6){ $('err').textContent='请输入 6 位数字'; return; }
    try{
      var r=await REAL.bind(v);                // 真实后端：统一错误文案，不区分码不存在/冷却中
      if(r.state==='bound'){ onBound(r.userId); return; }
      requestBind(r.requestId, r.expiresAt);   // pending：轮询 /devices/me 等控制台批准
    }catch(e){ bindFail(); }
  }
  $('go').addEventListener('click', confirmCode);
  $('bwCancel').addEventListener('click', function(){
    clearBindWait();
    try{ post({kind:'bindCancel', deviceId:deviceId()}); }catch(e){}
    $('err').textContent='已取消接管请求';
  });

  function deviceId(){ return REAL.deviceId || ''; }   // 真实 deviceId（持久化于 cds.deviceId）
  function showContent(){
    $('entry').hidden=true; $('content').hidden=false;
    $('exit-hot').hidden=false;
    render();
  }
  function showEntry(){
    $('entry').hidden=false; $('content').hidden=true; $('exit-hot').hidden=true;
    inputs.forEach(function(i){ i.value=''; }); inputs[0].focus();
  }

  function post(msg){
    if(!msg) return;
    if(msg.kind==='presence') REAL.presence();
    else if(msg.kind==='ackBound') REAL.stateReport();
    else if(msg.kind==='unbound') REAL.release();
    else if(msg.kind==='rebind') REAL.rebind(msg.code);
  }

  // ── 无状态握手（V2.3）──
  // 屏端不保存任何内容状态：刷新 / 重新接管 / 切换控制端之后，只发一个 hello，
  // 由控制台按绑定关系把「主题 + 场景 + 当前内容」整份重放过来。
  var gotSnapshot=false;
  function hello(){
    gotSnapshot=false;
    REAL.hello('boot');
    setTimeout(function(){
      if(!gotSnapshot && REAL.channelReady()) sys('未收到服务端画面：投屏端不保存内容，请确认控制台在线且通道已配置', true, 4200);
    }, 2400);
  }

  // ── 渲染 ──
  function render(){
    if(!BOUND) return;   // 未绑定不渲染内容态
    var c=$('content'), html='';
    if(S.scene==='standby'){
      if(S.standby.mode==='blank' || (S.standby.bg && S.standby.bg.kind==='black')){
        html='<div class="standby"><div class="black"></div></div>';   // 纯黑：不出现任何文字
      } else {
        var bg=S.standby.bg||{};
        var bgStyle = bg.src ? ('background-image:url(\''+bg.src+'\');background-size:'+(bg.fit==='contain'?'contain':'cover')+';') : '';
        html='<div class="standby"><div class="bgimg" style="'+bgStyle+'"></div><div class="scrim"></div>'
          +'<div class="idle"><div class="idlecard"><div class="room">主堂 · 显示终端</div>'
          +'<div class="clock" id="dclock">'+clockText()+'</div>'
          +'<div class="wait">等待控制台</div>'
          +'<div class="hint">换人操作：<b>连续三击屏幕</b> 直接输新码；或右下角长按 3 秒 → 二次确认 → 回输码页<br>双击＝全屏 / 还原</div></div></div></div>';
      }
      c.innerHTML=html;
    } else if(S.scene==='music'){
      var dur=S.music.dur||245000, fs=lyricFs(), cur=curLine();
      var stage=S.music.stage||'lyric';
      if(stage==='bg'){
        // 切歌后：投屏只显示当前「待机」选中的背景（无字、无卡）
        var bg=S.music.bg||{};
        var bs = bg.src ? ('background-image:url(\''+bg.src+'\');background-size:'+(bg.fit==='contain'?'contain':'cover')+';') : '';
        html = (bg.kind==='black')
          ? '<div class="standby"><div class="black"></div></div>'
          : '<div class="standby"><div class="bgimg" style="'+bs+'"></div><div class="scrim"></div></div>';
      } else if(stage==='title'){
        // 点控制端歌词标题：投屏出歌名卡
        var nm=S.music.label||S.music.title||'';
        var nf=Math.max(32, Math.min(Math.round(fs*1.2),
          Math.floor(((window.innerWidth||1920)*0.92)/Math.max(1,nm.length))));
        html='<div class="music titlecard"><div class="mcard">'
          +'<div class="name" style="font-size:'+nf+'px">'+esc(nm)+'</div>'
          +'<div class="sub2">准备好后点播放，歌名上滚进入歌词</div></div></div>'
          +'<div class="progress"><i id="pbar" style="width:0%"></i></div>';
      } else {
        var roll=(S.music.prevStage==='title');
        var L=S.music.ly||[];
        html='<div class="music'+(roll?' rolling':'')+'">'
          +(roll?'<div class="mroll"><div class="rt">'+esc(S.music.label||S.music.title||'')+'</div></div>':'')
          +'<div class="t">'+esc(S.music.title||'')+'</div>'
          +'<div class="sub">'+(S.music.playing?'正在播放':'已暂停')+'</div>'
          +'<div class="lyrics" id="lrc" style="--lyr-fs:'+fs+'px"><div class="track" id="ltrk">'
          +L.map(function(o,i){ return '<div class="lyric'+(i===cur?' cur':'')+'">'+esc(o.t)+'</div>'; }).join('')
          +'</div></div></div>'
          +'<div class="progress"><i id="pbar" style="width:'+Math.min(100,(S.music.pos/dur)*100).toFixed(1)+'%"></i></div>';
      }
      c.innerHTML=html;
      if(stage==='lyric') requestAnimationFrame(centerLyrics);
      // 动画播完再把 prevStage 归位（不依赖重绘）
      if(roll){ clearTimeout(S.music._rollT);
        S.music._rollT=setTimeout(function(){
          S.music.prevStage='lyric';
          var rl=document.querySelector('.mroll'), mu=document.querySelector('.music.rolling');
          if(mu) mu.classList.remove('rolling');
          if(rl) rl.remove();          // 兜底：动画时间线被冻结也不会留残影
        }, 1100); }
    } else if(S.scene==='article'){
      renderArticle(c);
    } else if(S.scene==='cast'){
      c.innerHTML='<div class="cast"><div class="paper" style="font-size:'+S.cast.fs+'px;line-height:'+S.cast.lh+'">'+esc(S.cast.text||'（板书内容）')+'</div></div>';
    }
    c.hidden=false; $('entry').hidden=true; $('exit-hot').hidden=false;
    if(DEBUG) $('dbg').className='show';
  }

  function clockText(){
    var n=new Date();
    return String(n.getHours()).padStart(2,'0')+':'+String(n.getMinutes()).padStart(2,'0');
  }
  setInterval(function(){ var e=$('dclock'); if(e) e.textContent=clockText(); }, 10000);

  // ── 歌词：只显示一屏行数，当前行居中 ──
  // 投屏歌词字号（甲-1）：F0 = 屏宽×0.92 ÷ 最长行字数；k = 0.55 + (控制端字号−20)/28×0.45
  function longestEm(){
    var n=1, L=S.music.ly||[];
    L.forEach(function(o){ var l=(o.t||'').length; if(l>n) n=l; });
    return n;
  }
  function baseLyricFs(){
    return Math.floor(((window.innerWidth||1920)*0.92)/longestEm());
  }
  function lyricFs(){
    var k=0.55+((Math.max(20,Math.min(48,(S.music.fs||24)))-20)/28)*0.45;
    return Math.max(32, Math.min(140, Math.round(baseLyricFs()*k)));
  }
  // 歌名卡改由 stage='title' 触发（控制端点标题）；不再按进度插播
  function curLine(){
    var L=S.music.ly||[], pos=S.music.pos||0, k=0;
    for(var i=0;i<L.length;i++){ if((L[i].at||0)<=pos) k=i; else break; }
    return Math.max(0, Math.min(Math.max(0,L.length-1), k));
  }
  function centerLyrics(){
    var box=$('lrc'), tr=$('ltrk'); if(!box||!tr) return;
    var cur=curLine();
    var kids=tr.children; if(!kids.length) return;
    var lh=kids[0].offsetHeight||1;
    // 只显示「整数个」一屏行数：半个字都不露（V2.2 §16.3）
    var n=Math.max(1, Math.floor(box.clientHeight/lh));
    var start=Math.max(0, Math.min(kids.length-n, cur-Math.floor(n/2)));
    for(var i=0;i<kids.length;i++){
      kids[i].style.display=(i>=start && i<start+n)?'':'none';
      kids[i].className='lyric'+(i===cur?' cur':'');
    }
    tr.style.transform='none';
  }

  // ── 文章：按投屏端容量分页，选中节必须在第一行 ──
  function charW(ch){ return ch.charCodeAt(0)<128?0.5:1; }
  function splitHang(text,c){
    var out=[],cur='',acc=0,lim=c;
    for(var i=0;i<text.length;i++){
      var w=charW(text.charAt(i));
      if(cur && acc+w>lim+1e-9){ out.push(cur); cur=''; acc=0; lim=c; }   // 齐左后续行也用满 c 字，不再少算 1 字
      cur+=text.charAt(i); acc+=w;
    }
    out.push(cur); return out;
  }
  function renderArticle(c){
    var a=S.article;
    c.innerHTML='<div class="article"><div class="head"><b>'+esc(a.title||'')+'</b><span id="pgInfo"></span></div>'
      +'<div class="body" id="artBody" style="font-size:'+a.fs+'px;line-height:'+a.lh+'"></div>'
      +'<div class="foot" id="artFoot"></div></div>';
    var body=$('artBody'); var availH=body.clientHeight||600;
    var lineH=a.fs*a.lh, gap=1.1*a.fs, cpl=a.cpl||14;
    var secs=a.sections.length?a.sections:[{sn:'1',text:''}];
    var per=Math.max(1, Math.floor((availH+0.5)/lineH));      // 一屏最多几行
    var start=Math.max(0,Math.min(secs.length-1,a.sec||0));
    var fromLine=Math.max(0, a.fromLine||0);

    // ── 装屏（V2.3.6）：整节下移，某节自身超一屏才在节内切 ──
    // 不许"填满优先"——把不足一屏的节切开填满会让屏数随实现者变（§5.3.3）。
    var out=[], y=0, ci=start, cf=fromLine, more=null;
    while(ci<secs.length){
      var ls=splitHang(secs[ci].text||'', cpl);
      var remain=ls.length-cf;
      if(remain<=0){ ci++; cf=0; continue; }
      var need=remain*lineH + (out.length?gap:0);
      if(y+need<=availH+0.5){                                  // 整节装得下
        out.push({i:ci, from:cf, to:ls.length-1}); y+=need; ci++; cf=0; continue;
      }
      if(out.length){ more={i:ci, from:cf}; break; }           // 装不下 → 整节换下一屏
      var take=Math.max(1, Math.min(remain, per));             // 本节自身超一屏 → 节内切
      out.push({i:ci, from:cf, to:cf+take-1}); y+=take*lineH;
      more=(cf+take<ls.length) ? {i:ci, from:cf+take} : null;
      break;
    }

    body.innerHTML=out.map(function(o){
      var seg=splitHang(secs[o.i].text||'', cpl).slice(o.from, o.to+1);
      return '<p data-sec="'+o.i+'">'+seg.map(function(l,k){
        // 续屏（o.from>0）首行不再重挂节号：那不是经文重新开始，正文也不许插任何字符
        var first=(k===0 && o.from===0);
        return '<span class="ln'+(k?' cont':'')+'">'
          +(first?'<span class="sn">'+esc(secs[o.i].sn)+'</span>':'')+esc(l)+'</span>';
      }).join('')+'</p>';
    }).join('');

    var firstSec=out.length?out[0].i:start;
    var lastOut=out.length?out[out.length-1]:{i:start, from:fromLine};
    var contTop=(out.length>0 && out[0].from>0);                        // 本屏是某节的续屏
    var split=(!!more && more.i===lastOut.i);                          // 本屏结束时本节还没完
    var absFrom=(a.from||1);
    var info=$('pgInfo');
    if(info){
      var total=a.total||secs.length;
      if(contTop){
        var L0=splitHang(secs[firstSec].text||'', cpl).length;
        var pages=Math.max(1, Math.ceil(L0/per));
        var pi=Math.min(pages, Math.floor(out[0].from/per)+1);
        info.textContent='第 '+absFrom+'–'+(a.to||secs.length)+' 节 / 共 '+total+' 节 · 第 '+(absFrom+firstSec)+' 节 续 '+pi+'/'+pages;
      } else {
        info.textContent='第 '+absFrom+'–'+(a.to||secs.length)+' 节 / 共 '+total+' 节 · 本节起 '+out.length+' 节';
      }
    }
    var foot=$('artFoot');
    if(foot) foot.textContent=(contTop?'（续上） ':'')+'按屏容量分页 · 选中节在第一行'+(split?' · （续）':'');

    // 供 articleStep 用：这一屏从哪开始、下一页从哪开始
    a._per=per; a._cur={i:start, from:fromLine}; a._more=more;
    postArticleMap(out, more, per, cpl, secs, absFrom);
  }

  // 上行 pageMap（协议 §4.4）：控制台靠它知道"本节还有几屏"，从而决定「下一节」是翻续屏还是跨节
  function postArticleMap(out, more, per, cpl, secs, absFrom){
    if(!out.length) return;
    var a=S.article, rel=out[0].i;
    var L=splitHang((secs[rel]||{}).text||'', cpl).length;
    var pages=Math.max(1, Math.ceil(L/per));
    if(REAL.onLocal) REAL.onLocal({kind:'pageMap', src:'display', unit:'section',
      anchor:{verseSn:+((secs[rel]||{}).sn)||(rel+1), charOffset:0},
      sectionIndex:(absFrom+rel)-1, subPage:Math.floor(out[0].from/per), subCount:pages,
      sectionCount:(a.total||secs.length), viewLines:(out[0].to-out[0].from+1)});
  }

  // ── 进度推进 ──
  setInterval(function(){
    if(S.scene!=='music' || !S.music.playing) return;
    S.music.pos += 250;
    if(S.music.pos >= (S.music.dur||245000)){ S.music.pos=0; }
    var bar=$('pbar'); if(bar) bar.style.width=Math.min(100,(S.music.pos/(S.music.dur||245000))*100).toFixed(1)+'%';
    var cur=curLine();
    if(cur!==S.music.lastCur){
      S.music.lastCur=cur;
      var tr=$('ltrk');
      if(tr){ [].slice.call(tr.children).forEach(function(el,i){ el.className='lyric'+(i===cur?' cur':''); }); centerLyrics(); }
    }
    if(DEBUG) $('dbg').textContent='scene='+S.scene+' pos='+fmt(S.music.pos);
  },250);

  // ── 消息 ──
  function handle(d){
    if(!d || !d.kind) return;
    if(d.kind==='theme' || d.kind==='standby' || d.kind==='scene' || d.kind==='music'
       || d.kind==='article' || d.kind==='cast' || d.kind==='style') gotSnapshot=true;
    if(d.kind==='theme'){ setTheme(d.theme); if(S.scene==='standby') render(); return; }
    if(d.kind==='standby' && S.scene==='music' && S.music.stage==='bg'){
      // 切歌时控制端先发待机背景：音乐场景的 bg 态跟着换背景
      S.music.bg={kind:d.bg&&d.bg.kind||'image', src:(d.bg&&d.bg.src)||'', fit:(d.bg&&d.bg.fit)||'cover'};
      render(); return;
    }
    if(d.kind==='standby'){
      S.standby={ mode:d.mode||'theme', bg:d.bg||{kind:'black'} };
      if(S.scene==='standby') render();
      return;
    }
    if(d.kind==='scene'){
      S.scene=d.scene||'standby';
      render();
      return;
    }
    if(d.kind==='music'){
      S.music.playing=!!d.playing;
      S.music.pos=+d.pos||0;
      S.music.idx=+d.idx||0;
      if(d.title) S.music.title=d.title;
      if(d.dur) S.music.dur=d.dur;
      if(d.lyrics && d.lyrics.length){
        S.music.lyrics=d.lyrics;
        var nl=normLy(d.lyrics, S.music.dur); if(nl) S.music.ly=nl;
      }
      // 原型吃 px（fs）；实现吃档位 lyricGear，按 (屏宽×0.92)÷最长行 算 px（V3.0 §5.2.3）
      if(d.fs) S.music.fs=+d.fs;
      if(d.label) S.music.label=d.label;
      if(d.stage && d.stage!==S.music.stage){ S.music.prevStage=S.music.stage; S.music.stage=d.stage; }
      if(d.bg) S.music.bg=d.bg;
      if(S.scene!=='music'){ S.scene='music'; }
      render();
      return;
    }
    if(d.kind==='article'){
      S.article.active=d.active!==false;
      S.article.idx=+d.idx||0;
      S.article.sec=+d.sec||0;
      S.article.fromLine=0;                    // 新的绝对锚点＝从该节首行起排
      if(d.title) S.article.title=d.title;
      if(d.sections && d.sections.length) S.article.sections=d.sections;
      if(d.cpl) S.article.cpl=+d.cpl;
      if(d.fs) S.article.fs=+d.fs;
      if(d.lh) S.article.lh=+d.lh;
      if(d.from) S.article.from=+d.from;
      if(d.to!==undefined) S.article.to=+d.to;
      if(d.total) S.article.total=+d.total;
      S.scene='article';
      render();
      return;
    }
    // 翻一屏（V2.3.6）：控制台不知道屏端能装几行，所以"前进/后退"是**意图**不是页码。
    // 屏端先在本节的续屏里翻，本节翻完才跨到相邻节——这就是投屏端的"节内续显"。
    if(d.kind==='articleStep'){
      var a2=S.article, secs2=a2.sections||[], per2=a2._per||1;
      var cur=a2._cur||{i:a2.sec||0, from:a2.fromLine||0};
      if(d.dir==='prev'){
        if(cur.from>0){
          a2.sec=cur.i; a2.fromLine=Math.max(0, cur.from-per2);
        } else if(cur.i>0){
          var L=splitHang((secs2[cur.i-1]||{}).text||'', a2.cpl||14).length;
          a2.sec=cur.i-1; a2.fromLine=Math.floor((L-1)/per2)*per2;   // 上一节的最后一屏
        } else { sys('已到章首', true, 1600); return; }
      } else {
        if(a2._more){
          a2.sec=a2._more.i; a2.fromLine=a2._more.from;
        } else if(cur.i+1<secs2.length){
          a2.sec=cur.i+1; a2.fromLine=0;
        } else { sys('已到章末', true, 1600); return; }   // 末节末屏：停住并提示，不静默
      }
      S.scene='article';
      render();
      return;
    }
    if(d.kind==='cast'){
      S.cast.active=d.active!==false;
      S.cast.text=d.text||'';
      if(d.fs) S.cast.fs=+d.fs;
      if(d.lh) S.cast.lh=+d.lh;
      S.scene = S.cast.active ? 'cast' : 'standby';
      render();
      return;
    }
    if(d.kind==='bindAllowed' && (!d.deviceId || d.deviceId===deviceId())){
      clearBindWait();
      $('err').textContent='';
      BOUND=true; ME=ME||{}; ME.userId=d.userId||ME.userId;
      showContent();
      REAL.connect();
      post({kind:'ackBound', deviceId:deviceId(), label:'教室屏幕'});
      hello();                                 // 刚接管：向控制台要当前画面（屏端不留旧状态）
      sys('已接管', false, 1600);
      return;
    }
    if(d.kind==='bindDenied' && (!d.deviceId || d.deviceId===deviceId())){
      clearBindWait();
      $('err').textContent = d.reason==='busy'
        ? '控制台正在处理另一台屏的请求，稍后再试'
        : '接管未获允许：请让老师在控制台点「允许接管」';
      return;
    }
    if(d.kind==='bindState' && d.state==='revoked'){
      BOUND=false; ME=null;
      showEntry();
      sys('本屏已被解除接管', true, 3000);
      return;
    }
  }
  if(BC) BC.onmessage=function(ev){ handle(ev.data); };   // 生产 BC=null，此行不生效
  REAL.onCommand(function(d){ if(d && d.kind) handle(d); });
  REAL.onNotice(function(text,bad){ sys(text, !!bad, bad?6000:2200); });

  // 生产禁用 localStorage 内容态通道：所有内容只由 MQTT 下行驱动（契约 §8.9）

  // 心跳：让控制台区分「在线（注册在册）」与「已连接（MQTT）」
  setInterval(function(){
    if(!BOUND) return;
    REAL.presence();
  }, 2000);

  // ── 隐藏退出热区：长按 3 秒 → 二次确认 ──
  (function(){
    var hot=$('exit-hot'), dlg=$('exit-dlg'), t=null, fired=false;
    function start(e){ fired=false; t=setTimeout(function(){ fired=true; dlg.hidden=false; }, 3000); }
    function stop(){ clearTimeout(t); }
    hot.addEventListener('pointerdown', start);
    ['pointerup','pointerleave','pointercancel'].forEach(function(k){ hot.addEventListener(k, stop); });
    $('exit-no').addEventListener('click', function(){ dlg.hidden=true; });
    $('exit-yes').addEventListener('click', function(){
      dlg.hidden=true;
      BOUND=false; ME=null;
      post({kind:'unbound'}); showEntry(); sys('已解除接管，请输码', false, 2500);
    });
  })();


  // ── 屏幕手势（V2.2.5）───────────────────────────────────────────────
  // 双击＝全屏 / 还原；三击＝输入新的控制码（可取消，用于切换控制端）。
  // 三击的第 1、2 次点击会先被计入「双击待决」，所以双击要等第 3 次点击的窗口过去
  // 才能执行——否则三击会先触发一次全屏。窗口 340ms（含手抖余量，短于系统双击 500ms）。
  (function(){
    var GAP=340, n=0, timer=null, fullPending=false;
    function fullEl(){
      var d=document;
      return d.fullscreenElement || d.webkitFullscreenElement || d.msFullscreenElement || null;
    }
    function toggleFull(){
      var d=document, el=d.documentElement;
      try{
        if(!fullEl()){
          if(el.requestFullscreen) { el.requestFullscreen().catch(function(){}); }
          else if(el.webkitRequestFullscreen){ el.webkitRequestFullscreen(); }
          else { sys('此浏览器不支持全屏（Kiosk 模式下本就全屏）', true, 2200); return; }
          sys('已全屏 · 再双击还原', false, 1400);
        } else {
          if(d.exitFullscreen){ d.exitFullscreen().catch(function(){}); }
          else if(d.webkitExitFullscreen){ d.webkitExitFullscreen(); }
          sys('已退出全屏', false, 1400);
        }
      }catch(e){ sys('全屏切换失败：'+e.message, true, 2400); }
    }
    // 三击改码弹层
    var rb=$('rebind'), rin=[].slice.call(document.querySelectorAll('#rdigits input'));
    function rbValue(){ return rin.map(function(i){ return i.value; }).join(''); }
    function rbOpen(){
      if(!$('entry').hidden) return;                 // 还没接管：本来就在输码页
      rin.forEach(function(i){ i.value=''; });
      $('rerr').textContent='';
      rb.hidden=false;
      setTimeout(function(){ rin[0].focus(); }, 30);
    }
    function rbClose(){ rb.hidden=true; rin.forEach(function(i){ i.value=''; }); $('rerr').textContent=''; }
    function rbSubmit(){
      var v=rbValue();
      if(v.length!==6){ $('rerr').textContent='请输入 6 位数字'; return; }
      // 切换控制端：先自解绑，再用新码走真实 POST /devices/bind
      S.scene='standby';
      S.music.playing=false; S.music.pos=0; S.music.stage='bg';
      S.article.cast=false; S.cast.active=false;
      rbClose(); showEntry();
      post({kind:'rebind', code:v, deviceId:deviceId()});
      sys('正在请求接管新控制台，请在控制台点「允许接管」', false, 2600);
    }
    rin.forEach(function(inp,i){
      inp.addEventListener('input', function(){
        inp.value=inp.value.replace(/\D/g,'').slice(0,1);
        if(inp.value && i<rin.length-1) rin[i+1].focus();
        if(rbValue().length===6) rbSubmit();
      });
      inp.addEventListener('keydown', function(e){
        if(e.key==='Backspace' && !inp.value && i>0){ rin[i-1].focus(); rin[i-1].value=''; e.preventDefault(); }
        if(e.key==='Enter') rbSubmit();
        if(e.key==='Escape') rbClose();
      });
      inp.addEventListener('paste', function(e){
        var t=(e.clipboardData||window.clipboardData).getData('text').replace(/\D/g,'').slice(0,6);
        if(t){ e.preventDefault(); t.split('').forEach(function(ch,k){ if(rin[k]) rin[k].value=ch; }); (rin[Math.min(t.length,5)]||rin[5]).focus(); }
      });
    });
    $('rbCancel').addEventListener('click', rbClose);
    $('rbOk').addEventListener('click', rbSubmit);
    // 三击手势监听：只认内容层（输码页不参与）＋避开弹层自身
    function onTap(e){
      if(rb.hidden===false) return;
      if(!$('exit-dlg').hidden) return;
      if(e.target.closest && e.target.closest('#rebind,#exit-dlg')) return;
      if(!$('entry').hidden) return;
      n++;
      if(n===1){
        clearTimeout(timer);
        timer=setTimeout(function(){ n=0; }, GAP);
      } else if(n===2){
        clearTimeout(timer);
        fullPending=true;
        timer=setTimeout(function(){ n=0; if(fullPending){ fullPending=false; toggleFull(); } }, GAP);
      } else if(n>=3){
        clearTimeout(timer); n=0; fullPending=false;
        rbOpen();
      }
    }
    document.addEventListener('click', onTap, true);
    document.addEventListener('keydown', function(e){
      if(e.key==='Escape' && rb.hidden===false) rbClose();
    });
    window.__cdsGesture={ open:rbOpen, close:rbClose, submit:rbSubmit, full:toggleFull };   // 原型自测用
  })();

  // ── 启动：真实设备身份 + 绑定状态（无深链注入、无假内容）──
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
  })();
})().catch(function(e){ if(window.console) console.error('[cds] display init failed', e); });

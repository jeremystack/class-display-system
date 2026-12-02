// REAL-BACKEND SCREEN — generated from frozen prototype V2.3.11 (DO NOT EDIT BY HAND)
(async function(){
  'use strict';
  var LS=window.localStorage, BC=null;   // 生产不广播内容态（契约 §8.9）
  var $=function(id){return document.getElementById(id);};
  var REAL=window.__CDS_DEVICE__;
  var ME=null;

  // ── 设备身份：真实 deviceToken / deviceId（不再使用演示账号门禁）──
  try{ ME=await REAL.ready; }
  catch(e){ sys('设备初始化失败：'+((e&&e.message)||e)); return; }
  (function(){
    var c=$('chip');
    if(c) c.textContent='🔊 声音从本机输出 · 单屏模式 · '+(ME&&ME.deviceId||'未注册');
  })();
  function esc(s){ return String(s).replace(/[&<>"]/g,function(c){return {'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;'}[c];}); }
  function fmt(ms){ var t=Math.max(0,Math.floor(ms/1000)); return String(Math.floor(t/60)).padStart(2,'0')+':'+String(t%60).padStart(2,'0'); }
  function sys(text,ms){ var e=$('sys'); e.textContent=text; e.className='sys show'; clearTimeout(sys._t); if(ms) sys._t=setTimeout(function(){e.className='sys';},ms); }
  if(LS.getItem('cds.visuallyOk')) $('visually').style.display='none';

  // ── 状态（V2.3：三场景——板书已从单屏模式移除；待机为默认） ──
  // 歌词字号：单屏模式自己的档，与控制端那档（20–48）不同量级——
  // 这是给整个教室看的，默认按视口高派生（1080 → 64px），可 40–140 手调。
  function defaultMfs(){
    var h=window.innerHeight||1080;
    return Math.max(40, Math.min(140, Math.round(h*0.062/4)*4));
  }
  var S={
    scene:'standby',
    standby:{ mode:'theme' },                     // theme | blank
    music:{ idx:0, playing:false, pos:0, fs:null, items:[]},
    article:{ idx:0, page:0, cast:false, items:[]},
    // 样式按场景分域（V2.1 ④）：演示用两套差异明显的样式
    styles:{ standby:{bg:'#0b1220',fg:'#e8eef8'}, music:{bg:'#05070d',fg:'#eef2fb'},
             article:{bg:'#0a0f14',fg:'#f0ece2'} }
  };
  S.music.fs=defaultMfs();
  S.music.autoFs=true;                 // true＝还没手调过，换屏/全屏时按新视口高重派生
  // 演示快照恢复已移除：内容态只由 MQTT 下行 / 真实 API 提供（契约 §8.9）
  function save(){ /* 生产不落盘内容态 */ }
  function send(m){ if(REAL && REAL.onLocal) REAL.onLocal(m); }
  // 单屏模式下每屏能放几行歌词：可用高 ÷ 行高（行高＝字号×1.62），夹在 3–9 行
  function lyricLines(fs){
    var avail=(window.innerHeight||1080)*0.60;
    return Math.max(3, Math.min(9, Math.floor(avail/((fs||64)*1.62))));
  }

  // V2.1.43：演示歌词与 display 共用**同一组 24 行**（原来 display 5 行 / screen 6 行，两套演示都不出滚动，
  // 签字时看不到滚动与居中——一条「看起来对」的演示会把缺陷盖住）
  var LYRICS = window.__CDS_LYRICS__ || [];   // 演示歌词已移除，真实歌词由下行注入
  var VERSES = window.__CDS_VERSES__ || {};   // 演示经文已移除，真实经文按需从后端读取

  // ── 每个场景各自套样式（切场景原子生效，不出现默认样式帧） ──
  // V2.1.11：每行字数默认 auto（按屏宽 ÷ 字号派生）
  var STYLE_CPL='auto';
  var STYLE_FPX='auto';        // V2.2.22：'auto'＝按视口高派生；数字＝显式锁定
  function deriveFpx(){
    var _h=window.innerHeight||1080;
    return Math.max(24, Math.min(160, Math.round(_h*0.067/4)*4));
  }
  function applyFpx(){
    var f=(STYLE_FPX==='auto')?deriveFpx():STYLE_FPX;
    f=Math.max(24, Math.min(160, f));
    document.documentElement.style.setProperty('--fs', f+'px');
    return f;
  }
  function applySceneStyle(scene){
    var st=S.styles[scene]||{}; var r=document.documentElement.style;
    // V2.1.6：单屏页也吃 fontSizePx（px），不再用 1rem×scale 那种倍率——倍率算不出「一屏几行」
    // V2.2.13：fontScale 作废，不再 ×18 折算（1.0 会得 18px）
    // V2.2.22：显式值锁进 STYLE_FPX（换屏不重算）；缺省或 'auto' ⇒ 每次按视口高派生。
    // 旧码把派生算在切场景这一处，换屏（窗口化<->全屏/旋屏）后字号仍是旧视口的值
    // （产品 V2.1.19 验收 B11：单屏页派生字号必须随视口高重派生）。
    var _f=+st.fontSizePx;
    STYLE_FPX=(st.fontSizePx!=null && st.fontSizePx!=='auto' && isFinite(_f)) ? Math.max(24, Math.min(160, _f)) : 'auto';
    applyFpx();
    if(st.lineHeight) r.setProperty('--lh', st.lineHeight);
    if(st.charsPerLine==='auto') STYLE_CPL='auto';
    else if(st.charsPerLine!=null && st.charsPerLine!=='') STYLE_CPL=Math.max(6, Math.min(40, +st.charsPerLine||12));
    if(st.bg) r.setProperty('--'+scene+'-bg',st.bg);
    if(st.fg) r.setProperty('--'+scene+'-fg',st.fg);
    $('surface').className = (scene==='standby' && S.standby.mode==='blank') ? 'blank' : '';
  }

  // ── 分页 / 步进：整章行流 + 真实几何（V2.1.6）
  // 不再维护平行 ruler：getBoundingClientRect() 不含 margin，段距会整体丢失——
  // V2.1.5 在默认 72px 下就裁行（3 个两行节测得 756≤911 通过、实渲染 993.6 → overflow:hidden 静默裁掉最后一行）
  var A={ready:false, unit:'section', pageIndex:0, sectionIndex:0, subPage:0, subCount:1, per:1, bodyH:0,
         totalLines:1, viewLines:1, pageCount:1, sectionCount:0, verseLineIndex:[], lineY:[], pageStarts:[0], lh:126};

  function artBody(){ return document.querySelector('#surface .article .body'); }

  function charW(ch){ return ch.charCodeAt(0) < 128 ? 0.5 : 1; }
  // V2.2.19（产品 V2.1.15 定稿）：续行悬挂缩进。每节**首行顶格**、字宽上限 `c`；
  // 节内折行（第 2 行及以后）与 `unit=page` 页切后的续行都缩 1 字符 ⇒ 有效字数 `c−1`。
  // 缩进是**样式不是字符**：正文文本里不插入任何空格/全角空格，复制出来仍是原文。
  // 首行带行内节号（.sn 0.62em 字 + .5em 右距）。节号占的宽度要从首行字数里扣掉，
  // 否则「c 个字 + 节号」超过可用宽，行尾会被 overflow:hidden 静默裁掉（V2.2.5 修）。
  function snCharCost(sn){
    var k=String(sn||'').replace(/\D/g,'').length || 1;
    return Math.ceil(k*0.31 + 0.5);
  }
  function sliceHang(text, c, sn){
    var out=[], cur='', acc=0, lim=Math.max(1, c - snCharCost(sn));
    for(var i=0;i<text.length;i++){
      var w=charW(text.charAt(i));
      if(cur && acc+w > lim+1e-9){ out.push(cur); cur=''; acc=0; lim=c; }   // 齐左后不再少算 1 字
      cur+=text.charAt(i); acc+=w;
    }
    out.push(cur);
    return out;
  }
  function sliceLines(text, c){
    var out=[], cur='', acc=0;
    for(var i=0;i<text.length;i++){
      var w=charW(text.charAt(i));
      if(cur && acc+w > c+1e-9){ out.push(cur); cur=''; acc=0; }
      cur+=text.charAt(i); acc+=w;
    }
    out.push(cur);
    return out;
  }
  // 有效上限 = min(24 可读性底线, floor(W÷F))——24 是可读性，不是技术限制
  function cplMax(W){
    var F=parseFloat(getComputedStyle(document.documentElement).getPropertyValue('--fs'))||72;
    return Math.max(6, Math.min(24, Math.floor((W||1728)/F)));
  }
  // V2.2.17：可用宽＝正文块的内容宽。**不能拿 #surface.clientWidth**——#surface 是 inset:0 全宽，
  // 而 `.article` 有 5vw 左右 padding；1280 屏会读到 1280（真可用 1152），
  // 72px 下算出 17 而真上限 16 ⇒ 每行多排 1 字，行尾被 overflow:hidden 静默裁掉（与 display 的 131px 同类）。
  function usableW(body){
    if(body && body.clientWidth){
      var cs=getComputedStyle(body);
      return body.clientWidth - (parseFloat(cs.paddingLeft)||0) - (parseFloat(cs.paddingRight)||0);
    }
    // 渲染期 .body 尚未插入：正文块恒为视口宽的 90%（.article 的 5vw×2）
    return Math.max(240, (window.innerWidth||1280) * 0.9);
  }
  function cplNow(body){
    var W=usableW(body), cap=cplMax(W);
    if(STYLE_CPL==='auto') return cap;
    var c=parseInt(STYLE_CPL,10); if(!c) return cap;
    return Math.max(6, Math.min(cap, c));
  }

  // V2.2.16：改 charsPerLine 后**必须重切行**——`data-lines` 是渲染期按当时 cpl 算的。
  // 旧码只改 STYLE_CPL 不重建 DOM ⇒ ② 档永远判不出变化（空转）；若靠 ③ 成一屏，
  // 回报的每行字数与画出来的行数不一致（与 display.html 同一处订正）。
  function rebuildArticle(){
    if(S.scene!=='article') return;
    var surf=document.querySelector('#surface'); if(!surf) return;
    var flow=surf.querySelector('.article .flow'); if(!flow) return;
    var a=S.article.items[S.article.idx]||{t:window.__CDS_ARTICLE_TITLE__||'',ch:window.__CDS_ARTICLE_CHAPTER__||23};
    var vs=VERSES[a.ch]||VERSES[23]||[]; A.verses=vs;
    var cpl=cplNow(artBody());          // V2.2.17：不是 #surface（含 5vw padding）
    flow.innerHTML=vs.map(function(v){
      var ls=sliceHang(v[1], cpl, v[0]);
      return '<p data-lines="'+ls.length+'">'+ls.map(function(l,i){
        return '<span class="ln'+(i===0?'':' cont')+'">'+(i===0?'<span class="sn">'+v[0]+'</span>':'')+esc(l)+'</span>';}).join('')+'</p>';
    }).join('');
  }

  // V2.1.10：算术分页（主路径）。行数＝切行数组长度
  function layoutArticle(silent){
    var body=artBody(); if(!body) return;
    var flow=body.querySelector('.flow'); if(!flow) return;
    flow.style.transform='none';
    var cs=getComputedStyle(body);
    var F=parseFloat(cs.fontSize)||72;
    var lh=parseFloat(cs.lineHeight)||(F*1.75);
    var gap=1.1*F;                      // 段距恒 1.1em，与 display 同一口径
    var H=body.clientHeight; if(H<40) return;
    var els=[].slice.call(flow.children);
    A.L=els.map(function(el){ return Math.max(1, parseInt(el.getAttribute('data-lines'),10)||1); });
    A.lineY=[]; A.verseLineIndex=[];
    var y=0, total=0;
    A.L.forEach(function(n){
      A.verseLineIndex.push(A.lineY.length);
      for(var i=0;i<n;i++) A.lineY.push(y+i*lh);
      y += n*lh + gap; total += n;
    });
    A.totalLines=total; A.lh=lh; A.sectionCount=A.L.length;
    // 节内续显用的「一屏能放几行」：节内没有段距，整屏都能放正文行
    A.bodyH=H; A.per=Math.max(1, Math.floor((H+0.5)/lh));
    buildPageStarts(H, lh, gap);
    A.ready=true;
    verifyModel(flow);
    applyView(silent);
    postMetrics();                      // V2.2.20：每次重排后上报一次几何（200ms 防抖）
    if(_ackPending || !_ackSent){ _ackPending=false; _ackSent=true; sendStyleApplied(''); }
  }

  function buildPageStarts(H, lh, gap){
    var ps=[0], used=0, secsOnPage=0, k=0, off=0, done=0;
    while(k<A.L.length){
      var remaining=A.L[k]-off;
      if(remaining<=0){ k++; off=0; continue; }
      var need=remaining*lh + ((secsOnPage>0 && off===0) ? gap : 0);
      if(used+need<=H+0.5){
        used+=need; done+=remaining; secsOnPage++; k++; off=0;
      } else if(secsOnPage===0){
        var per=Math.max(1, Math.floor((H+0.5)/lh)); if(per>remaining) per=remaining;
        used+=per*lh; done+=per; off+=per;
        ps.push(done); used=0; secsOnPage=0;
      } else {
        ps.push(done); used=0; secsOnPage=0;
      }
    }
    A.pageStarts=ps; A.pageCount=ps.length;
    A.viewLines=(ps.length>1 ? ps[1] : A.totalLines) - ps[0];
    if(A.viewLines<1) A.viewLines=1;
  }

  function verifyModel(flow){
    var bad=0, worst=0;
    [].slice.call(flow.children).forEach(function(el,k){
      var exp=A.L[k]*A.lh, act=el.getBoundingClientRect().height, d=Math.abs(exp-act);
      if(d>worst) worst=d; if(d>1) bad++;
    });
    A.modelWarn=bad?worst:0;
    if(bad && window.console) console.warn('[cds] 排版模型偏差 '+worst.toFixed(1)+'px（'+bad+' 节）');
  }

  function sectionOfLine(line){
    var k=0;
    for(var i=0;i<A.verseLineIndex.length;i++){ if(A.verseLineIndex[i]<=line) k=i; }
    return k;
  }

  function pageOfLine(line){
    var p=0;
    for(var i=0;i<A.pageStarts.length;i++){ if(A.pageStarts[i]<=line) p=i; }
    return p;
  }

  // V2.3.1：单屏模式步进＝「按节 + 节内续显」。
  // 一次「下一节」先翻本节剩下的行（本节第二屏、第三屏…），本节翻完才进下一节。
  // 这样长节（诗篇 119、或每行字数压到 6–8 字）的尾部不会再被永久裁掉，
  // 同时又不像「按屏」那样把下一节的开头并进当前屏。
  function subCountOf(k){
    var n=A.L[k]||1, per=A.per||1;
    return Math.max(1, Math.ceil(n/per));
  }
  function applyView(silent){
    var body=artBody(); if(!body||!A.ready) return;
    var flow=body.querySelector('.flow'); if(!flow) return;
    A.sectionIndex=Math.max(0,Math.min(A.sectionCount-1,A.sectionIndex));
    A.subCount=subCountOf(A.sectionIndex);
    A.subPage=Math.max(0, Math.min(A.subCount-1, A.subPage||0));
    // 第 k 节第 s 屏的起始行＝节首行 + s×每屏行数
    var startLine=(A.verseLineIndex[A.sectionIndex]||0)+A.subPage*(A.per||1);
    A.pageIndex=pageOfLine(startLine);          // 仅用于 pageMap 上报，不参与步进
    flow.style.transform='translateY(-'+(A.lineY[startLine]||0).toFixed(1)+'px)';
    var foot=document.querySelector('#surface .article .foot');
    if(foot) foot.textContent='';               // 节号在标题栏与控制条上，底栏不再重复
    var seg=document.querySelector('#surface .article .head .seg');
    if(seg) seg.textContent='第 '+(A.sectionIndex+1)+' / '+A.sectionCount+' 节'
      +(A.subCount>1?(' · 续 '+(A.subPage+1)+'/'+A.subCount):'');
    var lab=$('asecLab');
    if(lab) lab.textContent=(A.sectionIndex+1)+'/'+A.sectionCount
      +(A.subCount>1?(' · 屏 '+(A.subPage+1)+'/'+A.subCount):'');
    if(!silent) postPageMap();
  }

  // mqtt §4.4：`anchor`＝视口起点所在经节与节内字符偏移（行号只在本机内部用，不上行）
  function anchorAt(line){
    var k=sectionOfLine(line), vs=A.verses||[];
    var li=Math.max(0, line-(A.verseLineIndex[k]||0));
    var txt=(vs[k]&&vs[k][1])||'', cpl=cplNow(artBody())||12;
    var off=0, acc=0, n=0;
    while(off<txt.length && n<li){
      var w=(txt.charCodeAt(off)<128?0.5:1);
      if(acc+w>cpl+1e-9){ n++; acc=0; continue; }
      acc+=w; off++;
    }
    return {verseSn:(vs[k]?+vs[k][0]:(k+1)), charOffset:off};
  }
  function postPageMap(){
    if(!A.ready) return;
    var startLine=A.verseLineIndex[A.sectionIndex]||0;
    send({kind:'pageMap', src:'screen', anchor:anchorAt(startLine), unit:'section',
      pageIndex:A.pageIndex, pageCount:A.pageCount, sectionIndex:A.sectionIndex,
      subPage:A.subPage, subCount:A.subCount,
      sectionCount:A.sectionCount, viewLines:A.viewLines});   // totalLines / charsPerLine 都不上行
  }

  // V2.2.20（协议 §4.6 `state.report.layout`）：单屏/显控一体形态（D-3）**必须同样上报几何**。
  // 否则控制台只能回退 1728 并标「估算」——三值方案在 D-3 上等于失效。
  // 五项取**同一帧**实测：availW/availH ＝ 正文块内容宽/高，fontSizePx/lineHeight 取计算值，
  // charsPerLine 取 auto 派生后的整数（cplNow 与渲染切行同源）。200ms 防抖合并同一波重排。
  // V2.2.20（协议 §4.6 `ack.effective`）：D-3 单屏形态**必须回带生效三值**——
  // 否则控制台发 style 后无从判断「锁的 24 有没有被 clamp 回 16」「auto 派生出多少」，
  // 就是我们要打的「静默改值」。三值取根部 CSS 变量（`--fs` px / `--lh` 比率）
  // 与 `cplNow()` 同一口径（`auto` 回派生出的整数，不回字符串 "auto"）。
  var _ackPending=false, _ackSent=false;
  function sendStyleApplied(note){
    var r=getComputedStyle(document.documentElement);
    var epx=parseFloat(r.getPropertyValue('--fs'))||72;
    var elh=parseFloat(r.getPropertyValue('--lh'))||1.75;
    send({kind:'styleApplied',
      effective:{fontSizePx:epx, lineHeight:elh, charsPerLine:cplNow(artBody())}, note:note||''});
  }

  var _mt=null;
  function postMetrics(){
    clearTimeout(_mt);
    _mt=setTimeout(function(){
      var b=artBody(); if(!b) return;                 // 非 article 场景无正文块，不上报
      if(!(b.clientHeight>40)) return;
      var cs=getComputedStyle(b);
      send({kind:'layoutMetrics', availW:usableW(b), availH:b.clientHeight,
        fontSizePx:parseFloat(cs.fontSize)||72, lineHeight:parseFloat(cs.lineHeight)||0,
        charsPerLine:cplNow(b)});
    }, 200);
  }

  function stepArticle(dir, steps){
    if(!A.ready) return;
    var st=Math.max(1,steps||1), end=false;
    for(var i=0;i<st;i++){
      if(dir==='prev'){
        if(A.subPage>0){ A.subPage--; }
        else if(A.sectionIndex>0){ A.sectionIndex--; A.subPage=subCountOf(A.sectionIndex)-1; }
        else { end=true; break; }
      } else {
        if(A.subPage+1 < subCountOf(A.sectionIndex)){ A.subPage++; }
        else if(A.sectionIndex+1 < A.sectionCount){ A.sectionIndex++; A.subPage=0; }
        else { end=true; break; }
      }
    }
    if(end) sys('已到章末', 1600);
    applyView();
  }

  // ── 渲染 ──
  function render(){
    applySceneStyle(S.scene);
    var s=$('surface'), html='';
    if(S.scene==='standby'){
      var blank=S.standby.mode==='blank';
      html='<div class="standby">'+(blank?'':'<div class="room">主堂 · 显示终端</div>'+
        '<div class="clock" id="clock">'+clockText()+'</div><div class="wait">等待控制台</div>')+'</div>';
    } else if(S.scene==='music'){
      // V2.3：只渲染「当前一屏」的歌词（当前行居中），字号取本机档位 --mfs。
      // 与控制端的区别：控制端是全部歌词小字＋可点可打点；这里是教室画面，一屏大字。
      var it=S.music.items[S.music.idx]||{t:'',dur:245000};
      var cur=Math.min(LYRICS.length-1,Math.floor((S.music.pos/it.dur)*LYRICS.length));
      var n=lyricLines(S.music.fs);
      var from=Math.max(0, Math.min(Math.max(0,LYRICS.length-n), cur-Math.floor(n/2)));
      var win=LYRICS.slice(from, from+n);
      html='<div class="music" style="--mfs:'+S.music.fs+'px"><div class="t">'+esc(it.t)+'</div>'+
        '<div class="sub">'+(S.music.playing?'正在播放':'已暂停')+' · 第 '+(S.music.idx+1)+' / '+S.music.items.length+' 首 · '+fmt(S.music.pos)+' / '+fmt(it.dur)+'</div>'+
        '<div class="lyrics">'+win.map(function(l,i){
          var gi=from+i; return '<div class="lyric'+(gi===cur?' cur':'')+'">'+esc(l)+'</div>';}).join('')+'</div></div>';
    } else if(S.scene==='article'){
      var a=S.article.items[S.article.idx]||{t:window.__CDS_ARTICLE_TITLE__||'',ch:window.__CDS_ARTICLE_CHAPTER__||23};
      var vs=VERSES[a.ch]||VERSES[23]||[]; A.verses=vs;
      html='<div class="article"><div class="head"><b>'+esc(a.t)+'</b><span class="seg"></span>'+
        '<span style="margin-left:auto">'+(S.article.cast?'● 已上屏':'○ 预览（未上屏）')+'</span></div>'+
        '<div class="body"><div class="flow">'+vs.map(function(v){
          var ls=sliceHang(v[1], cplNow(artBody()), v[0]);
          return '<p data-lines="'+ls.length+'">'+ls.map(function(l,i){
            return '<span class="ln'+(i===0?'':' cont')+'">'+(i===0?'<span class="sn">'+v[0]+'</span>':'')+esc(l)+'</span>';}).join('')+'</p>';}).join('')+'</div></div>'+
        '<div class="foot"></div></div>';
    }
    s.innerHTML=html;
    var b=$('bar');
    b.querySelectorAll('button[data-scene]').forEach(function(x){ x.setAttribute('aria-selected',String(x.dataset.scene===S.scene)); });
    $('grpMusic').style.display = S.scene==='music' ? '' : 'none';
    $('sepM').style.display = S.scene==='music' ? '' : 'none';
    $('grpArticle').style.display = S.scene==='article' ? '' : 'none';
    $('sepA').style.display = S.scene==='article' ? '' : 'none';
    $('presentBtn').textContent = S.article.cast ? '结束' : '投出';
    // V2.3：步进单位固定「按节」（节＝章），不再有按屏/整章一屏，按钮文案不再随状态变
    $('mfsLab').textContent = S.music.fs+'px';
    $('blankBtn').textContent = (S.scene==='standby' && S.standby.mode==='blank') ? '退出黑屏' : '黑屏';
    // V2.1.2：非音乐画面下的音乐状态。文章下必为暂停（不提供「继续」，服务端会 409）
    var muted = (S.scene==='article');
    var npOn = S.scene !== 'music' && (S.music.playing || S.music.pos > 0);
    $('np').textContent = npOn ? ('♪ ' + ((S.music.items[S.music.idx]||{t:'—'}).t) + (muted?'（已暂停）':(' 停止 ' + fmt(S.music.pos)))) : '';
    $('np').style.cssText = npOn ? 'font-size:12px;color:#8ab4f8;padding:0 8px;white-space:nowrap' : 'display:none';
    if(S.scene==='article') requestAnimationFrame(function(){ layoutArticle(); });
    // 分页不在 render 里同步做：切到文章 / resize / 字号变化时调用 afterLayout()（先等字体就绪）
  }
  function clockText(){ var d=new Date(); return String(d.getHours()).padStart(2,'0')+':'+String(d.getMinutes()).padStart(2,'0'); }
  setInterval(function(){ var c=$('clock'); if(c) c.textContent=clockText(); },20000);

  // 文章：字体就绪 → 重绘 → 真实几何测量（V2.1.6：不再有平行 ruler，也不再有 pages 数组）
  var measuring=false;
  function afterLayout(){
    if(measuring) return; measuring=true;
    var go=function(){ render(); measuring=false; };
    if(document.fonts && document.fonts.ready){ document.fonts.ready.then(go); } else go();
  }
  // V2.2.22：换屏必须先重派生字号，再重排——只 afterLayout 会让 --fs 停在旧视口值。
  function kickLayout(){
    // 歌词字号没手调过 ⇒ 换屏（全屏 / 窗口化 / 旋屏）后按新视口高重派生，
    // 否则全屏了还是窗口时算出来的 52px，教室里看不清（同 V2.2.22 正文那处）
    if(S.scene==='music' && S.music.autoFs){
      S.music.fs=defaultMfs(); render();
    }
    if(S.scene!=='article') return;
    clearTimeout(window._rz);
    window._rz=setTimeout(function(){
      if(STYLE_FPX==='auto') applyFpx();
      afterLayout();
    },200);
  }
  window.addEventListener('resize', kickLayout);
  window.addEventListener('orientationchange', kickLayout);
  document.addEventListener('fullscreenchange', kickLayout);
  // V2.1.43：双击全屏（必须用户手势，首屏无法自动全屏）。全屏＝视口变化 ⇒ kickLayout 重排
  document.addEventListener('dblclick', function(e){
    if(e.target.closest('input')||e.target.closest('button')||e.target.closest('#bar')) return;
    var el=document.documentElement;
    if(document.fullscreenElement || document.webkitFullscreenElement){
      (document.exitFullscreen||document.webkitExitFullscreen||function(){}).call(document);
    }else{
      (el.requestFullscreen||el.webkitRequestFullscreen||function(){}).call(el);
    }
  });

  // ── 交互 ──
  $('bar').addEventListener('click', function(e){
    var t=e.target.closest('button'); if(!t) return;
    if(t.dataset.scene){ goto(t.dataset.scene); return; }
    if(t.dataset.m){
      var k=t.dataset.m;
      if(k==='toggle') S.music.playing=!S.music.playing;
      if(k==='prev'){ S.music.idx=Math.max(0,S.music.idx-1); S.music.pos=0; S.music.playing=true; }
      if(k==='next'){ S.music.idx=Math.min(S.music.items.length-1,S.music.idx+1); S.music.pos=0; S.music.playing=true; }
      send({kind:'music',idx:S.music.idx,pos:S.music.pos,playing:S.music.playing,action:k});
      render(); return;
    }
    if(t.dataset.mf){
      // V2.3：单屏模式自己的歌词字号档（40–140，步长 4）。跟控制端 20–48 那档不是一个量级
      var d=+t.dataset.mf;
      S.music.fs=Math.max(40, Math.min(140, (S.music.fs||defaultMfs())+d));
      S.music.autoFs=false;             // 手调过就锁住，换屏不再自动重派生
      save(); render();
      sys('歌词字号 '+S.music.fs+'px · 本屏可放 '+lyricLines(S.music.fs)+' 行', 1600);
      return;
    }
    if(t.dataset.a){
      var k2=t.dataset.a;
      if(k2==='next'){ stepArticle('next'); return; }
      if(k2==='prev'){ stepArticle('prev'); return; }
      if(k2==='present'){ S.article.cast=!S.article.cast; sys(S.article.cast?'已投出：显示面=这一节':'已结束投屏（回到待机）',1800);
        // 单屏模式只有按节：上报的 unit 恒为 section，不再带页码
        send({kind:'article',idx:S.article.idx,section:A.sectionIndex,unit:'section',cast:S.article.cast}); render(); return; }
      render(); return;
    }
    if(t.id==='np'){   // V2.1.2：文章下不可起音乐；待机下可停
      if(S.scene==='article'){ sys('文章期间不播放音乐：先回「待机」或「音乐」',1800); return; }
      S.music.playing=false;
      send({kind:'music',playing:false,pos:S.music.pos,idx:S.music.idx,action:'stop'});
      sys('已停止播放（画面不动）',1600); render(); return;
    }
    if(t.id==='blankBtn'){
      if(S.scene!=='standby') goto('standby');
      S.standby.mode = S.standby.mode==='blank' ? 'theme' : 'blank';
      save(); send({kind:'standby',mode:S.standby.mode}); render(); return;
    }
    if(t.id==='exitBtn'){ location.href='/'; }
  });

  function goto(scene){
    if(scene===S.scene){ render(); if(scene==='article') afterLayout(); return; }
    // V2.1.2：进入「看内容」的画面必须先停音乐（编排 pause-first，不是场景指令的副作用）
    if(scene==='article' && S.music.playing){
      S.music.playing=false;
      send({kind:'music',playing:false,pos:S.music.pos,idx:S.music.idx,action:'pause'});
      sys('音乐已暂停（文章期间不播放）',1800);
    }
    S.scene=scene;
    send({kind:'scene',scene:scene});
    render();
    if(scene==='article') afterLayout();
  }

  // ── 进度推进（本机就是音频锚点；原型用计时器代替真实解码） ──
  setInterval(function(){
    if(!S.music.playing) return;
    S.music.pos+=250;
    var it=S.music.items[S.music.idx]||{dur:245000};
    if(S.music.pos>=it.dur){ S.music.playing=false; S.music.pos=it.dur; sys('本曲结束：停在 ended，不自动续播（① ）',2200); }
    render();
  },250);

  // ── 控制条淡出（3s 无操作 → 12%；底边 80px 或 Esc 唤回） ──
  var fadeT=null;
  function wake(){ $('bar').classList.remove('dim'); clearTimeout(fadeT); fadeT=setTimeout(function(){ $('bar').classList.add('dim'); },3000); }
  document.addEventListener('mousemove', function(e){ if(e.clientY > innerHeight-80) wake(); });
  document.addEventListener('keydown', function(e){ if(e.key==='Escape') wake(); if(/^[1-3]$/.test(e.key)){ goto(['standby','music','article'][+e.key-1]); } });
  $('bar').addEventListener('mouseenter', wake);
  wake();

  $('visuallyOk').addEventListener('click', function(){ $('visually').style.display='none'; LS.setItem('cds.visuallyOk','1'); });

  // ── 控制台下行（与 console.html / display.html 共用通道） ──
  // V2.3：单屏模式没有板书场景，收到 cast 指令一律忽略（板书只在「控制台 + 投屏端」形态出现）
  function onDownlink(ev){
    var d=ev.data||{};
    if(d.kind==='scene' && d.scene){
      if(d.scene==='cast'){ sys('单屏模式没有板书模块：板书请用控制台 + 投屏端',2200); return; }
      S.scene=d.scene; render();
    }
    if(d.kind==='standby'){ S.standby.mode=d.mode||'theme'; save(); render(); }
    if(d.kind==='music'){ if(typeof d.idx==='number') S.music.idx=d.idx; if(typeof d.pos==='number') S.music.pos=d.pos;
      if(typeof d.playing==='boolean') S.music.playing=d.playing;
      if(d.title){ S.music.items=[{t:d.title,dur:d.dur||245000}]; S.music.idx=0; }
      render(); }
    // 已有 unit / fitOnePage 指令一律按「按节」处理或忽略，不再切换单位
    if(d.kind==='scroll'){ stepArticle(d.direction||'next', d.steps); return; }
    if(d.kind==='articleUnit'){ return; }
    if(d.kind==='fitOnePage'){ return; }
    if(d.kind==='article'){ if(typeof d.idx==='number' && d.idx!==S.article.idx){ S.article.idx=d.idx; A.subPage=0; }
      if(typeof d.section==='number'){ A.sectionIndex=d.section; A.subPage=0; }
      if(S.scene!=='article' && d.cast!==false) S.scene='article';
      if(typeof d.cast==='boolean'){ S.article.cast=d.cast; if(d.cast) S.scene='article'; }
      render(); if(S.scene==='article') afterLayout(); }
    if(d.kind==='style'){ var sc=d.style&&d.style.scene||'article'; S.styles[sc]=Object.assign(S.styles[sc]||{},d.style||{}); save(); _ackPending=true; applySceneStyle(S.scene); render(); }
  }
  if(BC) BC.onmessage=onDownlink;
  REAL.onCommand(function(d){ onDownlink({data:d}); });

  // ── 启动：真实设备身份 + 实时通道（无演示深链、无假内容）──
  render();
  if(ME && ME.state==='bound'){
    REAL.connect();
    if(!REAL.channelReady()) sys('实时通道未配置：'+(ME.realtimeReason||'未知原因')+'，仅本机交互可用');
  } else if(ME && ME.realtimeReason){
    sys('实时通道未配置：'+ME.realtimeReason);
  }
  if(S.scene==='article') afterLayout();
})().catch(function(e){ if(window.console) console.error('[cds] screen init failed', e); });

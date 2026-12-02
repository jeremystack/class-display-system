// REAL-BACKEND CONSOLE — generated from frozen prototype V2.3.11 (DO NOT EDIT BY HAND)
(async function(){
  'use strict';
  var LS = window.localStorage;
  var BC = null; try{ if('BroadcastChannel' in window) BC = new BroadcastChannel('cds-proto'); }catch(e){ BC = null; }
  var $ = function(id){ return document.getElementById(id); };

  // ── 登录门禁：真实后端 JWT（Cloudflare Worker）──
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
    var lines=String(txt||'').split(/\r?\n/).map(function(x){ return String(x).trim(); }).filter(Boolean);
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
  }
  function esc(s){ return String(s).replace(/[&<>"]/g,function(c){return {'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;'}[c];}); }
  function fmt(ms){ var s=Math.max(0,Math.floor(ms/1000)); return String(Math.floor(s/60)).padStart(2,'0')+':'+String(s%60).padStart(2,'0'); }
  function toast(msg, isErr){
    var box=$('toasts'); var d=document.createElement('div');
    d.className='toast'+(isErr?' err':''); d.textContent=msg; box.appendChild(d);
    while(box.children.length>3) box.firstChild.remove();
    setTimeout(function(){ d.remove(); }, 3600);
  }

  // ── 演示数据 ──
  var LYRICS = ['宇宙广阔无垠','我心灵得安宁','如海洋般深沉','主恩典够我用','我安然躺卧',
    '他使我灵魂苏醒','引我走义路','我虽行过死荫幽谷','也不怕遭害','因你与我同在',
    '你的杖你的竿','都安慰我','在我敌人面前','你为我摆设筵席','你用油膏了我的头',
    '使我的福杯满溢','我一生一世','必有恩惠慈爱随着我','我且要住在','耶和华的殿中',
    '直到永远','哈利路亚','赞美主名','阿们'];

  var VERSES = {
    23: [['1','耶和华是我的牧者，我必不致缺乏。'],['2','他使我躺卧在青草地上，领我在可安歇的水边。'],['3','他使我的灵魂苏醒，为自己的名引导我走义路。'],['4','我虽然行过死荫的幽谷，也不怕遭害，因为你与我同在。'],['5','在我敌人面前，你为我摆设筵席；你用油膏了我的头，使我的福杯满溢。'],['6','我一生一世必有恩惠慈爱随着我，我且要住在耶和华的殿中，直到永远。']],
    3: [['1','此后，约伯开口咒诅自己的生日。'],['2','说：愿我生的那日和说怀了男胎的那夜都灭没。'],['3','愿那日变为黑暗；愿神不从上面寻找它。']]
  };

  // 歌曲本＝接口返回的真实分类 categoryId；只保留曲库中实际存在的分类。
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
  }
  // 曲库初值＝一次「同步接口」后的结果：id 对应 sgb/{id}，LRC 来自 dmturl.lrc，音频来自 dmturl.adUrl
  // 音频存 R2（V2.3.9）：键名 {目录}/{NNN}.{歌名}{-合}.mp3；前 6 首演示"已在 R2"，其余演示"待补"
  var SONGS = [
    {id:'n001',book:'new',num:'001',t:'我爱我的祖国',dur:245000,audio:'新编/001.我爱我的祖国.mp3'},
    {id:'n002',book:'new',num:'002',t:'我心灵得安宁',dur:245000,audio:'新编/002.我心灵得安宁.mp3',chorus:'新编/002.我心灵得安宁-合.mp3'},
    {id:'n003',book:'new',num:'003',t:'奇异恩典',dur:222000,audio:'新编/003.奇异恩典.mp3'},
    {id:'n004',book:'new',num:'004',t:'靠近主',dur:310000,audio:'新编/004.靠近主.mp3'},
    {id:'n005',book:'new',num:'005',t:'主是我力量',dur:236000,audio:'新编/005.主是我力量.mp3'},
    {id:'n006',book:'new',num:'006',t:'一生跟随',dur:258000,audio:'新编/006.一生跟随.mp3'},
    {id:'t001',book:'trad',num:'001',t:'万古磐石',dur:247000},
    {id:'t002',book:'trad',num:'002',t:'我灵镇静',dur:268000},
    {id:'t003',book:'trad',num:'003',t:'荣耀归于真神',dur:231000},
    {id:'t004',book:'trad',num:'004',t:'圣哉三一',dur:254000},
    {id:'c001',book:'child',num:'001',t:'小小双手为主做工',dur:128000},
    {id:'c002',book:'child',num:'002',t:'耶稣爱我我知道',dur:135000},
    {id:'c003',book:'child',num:'003',t:'天父的花园',dur:142000},
    {id:'x001',book:'xmas',num:'001',t:'平安夜',dur:205000},
    {id:'x002',book:'xmas',num:'002',t:'普世欢腾',dur:188000}
  ].map(function(s){ s.src='api'; return s; });
  // 接口示例：两首带 LRC（其余留空，打开时按总时长等分播种占位词）
  function lrcStamp(sec){
    var m=Math.floor(sec/60), s=sec-m*60;
    return '['+String(m).padStart(2,'0')+':'+(s<10?'0':'')+s.toFixed(2)+']';
  }
  SONGS[1].lrc = LYRICS.slice(0,8).map(function(t,i){ return lrcStamp(i*24+6)+t; }).join('\n');
  SONGS[9].lrc = LYRICS.slice(0,6).map(function(t,i){ return lrcStamp(i*32+10)+t; }).join('\n');
  function bookOf(id){ for(var i=0;i<SONGBOOKS.length;i++) if(SONGBOOKS[i].id===id) return SONGBOOKS[i];
    var nm=CAT_LABEL[id]||id; return {id:id, abbr:nm.charAt(0), name:nm, count:0}; }
  function songById(id){ for(var i=0;i<SONGS.length;i++) if(SONGS[i].id===id) return SONGS[i]; return null; }
  function songLabel(s){ var b=bookOf(s.book); return '【'+b.name+'】'+(s.num?s.num+'.':'')+s.t; }
  // 列表/标题用：拆成「书简称+编号」（不被省略号吃掉）与歌名两段
  function labelParts(it){
    if(it && it.book){
      var b=bookOf(it.book), pre='【'+b.name+'】'+(it.num?it.num+'.':''), nm=String(it.t||'');
      if(nm.indexOf('【')===0) return {abbr:'', rest:nm};
      return {abbr:pre, rest:nm};
    }
    return {abbr:'', rest:String((it&&it.t)||'')};
  }
  function itemLabel(it){ var p=labelParts(it); return p.abbr+p.rest; }

  // 圣经 66 卷（和合本卷名 · 章数）：左栏数据源
  var BIBLE='创世记 50,出埃及记 40,利未记 27,民数记 36,申命记 34,约书亚记 24,士师记 21,路得记 4,撒母耳记上 31,撒母耳记下 24,列王纪上 22,列王纪下 25,历代志上 29,历代志下 36,以斯拉记 10,尼希米记 13,以斯帖记 10,约伯记 42,诗篇 150,箴言 31,传道书 12,雅歌 8,以赛亚书 66,耶利米书 52,耶利米哀歌 5,以西结书 48,但以理书 12,何西阿书 14,约珥书 3,阿摩司书 9,俄巴底亚书 1,约拿书 4,弥迦书 7,那鸿书 3,哈巴谷书 3,西番雅书 3,哈该书 2,撒迦利亚书 14,玛拉基书 4,马太福音 28,马可福音 16,路加福音 24,约翰福音 21,使徒行传 28,罗马书 16,哥林多前书 16,哥林多后书 13,加拉太书 6,以弗所书 6,腓立比书 4,歌罗西书 4,帖撒罗尼迦前书 5,帖撒罗尼迦后书 3,提摩太前书 6,提摩太后书 4,提多书 3,腓利门书 1,希伯来书 13,雅各书 5,彼得前书 5,彼得后书 3,约翰一书 5,约翰二书 1,约翰三书 1,犹大书 1,启示录 22'
    .split(',').map(function(x){ var p=x.split(' '); return {n:p[0], c:+p[1]}; });
  // 66 卷简写（流式布局用；悬停显示全名与章数）
  var ABBR={'创世记':'创','出埃及记':'出','利未记':'利','民数记':'民','申命记':'申','约书亚记':'书',
    '士师记':'士','路得记':'得','撒母耳记上':'撒上','撒母耳记下':'撒下','列王纪上':'王上','列王纪下':'王下',
    '历代志上':'代上','历代志下':'代下','以斯拉记':'拉','尼希米记':'尼','以斯帖记':'斯','约伯记':'伯',
    '诗篇':'诗','箴言':'箴','传道书':'传','雅歌':'歌','以赛亚书':'赛','耶利米书':'耶','耶利米哀歌':'哀',
    '以西结书':'结','但以理书':'但','何西阿书':'何','约珥书':'珥','阿摩司书':'摩','俄巴底亚书':'俄',
    '约拿书':'拿','弥迦书':'弥','那鸿书':'鸿','哈巴谷书':'哈','西番雅书':'番','哈该书':'该','撒迦利亚书':'亚',
    '玛拉基书':'玛','马太福音':'太','马可福音':'可','路加福音':'路','约翰福音':'约','使徒行传':'徒',
    '罗马书':'罗','哥林多前书':'林前','哥林多后书':'林后','加拉太书':'加','以弗所书':'弗','腓立比书':'腓',
    '歌罗西书':'西','帖撒罗尼迦前书':'帖前','帖撒罗尼迦后书':'帖后','提摩太前书':'提前','提摩太后书':'提后',
    '提多书':'多','腓利门书':'门','希伯来书':'来','雅各书':'雅','彼得前书':'彼前','彼得后书':'彼后',
    '约翰一书':'约一','约翰二书':'约二','约翰三书':'约三','犹大书':'犹','启示录':'启'};
  // 常见别名/口误（用户输入「创世纪」也要能筛出「创世记」）
  var ALIAS={'创世记':'创世纪','诗篇':'诗篇 诗','使徒行传':'使徒','启示录':'启示','传道书':'传道',
    '雅歌':'雅歌 歌中之歌','腓利门书':'腓利门','希伯来书':'希伯来','犹大书':'犹大','约书亚记':'约书亚',
    '士师记':'士师','路得记':'路得','撒母耳记上':'撒母耳上','撒母耳记下':'撒母耳下'};
  function bookAb(br){ return ABBR[br] || br; }
  function bookKeys(b){
    var n=b.n, short=n.replace(/(记|书|篇|福音)$/,'');
    return n+' '+bookAb(n)+' '+short+' '+(ALIAS[n]||'');
  }

  // 原型经文样例：仅诗篇 23 / 约伯记 3 为真实文本，其余按章号生成占位节（真实经文由 wenzhang_verses 提供）
  function chapSections(book, ch){
    ch=+ch||1;
    var id=bookIdOf(book), key=id+':'+ch;
    if(VERSE_CACHE[key] && VERSE_CACHE[key].length) return VERSE_CACHE[key];
    // 未命中即按需加载（选章/切章/首次渲染都会触发）；in-flight 去重在 loadChapter 内。
    loadChapter(book, ch);
    if(book==='诗篇' && ch===23) return VERSES[23].map(function(v){ return {sn:v[0], text:v[1]}; });
    if(book==='约伯记' && ch===3) return VERSES[3].map(function(v){ return {sn:v[0], text:v[1]}; });
    return [{sn:'1', text:'（真实经文加载中…）'}];
  }

  // 内置背景（SVG data URI，离线可用）
  function svgBg(c1,c2,c3,label){
    var s='<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 1280 720">'
      +'<defs><linearGradient id="g" x1="0" y1="0" x2="0" y2="1">'
      +'<stop offset="0" stop-color="'+c1+'"/><stop offset="1" stop-color="'+c2+'"/></linearGradient></defs>'
      +'<rect width="1280" height="720" fill="url(#g)"/>'
      +'<circle cx="1010" cy="150" r="86" fill="'+c3+'" opacity=".55"/>'
      +'<path d="M0 560 L220 470 L420 560 L600 430 L820 570 L1010 480 L1280 570 L1280 720 L0 720 Z" fill="'+c3+'" opacity=".28"/>'
      +'<path d="M0 640 L260 560 L520 650 L760 560 L1010 660 L1280 590 L1280 720 L0 720 Z" fill="'+c3+'" opacity=".22"/>'
      +'</svg>';
    return 'data:image/svg+xml;charset=utf-8,'+encodeURIComponent(s);
  }
  var PRESET_BGS = [
    {id:'p1', name:'晨光',   src:svgBg('#1b2a4a','#0d1526','#8ab4f8')},
    {id:'p2', name:'暖阳',   src:svgBg('#3a2a1d','#141014','#e0a86a')},
    {id:'p3', name:'星空',   src:svgBg('#101a33','#05070d','#c7d7ff')}
  ];

  // ── 状态 ──
  function load(k, dflt){ try{ var v=LS.getItem(k); return v?JSON.parse(v):dflt; }catch(e){ return dflt; } }
  function save(k, v){ try{ LS.setItem(k, JSON.stringify(v)); }catch(e){} }

  var S = {
    theme: LS.getItem('cds.v1128.theme') || 'night',
    scene: 'standby',
    cf: Math.max(.8, Math.min(1.6, +(LS.getItem('cds.v1128.cf')||1))),
    devices: (function(){
      // 演示初值：默认已有一台「注册在册」的屏幕（在线=1、未连接=0），
      // 打开 display.html 后心跳上来 → 已连接=1。这样两义一眼可分。
      var d = load('cds.v1128.devices', null);
      if(d && d.length) return d;
      try{ if(!LS.getItem('cds.v1128.deviceId')) LS.setItem('cds.v1128.deviceId','dev_demo'); }catch(e){}
      var seed = [{id:'dev_demo', label:'教室屏幕 01', ts:0}];
      save('cds.v1128.devices', seed);
      return seed;
    })(),
    standby: load('cds.v1128.standby', null) || {sel:1, edit:false, items:[
      {id:'black', kind:'black', name:'黑屏'},
      {id:'p1', kind:'image', name:'晨光', src:PRESET_BGS[0].src, fit:'cover'},
      {id:'p2', kind:'image', name:'暖阳', src:PRESET_BGS[1].src, fit:'cover'}
    ]},
    music: load('cds.v1128.music', null) || {idx:0, playing:false, pos:0, fs:24, items:[
      {sid:'n002', t:'我心灵得安宁', m:'4:05', dur:245000, book:'new', num:'002'},
      {sid:'n003', t:'奇异恩典', m:'3:42', dur:222000, book:'new', num:'003'},
      {sid:'n004', t:'靠近主', m:'5:10', dur:310000, book:'new', num:'004'}
    ]},
    recent: load('cds.v1128.recent', ['n001','n003','t001','c002']),
    article: load('cds.v1128.article', null) || {idx:0, sec:0, cast:false, cpl:14, fs:72, lh:1.75, items:[
      {t:'诗篇 23 章', v:'诗篇', ch:23},
      {t:'约伯记 3 章', v:'约伯记', ch:3}
    ]},
    cast: load('cds.v1128.cast', null) || {active:false, draft:'', lines:6, fs:72, lh:1, text:''},
    onScreen: {kind:'standby', name:''},
    remote: null,          // 屏端回报的 pageMap：{sectionIndex, subPage, subCount, viewLines}
    code: LS.getItem('cds.v1128.code') || newCode()
  };
  if(!S.music.idx && S.music.items.length) S.music.idx = S.music.idx || 0;
  if(!S.music.fs) S.music.fs = 24;

  // 曲库持久化：接口同步来的条目 + 手动维护的条目，共用一份（原型用 localStorage 顶替服务端 music_items 表）
  (function(){
    var savedSongs = load('cds.v1128.songs', null);
    if(savedSongs && savedSongs.length) SONGS = savedSongs; else save('cds.v1128.songs', SONGS);
    S.libSyncedAt = LS.getItem('cds.v1128.libsync') || '';
  })();
  // 歌词模型：每句＝{t 词, at 该句起始毫秒}；每首歌各自一套打点（lyMap，按 sid 存）
  function normLy(arr){
    return (arr||[]).map(function(o){
      return (typeof o==='string') ? {t:o, at:0} : {t:String(o.t||''), at:Math.max(0,+o.at||0)};
    }).sort(function(a,b){ return a.at-b.at; });
  }
  function seedLyrics(it){
    var dur=(it||{}).dur||245000, n=LYRICS.length;
    return LYRICS.map(function(t,i){ return {t:t, at:Math.round(i*dur/n)}; });
  }
  function songSid(it){ return (it||{}).sid || ('idx'+S.music.idx); }
  function setSongLy(){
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
  }
  // 歌词文本与打点分两次乐观写；4098（版本冲突）就重取版本再试一次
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
    sortLy(); await saveLy(); saveAll(); renderMusic();
    if(S.music.stage==='lyric') sendMusic();     // 正在投屏就即时同步（含改词、打点、加减句）
  }
  S.music.lyMap = load('cds.v1128.lymap', null) || {};
  if(!S.music.stage) S.music.stage='bg';      // bg＝投屏显示待机背景 | title＝歌名卡 | lyric＝歌词
  S.music.edit=!!S.music.edit;
  setSongLy();
  function newCode(){ return String(Math.floor(100000+Math.random()*900000)); }
  function saveAll(){
    save('cds.v1128.devices', S.devices); save('cds.v1128.standby', S.standby);
    save('cds.v1128.music', {idx:S.music.idx, playing:S.music.playing, pos:S.music.pos, fs:S.music.fs, items:S.music.items});
    save('cds.v1128.lymap', S.music.lyMap||{});
    save('cds.v1128.article', S.article); save('cds.v1128.cast', S.cast);
    save('cds.v1128.recent', S.recent);
    save('cds.v1128.songs', SONGS);
    if(typeof persistPreselections==='function') persistPreselections();
  }
  function send(msg){
    if(typeof sendReal==='function') void sendReal(msg);
    try{ if(BC) BC.postMessage(msg); }catch(e){}
    // 没有 BroadcastChannel 的场合（file:// 直接打开）用 localStorage 顶替
    try{ LS.setItem('cds.v1128.last', JSON.stringify({t:Date.now(), msg:msg})); }catch(e){}
  }

  // ── 主题 ──
  function applyTheme(){
    document.body.className = S.theme;
    LS.setItem('cds.v1128.theme', S.theme);
    [].slice.call(document.querySelectorAll('#themeSeg button')).forEach(function(b){
      b.setAttribute('aria-pressed', String(b.dataset.theme===S.theme));
    });
  }
  function setTheme(t, broadcast){
    S.theme=t; applyTheme();
    if(broadcast) send({kind:'theme', theme:t});
    toast(t==='day'?'已切到白天（奶白）：投屏底色同步':'已切到夜间：投屏底色同步');
  }

  // ── 控制码 ──
  var rotArmed=false, rotTimer=null;
  function renderCode(){
    var c=S.code, mask=c.slice(0,3)+' '+c.slice(3);
    $('codeMask').textContent='••• •••';
    $('codeReal').textContent=mask;
    var m=$('codeModalVal'); if(m) m.textContent=mask;
    LS.setItem('cds.v1128.code', c);
  }
  async function rotateCode(){
    var n=S.devices.length;
    if(n>0 && !rotArmed){
      rotArmed=true; rotTimer=setTimeout(function(){ rotArmed=false; },3000);
      toast('再点一次确认：会让 '+n+' 台屏幕回输码页', true); return;
    }
    rotArmed=false; clearTimeout(rotTimer);
    try{
      var d=await REAL.api('POST','/control-code/rotate');
      S.code=String(d.code||''); renderCode();
      S.devices=[]; saveAll(); renderStatus(); renderDevRows();
      toast('已换码：'+n+' 台屏幕回输码页，请用新码重新输入');
    }catch(e){ toast('换码失败：'+(e.message||e), true); }
  }

  // ── 终端状态（在线＝注册在册；已连接＝MQTT 心跳） ──
  function freshMs(d){ return Date.now() - (+d.ts||0); }
  function renderStatus(){
    var reg=S.devices.length, mq=0;
    S.devices.forEach(function(d){ if(freshMs(d) < 6000) mq++; });
    $('nReg').textContent=reg; $('nMq').textContent=mq;
    $('dotReg').className='dot'+(reg?' on':'');
    $('dotMq').className='dot'+(mq?' on':'');
    $('tipRegTxt').textContent=reg; $('tipMqTxt').textContent=mq;
  }
  setInterval(function(){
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
  }, 3000);

  function renderDevRows(){
    var box=$('devRows'); if(!box) return;
    if(!S.devices.length){ box.innerHTML='<div class="empty">还没有屏幕接管这台控制端：在教室屏幕输入上面的控制码。</div>'; return; }
    box.innerHTML=S.devices.map(function(d){
      var on=freshMs(d)<6000;
      return '<div class="songrow" style="border-bottom:1px solid var(--border)">'
        +'<i class="dot" style="width:9px;height:9px;border-radius:50%;background:'+(on?'var(--ok)':'var(--off)')+';display:inline-block"></i>'
        +'<span class="nm">'+esc(d.label||d.id)+'</span>'
        +'<span class="dur">'+esc(d.id)+'</span>'
        +'<span class="badge">'+(on?'已连接':'在线·未连接')+'</span>'
        +'<button class="smallbtn" data-kick="'+esc(d.id)+'">移出接管</button></div>';
    }).join('');
    [].slice.call(box.querySelectorAll('[data-kick]')).forEach(function(b){
      b.addEventListener('click', function(){
        var id=b.getAttribute('data-kick');
        REAL.api('POST','/devices/unbind',{deviceId:id}).then(function(){
          S.devices=S.devices.filter(function(x){ return x.id!==id; });
          renderStatus(); renderDevRows(); toast('已移出接管：随时可用同一张码重接');
        }).catch(function(e){ toast('移出失败：'+e.message,true); });
      });
    });
  }

  // ── 预选列表 ──
  var pickFilter='';
  function renderPick(){
    var mq = function(t){ return !pickFilter || t.toLowerCase().indexOf(pickFilter.toLowerCase())>=0; };
    $('musicList').innerHTML = S.music.items.map(function(it,i){
      if(!mq(it.t)) return '';
      var act = (S.scene==='music' && i===S.music.idx), lp=labelParts(it);
      return '<li data-kind="music" data-i="'+i+'" class="'+(act?'active':'')+'" title="'+esc(itemLabel(it))+'">'
        +'<span class="idx">'+(i+1)+'</span>'
        +(lp.abbr?'<span class="abbr">'+esc(lp.abbr)+'</span>':'')
        +'<span class="t">'+esc(lp.rest)+'</span><span class="m">'+esc(it.m)+'</span>'
        +'<span class="mv"><button data-up="'+i+'" title="上移">↑</button><button data-down="'+i+'" title="下移">↓</button><button data-del="'+i+'" title="移除">✕</button></span></li>';
    }).join('') || '<li class="empty" style="cursor:default">'+ (pickFilter?'没有匹配的曲目':'今天还没排音乐，点下面＋添加') +'</li>';
    $('articleList').innerHTML = S.article.items.map(function(it,i){
      if(!mq(it.t)) return '';
      var act=(S.scene==='article' && i===S.article.idx);
      return '<li data-kind="article" data-i="'+i+'" class="'+(act?'active':'')+'">'
        +'<span class="idx">'+(i+1)+'</span><span class="t">'+esc(it.t)+'</span><span class="m">'+esc(it.v)+'</span>'
        +'<span class="mv"><button data-del="'+i+'" title="移除">✕</button></span></li>';
    }).join('') || '<li class="empty" style="cursor:default">'+ (pickFilter?'没有匹配的经文':'今天还没排经文') +'</li>';
    $('mCount').textContent=S.music.items.length+' 条';
    $('aCount').textContent=S.article.items.length+' 条';
  }
  function openPick(){
    document.querySelector('.pick').classList.add('open'); $('pickMask').classList.add('show');
    var t=$('pickToggleMobile'); if(t) t.setAttribute('aria-pressed','true');
  }
  function closePick(){
    document.querySelector('.pick').classList.remove('open'); $('pickMask').classList.remove('show');
    var t=$('pickToggleMobile'); if(t) t.setAttribute('aria-pressed','false');
  }
  $('pickCloseMobile').addEventListener('click', closePick);
  $('pickMask').addEventListener('click', closePick);
  $('pickSearchBtn').addEventListener('click', function(){
    var s=$('pickSearch'); s.hidden=!s.hidden; if(!s.hidden) $('pickSearchInput').focus();
  });
  $('pickBorderSearch').addEventListener('click', function(){
    var s=$('pickSearch'); s.hidden=!s.hidden; if(!s.hidden) $('pickSearchInput').focus();
  });
  $('pickSearchInput').addEventListener('input', function(){ pickFilter=this.value.trim(); renderPick(); });

  // ── 场景 ──
  function setScene(sc, opts){
    opts=opts||{};
    if(sc===S.scene && !opts.force){ return; }
    if((sc==='article'||sc==='cast') && S.music.playing){
      S.music.playing=false; send({kind:'music', playing:false, pos:S.music.pos, idx:S.music.idx});
      toast('音乐已暂停（'+(sc==='cast'?'板书':'文章')+'期间不播放音乐）');
    }
    S.scene=sc;
    // Q3：文章/板书/音乐一律「点发送/播放才上屏」——切场景本身不改投屏
    if(sc==='standby'){ send({kind:'standby', mode: (S.standby.items[S.standby.sel]||{}).kind==='black'?'blank':'theme', bg:bgPayload()}); }
    render();
  }
  function renderTabs(){
    [].slice.call(document.querySelectorAll('#tabs button')).forEach(function(b){
      b.setAttribute('aria-selected', String(b.dataset.scene===S.scene));
    });
  }
  function stageEl(){ return $('stage'); }

  // ── 待机 ──
  function bgPayload(){
    var it=S.standby.items[S.standby.sel]||S.standby.items[0];
    return {kind:it.kind, src:it.src||'', fit:it.fit||'cover', name:it.name||''};
  }
  function sendStandby(broadcast){
    var it=S.standby.items[S.standby.sel]||S.standby.items[0];
    var msg={kind:'standby', mode:(it.kind==='black'?'blank':'theme'), bg:bgPayload(), sel:S.standby.sel, theme:S.theme};
    if(broadcast){ send(msg); S.onScreen={kind:'standby', name:(it.kind==='black'?'黑屏':it.name)}; }
    save('cds.v1128.standby', S.standby);
    return msg;
  }
  // 背景条的存储信息（原型：预置图为占位；上传图为 R2 对象）
  function r2Note(it){
    if(!it) return '';
    if(it.kind==='black') return '黑屏不占存储。';
    if(it.key) return '存于 R2：<b style="color:var(--text)">'+esc(it.key)+'</b>'
      +(it.w?(' · '+it.w+'×'+it.h):'')+(it.bytes?(' · '+Math.round(it.bytes/1024)+'KB'):'');
    return '预置示例图（未存 R2）';
  }
  function renderStandby(){
    var items=S.standby.items, sel=S.standby.sel, cur=items[sel]||items[0];
    var thumbs=items.map(function(it,i){
      var bg = it.kind==='black' ? '' : 'background-image:url(\''+it.src+'\')';
      return '<button class="thumb'+(it.kind==='black'?' black':'')+(i===sel?' active':'')+'" data-th="'+i+'" style="'+bg+'" title="'+esc(it.name||'')+'">'
        +'<span class="cap">'+esc(it.kind==='black'?'黑屏':(it.name||'背景 '+(i)))+'</span>'
        +(it.kind==='black'?'':'<span class="del" data-bgdel="'+i+'" title="删除这张背景">✕</span>')
        +'</button>';
    }).join('');
    if(S.standby.edit){
      thumbs += '<button class="thumb addimg" id="sbAdd"><span style="font-size:18px;line-height:1">＋</span><span>添加背景</span><span style="font-size:10px;opacity:.8">上传到 R2 · ≤1920×1080</span></button>';
    }
    var fitRow = (cur.kind==='image')
      ? '<div class="fitrow">显示方式'+
        '<div class="seg" id="fitSeg"><button data-fit="contain" aria-pressed="'+(cur.fit!=='cover')+'">保持宽高比</button>'+
        '<button data-fit="cover" aria-pressed="'+(cur.fit==='cover')+'">铺满屏幕</button></div>'+
        '<span>黑屏没有这个选项</span></div>'
      : '<div class="fitrow"><span>黑屏：整屏纯黑，不显示任何内容（也就没有「保持宽高比 / 铺满屏幕」）</span></div>';
    stageEl().innerHTML = '<div class="card sbcard">'
      +'<div class="stagehead"><b>待机</b><span class="badge">'+(S.scene==='standby'?'投屏中':'')+'</span>'
      +'<span>教室屏幕此刻显示：'+(cur.kind==='black'?'黑屏':'「'+esc(cur.name||'背景')+'」')+'</span>'
      +'<button class="smallbtn" id="sbEdit" style="margin-left:auto">'+(S.standby.edit?'完成编辑':'编辑模式')+'</button></div>'
      +'<div class="thumbs '+(S.standby.edit?'pickedit':'')+'" id="sbThumbs">'+thumbs+'</div>'
      +fitRow
      +'<div class="preview"><div class="mini" style="'+(cur.kind==='black'?'':"background-image:url('"+cur.src+"');background-size:"+(cur.fit==='cover'?'cover':'contain'))+'">'+(cur.kind==='black'?'纯黑':'')+'</div>'
      +'<div>缩略图第 1 张永远是<b style="color:var(--text)">黑屏</b>；点任意缩略图即切到该背景（待机是实时的，不用再点发送）。<br>'
      +'编辑模式下可增删背景；图片可选「保持宽高比 / 铺满屏幕」，黑屏没有这个选项。</div></div>'
      +'<div class="sbnote">'+r2Note(cur)
      +'<br>PC 与移动端同一套效果：移动端缩略图两列，编辑与显示方式切换都在同一页。'
      +'<br>切到白天模式时，投屏端待机底色同步为奶白；夜间保持当前深色。</div>'
      +'</div>';
    bindStandby();
  }
  function bindStandby(){
    var box=$('sbThumbs');
    box.addEventListener('click', function(e){
      var del=e.target.closest('[data-bgdel]');
      if(del){ e.stopPropagation(); var i=+del.getAttribute('data-bgdel');
        var gone=S.standby.items[i];
        var drop=function(){
          S.standby.items.splice(i,1); if(S.standby.sel>=S.standby.items.length) S.standby.sel=S.standby.items.length-1;
          saveAll(); renderStandby(); sendStandby(true); toast('已删除背景');
        };
        if(gone && String(gone.id||'').indexOf('sb')===0){
          REAL.api('DELETE','/standby/assets/'+encodeURIComponent(gone.id)).then(drop)
            .catch(function(e){ toast('删除失败：'+(e.message||e), true); });
        } else { drop(); }
        return; }
      var t=e.target.closest('[data-th]');
      if(t){ S.standby.sel=+t.getAttribute('data-th'); saveAll(); renderStandby();
        send({kind:'scene', scene:'standby'}); sendStandby(true); return; }
      if(e.target.closest('#sbAdd')){ addBgFile(); }
    });
    var ed=$('sbEdit'); if(ed) ed.addEventListener('click', function(){
      S.standby.edit=!S.standby.edit; saveAll(); renderStandby();
    });
    var fs=$('fitSeg');
    if(fs) fs.addEventListener('click', function(e){
      var b=e.target.closest('button[data-fit]'); if(!b) return;
      var cur=S.standby.items[S.standby.sel]; if(!cur || cur.kind!=='image') return;
      cur.fit=b.getAttribute('data-fit'); saveAll(); renderStandby(); sendStandby(true);
      toast(cur.fit==='cover'?'已设「铺满屏幕」（可能裁掉边缘）':'已设「保持宽高比」（可能留黑边）');
    });
  }
  // ── 待机背景上传：真机走 Cloudflare R2 直传（V2.3.8）──
  // 链路：控制台压缩到 ≤1920×1080 → 向 Worker 要预签名 PUT → 直传 R2 → commit 登记 → 拿对象 URL
  // 原型没有后端，压缩与校验是真做的，上传用计时器模拟，URL 用 dataURL 代替。
  var R2_HOST='https://img.cds-242500.xyz';          // R2 自定义域（真机：对象私有 + 短签名 GET）
  function r2Key(ext){
    var d=new Date(), m=String(d.getMonth()+1).padStart(2,'0');
    var rnd=Math.random().toString(36).slice(2,10);
    return 'standby/'+(ME.id||'u')+'/'+d.getFullYear()+m+'/'+rnd+'.'+ext;
  }
  function fitSize(w,h,maxW,maxH){
    var k=Math.min(1, maxW/w, maxH/h);
    return {w:Math.round(w*k), h:Math.round(h*k)};
  }
  function addBgFile(){
    var inp=document.createElement('input');
    inp.type='file'; inp.accept='image/jpeg,image/png,image/webp';
    inp.onchange=function(){
      var f=inp.files&&inp.files[0]; if(!f) return;
      if(!/^image\/(jpeg|png|webp)$/.test(f.type)){ toast('只收 JPG / PNG / WebP', true); return; }
      var url=URL.createObjectURL(f), img=new Image();
      img.onload=function(){
        var sz=fitSize(img.naturalWidth, img.naturalHeight, 1920, 1080);
        var cv=document.createElement('canvas'); cv.width=sz.w; cv.height=sz.h;
        cv.getContext('2d').drawImage(img, 0, 0, sz.w, sz.h);
        var ext=(f.type==='image/png'?'png':(f.type==='image/webp'?'webp':'jpg'));
        cv.toBlob(function(blob){
          URL.revokeObjectURL(url);
          if(!blob){ toast('图片处理失败，换一张试试', true); return; }
          if(blob.size>1.5*1024*1024){ toast('压缩后仍超过 1.5MB，请换小一点的图', true); return; }
          toast('正在上传：'+Math.round(blob.size/1024)+'KB…');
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
          }).catch(function(e){ toast('上传失败：'+(e.message||e), true); });
        }, ext==='png'?'image/png':'image/jpeg', 0.82);
      };
      img.onerror=function(){ URL.revokeObjectURL(url); toast('这张图读不出来，换一张', true); };
      img.src=url;
    };
    inp.click();
  }

  // ── 音乐 ──
  var lastLyric=-1;
  function curLyric(){
    var L=S.music.ly||[], pos=S.music.pos||0, k=0;
    for(var i=0;i<L.length;i++){ if((L[i].at||0)<=pos) k=i; else break; }
    return Math.max(0, Math.min(Math.max(0,L.length-1), k));
  }
  function fmtMs(ms){
    var v=Math.max(0,Math.round(ms/100))/10, m=Math.floor(v/60), sec=(v-m*60);
    return String(m).padStart(2,'0')+':'+(sec<10?'0':'')+sec.toFixed(1);
  }
  function renderMusic(){
    var it=S.music.items[S.music.idx]||{t:'（清单为空）',m:'--:--',dur:245000};
    var cur=curLyric(), L=S.music.ly||[];
    var lines=L.map(function(o,i){
      return '<div class="ly'+(i===cur?' cur':'')+(i<cur?' past':'')+'" data-ly="'+i+'">'+esc(o.t)+'</div>';
    }).join('');
    var editRows=L.map(function(o,i){
      return '<div class="row'+(i===cur?' on':'')+'">'
        +'<span class="no">'+(i+1)+'</span>'
        +'<span class="tm">'+fmtMs(o.at)+'</span>'
        +'<button class="tap" data-tap="'+i+'" title="播放到这一句时点一下，记下当前进度">打点</button>'
        +'<span class="adj">'
          +'<button data-adj="'+i+'" data-d="-1000" title="提前 1 秒">−1s</button>'
          +'<button data-adj="'+i+'" data-d="-200" title="提前 0.2 秒">−.2</button>'
          +'<button data-adj="'+i+'" data-d="200" title="推后 0.2 秒">+.2</button>'
          +'<button data-adj="'+i+'" data-d="1000" title="推后 1 秒">+1s</button>'
        +'</span>'
        +'<input data-lytxt="'+i+'" value="'+esc(o.t)+'" aria-label="第 '+(i+1)+' 句歌词">'
        +'<button class="del" data-lydel="'+i+'" title="删掉这一句">✕</button>'
        +'</div>';
    }).join('');
    var editBox='<div class="editly" id="editLy">'
      +'<div class="hint2">打点模式：一边播一边点某句右侧的「打点」，就把它钉在当前进度；误差用 ±1s / ±0.2s 微调；'
      +'词也能直接改、✕ 删句、底部 ＋ 加句。改完即存（本机），投屏按新时间码走。'
      +'<br><b>行序＝演唱顺序，按时间码自动排</b>；号是行号，时间码是这一句开始的时间。</div>'
      +editRows
      +'<div class="foot"><button class="smallbtn" data-lyadd="1">＋ 加一句</button>'
      +'<span style="color:var(--muted);font-size:11px">当前进度 '+fmtMs(S.music.pos)+' · 共 '+L.length+' 句</span></div>'
      +'</div>';
    stageEl().innerHTML='<div class="card'+(S.music.edit?' editmode':'')+'">'
      +'<div class="mhead"><b class="mtitle" data-mtitle="1" title="点标题：投屏显示歌名卡">'+esc(itemLabel(it))+'</b>'
      +'<span class="mtip">点标题投屏出歌名</span>'
      +'<span>预选第 '+(S.music.idx+1)+' / '+S.music.items.length+' 首</span>'
      +'<span class="badge '+(S.music.playing?'on':'')+'" style="margin-left:auto">'+(S.music.playing?'● 正在投屏':'○ 仅本机 · 未上屏')+'</span></div>'
      +'<div class="readbar mubar">'
        +'<span class="stepper"><span class="lab">字号</span><button data-mfs="-2" title="减小歌词字号">A−</button><span class="val" id="vMfs">'+S.music.fs+'px</span><button data-mfs="2" title="增大歌词字号">A＋</button></span>'
        +'<button class="smallbtn" data-autotime="1" title="当前曲目没有标准 LRC 时间码时：按曲长等分生成时间码并写入曲库，之后即可正常播放和投屏">⚡ 生成时间码</button>'
        +'<button class="smallbtn" data-medit="1" title="切换打点/编辑模式">'+(S.music.edit?'<span class="lb">✓ 退出打点编辑</span><span class="ls">✓ 退出</span>':'<span class="lb">✎ 打点 / 编辑歌词</span><span class="ls">✎ 打点</span>')+'</button>'
        +(IS_ADMIN?'<button class="smallbtn" data-libopen="1" title="曲库管理：接口同步 / 新增 / 编辑 / 删除">🗂 曲库</button>':'')
        +'<span class="tips">一个控件同时定两端：控制端 '+S.music.fs+'px，投屏按屏宽 0.92 自适应后再叠本档</span>'
      +'</div>'
      +(S.music.edit?editBox:'<div class="lyricbox" id="lyricBox" style="font-size:'+S.music.fs+'px">'+lines+'</div>')
      +'<div class="musicbar">'
        +'<span class="tnum" id="posLabel">'+fmt(S.music.pos)+'</span>'
        +'<div class="track" id="track"><div class="fill" id="fill"></div><div class="knob" id="knob"></div></div>'
        +'<span class="tnum">'+esc(it.m)+'</span>'
        +'<button data-m="prev" title="上一首">⏮</button>'
        +'<button class="playbtn" data-m="toggle">'+(S.music.playing?'暂停':'播放')+'</button>'
        +'<button data-m="next" title="下一首">⏭</button>'
      +'</div></div>';
    syncMusicDom(true);
    var box=$('lyricBox'); if(box){ box.addEventListener('scroll', function(){}, {passive:true}); }
    var tr=$('track');
    if(tr) tr.addEventListener('click', function(e){
      var r=tr.getBoundingClientRect(), p=Math.min(1,Math.max(0,(e.clientX-r.left)/r.width));
      var d=(S.music.items[S.music.idx]||{dur:245000}).dur;
      S.music.pos=Math.round(p*d); syncMusicDom(true);
      if(S.music.playing) sendMusic(); else send({kind:'music', playing:false, pos:S.music.pos, idx:S.music.idx, stage:S.music.stage, action:'seek'});
    });
  }
  function syncMusicDom(force){
    var it=S.music.items[S.music.idx]||{dur:245000};
    var cur=curLyric();
    var fill=$('fill'), knob=$('knob'), pos=$('posLabel');
    if(fill){ var p=Math.min(1,S.music.pos/(it.dur||245000)); fill.style.width=(p*100)+'%'; if(knob) knob.style.left=(p*100)+'%'; }
    if(pos) pos.textContent=fmt(S.music.pos);
    var box=$('lyricBox');
    if(box && (force || cur!==lastLyric)){
      [].slice.call(box.children).forEach(function(el,i){
        el.className='ly'+(i===cur?' cur':'')+(i<cur?' past':'');
      });
      var el=box.children[cur];
      if(el){ box.scrollTop = Math.max(0, el.offsetTop - box.clientHeight/2 + el.offsetHeight/2); }
    } else if(S.music.edit){
      var ed=$('editLy');
      if(ed){ [].slice.call(ed.querySelectorAll('.row')).forEach(function(r,i){ r.classList.toggle('on', i===cur); }); }
    }
    lastLyric=cur;
  }
  function sendMusic(){
    var it=S.music.items[S.music.idx]||{t:'',dur:245000};
    send({kind:'scene', scene:'music'});
    send({kind:'music', playing:S.music.playing, pos:S.music.pos, idx:S.music.idx, title:it.t,
      // 原型仍按 px 传（fs）；实现按 mqtt.md V2.2.38 发 lyricGear 档位，投屏按屏宽自己算
      label:itemLabel(it), fs:S.music.fs, dur:it.dur, lyrics:S.music.ly,
      stage:S.music.stage, bg:bgPayload()});
    if(S.music.playing){ S.article.cast=false; S.cast.active=false; S.onScreen={kind:'music', name:it.t}; }
  }

  // ── 文章 ──
  function artSections(){ var a=S.article.items[S.article.idx]||{v:'诗篇',ch:23}; return chapSections(a.v||'诗篇', a.ch||23); }
  // m→n：投屏内容与控制端正文范围（默认 m=1、n=本章末节；越界钳到边界）
  function artRange(){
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
    return {from:f, to:t, n:n, all:all, list:all.slice(f-1,t), loading:loading};
  }
  function renderArticle(){
    var a=S.article.items[S.article.idx]||{t:'诗篇 23 章',ch:23};
    var R=artRange();
    // 整体重建前先记住滚动位置（重建后 #artBody 是新节点，scrollTop 必然为 0）。
    var _prevBox=$('artBody');
    var _prevScroll=_prevBox? _prevBox.scrollTop : null;
    stageEl().innerHTML='<div class="card">'
      +'<div class="arthead"><b>'+esc(a.t)+'</b><span class="artmeta">'+(R.loading?'正在加载本章经文…':'第 '+(S.article.sec+1)+' 节 / 共 '+R.n+' 节 · 投屏 '+R.from+'–'+R.to+' 节')+'</span>'
      +'<span class="remotehint" id="remoteHint">'+remoteHintText()+'</span>'
      +'<span class="badge '+(S.article.cast?'on':'')+'" style="margin-left:auto">'+(S.article.cast?'● 已上屏':'○ 预览中 · 未上屏')+'</span></div>'
      +'<div class="readbar artrg">'
        +'<span class="stepper" title="m→n：投屏与控制端正文都只显示这一段；m 节仍是投屏第一行"><span class="lab">从</span>'
        +'<button data-rg="from" data-d="-1" title="起始节 −1">−</button>'
        +'<input class="val" id="rgFrom" value="'+R.from+'" inputmode="numeric" aria-label="起始节 m">'
        +'<button data-rg="from" data-d="1" title="起始节 +1">＋</button><span class="lab">节</span></span>'
        +'<span class="stepper"><span class="lab">到</span>'
        +'<button data-rg="to" data-d="-1" title="结束节 −1">−</button>'
        +'<input class="val" id="rgTo" value="'+R.to+'" inputmode="numeric" aria-label="结束节 n">'
        +'<button data-rg="to" data-d="1" title="结束节 +1">＋</button><span class="lab">节</span></span>'
        +'<span class="stepper" title="只改控制端正文（阅读区）字号；不影响投屏字号、音乐歌词与板书"><span class="lab">正文字号</span>'
        +'<button data-cf="-1" title="减小正文字号">A−</button>'
        +'<span class="val" id="cfVal">'+Math.round(S.cf*100)+'%</span>'
        +'<button data-cf="1" title="增大正文字号">A＋</button></span>'
        +'<span class="stepper"><span class="lab">字号</span><button data-st="fs" data-d="-2" title="减小字号">A−</button><span class="val" id="vFs">'+S.article.fs+'px</span><button data-st="fs" data-d="2" title="增大字号">A＋</button></span>'
        +'<span class="tips">m→n 同时决定投屏内容与控制端正文；m 节仍是投屏第一行。点正文任意一行＝发送该节。正文字号只改这台控制机的阅读区，投屏字号看「字号 A−/A＋」</span>'
      +'</div>'
      +'<div class="artbody" id="artBody" style="font-size:'+(15*S.cf).toFixed(1)+'px;line-height:'+S.article.lh+'">'
        +R.list.map(function(s,k){
          var i=R.from-1+k;
          // 当前节只靠 .cur 的左竖条 + 淡底 + 加粗表示，不再在行尾插「◀ 本节」——
          // 那三个字会挤占正文宽度，把小节的换行位推走，反而让阅读区更难读。
          return '<p class="'+(i===S.article.sec?'cur':'')+'" data-sec="'+i+'"><span class="sn">'+esc(s.sn)+'</span>'+esc(s.text)+'</p>';
        }).join('')
      +'</div>'
      // 文章面板只留「上一节 / 下一节 / 每行·字号·行距 +− / 发送本节」。
      // 「整章一屏」入口已按 Jeremyzh 2026-11-28 16:52 裁决移除且不加回：
      // 分页权在投屏端容量（Q1），控制端不降参、不做三档回滚。
      +'<div class="artbar">'
        +'<button data-a="prev">◀ 上一节</button><button data-a="next">下一节 ▶</button>'
        +'<span class="stepper"><span class="lab">每行</span><button data-st="cpl" data-d="-1">−</button><span class="val" id="vCpl">'+S.article.cpl+' 字</span><button data-st="cpl" data-d="1">＋</button></span>'
        +'<span class="stepper"><span class="lab">行距</span><button data-st="lh" data-d="-0.2">−</button><span class="val" id="vLh">'+S.article.lh.toFixed(1)+'</span><button data-st="lh" data-d="0.2">＋</button></span>'
        +'<button class="sendb '+(!S.article.cast?'primary':'')+'" data-a="send">'+(S.article.cast?'结束投屏':'发送')+'</button>'
      +'</div>'
      +'<div class="artnote" style="color:var(--muted);font-size:12px;margin-top:8px">投屏端按<b>自己的容量</b>分页、到第 n 节为止；m 节必须落在第一行；控制端只负责选节。</div>'
      +'</div>';
    // 不自动滚动：只有用户自己滚轮时才动。同书卷同章恢复原位置，换章才回顶部。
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
  function scrollArticle(force){
    var box=$('artBody'); if(!box) return;
    var p=box.querySelector('p[data-sec="'+S.article.sec+'"]'); if(!p) return;
    var lh=parseFloat(getComputedStyle(p).lineHeight)||28;
    var bottomRel=p.offsetTop + p.offsetHeight;
    // 读到倒数第二行 → 自动向上滚出后面的节内容
    if(force || bottomRel > box.scrollTop + box.clientHeight - lh*2){
      box.scrollTo({top:Math.max(0, p.offsetTop - 8), behavior: force?'auto':'smooth'});
    }
  }
  async function stepArticle(k, d){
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
  }
  function sendArticle(){
    var a=S.article.items[S.article.idx]||{t:'诗篇 23 章',ch:23};
    void REAL.api('POST','/control/style',{scene:'article',styleJson:{cpl:S.article.cpl,fs:S.article.fs,lh:S.article.lh}})
      .catch(function(e){ toast('文章样式下行失败：'+(e.message||e), true); });
    send({kind:'scene', scene:'article'});
    var R=artRange();
    S.remote=null;                              // 绝对锚点重发：屏端会从该节首行重排，旧回报作废
    send({kind:'article', active:true, idx:S.article.idx, sec:S.article.sec-R.from+1,
      from:R.from, to:R.to, total:R.n, title:a.t, sections:R.list,
      cpl:S.article.cpl, fs:S.article.fs, lh:S.article.lh});
    S.cast.active=false;                        // 文章接管画面，板书「已上屏」到此为止
    S.onScreen={kind:'article', name:a.t};
  }
  // 屏端回报的"本节还有几屏"：控制台据此决定「下一节」是先翻续屏还是真的跨节
  function remoteHintText(){
    if(!S.article.cast) return '';
    var r=S.remote;
    if(!r) return '投屏：等待屏端回报…';
    var t='投屏：第 '+(r.sectionIndex+1)+' 节';
    if(r.subCount>1) t+=' · 续 '+(r.subPage+1)+'/'+r.subCount;
    t+=' · 本屏 '+(r.viewLines||0)+' 行';
    if(r.subCount>1 && r.subPage<r.subCount-1) t+=' · 还有 '+(r.subCount-1-r.subPage)+' 屏';
    return t;
  }

  // ── 板书 ──
  function renderCast(){
    var draft=S.cast.draft||'';
    var n=(draft?draft.split('\n').length:0);
    stageEl().innerHTML='<div class="card">'
      +'<div class="casthead"><b>板书</b><span>共 '+n+' 行 · 发送行数 '+S.cast.lines+'</span>'
      +'<span>投屏当前：<b style="color:var(--text)">'+screenLabel()+'</b></span>'
      +'<span class="badge '+(S.cast.active?'on':'')+'" style="margin-left:auto">'+(S.cast.active?'● 已上屏':'○ 未上屏')+'</span></div>'
      +'<div class="castarea"><textarea id="castText" placeholder="在这里写板书正文（双击＝发送，PC）">'+esc(draft)+'</textarea></div>'
      +'<div class="castbar">'
        +'<span class="stepper"><span class="lab">行数</span><button data-c="-1">−</button><span class="val" id="vLines">'+S.cast.lines+'</span><button data-c="1">＋</button></span>'
        +'<span class="stepper"><span class="lab">字号</span><button data-cf="-2">−</button><span class="val" id="vCfs">'+S.cast.fs+'px</span><button data-cf="2">＋</button></span>'
        +'<span class="stepper"><span class="lab">行距</span><button data-cl="-0.2">−</button><span class="val" id="vClh">'+S.cast.lh.toFixed(1)+'</span><button data-cl="0.2">＋</button></span>'
        +(S.cast.active?'<button data-a="endcast" class="ghost">结束板书</button>':'')
        +'<button class="primary castsend" data-a="castsend">'+(S.cast.active?'重发（原地替换）':'发送')+'</button>'
      +'</div>'
      +'<div style="color:var(--muted);font-size:12px;margin-top:8px">刚开始切到板书时，投屏仍是待机选中的内容；点「发送」或双击内容区才上屏。屏端内容超出时可竖向滚动，不会自动缩字。</div>'
      +'</div>';
    bindCast();
  }
  function screenLabel(){
    // 以「真正在投屏的东西」为准（刷新后也准）：板书 > 文章 > 音乐 > 待机
    if(S.cast.active) return '板书';
    if(S.article.cast){ var a=S.article.items[S.article.idx]||{}; return '文章 · '+(a.t||''); }
    if(S.music.playing){ var m=S.music.items[S.music.idx]||{}; return '音乐 · '+(m.t||''); }
    var it=S.standby.items[S.standby.sel]||S.standby.items[0]||{};
    return '待机 · '+(it.kind==='black'?'黑屏':(it.name||''));
  }
  function castRange(text, caret, n){
    var lines=text.split('\n'), upto=0, li=0;
    for(; li<lines.length; li++){ upto+=lines[li].length+1; if(caret<upto) break; }
    if(li>=lines.length) li=lines.length-1;
    var start=Math.max(0, li-n+1), seg=lines.slice(start, li+1);
    while(seg.length && !seg[seg.length-1].trim()) seg.pop();
    return {start:start, text:seg.join('\n')};
  }
  async function saveCastStyle(){
    var style={fs:S.cast.fs, lh:S.cast.lh, lines:S.cast.lines};
    try{
      await REAL.api('PUT','/styles/cast',{styleJson:style});
      if(S.cast.active) await REAL.api('POST','/control/style',{scene:'cast',styleJson:style});
    }catch(e){ toast('板书样式保存失败：'+(e.message||e), true); }
  }
  function sendCast(){
    var ta=$('castText'); if(!ta) return;
    S.cast.draft=ta.value;
    var r=castRange(ta.value, ta.selectionStart, S.cast.lines||6);
    if(!r.text.trim()){ toast('光标这一行是空的，没有内容可发送', true); return; }
    S.cast.text=r.text; S.cast.active=true;
    void saveCastStyle();
    send({kind:'scene', scene:'cast'});
    send({kind:'cast', active:true, text:r.text, fs:S.cast.fs, lh:S.cast.lh, lines:S.cast.lines});
    S.article.cast=false;                       // 板书接管画面，文章的「已上屏」到此为止
    S.onScreen={kind:'cast', name:'板书'};
    saveAll(); renderCast();
    toast('已发送第 '+(r.start+1)+'–'+(r.start+r.text.split('\n').length)+' 行');
  }
  function bindCast(){
    var ta=$('castText'); if(!ta) return;
    ta.addEventListener('input', function(){ S.cast.draft=this.value; saveAll();
      var n=(this.value?this.value.split('\n').length:0);
      var h=document.querySelector('.casthead span'); if(h) h.textContent='共 '+n+' 行 · 发送行数 '+S.cast.lines;
    });
    ta.addEventListener('dblclick', function(){ sendCast(); });
  }

  // ── 舞台事件（委托） ──
  stageEl().addEventListener('click', function(e){
    var b;
    if((b=e.target.closest('[data-m]'))){
      var k=b.getAttribute('data-m');
      if(k==='toggle'){
        S.music.playing=!S.music.playing;
        if(S.music.playing){
          S.music.stage='lyric';                 // 歌名上滚 → 进入歌词
          sendMusic();
          toast(S.music.pos>0?'继续播放：投屏回到歌词':'已上屏：歌名上滚，进入歌词');
        }
        else { send({kind:'music', playing:false, pos:S.music.pos, idx:S.music.idx, stage:S.music.stage}); toast('已暂停（投屏画面停住）'); }
      }
      if(k==='prev'){ S.music.idx=Math.max(0,S.music.idx-1); S.music.pos=0; S.music.playing=true; setSongLy(); S.music.stage='lyric'; sendMusic(); }
      if(k==='next'){ S.music.idx=Math.min(S.music.items.length-1,S.music.idx+1); S.music.pos=0; S.music.playing=true; setSongLy(); S.music.stage='lyric'; sendMusic(); }
      render(); return;
    }
    if((b=e.target.closest('[data-mtitle]'))){
      S.music.stage='title';
      sendMusic();
      toast('投屏已显示歌名卡「'+esc((S.music.items[S.music.idx]||{}).t||'')+'」· 点「播放」歌名上滚进入歌词');
      return;
    }
    if((b=e.target.closest('[data-autotime]'))){ void autoTimingCurrent(); return; }
    if((b=e.target.closest('[data-medit]'))){
      S.music.edit=!S.music.edit; saveAll(); renderMusic(); return;
    }
    if((b=e.target.closest('[data-tap]'))){
      var ti=+b.getAttribute('data-tap');
      if(!S.music.ly[ti]) return;
      S.music.ly[ti].at=Math.max(0, Math.round(S.music.pos));
      pushLy();
      toast('已打点：第 '+(ti+1)+' 句 → '+fmtMs(S.music.pos)+(S.music.playing?'':'（当前未播放，先点播放再打点更准）'));
      return;
    }
    if((b=e.target.closest('[data-adj]'))){
      var ai=+b.getAttribute('data-adj'), ad=+b.getAttribute('data-d');
      if(!S.music.ly[ai]) return;
      S.music.ly[ai].at=Math.max(0, (S.music.ly[ai].at||0)+ad);
      pushLy(); return;
    }
    if((b=e.target.closest('[data-lydel]'))){
      var di=+b.getAttribute('data-lydel'), dly=S.music.ly[di]||{};
      // 删句＝把词和时间码一起丢掉，且立即同步到投屏 → 必须二次确认
      askConfirm({
        title:'删除这句歌词？',
        msg:'<div class="quote">第 '+(di+1)+' 句（'+fmtMs(dly.at)+'）<br>'+esc(dly.t||'')+'</div>'
          +'<div class="sub">这句的词和打点时间码会一起消失；若此刻正在投屏歌词，投屏端会立刻同步。删除后只能手动加回来。</div>',
        ok:'删除这句',
        onOk:function(){ S.music.ly.splice(di,1); pushLy(); toast('已删除第 '+(di+1)+' 句'); }
      });
      return;
    }
    if((b=e.target.closest('[data-lyadd]'))){
      S.music.ly.push({t:'（新的一句）', at:Math.max(0, Math.round(S.music.pos))});
      pushLy(); return;
    }
    if((b=e.target.closest('[data-mfs]'))){
      var dm=+b.getAttribute('data-mfs');
      S.music.fs=Math.max(20, Math.min(48, (S.music.fs||24)+dm));
      saveAll(); renderMusic();
      if(S.music.playing || S.onScreen.kind==='music') sendMusic();
      return;
    }
    if((b=e.target.closest('[data-rg]'))){
      var rk=b.getAttribute('data-rg'), rd=+b.getAttribute('data-d'), RG=artRange();
      if(rk==='from') S.article.from=Math.max(1, Math.min(RG.to, RG.from+rd));
      else S.article.to=Math.min(RG.n, Math.max(RG.from, RG.to+rd));
      saveAll(); renderArticle();
      if(S.article.cast) sendArticle();
      return;
    }
    if((b=e.target.closest('[data-st]'))){ stepArticle(b.getAttribute('data-st'), parseFloat(b.getAttribute('data-d'))); return; }
    if((b=e.target.closest('[data-a]'))){
      var a2=b.getAttribute('data-a');
      if(a2==='prev'){
        // 已投屏：只发「后退」意图，翻续屏还是跨节由屏端裁决（红线 9：控制端不持页码）。
        // 控制台的当前节靠 pageMap 回填，不自己猜——猜就会在"本节还没读完"时错跳上一节。
        if(S.article.cast){ send({kind:'articleStep', dir:'prev'}); return; }
        S.article.sec=Math.max(artRange().from-1,S.article.sec-1); saveAll(); renderArticle(); return;
      }
      if(a2==='next'){
        if(S.article.cast){ send({kind:'articleStep', dir:'next'}); return; }
        S.article.sec=Math.min(artRange().to-1,S.article.sec+1); saveAll(); renderArticle(); return;
      }
      if(a2==='send'){
        if(S.article.cast){ S.article.cast=false; S.remote=null; send({kind:'scene',scene:'standby'}); sendStandby(true); toast('已结束投屏：屏幕回待机'); }
        else { S.article.cast=true; sendArticle(); toast('已发送：投屏端从本节第一行开始分页'); }
        saveAll(); renderArticle(); renderPick(); return;
      }
      if(a2==='castsend'){ sendCast(); return; }
      if(a2==='endcast'){ S.cast.active=false; send({kind:'scene',scene:'standby'}); sendStandby(true); saveAll(); renderCast(); toast('已结束板书：屏幕回待机'); return; }
    }
    // 点正文任意一行＝把该节投上屏（等价于点「发送」）；已上屏时相当于按本节重发
    var p=e.target.closest('p[data-sec]');
    if(p){
      S.article.sec=+p.getAttribute('data-sec');
      S.article.cast=true; saveAll(); sendArticle(); renderArticle(); renderPick();
      toast('已发送：第 '+(S.article.sec+1)+' 节起，从投屏第一行开始');
      return;
    }
  });
  stageEl().addEventListener('click', function(e){
    var b=e.target.closest('[data-c],[data-cf],[data-cl]');
    if(!b) return;
    if(b.hasAttribute('data-c')) S.cast.lines=Math.max(1,Math.min(40,S.cast.lines+(+b.getAttribute('data-c'))));
    if(b.hasAttribute('data-cf')) S.cast.fs=Math.max(24,Math.min(160,S.cast.fs+(+b.getAttribute('data-cf'))));
    if(b.hasAttribute('data-cl')) S.cast.lh=Math.max(0.8,Math.min(2.4,Math.round((S.cast.lh+(+b.getAttribute('data-cl')))*10)/10));
    saveAll(); renderCast();
    if(S.cast.active) send({kind:'cast', active:true, text:S.cast.text, fs:S.cast.fs, lh:S.cast.lh, lines:S.cast.lines});
    void saveCastStyle();
  });
  stageEl().addEventListener('change', function(e){
    var inp=e.target; if(!inp || inp.tagName!=='INPUT') return;
    if(inp.hasAttribute && inp.hasAttribute('data-lytxt')){
      var li=+inp.getAttribute('data-lytxt');
      if(S.music.ly[li]){ S.music.ly[li].t=inp.value; pushLy(); }
      return;
    }
    if(inp.id!=='rgFrom' && inp.id!=='rgTo') return;
    var RG=artRange(), v=parseInt(String(inp.value).replace(/[^0-9]/g,''),10);
    if(isNaN(v)){ renderArticle(); return; }
    if(inp.id==='rgFrom') S.article.from=Math.max(1, Math.min(RG.to, v));
    else S.article.to=Math.max(RG.from, Math.min(RG.n, v));
    saveAll(); renderArticle();
    if(S.article.cast) sendArticle();
  });

  // ── 预选列表事件 ──
  document.querySelector('.pickbody').addEventListener('click', function(e){
    var mv=e.target.closest('button[data-up],button[data-down],button[data-del]');
    var li=e.target.closest('li[data-kind]'); if(!li) return;
    var kind=li.dataset.kind, arr=(kind==='music'?S.music.items:S.article.items), i=+li.dataset.i;
    if(mv){
      e.stopPropagation();
      if(mv.dataset.del!==undefined){
        arr.splice(i,1);
        if(kind==='music' && S.music.idx>=arr.length) S.music.idx=Math.max(0,arr.length-1);
        if(kind==='article'){ S.article.idx=Math.min(S.article.idx,Math.max(0,arr.length-1)); S.article.sec=0; S.article.from=1; S.article.to=0; }
      }
      else if(mv.dataset.up!==undefined && i>0){ var t=arr[i-1]; arr[i-1]=arr[i]; arr[i]=t; }
      else if(mv.dataset.down!==undefined && i<arr.length-1){ var t2=arr[i+1]; arr[i+1]=arr[i]; arr[i]=t2; }
      saveAll(); render(); return;
    }
    if(kind==='music'){
      if(!arr.length) return;
      // 只切控制端；投屏不跟着切，点播放才上屏
      S.music.idx=i; S.music.pos=0; S.music.playing=false; S.scene='music';
      S.music.stage='bg';                       // 切歌后投屏＝当前「待机」选中的背景
      setSongLy();
      lastLyric=-1; saveAll(); render();
      // 先发待机背景，再发 music 的 bg 态（两端都认，离线/顺序错也不出错）
      sendStandby(true);
      sendMusic();
      toast('已装载「'+arr[i].t+'」· 投屏＝待机背景；点歌名出歌名卡，点播放才上歌词');
      closePickIfMobile();
    } else {
      if(!arr.length) return;
      S.article.idx=i; S.article.sec=0; S.article.from=1; S.article.to=0; S.scene='article';
      saveAll(); render();
      toast('已切到「'+arr[i].t+'」· 点「发送」才上屏');
      closePickIfMobile();
    }
  });
  function closePickIfMobile(){ if(window.matchMedia('(max-width:900px)').matches) closePick(); }

  // 添加
  document.querySelector('.pickbody').addEventListener('click', function(e){
    var b=e.target.closest('.add'); if(!b) return;
    if(b.dataset.add==='music') openAddModal();
    else { $('verseModal').hidden=false; renderVerseModal(); }
  });

  // ── 添加歌词模态 ──
  var addBook='all', addQuery='';
  function renderAddModal(){
    rebuildSongbooks();
    $('bookCol').innerHTML=SONGBOOKS.map(function(b){
      return '<button data-book="'+b.id+'" aria-pressed="'+(addBook===b.id)+'">'+b.name+'</button>';
    }).join('');
    var list;
    if(addQuery){ list=SONGS.filter(function(s){ return (s.t.indexOf(addQuery)>=0)||(songLabel(s).indexOf(addQuery)>=0); }); }
    else if(addBook==='all'){ list=S.recent.map(songById).filter(Boolean); if(!list.length) list=SONGS.slice(0,6); }
    else { list=SONGS.filter(function(s){ return s.book===addBook; }); }
    var head = addQuery ? ('搜索结果 · '+list.length+' 首')
      : (addBook==='all' ? ('最近播放 · '+list.length+' 首') : (bookOf(addBook).name+' · '+list.length+' 首'));
    $('songCol').innerHTML = '<div class="addhead">'+esc(head)+'</div>'
      + list.map(function(s){
      var inList=S.music.items.some(function(it){ return it.sid===s.id; });
      var lp=labelParts(s);
      return '<div class="songrow" data-song="'+s.id+'">'
        +'<span class="nm">'+(lp.abbr?'<span class="abbr">'+esc(lp.abbr)+'</span>':'')+esc(lp.rest)+'</span>'
        +'<span class="dur">'+fmt(s.dur)+'</span>'
        +'<button class="op '+(inList?'on':'')+'" data-op="'+s.id+'" title="'+(inList?'从预选移除':'加入音乐预选')+'">'+(inList?'−':'＋')+'</button></div>';
    }).join('') || '<div class="empty">没有匹配的歌曲</div>';
  }
  function openAddModal(){ $('addModal').hidden=false; addQuery=''; $('songSearch').value=''; renderAddModal(); }
  $('addModal').addEventListener('click', function(e){
    var b=e.target.closest('button[data-book]');
    if(b){ addBook=b.getAttribute('data-book'); addQuery=''; $('songSearch').value=''; renderAddModal(); return; }
    var op=e.target.closest('[data-op]');
    if(op){
      var id=op.getAttribute('data-op'), s=songById(id);
      var at=S.music.items.findIndex(function(it){ return it.sid===id; });
      if(at>=0){ S.music.items.splice(at,1); if(S.music.idx>=S.music.items.length) S.music.idx=Math.max(0,S.music.items.length-1); toast('已从预选移除'); }
      else { S.music.items.push({sid:s.id, t:s.t, m:fmt(s.dur), dur:s.dur, book:s.book, num:s.num}); toast('已加入预选末尾'); }
      S.recent=[id].concat(S.recent.filter(function(x){ return x!==id; })).slice(0,6);
      saveAll(); renderPick(); renderAddModal(); return;
    }
  });
  $('songSearch').addEventListener('input', function(){ addQuery=this.value.trim(); renderAddModal(); });

  // ══ 曲库 / 数据源 ══════════════════════════════════════════════════════
  // 默认源＝第三方接口（xxx.xxx.top/ry-api），三步：
  //   1) GET /start/shijidb/list?isUpper=1      分类（对应下面「歌曲本」）
  //   2) GET /start/zanmei/sgbList              曲目列表（无分类字段，需与 1 对照）
  //   3) GET /start/zanmei/sgb/{id}             详情：dmturl.adUrl 音频 / dmturl.lrc 歌词
  //                                             / dmturl.banZouUrl 伴奏 / dmturl.gepuUrl 乐谱
  // 手动维护的条目与接口条目并列在一张表里，用 src 区分。
  // 注意：删掉接口条目后，下次同步还会拉回来 —— 长期下架要在接口侧处理。
  var LIB_SRC='all', libQuery='';
  // 原型里的"当前登录账号"。真实实现由 JWT 决定；曲库是全机构共享一份，条目按用户归属。
  var ME={id:USER.id, name:USER.name||USER.id, role:USER.role||'教师'};
  // 同步用的"接口返回"。其中 n001 故意与本地不一致（歌名不同、多带一份 LRC），
  // 用来验证「本机改过的东西不被覆盖」这条规则。
  var API_POOL=[{id:'x003',book:'xmas',num:'003',t:'小伯利恒',dur:196000},
                {id:'t005',book:'trad',num:'005',t:'主活着',dur:283000},
                {id:'c004',book:'child',num:'004',t:'这是天父世界',dur:151000},
                {id:'n001',t:'我爱我的祖国（2026 修订版）',dur:250000,
                 lrc:'[00:06.00]我爱我的祖国\n[00:12.50]无论走到哪里'}];
  // 音频：R2 键 → 公开 URL（V3.0 §5.2.8）。播放只用这个域，不用第三方 adUrl（红线 13）
  var R2_AUDIO_BASE='https://r2files.242500.xyz/praise/';
  function r2AudioUrl(key){
    if(!key) return '';
    return R2_AUDIO_BASE + String(key).split('/').map(encodeURIComponent).join('/');
  }
  function songAudioUrls(s){
    var out=[];
    if(s && s.chorus) out.push(r2AudioUrl(s.chorus));     // -合 排前
    if(s && s.audio) out.push(r2AudioUrl(s.audio));
    return out;
  }
  function normAudioKey(v){
    v=String(v||'').trim();
    if(!v) return '';
    if(/^https?:\/\//i.test(v)){
      var m=/\/praise\/(.+)$/i.exec(v);
      v = m ? decodeURIComponent(m[1]) : v.replace(/^https?:\/\/[^\/]+\//,'');
    }
    return v.replace(/^\/+/,'');
  }
  function libFind(id){ for(var i=0;i<SONGS.length;i++) if(SONGS[i].id===id) return SONGS[i]; return null; }
  // ── 同步合并：接口是「素材源」，本系统是「主」 ──
  // ① 曲库没有的 id → 新增；
  // ② 已有的 id → **只补空字段**，本机任何非空值一律不覆盖、不回退；
  // ③ 歌名 / 分类 / 歌词（含打点）属于本机可编辑字段，同步**永不改写**。
  //    所以"二次编辑过的曲目"在同步后保持原样——点「⟳ 同步接口」不会把老师的活干掉。
  var MERGE_FIELDS=['num','year','dur','musicUrl','banZouUrl','gepuUrl','lrc'];
  function mergeApiSong(p){
    var s=libFind(p.id);
    if(!s){
      var o={}; for(var k in p) o[k]=p[k];
      o.src='api'; o.owner='机构'; o.updatedAt=Date.now();
      SONGS.push(o);
      return {added:1, filled:0, kept:0};
    }
    var filled=0, kept=0;
    MERGE_FIELDS.forEach(function(k){
      var rv=p[k];
      if(rv===undefined || rv===null || rv==='') return;
      var hasLocal=(s[k]!==undefined && s[k]!==null && s[k]!=='');
      if(hasLocal){ kept++; }                 // 本机有值 → 保留
      else { s[k]=rv; filled++; }
    });
    if(filled) s.updatedAt=Date.now();
    return {added:0, filled:filled, kept:kept};
  }
  // 标准 LRC → [{t,at}]（支持一行多时间码；纯文字行无时间码的忽略）
  function parseLrc(txt){
    var out=[];
    String(txt||'').split(/\r?\n/).forEach(function(line){
      var tags=line.match(/\[\d{1,3}:\d{1,2}(?:[.:]\d{1,3})?\]/g);
      if(!tags) return;
      var text=line.replace(/\[[^\]]*\]/g,'').trim();
      if(!text) return;
      tags.forEach(function(tg){
        var p=tg.slice(1,-1).split(':');
        var sec=parseInt(p[0],10)*60+parseFloat(String(p[1]).replace(':','.'));
        if(isFinite(sec)) out.push({t:text, at:Math.max(0,Math.round(sec*1000))});
      });
    });
    return out.sort(function(a,b){ return a.at-b.at; });
  }
  function lyStat(s){
    var m=S.music.lyMap && S.music.lyMap[s.id];
    if(m && m.length) return {n:m.length, from:'打点', timed:true};
    if(s.lrc){ var k=parseLrc(s.lrc).length; if(k) return {n:k, from:'标准LRC', timed:true}; }
    var plain=String(s.lyric||'').split(/\r?\n/).map(function(x){ return x.trim(); }).filter(Boolean);
    if(plain.length) return {n:plain.length, from:'纯文本·待生成时间码', timed:false};
    return {n:0, from:'', timed:false};
  }
  function renderLib(){
    rebuildSongbooks();
    var q=libQuery.toLowerCase();
    var list=SONGS.filter(function(s){
      if(LIB_SRC!=='all' && (s.src||'manual')!==LIB_SRC) return false;
      if(!q) return true;
      return String(s.t||'').toLowerCase().indexOf(q)>=0
        || String(s.num||'').indexOf(q)>=0
        || (bookOf(s.book).name||'').indexOf(q)>=0;
    });
    $('libBody').innerHTML = list.map(function(s){
      // 曲库＝「曲目管理」：只做增删改，不掺预选状态。
      // 选歌进预选是「＋ 添加曲目 → 添加歌词」那条业务，两件事不混在一个弹窗里。
      var lc=lyStat(s), lp=labelParts(s);
      var ly = lc.n ? ('歌词 '+lc.n+' 句·'+lc.from) : '无歌词';
      var genBtn = (!lc.timed && lc.n)
        ? '<button data-libop="gentime" data-id="'+esc(s.id)+'" title="无标准 LRC：按曲长等分生成时间码，之后即可播放/投影；也可点「编辑歌词」手动改">⚡ 生成时间码</button>' : '';
      return '<div class="librow" data-lib="'+esc(s.id)+'">'
        +'<span class="srcbadge '+(s.src==='api'?'api':'manual')+'" title="'+(s.src==='api'?'来自第三方接口':'由 '+esc(s.owner||ME.name)+' 手动添加')+'">'+(s.src==='api'?'接口':'手动')+'</span>'
        +(s.edited?'<span class="srcbadge lock" title="本机改过：同步只补空字段，不会覆盖你的修改">已改</span>':'')
        +'<span class="nm">'+(lp.abbr?'<span class="abbr">'+esc(lp.abbr)+'</span>':'')+esc(lp.rest)+'</span>'
        +'<span class="meta">'+esc(bookOf(s.book).name)+' · '+esc(fmt(s.dur||0))+' · '+ly
          +(s.src==='manual'?' · '+esc(s.owner||ME.name):'')+(s.audio?' · <span class="r2tag">R2</span>':' · <span class="noaud">无音频</span>')+'</span>'
        +'<span class="acts">'
          + genBtn
          +'<button data-libop="edit" data-id="'+esc(s.id)+'" title="编辑歌词（纯文本可直接粘贴；标准 LRC 带时间码）">✎ 词</button>'
          +'<button data-libop="del" data-id="'+esc(s.id)+'" title="从曲库删除">🗑</button>'
        +'</span></div>';
    }).join('') || ('<div class="libempty"><b>'+(libQuery?'没有匹配的曲目':'这一类还是空的')+'</b>'
        +(libQuery?'换个关键词试试，或点右上「＋ 手动添加」':'接口条目点右上「⟳ 同步接口」拉取；自建曲目点「＋ 手动添加」')+'</div>');
    $('libCatN').textContent = SONGBOOKS.length-1+' 类';
    $('libSongN').textContent = SONGS.length+' 首';
    $('libLyN').textContent = SONGS.filter(function(s){ return lyStat(s).n>0; }).length+' 首';
    $('libMineN').textContent = SONGS.filter(function(s){ return s.src!=='api'; }).length+' 首';
    $('libOrgN').textContent = SONGS.filter(function(s){ return s.src==='api'; }).length+' 首';
    $('libAudioN').textContent = SONGS.filter(function(s){ return !!s.audio; }).length+' / '+SONGS.length;
    $('libFoot').textContent = '当前显示 '+list.length+' 首 · 曲库共 '+SONGS.length+' 首'
      +' · 本机改过 '+SONGS.filter(function(s){ return s.edited; }).length+' 首'
      + (IS_ADMIN?'':' · 只读：曲库由管理员维护');
    $('libSyncAt').textContent = S.libSyncedAt ? ('上次同步 '+S.libSyncedAt) : '已从服务端曲库加载（/music/list）';
    var hint=$('libHint');
    if(hint){
      var timed=SONGS.filter(function(s){ return lyStat(s).timed; }).length;
      hint.textContent=(IS_ADMIN?'同步只补空字段 · 本机改过的不覆盖 · ':'')
        + '已时间码 '+timed+' 首 · 纯文本待生成 '+(SONGS.length-timed)+' 首（行内「⚡ 生成时间码」即可播放/投影）';
    }
    var fh=$('libFootHint');
    if(fh) fh.textContent = IS_ADMIN
      ? '✎ 编辑（歌名 / 分类 / 音频 / 歌词） · 🗑 从曲库删除 · ⟳ 同步接口'
      : '只读';
    [].slice.call($('libSeg').children).forEach(function(b){
      b.setAttribute('aria-pressed', b.getAttribute('data-libsrc')===LIB_SRC);
    });
  }
  function openLib(){
    LIB_SRC='all'; libQuery=''; $('libSearch').value='';
    $('libModal').hidden=false; renderLib();
  }
  async function syncLib(){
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
  }
  // ── 单曲编辑（新增 / 修改共用） ──
  var seEditId=null;
  function openSongEdit(id){
    seEditId=id||null;
    var s=id?libFind(id):null;
    $('seTitle').textContent = s?'编辑曲目':'手动添加曲目';
    $('seSrcNote').textContent = !s ? '手动条目 · 仅存本机'
      : (s.src==='api' ? '接口条目 · 改动只存本机，同步不覆盖已改字段' : '手动条目 · 仅存本机');
    $('seBook').innerHTML = SONGBOOKS.filter(function(b){ return b.id!=='all'; })
      .map(function(b){ return '<option value="'+b.id+'">'+esc(b.name)+'</option>'; }).join('');
    $('seBook').value = s?s.book:'local';
    $('seTitleIn').value = s?s.t:'';
    $('seNum').value = s?(s.num||''):'';
    $('seDur').value = s?fmt(s.dur||0):'';
    $('seUrl').value = s?(s.audio||''):'';
    $('seBz').value = s?(s.banZouUrl||''):'';
    $('seGepu').value = s?(s.gepuUrl||''):'';
    $('seLrc').value = s?(s.lrc||s.lyric||''):'';
    $('seDel').style.visibility = s?'visible':'hidden';
    $('songEditModal').hidden=false;
    setTimeout(function(){ $('seTitleIn').focus(); }, 30);
  }
  function parseDur(txt){
    var t=String(txt||'').trim(); if(!t) return 0;
    if(t.indexOf(':')>=0){ var p=t.split(':'); return Math.max(0, Math.round(((parseInt(p[0],10)||0)*60+(parseFloat(p[1])||0))*1000)); }
    var v=parseFloat(t); return isFinite(v)?Math.round(v*1000):0;   // 纯数字按秒
  }
  async function saveSongEdit(){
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
  }
  function delSong(id){
    var s=libFind(id); if(!s) return;
    var n=lyStat(s).n||0;
    askConfirm({
      title:'从曲库删除这首歌？',
      msg:'<div class="quote">'+esc(songLabel(s))+'</div>'
        +'<div class="sub">同时从「今日预选」移除，本机打点（'+n+' 句）一并删除。'
        +(s.src==='api'
          ? '接口条目删掉后，下次「同步接口」还会拉回来 —— 要长期不要它，得在接口侧下架。'
          : '手动条目删除后不可恢复。')+'</div>',
      ok:'下架', onOk:function(){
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
      }
    });
  }
  $('libBody').addEventListener('click', function(e){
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
    }
    if(!IS_ADMIN){ toast('曲库由管理员维护', true); return; }
    if(op==='edit'){ openSongEdit(id); return; }
    if(op==='del'){ delSong(id); return; }
  });
  $('libSearch').addEventListener('input', function(){ libQuery=this.value.trim(); renderLib(); });
  $('libSeg').addEventListener('click', function(e){
    var b=e.target.closest('[data-libsrc]'); if(!b) return;
    LIB_SRC=b.getAttribute('data-libsrc'); renderLib();
  });
  $('libSync').addEventListener('click', syncLib);
  $('libAdd').addEventListener('click', function(){ openSongEdit(null); });
  $('seSave').addEventListener('click', saveSongEdit);
  $('seDel').addEventListener('click', function(){
    if(!seEditId) return;
    var id=seEditId; $('songEditModal').hidden=true; delSong(id);
  });

  // ══ 账号管理（仅管理员）══════════════════════════════════════════
  // 账号自建：建号 / 重置密码 / 停用启用 / 删除。不接统一身份。
  // 原型把账号表放 localStorage（键 cds.v1128.accounts），登录页读同一份。
  var ACC_KEY='cds.v1128.accounts';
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
  }
  // 账号写入全部走后端；本地只保留 GET /accounts 拉回来的镜像
  function saveAccounts(){ return loadAccounts().then(function(){ renderAcct(); }); }
  function fmtStamp(ts){
    if(!ts) return '';
    var d=new Date(ts);
    return (d.getMonth()+1)+'-'+d.getDate()+' '+String(d.getHours()).padStart(2,'0')+':'+String(d.getMinutes()).padStart(2,'0');
  }
  function adminCount(a){ return a.filter(function(x){ return x.role==='管理员' && !x.disabled; }).length; }

  function renderAcct(){
    var a=accounts();
    $('acctBody').innerHTML=a.map(function(x){
      var self=(x.id===USER.id);
      return '<div class="acctrow" data-acc="'+esc(x.id)+'">'
        +'<span class="who">'+esc(x.name||'—')+'<span class="u">'+esc(x.u)+'</span></span>'
        +'<span class="srcbadge '+(x.role==='管理员'?'api':'manual')+'">'+esc(x.role||'教师')+'</span>'
        +'<span class="meta'+(x.disabled?' off':'')+'">'+(x.disabled?'已停用':'正常')
          +(self?' · 当前账号':'')+(x.lastLogin?' · 登录过 '+fmtStamp(x.lastLogin):' · 从未登录')+'</span>'
        +'<span class="acts">'
          +'<button data-accop="pwd" data-id="'+esc(x.id)+'" title="重置密码">重置密码</button>'
          +(self?''
            :'<button data-accop="toggle" data-id="'+esc(x.id)+'">'+(x.disabled?'启用':'停用')+'</button>'
            +'<button data-accop="del" data-id="'+esc(x.id)+'" title="删除账号">🗑</button>')
        +'</span></div>';
    }).join('') || '<div class="libempty"><b>还没有账号</b>点右上「＋ 新建账号」</div>';
    $('acctFoot').textContent='共 '+a.length+' 个 · 启用 '+a.filter(function(x){ return !x.disabled; }).length+' 个';
  }

  var aeMode='new', aeId=null;
  function openAcctEdit(mode, id){
    aeMode=mode; aeId=id||null;
    var a=accounts(), x=id?a.filter(function(v){ return v.id===id; })[0]:null;
    $('aeTitle').textContent = mode==='new' ? '新建账号' : ('重置密码 · '+(x?x.name:''));
    $('aeSub').textContent = mode==='new'
      ? '建好把账号与初始密码线下告诉本人'
      : '重置后旧密码立即失效，本人下次登录用新密码';
    $('aeNameWrap').hidden = (mode!=='new');
    $('aeUserWrap').hidden = (mode!=='new');
    $('aeRoleWrap').hidden = (mode!=='new');
    $('aePwdLab').innerHTML = (mode==='new'?'初始密码':'新密码')+' <span class="req">*</span>';
    $('aeName').value = x?x.name:'';
    $('aeUser').value = x?x.u:'';
    $('aeRole').value = x?(x.role||'教师'):'教师';
    $('aePwd').value='';
    $('acctEditModal').hidden=false;
    setTimeout(function(){ $(mode==='new'?'aeName':'aePwd').focus(); }, 30);
  }
  async function saveAcctEdit(){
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
  }
  $('acctBody').addEventListener('click', function(e){
    var b=e.target.closest('[data-accop]'); if(!b) return;
    var op=b.getAttribute('data-accop'), id=b.getAttribute('data-id');
    var a=accounts(), x=a.filter(function(v){ return v.id===id; })[0]; if(!x) return;
    if(op==='pwd'){ openAcctEdit('pwd', id); return; }
    if(op==='toggle'){
      if(!x.disabled && x.role==='管理员' && adminCount(a)<=1){ toast('至少保留一个启用的管理员', true); return; }
      var nextStatus=x.disabled?'active':'disabled';
      REAL.api('PUT','/accounts/'+encodeURIComponent(x.u),{status:nextStatus}).then(function(){
        return loadAccounts();
      }).then(function(){
        renderAcct();
        toast(nextStatus==='disabled'?('已停用：'+x.name+'（不能登录，数据保留）'):('已启用：'+x.name));
      }).catch(function(e){ toast('账号状态更新失败：'+(e.message||e), true); });
      return;
    }
    if(op==='del'){
      if(x.role==='管理员' && adminCount(a)<=1){ toast('至少保留一个启用的管理员', true); return; }
      askConfirm({
        title:'删除账号？',
        msg:'<div class="quote">'+esc(x.name)+'（'+esc(x.u)+'）</div>'
          +'<div class="sub">删除后不能登录；TA 的今日预选与曲库归属记录仍在（按账号留存）。'
          +'只是暂时不让登录的话，用「停用」更合适。</div>',
        ok:'删除', onOk:function(){
          REAL.api('DELETE','/accounts/'+encodeURIComponent(x.u)).then(function(){
            return loadAccounts();
          }).then(function(){ renderAcct(); toast('已删除：'+x.name); })
            .catch(function(e){ toast('删除失败：'+(e.message||e), true); });
        }
      });
      return;
    }
  });
  $('acctNew').addEventListener('click', function(){ openAcctEdit('new'); });
  $('aeSave').addEventListener('click', saveAcctEdit);
  $('acctBtn').addEventListener('click', function(e){
    e.stopPropagation();
    if(!IS_ADMIN){ toast('只有管理员能管理账号', true); return; }
    $('acctModal').hidden=false; renderAcct();
  });
  $('acctBtn').hidden = !IS_ADMIN;
  if(!IS_ADMIN){ $('libSync').hidden=true; $('libAdd').hidden=true; $('addLibLink').hidden=true; }

  // ── 通用二次确认：危险操作统一走这里（原型不用原生 confirm，样式与暗色主题一致）──
  var cfState=null;
  function askConfirm(o){
    cfState=o||{};
    $('cfTitle').textContent=cfState.title||'确认';
    $('cfMsg').innerHTML=cfState.msg||'';
    $('cfOk').textContent=cfState.ok||'确定';
    // 默认是危险操作（红）；非破坏性动作（如「允许接管」）传 danger:false 走品牌蓝
    $('cfOk').className=(cfState.danger===false?'primary':'danger');
    $('confirmModal').hidden=false;
  }
  $('confirmModal').addEventListener('click', function(e){
    var b=e.target.closest('[data-cf]'); if(!b) return;
    var fn=null, kind=b.getAttribute('data-cf');
    if(kind==='yes' && cfState && typeof cfState.onOk==='function') fn=cfState.onOk;
    if(kind!=='yes' && cfState && typeof cfState.onCancel==='function') fn=cfState.onCancel;
    cfState=null; $('confirmModal').hidden=true;
    if(fn) fn();
  });
  // 曲库入口（音乐阅读条、添加歌词底部）——管理业务，仅管理员
  document.addEventListener('click', function(e){
    if(!e.target.closest('[data-libopen]')) return;
    if(!IS_ADMIN){ toast('曲库由管理员维护', true); return; }
    $('addModal').hidden=true; $('verseModal').hidden=true;   // 不叠三层蒙版
    openLib();
  });

  [].slice.call(document.querySelectorAll('[data-close]')).forEach(function(b){
    b.addEventListener('click', function(){ $(b.getAttribute('data-close')).hidden=true; });
  });
  [].slice.call(document.querySelectorAll('.modal')).forEach(function(m){
    // 编辑表单点蒙版不关（避免填了一半误触空白丢掉）；确认框点蒙版＝取消
    if(m.id==='songEditModal') return;
    m.addEventListener('click', function(e){ if(e.target===m) m.hidden=true; });
  });
  // ── 添加经文：左 1/3 书卷（66 卷）· 右 2/3 章号（10 列网格）· 点选即同步 ──
  var vBook='诗篇', vBookQ='', vChapQ='';
  function vSelected(bk,ch){ return S.article.items.some(function(it){ return it.v===bk && +it.ch===+ch; }); }
  function renderVerseModal(){
    // 搜索同时匹配：全名 / 简写 / 去掉「记·书·篇·福音」的短名 / 常见别名（如「创世纪」）
    var books=BIBLE.filter(function(b){ return !vBookQ || bookKeys(b).indexOf(vBookQ)>=0; });
    $('vBooks').innerHTML=books.map(function(b){
      return '<button class="b'+(b.n===vBook?' on':'')+'" data-vb="'+esc(b.n)+'" aria-pressed="'+(b.n===vBook)+'"'
        +' title="'+esc(b.n+' · 共 '+b.c+' 章')+'" aria-label="'+esc(b.n+'，共 '+b.c+' 章')+'">'
        +esc(bookAb(b.n))+'</button>';
    }).join('') || '<div class="empty">没有匹配的书卷</div>';
    var bd=BIBLE[0]; BIBLE.forEach(function(b){ if(b.n===vBook) bd=b; });
    var list=[], i;
    for(i=1;i<=bd.c;i++) list.push(i);
    if(vChapQ) list=list.filter(function(x){ return String(x).indexOf(vChapQ)===0; });
    $('vChaps').innerHTML=list.length
      ? '<div class="chgrid">'+list.map(function(x){
          var on=vSelected(bd.n,x);
          return '<button class="'+(on?'on':'')+'" data-vc="'+x+'" aria-pressed="'+on+'">'+x+'</button>';
        }).join('')+'</div>'
      : '<div class="empty">本章没有匹配的章号</div>';
    var tip=$('vTip');
    if(tip) tip.textContent='已选 '+S.article.items.length+' 章 · 当前 '+bd.n+'（共 '+bd.c+' 章）· 实时同步到「今日预选」';
  }
  $('verseModal').addEventListener('click', function(e){
    var b=e.target.closest('[data-vb]');
    if(b){ vBook=b.getAttribute('data-vb'); vChapQ=''; $('vcSearch').value=''; renderVerseModal(); return; }
    var c=e.target.closest('[data-vc]');
    if(c){
      var ch=+c.getAttribute('data-vc'), at=-1;
      S.article.items.forEach(function(it,k){ if(it.v===vBook && +it.ch===ch) at=k; });
      if(at>=0){
        S.article.items.splice(at,1);
        S.article.idx=Math.min(S.article.idx, Math.max(0,S.article.items.length-1));
        S.article.sec=0; S.article.from=1; S.article.to=0;
        toast('已移出：'+vBook+' '+ch+' 章');
      } else {
        S.article.items.push({t:vBook+' '+ch+' 章', v:vBook, ch:ch});
        toast('已加入：'+vBook+' '+ch+' 章');
      }
      saveAll(); renderPick(); renderVerseModal(); if(S.scene==='article') renderArticle();
    }
  });
  $('vbSearch').addEventListener('input', function(){ vBookQ=this.value.trim(); renderVerseModal(); });
  $('vcSearch').addEventListener('input', function(){ vChapQ=this.value.trim(); renderVerseModal(); });

  // ── 顶栏事件 ──
  $('themeSeg').addEventListener('click', function(e){
    var b=e.target.closest('button[data-theme]'); if(!b) return;
    setTheme(b.getAttribute('data-theme'), true);
  });
  // 正文字号只落在文章正文（artbody 的内联 font-size 用 S.cf）；与投屏字号、音乐歌词、板书字号无关。
  if(!S.cf || S.cf<0.8 || S.cf>1.6) S.cf = 1;
  function applyCF(){
    document.documentElement.style.setProperty('--cf', S.cf);
    var el=$('cfVal'); if(el) el.textContent=Math.round(S.cf*100)+'%';
    LS.setItem('cds.v1128.cf', S.cf);
  }
  // 面板每次重绘都会重建这两个按钮 → 走事件委托
  document.addEventListener('click', function(e){
    var b=e.target.closest('[data-cf]'); if(!b) return;
    var d=parseInt(b.getAttribute('data-cf'),10)||0;
    S.cf=Math.max(.8, Math.min(1.6, Math.round((S.cf+d*.1)*10)/10));
    applyCF(); render();
  });
  $('codeChip').addEventListener('click', function(e){
    if(window.matchMedia('(max-width:900px)').matches){ $('codeModal').hidden=false; }
  });
  $('devOpen').addEventListener('click', function(e){ e.stopPropagation(); $('devModal').hidden=false; renderDevRows(); });
  // 触屏没有 hover：点状态胶囊直接开「已接管屏幕」，完整文案在那里面
  $('termChip').addEventListener('click', function(){
    if(window.matchMedia('(max-width:900px)').matches){ $('devModal').hidden=false; renderDevRows(); }
  });
  $('rotBtn').addEventListener('click', function(e){ e.stopPropagation(); rotateCode(); });
  $('rotBtn2').addEventListener('click', function(){ rotateCode(); });
  function unbindAll(){
    send({kind:'bindState', state:'revoked', scope:'user', reason:'unbind'});
    S.devices=[]; saveAll(); renderStatus(); renderDevRows(); toast('已全部解绑：所有屏幕回到输码页', true);
  }
  $('unbindBtn').addEventListener('click', function(e){ e.stopPropagation(); unbindAll(); });
  $('unbindBtn2').addEventListener('click', unbindAll);

  // ── 渲染入口 ──
  function render(){
    renderTabs(); renderPick(); renderStatus();
    if(S.scene==='standby') renderStandby();
    else if(S.scene==='music') renderMusic();
    else if(S.scene==='article') renderArticle();
    else renderCast();
  }

  // 进度推进
  setInterval(function(){
    if(!S.music.playing) return;
    var it=S.music.items[S.music.idx]||{dur:245000};
    S.music.pos+=250;
    if(S.music.pos>=(it.dur||245000)){ S.music.playing=false; S.music.pos=0; send({kind:'music',playing:false,pos:0,idx:S.music.idx}); render(); return; }
    if(S.scene==='music') syncMusicDom(false);
    var tip=$('posLabel'); if(tip) tip.textContent=fmt(S.music.pos);
  },250);

  // ── 显示端回执 ──
  // ── 接管确认（V2.3.7）──
  var pendingBindId=null, bindTimer=null;
  function finishBind(ok, timeout){
    clearTimeout(bindTimer); bindTimer=null;
    var id=pendingBindId; if(!id) return;
    pendingBindId=null;
    if(ok){
      send({kind:'bindAllowed', deviceId:id, ts:Date.now()});
      var hit=null; S.devices.forEach(function(x){ if(x.id===id) hit=x; });
      if(hit){ hit.ts=Date.now(); }
      else S.devices.push({id:id, label:'教室屏幕 '+String(id).slice(-2), ts:Date.now()});
      saveAll(); renderStatus(); renderDevRows();
      toast('已允许接管：'+String(id).slice(-4)+'（该屏进入内容态）');
    } else {
      send({kind:'bindDenied', deviceId:id, reason:timeout?'timeout':'denied', ts:Date.now()});
      toast(timeout?'接管请求超时，已自动拒绝':'已拒绝接管请求');
    }
  }

  // 投屏端是**无状态页面**：它自己什么都不存，刷新/重连时发 hello，
  // 由这里按「控制码绑定关系」把当前画面整份重放一遍。
  function sendSnapshot(reason){
    send({kind:'theme', theme:S.theme});
    sendStandby(true);
    send({kind:'scene', scene:S.scene});
    if(S.scene==='music' || S.onScreen.kind==='music') sendMusic();
    if(S.article.cast || S.scene==='article') sendArticle();
    if(S.cast.active) sendCast();
    if(reason) toast(reason);
  }
  if(BC) BC.onmessage=function(ev){
    var d=ev.data||{};
    // 屏端回报分页结果（协议 §4.4）。投屏端的"节内续显"靠它闭环：
    // 控制台据此知道本节还剩几屏，从而决定「下一节」是翻续屏还是真的跨节。
    if(d.kind==='pageMap' && d.src==='display'){
      var si=+d.sectionIndex;
      if(!isFinite(si)) return;
      S.remote={sectionIndex:si, subPage:+d.subPage||0, subCount:+d.subCount||1, viewLines:+d.viewLines||0};
      if(S.article.cast){
        var R2=artRange();
        var want=Math.max(R2.from-1, Math.min(R2.to-1, si));   // 屏端是真相，当前节跟它走
        if(want!==S.article.sec){ S.article.sec=want; saveAll(); renderArticle(); }
        else { var h=$('remoteHint'); if(h) h.textContent=remoteHintText(); }
      }
      return;
    }
    if(d.kind==='hello'){
      // 投屏端刚刷新 / 刚接管：把当前状态整份回放，屏端不需要记得任何东西
      if(d.deviceId){
        var hit=null;
        S.devices.forEach(function(x){ if(x.id===d.deviceId) hit=x; });
        if(hit){ hit.ts=Date.now(); } else S.devices.push({id:d.deviceId, label:'教室屏幕 '+String(d.deviceId).slice(-2), ts:Date.now()});
        saveAll(); renderStatus(); renderDevRows();
      }
      sendSnapshot();
    }
    // 首次接管需控制端确认（V2.3.7）。屏端只拿到"待确认"，猜中码也拿不到绑定。
    if(d.kind==='bindRequest' && d.deviceId){
      if(pendingBindId){                                   // 同时只处理一台，防刷屏轰炸
        send({kind:'bindDenied', deviceId:d.deviceId, reason:'busy', ts:Date.now()});
        return;
      }
      pendingBindId=d.deviceId;
      var bname=d.label||('教室屏幕 '+String(d.deviceId).slice(-2));
      askConfirm({
        title:'有屏幕请求接管',
        msg:'<div class="quote">'+esc(bname)+' · '+esc(String(d.deviceId))+'</div>'
          +'<div class="sub">它刚输入了你的控制码。<b>不是你的屏就不要允许</b>——允许之后它才能接收投屏内容。'
          +'60 秒不处理会自动拒绝。</div>',
        ok:'允许接管', danger:false,
        onOk:function(){ finishBind(true); },
        onCancel:function(){ finishBind(false); }
      });
      clearTimeout(bindTimer);
      bindTimer=setTimeout(function(){
        if(!pendingBindId) return;
        cfState=null; $('confirmModal').hidden=true;
        finishBind(false,true);
      },60000);
      return;
    }
    if(d.kind==='bindCancel' && d.deviceId===pendingBindId){
      clearTimeout(bindTimer); bindTimer=null; pendingBindId=null;
      cfState=null; $('confirmModal').hidden=true;
      toast('屏端已取消接管请求');
      return;
    }
    if(d.kind==='ackBound' && d.deviceId){
      var hit=null;
      S.devices.forEach(function(x){ if(x.id===d.deviceId) hit=x; });
      if(hit){ hit.ts=Date.now(); hit.label=d.label||hit.label; }
      else S.devices.push({id:d.deviceId, label:d.label||('教室屏幕 '+String(d.deviceId).slice(-2)), ts:Date.now()});
      saveAll(); renderStatus(); renderDevRows();
      toast('教室屏幕已接管');
    }
    if(d.kind==='presence' && d.deviceId){
      S.devices.forEach(function(x){ if(x.id===d.deviceId) x.ts=Date.now(); });
      renderStatus();
    }
  };

  // 移动端：预选入口
  (function(){
    var btn=document.createElement('button');
    btn.className='only-mobile'; btn.id='pickToggleMobile'; btn.textContent='预选';
    btn.setAttribute('aria-pressed','false');   // 浮层开着时高亮，和四个场景的选中态同一套语言
    var nav=document.querySelector('.tabs');
    nav.insertBefore(btn, nav.querySelector('.hint'));
    btn.addEventListener('click', function(){ openPick(); });
  })();

  // ── 当前账号（顶栏） ──
  function renderUser(){
    var nm=USER.name||USER.id;
    $('uAvatar').textContent=nm.slice(0,1);
    $('uName').textContent=nm;
    $('uRole').textContent=USER.role||'教师';
    $('uFullName').textContent=nm+'（'+(USER.role||'教师')+'）';
    var t=new Date(USER.ts||Date.now());
    $('uMeta').textContent='账号 '+USER.id+' · 登录于 '
      +String(t.getHours()).padStart(2,'0')+':'+String(t.getMinutes()).padStart(2,'0');
  }
  $('logoutBtn').addEventListener('click', function(e){
    e.stopPropagation();
    askConfirm({
      title:'退出登录？',
      msg:'<div class="sub">退出后这台电脑回到登录页。<b>已接管的教室屏不会回输码页</b>，保持当前画面——屏只认控制码，不认人。'
        +'曲库里你手动加的条目仍在，归属不变。</div>',
      ok:'退出',
      onOk:function(){
        try{ LS.removeItem('cds.token'); }catch(e){}
        location.href='/login';
      }
    });
  });
  renderUser();

  // 初始化：先加载真实后端数据，再按原型渲染
  await loadRealData();
  if(IS_ADMIN) await loadAccounts();
  applyTheme(); applyCF(); renderCode(); renderStatus();
  [].slice.call(document.querySelectorAll('#tabs button')).forEach(function(b){
    b.addEventListener('click', function(){ setScene(b.dataset.scene); });
  });
  render();
  // 打开时先把当前主题/待机状态广播一次，投屏端后开也能对齐
  setTimeout(function(){ send({kind:'theme',theme:S.theme}); sendStandby(true); },300);
})().catch(function(e){ if(window.console) console.error('[cds] console init failed', e); });

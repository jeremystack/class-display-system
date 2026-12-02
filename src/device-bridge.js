// Real-backend device bridge for display.html / screen.html.
// Injected by scripts/build_real_display.py / build_real_screen.py.
// The frozen prototype's render/interaction code stays byte-identical: this module
// only owns the data boundary (device identity, bind, MQTT downlink, signed uplink)
// and translates CO-001 MQTT `type` payloads into the prototype's `kind` objects.
import mqtt from 'mqtt';
import { verifySrvSigMessage, signUplink } from './lib/srv-sig';

(function () {
  'use strict';

  var API = '/api/v1';
  var LS = window.localStorage;
  var ROLE = window.__CDS_ROLE__ === 'screen' ? 'screen' : 'display';
  var SRC = ROLE === 'screen' ? 'screen' : 'display';

  var state = null;            // GET /devices/me 的结果 + 本地凭据
  var client = null;
  var connected = false;
  var everConnected = false;
  var restHelloSent = false;
  var commandHandlers = [];
  var noticeHandlers = [];
  var seen = new Map();        // msgId -> 接收时间，5 分钟去重
  var lastStyleVersion = -1;
  var lastCastId = '';
  var lastCastText = '';
  var lastMusic = { musicId: '', isPlaying: false, positionMs: 0, stage: 'bg' };
  var lastArticle = null;
  var lastScene = 'standby';
  var lastPageMap = null;
  var lastLayout = null;
  var lastMsgId = '';
  var verseCache = new Map();

  // 真实经文按卷/章缓存；只有浏览器里恰好有 JWT 时才能从 REST 取正文。
  if (ROLE === 'screen') window.__CDS_VERSES__ = window.__CDS_VERSES__ || {};
  window.__CDS_LYRICS__ = window.__CDS_LYRICS__ || [];

  function log() {
    if (window.console && window.console.log) {
      window.console.log.apply(window.console, ['[cds-device]'].concat([].slice.call(arguments)));
    }
  }
  function warn() {
    if (window.console && window.console.warn) {
      window.console.warn.apply(window.console, ['[cds-device]'].concat([].slice.call(arguments)));
    }
  }
  function notice(text, bad) {
    noticeHandlers.forEach(function (fn) { try { fn(String(text), !!bad); } catch (e) { /* noop */ } });
  }
  function newMsgId(prefix) {
    return (prefix || 'u') + '-' + Date.now().toString(36) + '-' + Math.random().toString(36).slice(2, 8);
  }
  function pruneSeen() {
    var now = Date.now();
    seen.forEach(function (t, k) { if (now - t > 300000) seen.delete(k); });
  }

  async function api(method, path, body, auth) {
    var headers = { 'content-type': 'application/json' };
    var tok = '';
    if (auth === 'public') tok = '';
    else if (auth === 'jwt') tok = LS.getItem('cds.token') || '';
    else tok = state ? state.deviceToken : (LS.getItem('cds.deviceToken') || '');
    if (tok) headers.authorization = (auth === 'jwt' ? 'Bearer ' : 'Device ') + tok;
    var res = await fetch(API + path, {
      method: method,
      headers: headers,
      body: method === 'GET' ? undefined : JSON.stringify(body || {}),
    });
    var json;
    try { json = await res.json(); } catch (e) { throw new Error('HTTP ' + res.status + '：响应不是 JSON'); }
    if (!json || Number(json.code) !== 0) {
      var err = new Error((json && (json.msg || json.error)) || ('HTTP ' + res.status));
      err.code = json && json.code;
      err.http = res.status;
      err.json = json;
      throw err;
    }
    return json.data || {};
  }

  async function bootstrap() {
    var token = LS.getItem('cds.deviceToken') || '';
    var me;
    if (!token) {
      var reg = await api('POST', '/devices/register', {}, 'public');
      token = String(reg.deviceToken || '');
      if (!token) throw new Error('设备注册未返回 deviceToken');
      LS.setItem('cds.deviceToken', token);
      LS.setItem('cds.deviceId', String(reg.deviceId || ''));
      state = Object.assign({}, reg, { deviceToken: token, devSigKey: reg.devSigKey || '' });
    }
    try {
      me = await api('GET', '/devices/me', null, 'device');
    } catch (e) {
      if (token && LS.getItem('cds.deviceToken')) {
        // 旧 token 失效（设备记录被清）：重新注册一次，不做无限重试。
        LS.removeItem('cds.deviceToken');
        var again = await api('POST', '/devices/register', {}, 'public');
        token = String(again.deviceToken || '');
        LS.setItem('cds.deviceToken', token);
        LS.setItem('cds.deviceId', String(again.deviceId || ''));
        state = Object.assign({}, again, { deviceToken: token, devSigKey: again.devSigKey || '' });
        me = await api('GET', '/devices/me', null, 'device');
      } else {
        throw e;
      }
    }
    state = Object.assign({}, state || {}, me, {
      deviceToken: token,
      deviceId: String(me.deviceId || (state && state.deviceId) || ''),
      devSigKey: me.devSigKey || (state && state.devSigKey) || '',
    });
    LS.setItem('cds.deviceId', state.deviceId);
    log('device ready', state.deviceId, state.state, state.realtime ? 'realtime=on' : ('realtime=off: ' + (state.realtimeReason || '')));
    return state;
  }

  var ready = bootstrap();

  async function refreshMe() {
    var me = await api('GET', '/devices/me', null, 'device');
    state = Object.assign({}, state || {}, me, {
      deviceToken: state ? state.deviceToken : '',
      deviceId: String(me.deviceId || (state && state.deviceId) || ''),
      devSigKey: me.devSigKey || (state && state.devSigKey) || '',
    });
    LS.setItem('cds.deviceId', state.deviceId);
    return state;
  }

  async function bind(code) {
    var r = await api('POST', '/devices/bind', { code: String(code || '') }, 'device');
    if (r.state === 'bound') {
      await refreshMe();
      return { state: 'bound', userId: r.userId || state.userId };
    }
    return { state: 'pending', requestId: r.requestId, expiresAt: r.expiresAt };
  }

  async function release() {
    try { await api('POST', '/devices/me/release', {}, 'device'); } catch (e) { warn('release failed', e.message); }
    disconnect();
    await refreshMe();
  }

  async function rebind(code) {
    await release();
    var r = await bind(code);
    if (r.state === 'bound') {
      feed({ kind: 'bindAllowed', deviceId: state.deviceId, userId: r.userId });
      return;
    }
    var poll = setInterval(async function () {
      try {
        var me = await api('GET', '/devices/me', null, 'device');
        if (me.state === 'bound') {
          clearInterval(poll);
          state = Object.assign({}, state || {}, me);
          feed({ kind: 'bindAllowed', deviceId: state.deviceId, userId: me.userId });
        } else if (me.state === 'unbound') {
          clearInterval(poll);
        }
      } catch (e) { /* 等下一轮 */ }
    }, 1500);
    setTimeout(function () { clearInterval(poll); }, 65000);
  }

  function disconnect() {
    if (client) { try { client.end(true); } catch (e) { /* noop */ } }
    client = null;
    connected = false;
  }

  function topic(kind) {
    if (!state || !state.realtime || !state.userId) return '';
    return state.realtime.topicPrefix + '/u/' + state.userId + '/' + kind + '/' + state.deviceId;
  }

  async function sign(message) {
    var out = Object.assign({}, message, {
      v: 1,
      ts: Number(message.ts) || Date.now(),
      msgId: message.msgId || newMsgId('u'),
      deviceId: state.deviceId,
      userId: state.userId || '',
    });
    out.kid = state.deviceId;
    // 预映像逐字 msgId|type|ts（src/lib/srv-sig.ts，CO-002 冻结）
    out.sig = await signUplink(state.devSigKey || '', out);
    lastMsgId = out.msgId;
    return out;
  }

  async function publish(kind, message) {
    if (!connected || !client || !state || !state.realtime || !state.userId) return false;
    var t = topic(kind);
    if (!t) return false;
    try {
      await client.publishAsync(t, JSON.stringify(message), {
        qos: 1,
        retain: kind === 'state' || kind === 'presence',
      });
      return true;
    } catch (e) {
      warn('publish ' + kind + ' failed', e.message);
      return false;
    }
  }

  async function hello(reason) {
    if (!state || !state.userId) return;
    var msg = await sign({
      type: 'device.hello',
      payload: { reason: reason || 'boot', clientVersion: 'cds-screen/1.0', lastMsgId: lastMsgId || undefined },
    });
    var sent = await publish('hello', msg);
    if (!sent) {
      try {
        await api('POST', '/devices/hello', Object.assign({}, msg, { deviceId: state.deviceId }), 'device');
      } catch (e) { warn('hello REST fallback failed', e.message); }
    }
  }

  async function presence(online) {
    if (!state || !state.userId) return;
    var msg = await sign({ type: 'presence', payload: { online: online !== false, deviceId: state.deviceId } });
    await publish('presence', msg);
  }

  async function stateReport(pageMapLike) {
    if (!state || !state.userId) return;
    var base = pageMapLike && pageMapLike.kind === 'pageMap' ? pageMapLike : lastPageMap;
    // 原型用 0-based subPage；契约 §3.2 要求从 1 起，这里统一 +1。
    var pageMap = {
      anchor: (base && base.anchor) || { verseSn: 0, charOffset: 0 },
      unit: (base && base.unit) || 'section',
      pageIndex: Math.max(0, +(base && base.pageIndex) || 0),
      pageCount: Math.max(1, +(base && base.pageCount) || 1),
      sectionIndex: Math.max(0, +(base && base.sectionIndex) || 0),
      sectionCount: Math.max(1, +(base && base.sectionCount) || 1),
      viewLines: Math.max(1, +(base && base.viewLines) || 1),
      subPage: Math.max(1, (+(base && base.subPage) || 0) + 1),
      subCount: Math.max(1, +(base && base.subCount) || 1),
      src: SRC,
    };
    var msg = await sign({
      type: 'state.report',
      payload: { scene: lastScene, pageMap: pageMap, layout: lastLayout || undefined },
    });
    // Worker 的 REST 降级路径从 body 顶层读 pageMap/layout。
    msg.pageMap = pageMap;
    msg.layout = lastLayout || null;
    msg.scene = lastScene;
    var sent = await publish('state', msg);
    if (!sent) {
      try { await api('POST', '/devices/state/report', msg, 'device'); }
      catch (e) { warn('state.report REST fallback failed', e.message); }
    }
  }

  async function sendAck(msg, ok, reason, code) {
    var ack = await sign({
      type: 'ack',
      replyTo: msg.msgId,
      ok: !!ok,
      reason: reason || '',
      payload: { code: ok ? 0 : (code || 4002), note: reason || '' },
    });
    await publish('ack', ack);
  }

  function onCommand(fn) { if (typeof fn === 'function') commandHandlers.push(fn); }
  function onNotice(fn) { if (typeof fn === 'function') noticeHandlers.push(fn); }
  function feed(kind) {
    commandHandlers.forEach(function (fn) { try { fn(kind); } catch (e) { warn('handler failed', e.message); } });
  }

  function onLocal(m) {
    if (!m) return;
    if (m.kind === 'pageMap') { lastPageMap = m; void stateReport(m); return; }
    if (m.kind === 'layoutMetrics') {
      lastLayout = { availW: m.availW, availH: m.availH, fontSizePx: m.fontSizePx, lineHeight: m.lineHeight, charsPerLine: m.charsPerLine };
      void stateReport(lastPageMap);
      return;
    }
    if (m.kind === 'styleApplied') {
      lastLayout = Object.assign({}, lastLayout || {}, m.effective || {});
      void stateReport(lastPageMap);
    }
  }

  function channelReady() { return !!(state && state.realtime); }

  function connect() {
    if (!state) return;
    var rt = state.realtime;
    if (!rt) {                                   // WSS 不可用时走一次 REST 握手，不假连
      if (!restHelloSent) { restHelloSent = true; void hello('boot'); }
      return;
    }
    if (client || connected) return;
    var sigCfg = rt.srvSig || {};
    if (!rt.wssUrl || !rt.username || !rt.password || !rt.clientId || !rt.topicPrefix || !Array.isArray(rt.subscribe)) {
      notice('实时通道配置不完整：' + (state.realtimeReason || '缺字段'), true);
      void hello('boot');
      return;
    }
    if (sigCfg.required === true && (!sigCfg.publicKey || !sigCfg.kid)) {
      // fail-closed：没有公钥就无法验签，绝不连上去裸奔。
      notice('实时通道未配置验签公钥，拒绝连接', true);
      return;
    }
    var willTopic = topic('presence');
    try {
      client = mqtt.connect(rt.wssUrl, {
        clientId: rt.clientId,             // 必须等于 deviceId（ACL 整段替换）
        username: rt.username,
        password: rt.password,
        protocolVersion: 4,
        clean: true,
        keepalive: 60,
        reconnectPeriod: 4000,
        connectTimeout: 15000,
        will: willTopic ? {
          topic: willTopic,
          payload: JSON.stringify({ v: 1, msgId: 'will-' + state.deviceId, ts: Date.now(), type: 'presence', deviceId: state.deviceId, userId: state.userId, payload: { online: false } }),
          qos: 1,
          retain: true,
        } : undefined,
      });
    } catch (e) {
      notice('实时通道连接失败：' + e.message, true);
      client = null;
      return;
    }
    client.on('connect', async function () {
      connected = true;
      try {
        // mqtt.js 的 subscribe 只接受 string / string[] / {topic:{qos}}；
        // 传二维数组 [[topic,1],...] 会让库内对数组元素做 .split 而抛
        // "h.split is not a function"，导致订阅静默失败、屏端收不到任何下行。
        var subs = {};
        rt.subscribe.forEach(function (t) { subs[t] = { qos: 1 }; });
        client.subscribe(subs, function (err, granted) {
          if (err) notice('订阅失败：' + err.message, true);
          else log('subscribed', granted);
        });
      } catch (e) { warn('subscribe failed', e.message); }
      log('mqtt connected', rt.clientId, rt.subscribe);
      notice('实时通道已连接', false);
      await presence(true);
      await hello(everConnected ? 'reconnect' : 'boot');
      everConnected = true;
    });
    client.on('reconnect', function () { notice('实时通道正在重连…', true); });
    client.on('offline', function () {
      connected = false;
      feed({ kind: 'scene', scene: 'standby' });    // 断网回待机，不渲染最后一帧
      notice('实时通道断开：显示待机，不渲染最后一帧', true);
    });
    client.on('error', function (e) { notice('实时通道错误：' + ((e && e.message) || e), true); });
    client.on('message', function (t, buf) { void onMessage(t, buf); });
  }

  async function loadVerses(volumeId, chapterSn) {
    var key = volumeId + ':' + chapterSn;
    if (verseCache.has(key)) return verseCache.get(key);
    var jwt = LS.getItem('cds.token') || '';
    if (!jwt || !volumeId || !chapterSn) return null;
    try {
      var res = await fetch(API + '/articles/volumes/' + encodeURIComponent(volumeId) + '/chapters/' + encodeURIComponent(chapterSn), {
        headers: { authorization: 'Bearer ' + jwt },
      });
      var json = await res.json();
      if (!json || Number(json.code) !== 0) return null;
      var rows = (json.data && json.data.verses) || [];
      var sections = rows.filter(function (v) { return !v.isEmpty && v.text; })
        .map(function (v) { return { sn: String(v.verseSn), text: String(v.text) }; });
      verseCache.set(key, sections);
      return sections;
    } catch (e) { return null; }
  }

  function lyricsOf(p) {
    var raw = p.lyrics || p.lyricOverride || p.lyricTiming;
    if (!Array.isArray(raw)) return null;
    var dur = +(p.durationMs || p.dur) || 245000;
    var arr = raw.map(function (x, i) {
      if (typeof x === 'string') return { t: x, at: Math.round(i * dur / raw.length) };
      if (x && typeof x === 'object') {
        var t = String(x.t || x.text || '');
        return t ? { t: t, at: Math.max(0, +x.at || 0) } : null;
      }
      return null;
    }).filter(Boolean);
    return arr.length ? arr : null;
  }

  function applyLyrics(p) {
    var ly = lyricsOf(p);
    if (ly) {
      // 冻结原型在启动时持有该数组引用：必须原地替换内容，不能重新赋值。
      var target = window.__CDS_LYRICS__;
      target.length = 0;
      ly.forEach(function (o) { target.push(o.t); });
    }
    return ly;
  }

  // MQTT `type` + payload -> 冻结原型 handle() 认识的 `kind` 对象。
  async function translate(msg) {
    var type = msg.type;
    var p = msg.payload || {};
    var out = [];

    if (ROLE === 'screen') {
      if (type.indexOf('player.') === 0) {
        applyLyrics(p);
        var sk = {
          kind: 'music',
          idx: 0,
          pos: +(p.positionMs || 0),
          playing: (type === 'player.pause' || type === 'player.stop') ? false : !!p.isPlaying,
        };
        if (p.title || p.label) sk.title = String(p.title || p.label);
        if (p.durationMs || p.dur) sk.dur = +(p.durationMs || p.dur);
        lastScene = 'music';
        return [sk];
      }
      if (type === 'article.navigate' || type === 'article.step') {
        var sections = await loadVerses(p.volumeId, p.chapterSn);
        var ch = +p.chapterSn || 1;
        if (sections) {
          window.__CDS_VERSES__[ch] = sections;
          window.__CDS_ARTICLE_TITLE__ = String(p.title || '');
          window.__CDS_ARTICLE_CHAPTER__ = ch;
        }
        lastScene = 'article';
        if (type === 'article.step') return [{ kind: 'scroll', direction: p.dir || 'next' }];
        return [{ kind: 'article', section: Math.max(0, (+p.verseSn || 1) - 1), cast: true }];
      }
      if (type === 'article.clear') { lastScene = 'standby'; return [{ kind: 'scene', scene: 'standby' }]; }
      if (type === 'display.style') {
        return [{ kind: 'style', style: Object.assign({ scene: p.scene || 'article' }, p.styleJson || {}) }];
      }
      if (type === 'standby.set') {
        lastScene = 'standby';
        return [{ kind: 'standby', mode: (p.assetId || p.url || p.contentUrl) ? 'theme' : 'blank' }];
      }
      if (type.indexOf('cast.') === 0) {
        notice('单屏模式没有板书模块：板书请用控制台 + 投屏端', true);
        return [];
      }
      if (type === 'device.bindState') {
        await refreshMe();
        if (p.state === 'revoked') notice('本屏已被解除接管', true);
        return [];
      }
      if (type === 'device.reload' || type === 'device.restart') { location.reload(); return []; }
      return [];
    }

    // ── 投屏端 display ──
    if (type.indexOf('player.') === 0) {
      if (type === 'player.error') {
        lastMusic.isPlaying = false;
        lastScene = 'standby';
        notice(p.message || ('音频失败：' + String(p.reason || 'unknown')), true);
        return [{ kind: 'scene', scene: 'standby' }];
      }
      lastMusic = Object.assign({}, lastMusic, p);
      var m = {
        kind: 'music',
        playing: (type === 'player.pause' || type === 'player.stop') ? false : !!p.isPlaying,
        pos: +(p.positionMs || 0),
      };
      if (p.title || p.label) { m.title = String(p.title || p.label); m.label = m.title; }
      if (p.durationMs || p.dur) m.dur = +(p.durationMs || p.dur);
      var ly = applyLyrics(p);
      if (ly) m.lyrics = ly;
      if (p.fs || p.lyricFontSizePx) m.fs = +(p.fs || p.lyricFontSizePx);
      if (p.stage) m.stage = p.stage;
      else if (type === 'player.stop') m.stage = 'bg';
      if (p.bg) m.bg = p.bg;
      lastScene = 'music';
      return [m];
    }
    if (type === 'article.navigate') {
      lastArticle = Object.assign({}, p);
      var vs = await loadVerses(p.volumeId, p.chapterSn);
      var a = { kind: 'article', active: true, sec: Math.max(0, (+p.verseSn || 1) - 1), fromLine: 0 };
      if (vs) a.sections = vs;
      if (p.title) a.title = String(p.title);
      if (p.cpl) a.cpl = +p.cpl;
      if (p.fs) a.fs = +p.fs;
      if (p.lh) a.lh = +p.lh;
      lastScene = 'article';
      return [a];
    }
    if (type === 'article.step') return [{ kind: 'articleStep', dir: p.dir || 'next' }];
    if (type === 'article.clear') { lastScene = 'standby'; return [{ kind: 'scene', scene: 'standby' }]; }
    if (type === 'display.style') {
      var st = p.styleJson || {};
      if (st.theme) out.push({ kind: 'theme', theme: st.theme });
      var sc = p.scene || st.scene || '';
      if (sc === 'article') {
        var a2 = { kind: 'article', active: true, sec: lastArticle ? Math.max(0, (+lastArticle.verseSn || 1) - 1) : 0, fromLine: 0 };
        if (st.cpl) a2.cpl = +st.cpl;
        if (st.fs || st.fontSizePx) a2.fs = +(st.fs || st.fontSizePx);
        if (st.lh || st.lineHeight) a2.lh = +(st.lh || st.lineHeight);
        out.push(a2);
      } else if (sc === 'cast') {
        out.push({ kind: 'cast', active: true, text: lastCastText, fs: st.fs, lh: st.lh });
      } else if (sc === 'standby') {
        var b = { kind: 'standby', mode: st.mode || 'theme' };
        if (st.bg) b.bg = st.bg;
        out.push(b);
      } else if (sc === 'music' && (st.fs || st.stage)) {
        var m2 = { kind: 'music', playing: !!lastMusic.isPlaying, pos: +(lastMusic.positionMs || 0) };
        if (st.fs) m2.fs = +st.fs;
        if (st.stage) m2.stage = st.stage;
        out.push(m2);
      }
      return out;
    }
    if (type === 'standby.set') {
      lastScene = 'standby';
      var hasBg = !!(p.assetId || p.url || p.contentUrl);
      return [{
        kind: 'standby',
        mode: hasBg ? 'theme' : 'blank',
        bg: hasBg ? { kind: 'image', src: String(p.url || p.contentUrl || ''), fit: p.fit || 'cover' } : { kind: 'black' },
      }];
    }
    if (type === 'cast.start') {
      lastCastText = String(p.content || '');
      lastCastId = String(p.castId || '');
      lastScene = 'cast';
      if (p.contentType && p.contentType !== 'text') notice('板书为图片/PDF：本屏当前仅渲染文字内容', true);
      var c = { kind: 'cast', active: true, text: lastCastText };
      if (p.fs) c.fs = +p.fs;
      if (p.lh) c.lh = +p.lh;
      return [c];
    }
    if (type === 'cast.end') { lastScene = 'standby'; return [{ kind: 'cast', active: false, text: '' }]; }
    if (type === 'cast.undo') {
      var prev = p.previousScene || 'standby';
      var pp = p.previousPayload || {};
      if (prev === 'music') return translate({ type: 'player.sync', payload: pp.music || pp });
      if (prev === 'article') return translate({ type: 'article.navigate', payload: pp.article || pp });
      lastScene = 'standby';
      return [{ kind: 'standby', mode: 'theme' }];
    }
    if (type === 'device.bindState') {
      await refreshMe();
      if (p.state === 'revoked') return [{ kind: 'bindState', state: 'revoked' }];
      if (p.state === 'bound') return [{ kind: 'bindAllowed', deviceId: state.deviceId, userId: p.userId || state.userId }];
      return [];
    }
    if (type === 'device.reload' || type === 'device.restart') { location.reload(); return []; }
    return [];
  }

  async function onMessage(topicName, buffer) {
    var msg;
    try { msg = JSON.parse(buffer.toString()); } catch (e) { return; }
    if (!msg || msg.v !== 1 || !msg.msgId || !msg.type || !msg.payload) return;
    pruneSeen();
    if (seen.has(msg.msgId)) return;
    seen.set(msg.msgId, Date.now());

    // `to` 是唯一目标字段；非目标屏不执行、不回 ack（缺 to 的 bind 快照例外）。
    if (msg.to !== undefined && msg.to !== '*' && msg.to !== state.deviceId) return;

    var rt = state.realtime;
    if (!rt || !rt.srvSig || !rt.srvSig.publicKey) return;   // 无公钥：fail-closed
    var verdict = await verifySrvSigMessage(msg, { publicKey: rt.srvSig.publicKey, kid: rt.srvSig.kid });
    if (!verdict.ok) {
      warn('downlink rejected', msg.type, verdict.reason);
      notice('下行验签失败（' + verdict.reason + '）：已拒收，场景不变', true);
      await sendAck(msg, false, 'srv_sig_invalid', 4002);
      return;
    }

    // 幂等：旧 styleVersion / 重复 castId 直接丢弃。
    if (msg.styleVersion !== undefined) {
      var v = +msg.styleVersion || 0;
      if (v <= lastStyleVersion) return;
      lastStyleVersion = v;
    }
    if (msg.castId && String(msg.castId) === lastCastId) return;

    var kinds = await translate(msg);
    kinds.forEach(function (k) { if (k && k.kind) feed(k); });
    await stateReport(lastPageMap);       // 下行处理后必须重报 pageMap（协议 §3.1）
    await sendAck(msg, true, '', 0);
  }

  window.__CDS_DEVICE__ = {
    ready: ready,
    api: api,
    bind: bind,
    release: release,
    rebind: rebind,
    connect: connect,
    hello: hello,
    presence: presence,
    stateReport: stateReport,
    channelReady: channelReady,
    onCommand: onCommand,
    onNotice: onNotice,
    onLocal: onLocal,
    get deviceId() { return state ? state.deviceId : (LS.getItem('cds.deviceId') || ''); },
    get state() { return state; },
  };
})();

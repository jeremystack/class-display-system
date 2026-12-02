// Real-backend bridge for the prototype console.
// Injected by scripts/build_real_console.py. Keeps every prototype render/interaction verbatim;
// only replaces the demo data boundary (auth, state load, mutations, downlink).
(function () {
  'use strict';
  var API = '/api/v1';
  var TOKEN_KEY = 'cds.token';
  var REFRESH_KEY = 'cds.refreshToken';
  var token = localStorage.getItem(TOKEN_KEY) || '';
  var refreshInFlight = null;

  function getToken() { return localStorage.getItem(TOKEN_KEY) || ''; }
  function setTokens(access, refresh) {
    if (access) { localStorage.setItem(TOKEN_KEY, access); token = access; }
    if (refresh) localStorage.setItem(REFRESH_KEY, refresh);
  }
  function clearTokens() {
    try { localStorage.removeItem(TOKEN_KEY); localStorage.removeItem(REFRESH_KEY); } catch (e) {}
    token = '';
  }

  // GET 参数必须拼进 query string：后端从 ctx.body 读分页/筛选，
  // 早期版本直接丢弃 body，导致 /music/list 永远用默认 pageSize=50。
  function urlOf(path, method, body) {
    var url = API + path;
    if (method === 'GET' && body && typeof body === 'object') {
      var qs = Object.keys(body).map(function (k) {
        return encodeURIComponent(k) + '=' + encodeURIComponent(body[k] == null ? '' : body[k]);
      }).join('&');
      if (qs) url += (url.indexOf('?') >= 0 ? '&' : '?') + qs;
    }
    return url;
  }

  function doFetch(method, path, body, auth) {
    var headers = { 'content-type': 'application/json' };
    var tok = getToken();
    if (auth !== 'public' && tok) headers.authorization = 'Bearer ' + tok;
    return fetch(urlOf(path, method, body), {
      method: method,
      headers: headers,
      body: method === 'GET' ? undefined : JSON.stringify(body || {}),
    });
  }

  // 接上服务端已实现的 POST /auth/refresh：access token 过期时自动续期并重试一次。
  // 并发的多个 401 共用一个 in-flight 刷新，避免 refresh token 被重复轮换。
  async function refreshAccess() {
    if (refreshInFlight) return refreshInFlight;
    var rt = localStorage.getItem(REFRESH_KEY) || '';
    if (!rt) return false;
    refreshInFlight = (async function () {
      try {
        var res = await fetch(API + '/auth/refresh', {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ refreshToken: rt }),
        });
        var j = await res.json();
        if (!j || Number(j.code) !== 0 || !j.data || !j.data.accessToken) return false;
        setTokens(j.data.accessToken, j.data.refreshToken);
        return true;
      } catch (e) { return false; }
      finally { refreshInFlight = null; }
    })();
    return refreshInFlight;
  }

  async function apiOnce(method, path, body, auth) {
    var res = await doFetch(method, path, body, auth);
    if (res.status === 401 && auth !== 'public' && path.indexOf('/auth/') !== 0) {
      if (await refreshAccess()) res = await doFetch(method, path, body, auth);
    }
    var json;
    try { json = await res.json(); } catch (e) { throw new Error('HTTP ' + res.status + '：响应不是 JSON'); }
    if (!json || Number(json.code) !== 0) {
      var err = new Error((json && (json.msg || json.error)) || ('HTTP ' + res.status));
      err.code = json && json.code; err.http = res.status; err.json = json;
      if (res.status === 401) clearTokens();
      throw err;
    }
    return json.data || {};
  }

  async function api(method, path, body, auth) {
    // /music/list 单次上限 200 条，而线上曲库 876 首。控制端需要全量曲库，
    // 在桥接层自动翻页合并，避免把分页逻辑散落进 console.js 的各个调用点。
    if (method === 'GET' && path.indexOf('/music/list') === 0) {
      var pageSize = Number(body && body.pageSize) || 50;
      var allRows = [], pageNum = 1, total = 0;
      for (var guard = 0; guard < 12; guard++) {
        var d = await apiOnce('GET', path, Object.assign({}, body || {}, {
          pageSize: pageSize, pageNum: pageNum,
        }), auth);
        var rs = (d && Array.isArray(d.rows)) ? d.rows : [];
        total = Number(d && d.total) || rs.length;
        allRows = allRows.concat(rs);
        if (allRows.length >= total || rs.length === 0) break;
        pageNum++;
      }
      return { rows: allRows, total: total, ephemeral: false };
    }
    return apiOnce(method, path, body, auth);
  }

  function rowsOf(data) {
    if (Array.isArray(data)) return data;
    if (data && Array.isArray(data.rows)) return data.rows;
    if (data && Array.isArray(data.items)) return data.items;
    return [];
  }

  function chaptersOf(data) {
    if (Array.isArray(data)) return data;
    if (data && Array.isArray(data.chapters)) return data.chapters;
    return [];
  }

  window.__CDS_REAL__ = {
    api: api,
    rowsOf: rowsOf,
    chaptersOf: chaptersOf,
    token: token,
    API: API,
  };
})();

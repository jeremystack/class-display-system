// Real-backend login, built on the frozen prototype login DOM.
(function () {
  'use strict';
  var LS = window.localStorage;
  var $ = function (id) { return document.getElementById(id); };
  var API = '/api/v1';

  async function api(method, path, body) {
    var res = await fetch(API + path, {
      method: method,
      headers: { 'content-type': 'application/json' },
      body: method === 'GET' ? undefined : JSON.stringify(body || {}),
    });
    var json = await res.json().catch(function () { return {}; });
    if (!json || Number(json.code) !== 0) {
      var e = new Error((json && (json.msg || json.error)) || ('HTTP ' + res.status));
      e.http = res.status; e.json = json; throw e;
    }
    return json.data || {};
  }

  var next = (function () {
    var m = /[?&]next=(console|screen)/.exec(location.search);
    return m ? m[1] : 'console';
  })();
  var target = '/';

  if (LS.getItem('cds.v1128.theme') === 'day') document.body.classList.add('day');

  // 已登录检测：有 token 就展示「继续进入 / 换账号」
  var token = LS.getItem('cds.token') || '';
  if (token) {
    var showWho = function (me) {
      $('whoName').textContent = me.displayName || me.username;
      $('whoRole').textContent = me.role === 'admin' ? '管理员' : '教师';
      $('who').classList.add('show');
      $('goOn').addEventListener('click', function () { location.href = target; });
      $('switchAcc').addEventListener('click', function () {
        LS.removeItem('cds.token'); LS.removeItem('cds.refreshToken');
        $('who').classList.remove('show');
        $('acc').value = ''; $('pwd').value = ''; $('err').textContent = '';
        $('acc').focus();
      });
    };
    api('GET', '/auth/me').then(showWho).catch(async function () {
      // access token 过期：用 refresh token 续期，成功直接回控制台（7 天内免登录）
      var rt = LS.getItem('cds.refreshToken') || '';
      if (rt) {
        try {
          var d = await api('POST', '/auth/refresh', { refreshToken: rt });
          if (d && d.accessToken) {
            LS.setItem('cds.token', d.accessToken);
            if (d.refreshToken) LS.setItem('cds.refreshToken', d.refreshToken);
            location.href = target; return;
          }
        } catch (e) {}
      }
      LS.removeItem('cds.token'); LS.removeItem('cds.refreshToken');
    });
  }

  $('peek').addEventListener('click', function () {
    var p = $('pwd'), on = p.type === 'password';
    p.type = on ? 'text' : 'password';
    this.textContent = on ? '隐藏' : '显示';
    p.focus();
  });

  // 真实后端没有演示账号，移除「点一下填入」按钮
  var hint = document.querySelector('.hint .acc');
  if (hint) hint.remove();
  var demoLine = document.querySelector('.hint');
  if (demoLine) {
    demoLine.innerHTML = '账号由<b>管理员自建</b>（控制台 → 头像 → 账号管理），未接统一身份。<br>'
      + '首管理员由运维在部署时注入；忘记密码找管理员重置。';
  }

  $('form').addEventListener('submit', async function (e) {
    e.preventDefault();
    var u = $('acc').value.trim(), p = $('pwd').value;
    if (!u || !p) { $('err').textContent = '账号和密码都要填'; return; }
    $('err').textContent = '';
    $('submit').disabled = true; $('submit').textContent = '正在登录…';
    try {
      var data = await api('POST', '/auth/login', { username: u, password: p });
      var access = data.accessToken || (data.tokens && data.tokens.accessToken);
      if (!access) throw new Error('登录响应缺少 accessToken');
      LS.setItem('cds.token', access);
      if (data.refreshToken) LS.setItem('cds.refreshToken', data.refreshToken);
      location.href = target;
    } catch (err) {
      $('err').textContent = err.message || '登录失败';
      $('submit').disabled = false; $('submit').textContent = '登录';
      $('pwd').value = ''; $('pwd').focus();
    }
  });

  setTimeout(function () { ($('acc').value ? $('pwd') : $('acc')).focus(); }, 60);
})();

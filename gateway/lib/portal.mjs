/**
 * 门户单页 HTML（内联 CSS/JS，无外部 CDN）。
 * 注意：内联 JS 处于外层模板字符串中，避免使用反引号与 "${" 序列。
 */

function safeJson(value) {
  return JSON.stringify(value)
    .replace(/</g, '\\u003c')
    .replace(/>/g, '\\u003e')
    .replace(/&/g, '\\u0026')
    .replace(/\u2028/g, '\\u2028')
    .replace(/\u2029/g, '\\u2029');
}

export function renderPortalHtml({ portalHost, baseDomain, registrationMode, basePath = '/' }) {
  const clientConfig = safeJson({ portalHost, baseDomain, registrationMode, basePath });
  return `<!doctype html>
<html lang="zh-CN">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>算策 · 多租户门户</title>
<style>
:root{--bg:#f4f6fb;--card:#fff;--text:#1c2434;--muted:#6b778c;--line:#e3e8f0;--brand:#2f5bea;--brand-dark:#2347c0;--ok:#0f8a4d;--warn:#b7791f;--err:#c53030;--radius:14px}
*{box-sizing:border-box}
body{margin:0;font-family:-apple-system,BlinkMacSystemFont,"Segoe UI","PingFang SC","Hiragino Sans GB","Microsoft YaHei",sans-serif;background:linear-gradient(180deg,#eef2fb 0%,#f7f8fc 320px);color:var(--text);min-height:100vh}
.top{display:flex;justify-content:space-between;align-items:center;gap:12px;padding:16px 24px;max-width:1120px;margin:0 auto}
.brand{display:flex;align-items:center;gap:10px}
.logo{width:38px;height:38px;border-radius:11px;background:var(--brand);color:#fff;display:grid;place-items:center;font-weight:700;font-size:19px;box-shadow:0 4px 10px rgba(47,91,234,.3)}
.brand strong{display:block;font-size:17px;line-height:1.2}
.brand small{color:var(--muted);font-size:12px}
.top-user{display:flex;align-items:center;gap:10px;font-size:14px;flex-wrap:wrap}
.wrap{max-width:1120px;margin:0 auto;padding:8px 24px 48px}
.grid{display:grid;grid-template-columns:repeat(auto-fit,minmax(300px,1fr));gap:18px}
.grid2{display:grid;grid-template-columns:repeat(auto-fit,minmax(280px,1fr));gap:18px;margin-top:18px}
.card{background:var(--card);border:1px solid var(--line);border-radius:var(--radius);padding:22px;box-shadow:0 1px 2px rgba(16,24,40,.04),0 8px 24px rgba(16,24,40,.04)}
.card h2{margin:0 0 6px;font-size:18px}
.card h3{margin:0 0 12px;font-size:16px}
.mt{margin-top:18px}
.hint{color:var(--muted);font-size:13px;line-height:1.6;margin:6px 0 14px}
.stack{display:flex;flex-direction:column;gap:12px}
label{display:flex;flex-direction:column;gap:6px;font-size:13px;color:#3b475a;font-weight:500}
input,select{font:inherit;padding:10px 12px;border:1px solid #cfd8e6;border-radius:9px;background:#fff;color:var(--text);outline:none;width:100%}
input:focus,select:focus{border-color:var(--brand);box-shadow:0 0 0 3px rgba(47,91,234,.15)}
.btn{font:inherit;font-size:14px;padding:9px 14px;border-radius:9px;border:1px solid #cfd8e6;background:#fff;color:var(--text);cursor:pointer;text-decoration:none;display:inline-flex;align-items:center;justify-content:center;gap:6px;white-space:nowrap}
.btn:hover{background:#f3f6fc}
.btn.primary{background:var(--brand);border-color:var(--brand);color:#fff}
.btn.primary:hover{background:var(--brand-dark)}
.btn.danger{color:var(--err);border-color:#f0c2c2}
.btn.danger:hover{background:#fdf2f2}
.btn.warn{color:var(--warn);border-color:#eed7ac}
.btn.warn:hover{background:#fdf8ec}
.btn.small{padding:5px 9px;font-size:12px;border-radius:7px}
.btn:disabled{opacity:.55;cursor:not-allowed}
.toast{position:sticky;top:10px;z-index:10;margin:0 0 16px;padding:11px 14px;border-radius:10px;font-size:14px;border:1px solid;background:#fff}
.toast.ok{color:#0b6b3c;border-color:#b7e4c7;background:#effaf3}
.toast.err{color:#9b2c2c;border-color:#f5c2c2;background:#fef2f2}
.bootmask{position:fixed;inset:0;z-index:99;background:rgba(244,246,251,.95);display:flex;align-items:center;justify-content:center;padding:20px}
.bootmask[hidden]{display:none}
.bootcard{max-width:420px;padding:30px 28px;border-radius:16px;background:#fff;border:1px solid var(--line);box-shadow:0 12px 36px rgba(16,24,40,.12);text-align:center}
.bootspin{width:36px;height:36px;margin:0 auto 16px;border-radius:50%;border:4px solid #e3e8f0;border-top-color:var(--brand);animation:bootspin .9s linear infinite}
@keyframes bootspin{to{transform:rotate(360deg)}}
.bootcard h3{margin:0 0 8px;font-size:17px}
.bootcard .hint{margin:0}
.kv{display:grid;grid-template-columns:max-content 1fr;gap:8px 18px;font-size:14px;margin:14px 0}
.kv dt{color:var(--muted)}
.kv dd{margin:0;word-break:break-all}
.badge{display:inline-block;padding:2px 9px;border-radius:999px;font-size:12px;font-weight:600}
.badge.approved{background:#e6f6ec;color:#0b6b3c}
.badge.pending{background:#fdf4e3;color:#8a5a12}
.badge.disabled{background:#eef0f4;color:#4a5568}
.badge.error{background:#fdecec;color:#9b2c2c}
.badge.role-admin{background:#e9edfd;color:#2846b8}
.badge.role-user{background:#eef0f4;color:#4a5568}
.workspace{border-left:4px solid var(--brand)}
.workspace .actions{margin-top:14px;display:flex;gap:10px;flex-wrap:wrap}
.table-wrap{overflow-x:auto;margin-top:10px}
table{width:100%;border-collapse:collapse;font-size:13px;min-width:640px}
th,td{text-align:left;padding:9px 10px;border-bottom:1px solid var(--line);vertical-align:top}
th{color:var(--muted);font-weight:600;font-size:12px;white-space:nowrap}
td small{color:var(--muted)}
td.err{color:#9b2c2c;max-width:260px;word-break:break-word}
td.actions{min-width:180px}
td.actions .btn{margin:0 4px 4px 0}
.row{display:flex;gap:8px;align-items:center;flex-wrap:wrap}
.row input{width:auto;flex:1;min-width:90px}
.plain{list-style:none;padding:0;margin:10px 0 0;font-size:13px}
.plain li{padding:6px 0;border-bottom:1px dashed var(--line);display:flex;justify-content:space-between;gap:10px;flex-wrap:wrap}
.plain li .hint{margin:0}
code.code{background:#f1f4fa;border:1px solid var(--line);padding:2px 6px;border-radius:6px;font-size:12px;word-break:break-all}
.admin-title{margin:26px 0 10px;font-size:15px;color:#3b475a;font-weight:700;letter-spacing:.02em}
@media (max-width:640px){.wrap{padding:8px 14px 40px}.top{padding:14px 16px}.card{padding:16px}}
</style>
</head>
<body>
<header class="top">
  <div class="brand">
    <div class="logo" aria-hidden="true">算</div>
    <div><strong>算策</strong><small>多租户工作区门户</small></div>
  </div>
  <div id="topUser" class="top-user" hidden></div>
</header>
<main class="wrap">
  <div id="toast" class="toast" role="status" aria-live="polite" hidden></div>
  <div id="bootMask" class="bootmask" hidden>
    <div class="bootcard">
      <div class="bootspin" aria-hidden="true"></div>
      <h3>工作区正在启动，请稍后…</h3>
      <p class="hint">空闲超过一小时的容器已自动休眠，正在为你唤醒工作区，通常只需几秒钟，请勿关闭页面。</p>
    </div>
  </div>

  <section id="authView" class="grid" hidden>
    <div class="card">
      <h2>登录</h2>
      <p class="hint">登录后进入你的专属算策工作区。</p>
      <form id="loginForm" class="stack" autocomplete="on">
        <label>用户名<input name="name" required autocomplete="username" autocapitalize="none" spellcheck="false" maxlength="20" placeholder="你的用户名"></label>
        <label>密码<input type="password" name="password" required autocomplete="current-password" maxlength="200" placeholder="密码"></label>
        <button class="btn primary" type="submit">登录</button>
      </form>
    </div>
    <div class="card" id="registerCard" hidden>
      <h2>注册</h2>
      <p class="hint" id="registerHint">提交后需管理员审核。</p>
      <form id="registerForm" class="stack" autocomplete="off">
        <label>用户名<input name="name" required pattern="[a-z][a-z0-9-]{1,19}" autocomplete="username" autocapitalize="none" spellcheck="false" maxlength="20" placeholder="2-20 位小写字母、数字或连字符"></label>
        <label>密码<input type="password" name="password" required minlength="6" maxlength="200" autocomplete="new-password" placeholder="至少 6 位"></label>
        <label>确认密码<input type="password" name="confirm" required minlength="6" maxlength="200" autocomplete="new-password" placeholder="再次输入密码"></label>
        <label>邀请码（选填）<input name="invite" autocomplete="off" spellcheck="false" maxlength="64" placeholder="有邀请码可自动开通"></label>
        <button class="btn primary" type="submit">提交注册</button>
      </form>
    </div>
  </section>

  <section id="dashView" hidden>
    <div class="card workspace">
      <h2>我的工作区</h2>
      <p class="hint">每个用户拥有独立的算策工作区容器，数据与他人隔离。</p>
      <dl class="kv">
        <dt>用户名</dt><dd id="wsName"></dd>
        <dt>账号状态</dt><dd id="wsStatus"></dd>
        <dt>工作区地址</dt><dd><span id="wsUrl"></span></dd>
        <dt>运行信息</dt><dd id="wsDetail"></dd>
      </dl>
      <div class="actions">
        <a id="workspaceLink" class="btn primary" target="_blank" rel="noopener">打开工作区</a>
      </div>
      <p class="hint" id="wsNote"></p>
    </div>

    <div id="adminPanel" hidden>
      <h2 class="admin-title">管理面板</h2>
      <div class="card">
        <h2>用户</h2>
        <p class="hint">审核注册、禁用或启用账号、重新开通工作区容器、重启/停止/启动容器、重置密码。</p>
        <div class="table-wrap">
          <table>
            <thead><tr><th>用户</th><th>账号状态</th><th>端口 / 容器</th><th>容器状态</th><th>最近错误</th><th>操作</th></tr></thead>
            <tbody id="userRows"></tbody>
          </table>
        </div>
      </div>
      <div class="grid2">
        <div class="card">
          <h3>创建用户</h3>
          <form id="createUserForm" class="stack" autocomplete="off">
            <label>用户名<input name="name" required pattern="[a-z][a-z0-9-]{1,19}" autocomplete="off" autocapitalize="none" spellcheck="false" maxlength="20" placeholder="2-20 位小写字母、数字或连字符"></label>
            <label>初始密码<input type="password" name="password" required minlength="6" maxlength="200" autocomplete="new-password" placeholder="至少 6 位"></label>
            <label>角色<select name="role"><option value="user">普通用户</option><option value="admin">管理员</option></select></label>
            <button class="btn primary" type="submit">创建并开通</button>
          </form>
        </div>
        <div class="card">
          <h3>邀请码</h3>
          <p class="hint">有效邀请码注册可自动通过审核并开通工作区（关闭注册时无效）。</p>
          <form id="inviteForm" class="row">
            <input name="hours" type="number" min="1" max="2160" value="72" aria-label="有效小时数" title="有效小时数">
            <button class="btn" type="submit">生成邀请码</button>
          </form>
          <ul id="inviteList" class="plain"></ul>
        </div>
      </div>
      <div class="card mt">
        <h2>审计日志</h2>
        <div class="table-wrap">
          <table>
            <thead><tr><th>时间</th><th>操作者</th><th>动作</th><th>对象</th><th>详情</th></tr></thead>
            <tbody id="auditRows"></tbody>
          </table>
        </div>
      </div>
      <div class="card mt">
        <h2>全部租户文档</h2>
        <p class="hint">管理员可查看所有租户工作区中的本地文档（含未发布到共享库的文档）；仅查看，不修改租户数据。</p>
        <div id="tenantDocs"></div>
      </div>
      <div class="card mt">
        <h2>共享文档库</h2>
        <p class="hint">所有租户发布到共享文档库的文档，其他租户只读可见。</p>
        <div id="sharedDocs"></div>
      </div>
      <div class="card mt">
        <h2>公共产品库</h2>
        <p class="hint">所有租户共同编辑的共享产品目录。可查看版本、删除（隐藏）或恢复产品；产品字段编辑在租户工作区的产品页面完成。</p>
        <div id="sharedProducts"></div>
        <div id="sharedProductVersions"></div>
      </div>
      <div class="card mt">
        <h2>共享资料库</h2>
        <p class="hint">所有租户共同收录的公开资料（来源），包含已隐藏条目；删除会同时移除其版本历史。</p>
        <div id="sharedSources"></div>
      </div>
    </div>
  </section>
</main>
<script>window.__PORTAL_CONFIG__ = ${clientConfig};</script>
<script>
(function () {
  'use strict';
  var cfg = window.__PORTAL_CONFIG__ || {};
  var BASE = typeof cfg.basePath === 'string' && cfg.basePath ? cfg.basePath : '/';
  var STATUS = { pending: '待审核', approved: '正常', disabled: '已禁用', error: '开通失败' };
  var ROLE = { admin: '管理员', user: '普通用户' };
  var me = null;
  var toastTimer = null;
  var bootTimer = null;

  function $(id) { return document.getElementById(id); }
  function esc(v) {
    return String(v == null ? '' : v).replace(/[&<>"']/g, function (c) {
      return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c];
    });
  }
  function safeNext(v) { return typeof v === 'string' && /^\\/(?!\\/)/.test(v) ? v : ''; }
  var nextPath = safeNext(new URLSearchParams(location.search).get('next'));

  function toast(msg, kind) {
    var el = $('toast');
    if (!msg) { el.hidden = true; return; }
    el.textContent = msg;
    el.className = 'toast ' + (kind || 'ok');
    el.hidden = false;
    clearTimeout(toastTimer);
    toastTimer = setTimeout(function () { el.hidden = true; }, 6000);
  }

  async function api(path, opts) {
    opts = opts || {};
    var method = opts.method || 'GET';
    var init = { method: method, credentials: 'same-origin', headers: { 'Accept': 'application/json' } };
    if (method !== 'GET') {
      init.headers['Content-Type'] = 'application/json';
      init.body = JSON.stringify(opts.body || {});
    }
    var res;
    var data = null;
    try { res = await fetch(BASE.replace(/\\/$/, '') + path, init); } catch (e) { return { ok: false, status: 0, data: { ok: false, error: '网络错误，请检查连接后重试' } }; }
    try { data = await res.json(); } catch (e) { data = null; }
    return { ok: res.ok, status: res.status, data: data || {} };
  }

  function waitForWorkspace(url) {
    $('bootMask').hidden = false;
    var tries = 0;
    if (bootTimer) clearInterval(bootTimer);
    bootTimer = setInterval(async function () {
      tries++;
      var sr = await api('/api/workspace-status');
      if (sr.ok && sr.data && sr.data.ok && sr.data.running) {
        clearInterval(bootTimer);
        bootTimer = null;
        location.href = url;
        return;
      }
      if (sr.status === 401) {
        clearInterval(bootTimer);
        bootTimer = null;
        $('bootMask').hidden = true;
        showAuth();
        toast('登录已过期，请重新登录', 'err');
        return;
      }
      if (tries >= 40) {
        clearInterval(bootTimer);
        bootTimer = null;
        $('bootMask').hidden = true;
        toast((sr.data && sr.data.error) || '工作区启动超时，请稍后重试', 'err');
        var btn = $('loginForm').querySelector('button[type=submit]');
        if (btn) btn.disabled = false;
      }
    }, 900);
  }

  function badge(status) {
    var label = STATUS[status] || status || '未知';
    var cls = STATUS[status] ? status : 'disabled';
    return '<span class="badge ' + cls + '">' + esc(label) + '</span>';
  }
  function containerBadge(state) {
    if (state === 'running') return '<span class="badge approved">运行中</span>';
    if (state === 'stopped') return '<span class="badge disabled">已停止</span>';
    if (state === 'missing') return '<span class="badge error">未创建</span>';
    if (state === 'unknown') return '<span class="badge pending">未知</span>';
    return '<span class="hint">—</span>';
  }
  function roleBadge(role) {
    var cls = role === 'admin' ? 'role-admin' : 'role-user';
    return '<span class="badge ' + cls + '">' + esc(ROLE[role] || role || '用户') + '</span>';
  }

  function showAuth() {
    me = null;
    $('dashView').hidden = true;
    $('authView').hidden = false;
    $('topUser').hidden = true;
  }

  function showDashboard() {
    $('authView').hidden = true;
    $('dashView').hidden = false;
    $('topUser').hidden = false;
    $('topUser').innerHTML = '<span>当前用户：<strong>' + esc(me.name) + '</strong></span><button class="btn small" id="logoutBtn" type="button">退出登录</button>';
    $('logoutBtn').addEventListener('click', doLogout);
    $('wsName').textContent = me.name;
    $('wsStatus').innerHTML = badge(me.status);
    var link = $('workspaceLink');
    link.href = me.workspaceUrl || '#';
    $('wsUrl').textContent = me.workspaceUrl || '';
    var note = $('wsNote');
    if (me.status === 'approved') {
      note.textContent = '工作区已就绪，点击上方按钮进入。';
    } else if (me.status === 'error') {
      note.textContent = '工作区开通失败，请联系管理员在管理面板中重新开通。' + (me.last_error ? ' 原因：' + me.last_error : '');
    } else {
      note.textContent = '工作区尚未就绪，请联系管理员。';
    }
    var detail = [];
    if (me.container_name) detail.push('容器：' + me.container_name);
    if (me.tenant_port) detail.push('本地端口：' + me.tenant_port);
    $('wsDetail').textContent = detail.join(' · ') || '—';
    $('adminPanel').hidden = me.role !== 'admin';
    if (me.role === 'admin') loadAdmin();
  }

  async function doLogout() {
    await api('/api/logout', { method: 'POST', body: {} });
    location.href = BASE || '/';
  }

  $('loginForm').addEventListener('submit', async function (e) {
    e.preventDefault();
    var fd = new FormData(e.target);
    var name = String(fd.get('name') || '').trim().toLowerCase();
    var password = String(fd.get('password') || '');
    var btn = e.target.querySelector('button[type=submit]');
    btn.disabled = true;
    var r = await api('/api/login', { method: 'POST', body: { name: name, password: password } });
    btn.disabled = false;
    if (!r.ok || !r.data.ok) { toast(r.data.error || '登录失败', 'err'); return; }
    var u = r.data.user;
    if (u && u.workspaceUrl && u.status === 'approved') {
      var target = nextPath ? (u.workspaceUrl.slice(-1) === '/' ? u.workspaceUrl.slice(0, -1) : u.workspaceUrl) + nextPath : u.workspaceUrl;
      if (r.data.starting) { waitForWorkspace(target); return; }
      location.href = target;
      return;
    }
    toast('登录成功', 'ok');
    await boot();
  });

  $('registerForm').addEventListener('submit', async function (e) {
    e.preventDefault();
    var fd = new FormData(e.target);
    var name = String(fd.get('name') || '').trim().toLowerCase();
    var password = String(fd.get('password') || '');
    var confirmPw = String(fd.get('confirm') || '');
    var invite = String(fd.get('invite') || '').trim();
    if (password !== confirmPw) { toast('两次输入的密码不一致', 'err'); return; }
    var btn = e.target.querySelector('button[type=submit]');
    btn.disabled = true;
    var body = { name: name, password: password };
    if (invite) body.invite = invite;
    var r = await api('/api/register', { method: 'POST', body: body });
    btn.disabled = false;
    if (!r.ok || !r.data.ok) { toast(r.data.error || '注册失败', 'err'); return; }
    if (r.data.status === 'approved') {
      toast('注册成功，正在登录…', 'ok');
      var lr = await api('/api/login', { method: 'POST', body: { name: name, password: password } });
      if (lr.ok && lr.data.ok && lr.data.user && lr.data.user.workspaceUrl) {
        if (lr.data.starting) { waitForWorkspace(lr.data.user.workspaceUrl); return; }
        location.href = lr.data.user.workspaceUrl;
        return;
      }
      toast('注册成功，请登录', 'ok');
      e.target.reset();
      prefillLogin(name);
      return;
    }
    if (r.data.status === 'pending') {
      toast(r.data.message || '注册成功，等待管理员审核', 'ok');
      e.target.reset();
      prefillLogin(name);
      return;
    }
    toast(r.data.message || '工作区开通失败，请联系管理员处理', 'err');
  });

  function prefillLogin(name) {
    var lf = $('loginForm');
    if (lf && lf.elements && lf.elements.name) {
      lf.elements.name.value = name;
      if (lf.elements.password) lf.elements.password.focus();
    }
  }

  function actionButtons(u) {
    var b = [];
    function add(action, label, cls) {
      b.push('<button type="button" class="btn small ' + (cls || '') + '" data-action="' + action + '" data-name="' + esc(u.name) + '">' + esc(label) + '</button>');
    }
    if (u.status === 'pending') {
      add('approve', '通过', 'primary');
      add('reject', '拒绝', 'danger');
    } else if (u.status === 'approved') {
      add('disable', '禁用', 'warn');
      add('reprovision', '重新开通');
      add('restart', '重启');
      add('stop', '停止');
      add('start', '启动');
    } else if (u.status === 'error') {
      add('approve', '重试开通', 'primary');
      add('reprovision', '重新开通');
      add('disable', '禁用', 'warn');
    } else if (u.status === 'disabled') {
      add('enable', '启用', 'primary');
    }
    add('reset-password', '重置密码');
    return b.join('');
  }

  function renderInvites(invites) {
    $('inviteList').innerHTML = invites.map(function (inv) {
      var exp = inv.expires_at ? new Date(inv.expires_at * 1000).toLocaleString() : '—';
      var state = inv.used_by ? ('已被 ' + inv.used_by + ' 使用') : (inv.expires_at && inv.expires_at * 1000 < Date.now() ? '已过期' : '可用');
      return '<li><span><code class="code">' + esc(inv.code) + '</code> · ' + esc(state) + '</span><span class="hint">有效期至 ' + esc(exp) + '</span></li>';
    }).join('') || '<li>暂无邀请码</li>';
  }

  function renderAudit(entries) {
    $('auditRows').innerHTML = entries.map(function (e) {
      return '<tr><td><small>' + esc(e.at ? new Date(e.at).toLocaleString() : '') + '</small></td><td>' + esc(e.actor) + '</td><td>' + esc(e.action) + '</td><td>' + esc(e.target || '') + '</td><td class="err">' + esc(e.detail || '') + '</td></tr>';
    }).join('') || '<tr><td colspan="5">暂无记录</td></tr>';
  }

  async function loadAdmin() {
    var r = await api('/api/admin/users');
    if (!r.ok || !r.data.ok) { toast(r.data.error || '加载用户列表失败', 'err'); return; }
    var users = r.data.users || [];
    $('userRows').innerHTML = users.map(function (u) {
      return '<tr>' +
        '<td><strong>' + esc(u.name) + '</strong><br>' + roleBadge(u.role) + '</td>' +
        '<td>' + badge(u.status) + '</td>' +
        '<td>' + (u.tenant_port ? esc(u.tenant_port) : '—') + '<br><small>' + esc(u.container_name || '') + '</small></td>' +
        '<td>' + containerBadge(u.containerState) + (u.lastActiveAt ? '<br><small>最后活跃 ' + esc(new Date(u.lastActiveAt).toLocaleString()) + '</small>' : '') + '</td>' +
        '<td class="err">' + esc(u.last_error || '') + '</td>' +
        '<td class="actions">' + actionButtons(u) + '</td>' +
        '</tr>';
    }).join('') || '<tr><td colspan="6">暂无用户</td></tr>';
    var ir = await api('/api/admin/invites');
    if (ir.ok && ir.data.ok) renderInvites(ir.data.invites || []);
    var ar = await api('/api/admin/audit?limit=50');
    if (ar.ok && ar.data.ok) renderAudit(ar.data.entries || []);
    var tr = await api('/api/admin/tenant-docs');
    if (tr.ok && tr.data.ok) renderTenantDocs(tr.data.users || []);
    else $('tenantDocs').innerHTML = '<p class="hint">读取失败：' + esc((tr.data && tr.data.error) || '') + '</p>';
    var sr = await api('/api/admin/shared-docs');
    if (sr.ok && sr.data.ok) renderSharedDocs(sr.data.docs || []);
    else $('sharedDocs').innerHTML = '<p class="hint">读取失败：' + esc((sr.data && sr.data.error) || '') + '</p>';
    var pr = await api('/api/admin/shared-products');
    if (pr.ok && pr.data.ok) {
      $('sharedProductVersions').innerHTML = '';
      renderSharedProducts(pr.data.products || []);
    } else $('sharedProducts').innerHTML = '<p class="hint">读取失败：' + esc((pr.data && pr.data.error) || '') + '</p>';
    var srcRes = await api('/api/admin/shared-sources');
    if (srcRes.ok && srcRes.data.ok) renderSharedSources(srcRes.data.sources || []);
    else $('sharedSources').innerHTML = '<p class="hint">读取失败：' + esc((srcRes.data && srcRes.data.error) || '') + '</p>';
  }

  function renderTenantDocs(users) {
    if (!users.length) { $('tenantDocs').innerHTML = '<p class="hint">暂无租户</p>'; return; }
    $('tenantDocs').innerHTML = users.map(function (u) {
      var docs = u.docs || [];
      var body = docs.length
        ? '<div class="table-wrap"><table><thead><tr><th>文档</th><th>类型</th><th>版本</th><th>更新时间</th><th>正文</th></tr></thead><tbody>' + docs.map(function (d) {
            return '<tr><td><strong>' + esc(d.title) + '</strong><br><small>' + esc(d.id) + '</small></td>' +
              '<td>' + esc(d.type || '') + '<br><small>' + esc(d.format || '') + '</small></td>' +
              '<td>v' + esc(d.version || 1) + '</td>' +
              '<td><small>' + esc(d.updated ? new Date(d.updated).toLocaleString() : '') + '</small></td>' +
              '<td><details><summary>查看</summary><pre style="white-space:pre-wrap;word-break:break-word;max-height:360px;overflow:auto;font-size:12px">' + esc(d.body || '') + '</pre></details></td></tr>';
          }).join('') + '</tbody></table></div>'
        : '<p class="hint">暂无文档</p>';
      return '<details style="margin:10px 0"><summary><strong>' + esc(u.name) + '</strong> <span class="badge role-' + esc(u.role) + '">' + esc(ROLE[u.role] || u.role) + '</span> · ' + docs.length + ' 份文档' + (u.error ? ' · 读取失败：' + esc(u.error) : '') + '</summary>' + body + '</details>';
    }).join('');
  }

  function renderSharedDocs(docs) {
    if (!docs.length) { $('sharedDocs').innerHTML = '<p class="hint">共享文档库为空</p>'; return; }
    $('sharedDocs').innerHTML = '<div class="table-wrap"><table><thead><tr><th>文档</th><th>编号</th><th>版本</th><th>正文</th><th>操作</th></tr></thead><tbody>' + docs.map(function (d) {
      return '<tr><td><strong>' + esc(d.title) + '</strong><br><small>' + esc(d.type || '') + ' · ' + esc(d.format || '') + '</small></td>' +
        '<td><small>' + esc(d.id) + '</small></td><td>v' + esc(d.version || 1) + '</td>' +
        '<td><details><summary>查看</summary><pre style="white-space:pre-wrap;word-break:break-word;max-height:360px;overflow:auto;font-size:12px">' + esc(d.body || '') + '</pre></details></td>' +
        '<td><button class="btn small danger" type="button" data-share-del="' + esc(d.id) + '">删除</button></td></tr>';
    }).join('') + '</tbody></table></div>';
  }

  $('sharedDocs').addEventListener('click', async function (e) {
    var btn = e.target && e.target.closest ? e.target.closest('button[data-share-del]') : null;
    if (!btn || btn.disabled) return;
    var id = btn.getAttribute('data-share-del');
    if (!window.confirm('确定从共享文档库删除「' + id + '」及其全部版本吗？')) return;
    btn.disabled = true;
    var r = await api('/api/admin/shared-docs/delete', { method: 'POST', body: { id: id } });
    btn.disabled = false;
    if (!r.ok || !r.data.ok) { toast((r.data && r.data.error) || '删除失败', 'err'); return; }
    toast('已删除共享文档', 'ok');
    await loadAdmin();
  });

  function renderSharedProducts(products) {
    if (!products.length) { $('sharedProducts').innerHTML = '<p class="hint">公共产品库为空</p>'; return; }
    var active = products.filter(function (p) { return !p.hidden; }).length;
    $('sharedProducts').innerHTML = '<p class="hint">共 ' + products.length + ' 个产品（启用 ' + active + ' · 已隐藏 ' + (products.length - active) + '）</p><div class="table-wrap"><table><thead><tr><th>产品</th><th>分类</th><th>版本</th><th>最近更新</th><th>状态</th><th>操作</th></tr></thead><tbody>' + products.map(function (p) {
      var state = p.hidden ? '<span class="badge disabled">已隐藏</span>' : '<span class="badge approved">启用</span>';
      var actions = '<button class="btn small" type="button" data-product-versions="' + esc(p.id) + '">版本</button>';
      if (p.hidden) actions += '<button class="btn small primary" type="button" data-product-restore="' + esc(p.id) + '">恢复</button>';
      else actions += '<button class="btn small danger" type="button" data-product-delete="' + esc(p.id) + '">删除</button>';
      return '<tr><td><strong>' + esc(p.name) + '</strong><br><small>' + esc(p.id) + '</small></td>' +
        '<td>' + esc(p.kind || '') + '<br><small>' + esc([p.family, p.profile].filter(Boolean).join(' · ')) + '</small></td>' +
        '<td>v' + esc(p.version || 1) + '</td>' +
        '<td>' + esc(p.updated_by || '—') + '<br><small>' + esc(p.updated_at ? new Date(p.updated_at).toLocaleString() : '') + '</small></td>' +
        '<td>' + state + '</td>' +
        '<td class="actions">' + actions + '</td></tr>';
    }).join('') + '</tbody></table></div>';
  }

  function renderSharedProductVersions(id, versions) {
    var box = $('sharedProductVersions');
    if (!versions.length) { box.innerHTML = '<p class="hint">暂无版本记录</p>'; return; }
    box.innerHTML = '<p class="hint">产品 <code class="code">' + esc(id) + '</code> 的版本记录（共 ' + versions.length + ' 个）</p>' +
      '<div class="table-wrap"><table><thead><tr><th>版本</th><th>名称</th><th>操作者</th><th>时间</th><th>状态</th><th>快照</th></tr></thead><tbody>' + versions.map(function (v) {
        return '<tr><td>v' + esc(v.version) + '</td><td>' + esc(v.name || '') + '</td><td>' + esc(v.actor || '') + '</td>' +
          '<td><small>' + esc(v.created_at ? new Date(v.created_at).toLocaleString() : '') + '</small></td>' +
          '<td>' + (v.hidden ? '<span class="badge disabled">隐藏</span>' : '<span class="badge approved">启用</span>') + '</td>' +
          '<td><details><summary>查看</summary><pre style="white-space:pre-wrap;word-break:break-word;max-height:240px;overflow:auto;font-size:12px">' + esc(JSON.stringify(v.product || {})) + '</pre></details></td></tr>';
      }).join('') + '</tbody></table></div>';
  }

  function renderSharedSources(sources) {
    if (!sources.length) { $('sharedSources').innerHTML = '<p class="hint">共享资料库为空</p>'; return; }
    var visible = sources.filter(function (s) { return !s.hidden; }).length;
    $('sharedSources').innerHTML = '<p class="hint">共 ' + sources.length + ' 条资料（启用 ' + visible + ' · 已隐藏 ' + (sources.length - visible) + '）</p><div class="table-wrap"><table><thead><tr><th>资料</th><th>编号</th><th>版本</th><th>最近更新</th><th>状态</th><th>操作</th></tr></thead><tbody>' + sources.map(function (s) {
      return '<tr><td><strong>' + esc(s.title) + '</strong>' + (s.product ? '<br><small>产品：' + esc(s.product) + '</small>' : '') + (s.has_content ? '<br><small>正文 ' + esc(s.content_chars || 0) + ' 字</small>' : '') + '<br><small>' + esc(s.url || '') + '</small></td>' +
        '<td><small>' + esc(s.id) + '</small></td>' +
        '<td>v' + esc(s.version || 1) + '</td>' +
        '<td>' + esc(s.updated_by || '—') + '<br><small>' + esc(s.updated_at ? new Date(s.updated_at).toLocaleString() : '') + '</small></td>' +
        '<td>' + (s.hidden ? '<span class="badge disabled">已隐藏</span>' : '<span class="badge approved">启用</span>') + '</td>' +
        '<td class="actions"><button class="btn small danger" type="button" data-source-del="' + esc(s.id) + '">删除</button></td></tr>';
    }).join('') + '</tbody></table></div>';
  }

  $('sharedProducts').addEventListener('click', async function (e) {
    var btn = e.target && e.target.closest ? e.target.closest('button') : null;
    if (!btn || btn.disabled) return;
    var versionsId = btn.getAttribute('data-product-versions');
    var restoreId = btn.getAttribute('data-product-restore');
    var deleteId = btn.getAttribute('data-product-delete');
    if (!versionsId && !restoreId && !deleteId) return;
    btn.disabled = true;
    if (versionsId) {
      var vr = await api('/api/admin/shared-products/' + encodeURIComponent(versionsId) + '/versions');
      btn.disabled = false;
      if (!vr.ok || !vr.data.ok) { toast((vr.data && vr.data.error) || '读取版本失败', 'err'); return; }
      renderSharedProductVersions(versionsId, vr.data.versions || []);
      return;
    }
    if (restoreId) {
      var rr = await api('/api/admin/shared-products/restore', { method: 'POST', body: { id: restoreId } });
      btn.disabled = false;
      if (!rr.ok || !rr.data.ok) { toast((rr.data && rr.data.error) || '恢复失败', 'err'); return; }
      toast('已恢复共享产品', 'ok');
      await loadAdmin();
      return;
    }
    if (!window.confirm('确定删除共享产品「' + deleteId + '」吗？删除后产品将隐藏，可在本列表中恢复。')) { btn.disabled = false; return; }
    var dr = await api('/api/admin/shared-products/delete', { method: 'POST', body: { id: deleteId } });
    btn.disabled = false;
    if (!dr.ok || !dr.data.ok) { toast((dr.data && dr.data.error) || '删除失败', 'err'); return; }
    toast('已删除共享产品', 'ok');
    await loadAdmin();
  });

  $('sharedSources').addEventListener('click', async function (e) {
    var btn = e.target && e.target.closest ? e.target.closest('button[data-source-del]') : null;
    if (!btn || btn.disabled) return;
    var id = btn.getAttribute('data-source-del');
    if (!window.confirm('确定从共享资料库永久删除「' + id + '」及其全部版本吗？')) return;
    btn.disabled = true;
    var r = await api('/api/admin/shared-sources/delete', { method: 'POST', body: { id: id } });
    btn.disabled = false;
    if (!r.ok || !r.data.ok) { toast((r.data && r.data.error) || '删除失败', 'err'); return; }
    toast('已删除共享资料', 'ok');
    await loadAdmin();
  });

  $('userRows').addEventListener('click', async function (e) {
    var btn = e.target && e.target.closest ? e.target.closest('button[data-action]') : null;
    if (!btn || btn.disabled) return;
    var name = btn.getAttribute('data-name');
    var action = btn.getAttribute('data-action');
    var payload = { action: action };
    if (action === 'reject' || action === 'disable' || action === 'stop' || action === 'restart' || action === 'reprovision') {
      var tips = {
        reject: '确定拒绝并删除待审核用户 ' + name + ' 吗？',
        disable: '确定禁用 ' + name + ' 吗？其工作区将无法访问。',
        stop: '确定停止 ' + name + ' 的工作区容器吗？',
        restart: '确定重启 ' + name + ' 的工作区吗？',
        reprovision: '确定重新开通 ' + name + ' 的工作区吗？容器将被重建（数据保留）。'
      };
      if (!window.confirm(tips[action])) return;
    }
    if (action === 'reset-password') {
      var pw = window.prompt('为 ' + name + ' 设置新密码（6-200 位）：', '');
      if (pw === null) return;
      if (pw.length < 6 || pw.length > 200) { toast('密码长度需为 6-200 位', 'err'); return; }
      payload.password = pw;
    }
    btn.disabled = true;
    var r = await api('/api/admin/users/' + encodeURIComponent(name) + '/action', { method: 'POST', body: payload });
    btn.disabled = false;
    if (r.data && r.data.ok) {
      var labels = { approve: '已通过并开通', reprovision: '已重新开通', restart: '已重启', stop: '已停止', start: '已启动', disable: '已禁用', enable: '已启用', 'reset-password': '密码已重置', reject: '已拒绝并删除' };
      toast(labels[action] || '操作成功', 'ok');
      if (r.data.warning) toast('注意：' + r.data.warning, 'err');
    } else {
      toast((r.data && r.data.error) || '操作失败', 'err');
    }
    if (action === 'reset-password' && name === me.name) {
      toast('当前账号密码已修改，请重新登录', 'ok');
      setTimeout(function () { location.href = BASE || '/'; }, 1200);
      return;
    }
    await loadAdmin();
  });

  $('createUserForm').addEventListener('submit', async function (e) {
    e.preventDefault();
    var fd = new FormData(e.target);
    var body = {
      name: String(fd.get('name') || '').trim().toLowerCase(),
      password: String(fd.get('password') || ''),
      role: String(fd.get('role') || 'user')
    };
    var btn = e.target.querySelector('button[type=submit]');
    btn.disabled = true;
    var r = await api('/api/admin/users', { method: 'POST', body: body });
    btn.disabled = false;
    if (!r.ok || !r.data.ok) { toast(r.data.error || '创建失败', 'err'); return; }
    var u = r.data.user;
    if (u && u.status === 'approved') {
      toast('已创建用户 ' + u.name + '，工作区已开通', 'ok');
      e.target.reset();
    } else {
      toast('用户 ' + ((u && u.name) || '') + ' 已创建，但开通失败：' + ((u && u.last_error) || r.data.error || '未知错误'), 'err');
    }
    await loadAdmin();
  });

  $('inviteForm').addEventListener('submit', async function (e) {
    e.preventDefault();
    var fd = new FormData(e.target);
    var hours = Number(fd.get('hours') || 72);
    var r = await api('/api/admin/invites', { method: 'POST', body: { hours: hours } });
    if (!r.ok || !r.data.ok) { toast(r.data.error || '生成失败', 'err'); return; }
    toast('邀请码已生成：' + r.data.invite.code, 'ok');
    await loadAdmin();
  });

  async function boot() {
    if (cfg.registrationMode !== 'closed') {
      $('registerCard').hidden = false;
      $('registerHint').textContent = cfg.registrationMode === 'open'
        ? '注册后将自动开通工作区，可立即使用。'
        : '提交后需管理员审核；如有邀请码，填写后可自动开通。';
    }
    var r = await api('/api/me');
    if (r.ok && r.data.ok && r.data.user) { me = r.data.user; showDashboard(); }
    else showAuth();
  }
  boot();
})();
</script>
</body>
</html>
`;
}

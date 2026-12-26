import http from 'node:http';
import https from 'node:https';
import net from 'node:net';
import fs from 'node:fs';
import { loadConfig, REGISTRY_HOST } from './config.mjs';
import { Store } from './db.mjs';
import { createProvisioner, redactSecrets, provisionAndApprove } from './provisioner.mjs';
import {
  SESSION_COOKIE,
  USERNAME_RE,
  validateUsername,
  validatePassword,
  hashPassword,
  verifyPassword,
  newSessionToken,
  newInviteCode,
  sessionCookie,
  clearSessionCookie,
  parseCookies,
  escapeRegex,
  RateLimiter,
} from './auth.mjs';
import { renderPortalHtml } from './portal.mjs';

class HttpError extends Error {
  constructor(status, message) {
    super(message);
    this.status = status;
  }
}

const HOP_BY_HOP = new Set([
  'connection',
  'keep-alive',
  'proxy-authenticate',
  'proxy-authorization',
  'te',
  'trailer',
  'transfer-encoding',
  'upgrade',
  'expect',
]);

const HTML_CSP =
  "default-src 'self'; style-src 'self' 'unsafe-inline'; script-src 'self' 'unsafe-inline'; " +
  "img-src 'self' data:; connect-src 'self'; frame-ancestors 'none'; base-uri 'none'; form-action 'self'";

const LOGIN_LIMIT = 10;
const LOGIN_WINDOW_MS = 10 * 60 * 1000;
const REGISTER_LIMIT = 20;
const REGISTER_WINDOW_MS = 10 * 60 * 1000;

function normalizeUserInput(value) {
  return typeof value === 'string' ? value.trim().toLowerCase() : '';
}

function withTimeout(promise, ms, message) {
  let timer;
  const timeout = new Promise((_, reject) => {
    timer = setTimeout(() => reject(new Error(message)), ms);
  });
  return Promise.race([
    promise.finally(() => clearTimeout(timer)),
    timeout,
  ]);
}

function renderStartingHtml() {
  return `<!doctype html>
<html lang="zh-CN">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta http-equiv="refresh" content="1">
<title>工作区正在启动</title>
<style>
*{box-sizing:border-box}body{margin:0;min-height:100vh;display:grid;place-items:center;background:#f4f6fb;color:#1c2434;font-family:-apple-system,BlinkMacSystemFont,"Segoe UI","PingFang SC","Microsoft YaHei",sans-serif}
.card{max-width:440px;padding:36px 32px;border-radius:18px;background:#fff;border:1px solid #e3e8f0;box-shadow:0 12px 36px rgba(16,24,40,.08);text-align:center}
.spin{width:42px;height:42px;margin:0 auto 18px;border-radius:50%;border:4px solid #e3e8f0;border-top-color:#2f5bea;animation:spin .9s linear infinite}
@keyframes spin{to{transform:rotate(360deg)}}
h1{margin:0 0 10px;font-size:20px}p{margin:0;color:#6b778c;font-size:14px;line-height:1.7}
</style>
</head>
<body><main class="card"><div class="spin"></div><h1>工作区正在启动，请稍后…</h1><p>空闲超过一小时的容器已自动休眠，正在为你唤醒工作区，通常只需几秒钟。</p></main></body>
</html>`;
}

/** 服务端内部 JSON 请求（共享服务/租户内部接口），带超时和响应大小限制。 */
function requestJson(urlString, { method = 'GET', headers = {}, body, timeoutMs = 8000, maxBytes = 8 * 1024 * 1024 } = {}) {
  return new Promise((resolve, reject) => {
    let target;
    try {
      target = new URL(urlString);
    } catch (err) {
      reject(err);
      return;
    }
    const client = target.protocol === 'https:' ? https : http;
    const payload = body === undefined ? null : Buffer.from(JSON.stringify(body), 'utf8');
    const outHeaders = { ...headers };
    if (payload) {
      if (!Object.keys(outHeaders).some((k) => k.toLowerCase() === 'content-type')) outHeaders['Content-Type'] = 'application/json';
      outHeaders['Content-Length'] = String(payload.length);
    }
    const req = client.request(
      target,
      { method, headers: outHeaders, timeout: timeoutMs, agent: false },
      (res) => {
        const chunks = [];
        let size = 0;
        res.on('data', (chunk) => {
          size += chunk.length;
          if (size > maxBytes) {
            req.destroy(new Error('响应过大'));
            return;
          }
          chunks.push(chunk);
        });
        res.on('end', () => {
          const raw = Buffer.concat(chunks).toString('utf8');
          let json = null;
          try {
            json = raw ? JSON.parse(raw) : null;
          } catch {}
          resolve({ status: res.statusCode || 0, headers: res.headers || {}, json, text: raw });
        });
        res.on('error', reject);
      },
    );
    req.on('timeout', () => req.destroy(new Error('请求超时')));
    req.on('error', reject);
    if (payload) req.write(payload);
    req.end();
  });
}

export function createGateway(options = {}) {
  process.umask(0o077);

  const config = loadConfig({ ...process.env, ...(options.env || {}) });
  fs.mkdirSync(config.stateDir, { recursive: true, mode: 0o700 });
  fs.mkdirSync(config.tenantsRoot, { recursive: true, mode: 0o700 });

  const store = new Store(config.dbPath);
  const provisioner = createProvisioner({ config, store, runner: options.runner });
  const loginLimiter = new RateLimiter({ max: LOGIN_LIMIT, windowMs: LOGIN_WINDOW_MS });
  const registerLimiter = new RateLimiter({ max: REGISTER_LIMIT, windowMs: REGISTER_WINDOW_MS });
  const tenantHostRe = new RegExp(`^([a-z][a-z0-9-]{1,19})\\.${escapeRegex(config.baseDomain)}$`);
  const secrets = [config.gatewayAuthSecret, config.sharedServiceToken, config.sharedAdminToken].filter((s) => s && s.length >= 4);
  const sharedDocsAdminBase = String(config.sharedDocsAdminUrl || '').replace(/\/+$/, '');
  const sharedLibraryBase = String(config.sharedLibraryAdminUrl || config.sharedLibraryUrl || '')
    .trim()
    .replace(/\/+$/, '')
    .replace(/\/(?:v1\/(?:items|products)|items|products|sources)$/i, '');
  const SHARED_ID_RE = /^[A-Za-z0-9._:-]{1,100}$/;

  // ---------- tenant runtime / idle sleep ----------

  const tenantRuntime = new Map();

  function runtimeOf(name) {
    let state = tenantRuntime.get(name);
    if (!state) {
      let runningFlag = null;
      let last = 0;
      try {
        runningFlag = store.getSetting('tenant_running:' + name);
        last = Number(store.getSetting('tenant_last_active:' + name) || 0) || 0;
      } catch {}
      const now = Date.now();
      state = {
        running: runningFlag !== '0',
        lastActiveAt: last || now,
        persistedAt: last ? now : 0,
        active: 0,
        wake: null,
        wakeError: null,
      };
      tenantRuntime.set(name, state);
    }
    return state;
  }

  function setTenantRunning(name, running) {
    const rt = runtimeOf(name);
    rt.running = Boolean(running);
    try {
      store.setSetting('tenant_running:' + name, running ? '1' : '0');
    } catch {}
  }

  function touchActivity(name, { persist = false } = {}) {
    const rt = runtimeOf(name);
    const now = Date.now();
    rt.lastActiveAt = now;
    if (persist || now - rt.persistedAt >= 60000) {
      rt.persistedAt = now;
      try {
        store.setSetting('tenant_last_active:' + name, String(now));
      } catch {}
    }
  }

  function trackActivity(name) {
    const rt = runtimeOf(name);
    rt.active += 1;
    touchActivity(name);
    let released = false;
    return () => {
      if (released) return;
      released = true;
      rt.active = Math.max(0, rt.active - 1);
      touchActivity(name);
    };
  }

  async function tenantIsBusy(user) {
    try {
      const result = await requestJson(`http://127.0.0.1:${Number(user.tenant_port)}/api/gateway/busy`, {
        timeoutMs: 3000,
        headers: {
          Host: `${user.name}.${config.baseDomain}`,
          'X-Suance-Gateway': config.gatewayAuthSecret,
          'X-Suance-User': user.name,
        },
      });
      if (result.status === 200 && result.json && typeof result.json.busy === 'boolean') return result.json.busy;
      if (result.status === 404) return false;
      return null;
    } catch {
      return null;
    }
  }

  async function inspectTenantRunning(user) {
    try {
      const status = await provisioner.tenantStatus(user.name);
      return Boolean(status.exists && status.running);
    } catch {
      return runtimeOf(user.name).running;
    }
  }

  async function waitTenantReady(user, port, timeoutMs) {
    const deadline = Date.now() + timeoutMs;
    let lastError = '工作区启动超时';
    while (Date.now() < deadline) {
      try {
        const result = await requestJson(`http://127.0.0.1:${Number(port)}/healthz`, {
          timeoutMs: Math.min(1500, Math.max(200, deadline - Date.now())),
          headers: {
            Host: `${user.name}.${config.baseDomain}`,
            'X-Suance-Gateway': config.gatewayAuthSecret,
            'X-Suance-User': user.name,
          },
        });
        if (result.status === 200 && result.json && result.json.ok === true) return true;
        lastError = '工作区健康检查返回 HTTP ' + result.status;
      } catch (err) {
        lastError = (err && err.message) || '工作区尚未监听';
      }
      await new Promise((resolve) => setTimeout(resolve, 250));
    }
    throw new Error(lastError === '工作区尚未监听' ? '工作区启动超时' : lastError);
  }

  function wakeTenant(user) {
    const rt = runtimeOf(user.name);
    if (rt.wake) return rt.wake;
    rt.wakeError = null;
    rt.wake = (async () => {
      try {
        const status = await provisioner.tenantStatus(user.name);
        let port = user.tenant_port;
        if (!(status.exists && status.running)) {
          const started = await withTimeout(
            provisioner.ensureTenant(user.name),
            config.tenantStartTimeoutMs,
            '工作区启动超时',
          );
          if (started && started.port) port = started.port;
        }
        if (!port) throw new Error('工作区端口未分配');
        await waitTenantReady(user, port, config.tenantStartTimeoutMs);
        setTenantRunning(user.name, true);
        touchActivity(user.name, { persist: true });
        store.audit('system', 'wake', user.name, null);
        return { ok: true };
      } catch (err) {
        const msg = sanitize((err && err.message) || '启动工作区失败', 160);
        rt.wakeError = msg;
        store.audit('system', 'wake_failed', user.name, msg);
        return { ok: false, error: msg };
      } finally {
        rt.wake = null;
      }
    })();
    return rt.wake;
  }

  let idleScanning = false;

  async function scanIdleTenants() {
    if (idleScanning || config.tenantIdleStopSec <= 0) return;
    idleScanning = true;
    try {
      const idleMs = config.tenantIdleStopSec * 1000;
      for (const user of store.listUsers()) {
        if (user.status !== 'approved' || !user.tenant_port) continue;
        const rt = runtimeOf(user.name);
        if (rt.active > 0 || rt.wake) continue;
        if (Date.now() - rt.lastActiveAt < idleMs) continue;
        let status;
        try {
          status = await provisioner.tenantStatus(user.name);
        } catch {
          continue;
        }
        if (!(status.exists && status.running)) {
          if (rt.running) setTenantRunning(user.name, false);
          continue;
        }
        const busy = await tenantIsBusy(user);
        if (busy === true) {
          touchActivity(user.name, { persist: true });
          continue;
        }
        if (busy === null) continue;
        if (rt.active > 0 || rt.wake || rt.wakeError) continue;
        if (Date.now() - rt.lastActiveAt < idleMs) continue;
        try {
          await provisioner.stopTenant(user.name);
          setTenantRunning(user.name, false);
          store.audit('system', 'idle-stop', user.name, `idle=${Math.round((Date.now() - rt.lastActiveAt) / 1000)}s`);
        } catch (err) {
          logError(new Error('idle-stop ' + user.name + ': ' + ((err && err.message) || err)));
        }
      }
    } finally {
      idleScanning = false;
    }
  }

  const logError = typeof options.onError === 'function' ? options.onError : (err) => console.error('[gateway]', err && err.message);

  let started = false;
  let closed = false;

  const nowSec = () => Math.floor(Date.now() / 1000);
  const nowIso = () => new Date().toISOString();
  const pathMode = Boolean(config.publicPrefix);
  const portalBasePath = pathMode ? `${config.publicPrefix}/` : '/';
  const portalOriginHost = pathMode ? config.publicHost : config.portalHost;
  const portalHome = () => (pathMode ? `${config.publicPrefix}/` : `https://${config.portalHost}/`);
  const workspaceUrl = (name) => (pathMode ? `https://${config.publicHost}${config.publicPrefix}/` : `https://${name}.${config.baseDomain}/`);
  const sanitize = (text, max = 400) => redactSecrets(text, secrets).slice(0, max);

  function publicUser(user) {
    return {
      name: user.name,
      role: user.role,
      status: user.status,
      workspaceUrl: workspaceUrl(user.name),
      tenant_port: user.tenant_port == null ? null : Number(user.tenant_port),
      container_name: user.container_name ?? null,
      last_error: user.last_error ?? null,
      created_at: user.created_at ?? null,
      approved_at: user.approved_at ?? null,
    };
  }

  function invitePublic(invite) {
    return {
      code: invite.code,
      created_by: invite.created_by ?? null,
      used_by: invite.used_by ?? null,
      expires_at: invite.expires_at == null ? null : Number(invite.expires_at),
      created_at: invite.created_at ?? null,
    };
  }

  function createInvite(createdBy, hours = 72) {
    const code = newInviteCode();
    const expiresAt = nowSec() + Math.max(1, Math.round(hours * 3600));
    return store.createInvite({ code, createdBy, expiresAt, createdAt: nowIso() });
  }

  // ---------- HTTP helpers ----------

  function sendJson(res, status, payload, headers = {}) {
    if (res.headersSent) {
      res.end();
      return;
    }
    const body = JSON.stringify(payload);
    res.writeHead(status, {
      'Content-Type': 'application/json; charset=utf-8',
      'Content-Length': Buffer.byteLength(body),
      'Cache-Control': 'no-store',
      'X-Content-Type-Options': 'nosniff',
      ...headers,
    });
    res.end(body);
  }

  function sendText(res, status, text, headers = {}) {
    if (res.headersSent) {
      res.end();
      return;
    }
    const body = String(text);
    res.writeHead(status, {
      'Content-Type': 'text/plain; charset=utf-8',
      'Content-Length': Buffer.byteLength(body),
      'Cache-Control': 'no-store',
      'X-Content-Type-Options': 'nosniff',
      ...headers,
    });
    res.end(body);
  }

  function redirect(res, location, headers = {}) {
    res.writeHead(302, {
      Location: location,
      'Cache-Control': 'no-store',
      'Content-Length': 0,
      ...headers,
    });
    res.end();
  }

  function requestHost(req) {
    const raw = String(req.headers.host || '').trim().toLowerCase();
    if (!raw) return '';
    const firstColon = raw.indexOf(':');
    if (firstColon > 0 && firstColon === raw.lastIndexOf(':') && !raw.endsWith(']')) return raw.slice(0, firstColon);
    return raw;
  }

  /** 仅在受信任的本机隧道后使用：优先取 X-Forwarded-For 第一项，否则取 socket 地址。 */
  function clientIp(req) {
    const xff = req.headers['x-forwarded-for'];
    if (typeof xff === 'string' && xff.trim()) {
      const first = xff.split(',')[0].trim();
      if (/^[0-9a-fA-F:.]{2,45}$/.test(first)) return first;
    }
    const real = req.headers['x-real-ip'];
    if (typeof real === 'string' && /^[0-9a-fA-F:.]{2,45}$/.test(real.trim())) return real.trim();
    return req.socket.remoteAddress || 'unknown';
  }

  function readBody(req, maxBytes = 64 * 1024) {
    return new Promise((resolve, reject) => {
      const chunks = [];
      let size = 0;
      let overflow = false;
      req.on('data', (chunk) => {
        if (overflow) return;
        size += chunk.length;
        if (size > maxBytes) {
          overflow = true;
          chunks.length = 0;
          reject(new HttpError(413, '请求体过大'));
          return;
        }
        chunks.push(chunk);
      });
      req.on('end', () => {
        if (!overflow) resolve(Buffer.concat(chunks));
      });
      req.on('error', () => {
        if (!overflow) reject(new HttpError(400, '读取请求失败'));
      });
      req.on('aborted', () => {
        if (!overflow) reject(new HttpError(400, '请求已中断'));
      });
    });
  }

  async function readJsonObject(req, maxBytes = 64 * 1024) {
    const buf = await readBody(req, maxBytes);
    if (!buf.length) return {};
    let data;
    try {
      data = JSON.parse(buf.toString('utf8'));
    } catch {
      throw new HttpError(400, '请求体不是有效的 JSON');
    }
    if (!data || typeof data !== 'object' || Array.isArray(data)) throw new HttpError(400, '请求体必须是 JSON 对象');
    return data;
  }

  /** 门户 API 的 CSRF 防护：写操作必须 application/json 且 Origin/Referer 主机等于门户主机。 */
  function assertPortalApiRequest(req) {
    const method = req.method || 'GET';
    if (method === 'GET' || method === 'HEAD' || method === 'OPTIONS') return;
    const ct = String(req.headers['content-type'] || '').split(';')[0].trim().toLowerCase();
    if (ct !== 'application/json') throw new HttpError(415, '请求必须使用 application/json');
    let host = null;
    try {
      const origin = req.headers.origin;
      if (origin && origin !== 'null') host = new URL(origin).host.toLowerCase();
      else if (req.headers.referer) host = new URL(req.headers.referer).host.toLowerCase();
    } catch {
      host = null;
    }
    if (!host || host !== portalOriginHost) throw new HttpError(403, '跨站请求被拒绝（Origin 校验失败）');
  }

  /** 租户工作区同源 JSON 写请求校验（用于网关直连接口）。 */
  function assertSameOriginJson(req) {
    const ct = String(req.headers['content-type'] || '').split(';')[0].trim().toLowerCase();
    if (ct !== 'application/json') throw new HttpError(415, '请求必须使用 application/json');
    let host = null;
    try {
      const origin = req.headers.origin;
      if (origin && origin !== 'null') host = new URL(origin).host.toLowerCase();
      else if (req.headers.referer) host = new URL(req.headers.referer).host.toLowerCase();
    } catch {
      host = null;
    }
    if (!host || host !== requestHost(req)) throw new HttpError(403, '跨站请求被拒绝（Origin 校验失败）');
  }

  // ---------- shared docs ----------

  async function sharedServiceJson(pathname, options = {}) {
    if (!sharedDocsAdminBase) throw new HttpError(503, '共享文档库地址未配置');
    if (!config.sharedAdminToken) throw new HttpError(503, '共享文档库未配置管理员令牌');
    let result;
    try {
      result = await requestJson(sharedDocsAdminBase + pathname, {
        ...options,
        headers: {
          Authorization: 'Bearer ' + config.sharedAdminToken,
          ...(options.headers || {}),
        },
      });
    } catch (err) {
      throw new HttpError(502, '共享文档库暂时不可用：' + sanitize((err && err.message) || '连接失败', 120));
    }
    return result;
  }

  async function handleSharedPublish(req, res, user) {
    touchActivity(user.name);
    assertSameOriginJson(req);
    const body = await readJsonObject(req, 400 * 1024);
    const docId = typeof body.docId === 'string' ? body.docId.trim() : '';
    if (!/^[A-Za-z0-9._-]{1,60}$/.test(docId)) throw new HttpError(400, '文档编号无效');
    const title = typeof body.title === 'string' ? body.title.trim() : '';
    if (!title || title.length > 300) throw new HttpError(400, '文档标题不能为空且不超过 300 字');
    const content = typeof body.body === 'string' ? body.body : '';
    if (!content.trim()) throw new HttpError(400, '文档正文不能为空');
    if (content.length > 300000) throw new HttpError(400, '文档正文不能超过 300000 字符');
    const type = typeof body.type === 'string' ? body.type.trim().slice(0, 100) || '工作稿' : '工作稿';
    const format = typeof body.format === 'string' ? body.format.trim().slice(0, 40) || 'docx' : 'docx';
    const sharedId = `share:${user.name}:${docId}`;
    const result = await sharedServiceJson('/admin/docs', {
      method: 'POST',
      body: { id: sharedId, title, type, format, deal: '', body: content },
    });
    if (result.status < 200 || result.status >= 300) {
      throw new HttpError(502, '共享文档库发布失败（HTTP ' + result.status + '）');
    }
    store.audit(user.name, 'share-doc', docId, 'shared=' + sharedId);
    const doc = result.json || {};
    return sendJson(res, 200, {
      ok: true,
      doc: {
        id: sharedId,
        title,
        type,
        format,
        version: doc.version || 1,
        updated: doc.updated || new Date().toISOString(),
      },
    });
  }

  async function fetchTenantDocs(user) {
    if (!user.tenant_port) return { name: user.name, role: user.role, status: user.status, docs: [], error: '工作区尚未分配端口' };
    try {
      const result = await requestJson(`http://127.0.0.1:${Number(user.tenant_port)}/api/gateway/docs`, {
        timeoutMs: 5000,
        headers: {
          Host: `${user.name}.${config.baseDomain}`,
          'X-Suance-Gateway': config.gatewayAuthSecret,
          'X-Suance-User': user.name,
        },
      });
      if (result.status !== 200 || !result.json || !Array.isArray(result.json.docs)) {
        return { name: user.name, role: user.role, status: user.status, docs: [], error: 'HTTP ' + result.status };
      }
      return { name: user.name, role: user.role, status: user.status, docs: result.json.docs };
    } catch (err) {
      return { name: user.name, role: user.role, status: user.status, docs: [], error: sanitize((err && err.message) || '无法读取', 120) };
    }
  }

  async function handleAdminTenantDocs(req, res) {
    const users = store.listUsers().filter((user) => user.tenant_port);
    const results = await Promise.all(users.map(fetchTenantDocs));
    return sendJson(res, 200, { ok: true, users: results });
  }

  async function handleAdminSharedDocs(req, res) {
    if (!sharedDocsAdminBase) throw new HttpError(503, '共享文档库地址未配置');
    let result;
    try {
      result = await requestJson(sharedDocsAdminBase + '/v1/docs?includeBody=1&limit=500', {
        timeoutMs: 8000,
        headers: config.sharedServiceToken ? { 'X-Suance-Service': config.sharedServiceToken } : {},
      });
    } catch (err) {
      throw new HttpError(502, '共享文档库暂时不可用：' + sanitize((err && err.message) || '连接失败', 120));
    }
    if (result.status !== 200 || !result.json) throw new HttpError(502, '共享文档库读取失败（HTTP ' + result.status + '）');
    return sendJson(res, 200, { ok: true, docs: Array.isArray(result.json.items) ? result.json.items : [] });
  }

  async function handleAdminDeleteSharedDoc(req, res, admin) {
    const body = await readJsonObject(req);
    const id = typeof body.id === 'string' ? body.id.trim() : '';
    if (!/^[A-Za-z0-9._:-]{1,100}$/.test(id)) throw new HttpError(400, '共享文档编号无效');
    const result = await sharedServiceJson('/admin/docs/' + encodeURIComponent(id), { method: 'DELETE' });
    if (result.status === 404) throw new HttpError(404, '共享文档不存在');
    if (result.status < 200 || result.status >= 300) throw new HttpError(502, '删除共享文档失败（HTTP ' + result.status + '）');
    store.audit(admin.name, 'delete-shared-doc', id, null);
    return sendJson(res, 200, { ok: true });
  }

  // ---------- shared library (collaborative sources + products) ----------

  function libraryHeaders(extra = {}) {
    const headers = { Accept: 'application/json', ...extra };
    if (config.sharedServiceToken) headers['X-Suance-Service'] = config.sharedServiceToken;
    return headers;
  }

  async function sharedLibraryJson(pathname, options = {}) {
    if (!sharedLibraryBase) throw new HttpError(503, '共享资料库地址未配置');
    let result;
    try {
      result = await requestJson(sharedLibraryBase + pathname, {
        ...options,
        headers: libraryHeaders({
          ...(options.body !== undefined ? { 'Content-Type': 'application/json' } : {}),
          ...(options.headers || {}),
        }),
      });
    } catch (err) {
      throw new HttpError(502, '共享资料库暂时不可用：' + sanitize((err && err.message) || '连接失败', 120));
    }
    return result;
  }

  async function handleAdminSharedProducts(req, res) {
    const result = await sharedLibraryJson('/v1/products?includeHidden=1');
    if (result.status !== 200 || !result.json) {
      throw new HttpError(502, '共享产品库读取失败（HTTP ' + result.status + '）');
    }
    return sendJson(res, 200, {
      ok: true,
      products: Array.isArray(result.json.items) ? result.json.items : [],
    });
  }

  async function handleAdminSaveSharedProduct(req, res, admin) {
    const body = await readJsonObject(req, 400 * 1024);
    const result = await sharedLibraryJson('/v1/products', {
      method: 'POST',
      headers: { 'X-Suance-User': admin.name },
      body,
    });
    if (result.status === 409) {
      const payload = { ok: false, error: '版本冲突：该产品已被其他租户修改' };
      if (result.json && result.json.item) payload.item = result.json.item;
      return sendJson(res, 409, payload);
    }
    if (result.status === 400) {
      const message =
        result.json && typeof result.json.error === 'string' ? result.json.error : '请求无效';
      throw new HttpError(400, '保存共享产品失败：' + sanitize(message, 160));
    }
    if (result.status < 200 || result.status >= 300 || !result.json) {
      throw new HttpError(502, '保存共享产品失败（HTTP ' + result.status + '）');
    }
    const product = result.json;
    store.audit(
      admin.name,
      'save-shared-product',
      String(product.id || ''),
      'version=' + (product.version || 1),
    );
    return sendJson(res, 200, { ok: true, product });
  }

  async function handleAdminSetSharedProductHidden(res, admin, restore, body) {
    const id = typeof body.id === 'string' ? body.id.trim() : '';
    if (!SHARED_ID_RE.test(id)) throw new HttpError(400, '共享产品编号无效');
    const result = restore
      ? await sharedLibraryJson('/v1/products/' + encodeURIComponent(id) + '/restore', {
          method: 'POST',
          headers: { 'X-Suance-User': admin.name },
        })
      : await sharedLibraryJson('/v1/products/' + encodeURIComponent(id), {
          method: 'DELETE',
          headers: { 'X-Suance-User': admin.name },
        });
    if (result.status === 404) throw new HttpError(404, '共享产品不存在');
    if (result.status < 200 || result.status >= 300) {
      throw new HttpError(502, (restore ? '恢复' : '删除') + '共享产品失败（HTTP ' + result.status + '）');
    }
    store.audit(admin.name, restore ? 'restore-shared-product' : 'delete-shared-product', id, null);
    const payload = { ok: true };
    if (restore && result.json && typeof result.json === 'object' && result.json.id) {
      payload.product = result.json;
    }
    return sendJson(res, 200, payload);
  }

  async function handleAdminSharedProductVersions(req, res, id) {
    if (!SHARED_ID_RE.test(id)) throw new HttpError(400, '共享产品编号无效');
    const result = await sharedLibraryJson('/v1/products/' + encodeURIComponent(id) + '/versions');
    if (result.status === 404) throw new HttpError(404, '共享产品不存在');
    if (result.status !== 200 || !result.json) {
      throw new HttpError(502, '共享产品版本读取失败（HTTP ' + result.status + '）');
    }
    return sendJson(res, 200, {
      ok: true,
      versions: Array.isArray(result.json.versions) ? result.json.versions : [],
    });
  }

  async function handleAdminSharedSources(req, res) {
    const result = await sharedLibraryJson('/v1/items?includeHidden=1&limit=500');
    if (result.status !== 200 || !result.json) {
      throw new HttpError(502, '共享资料库读取失败（HTTP ' + result.status + '）');
    }
    return sendJson(res, 200, {
      ok: true,
      sources: Array.isArray(result.json.items) ? result.json.items : [],
    });
  }

  async function handleAdminDeleteSharedSource(req, res, admin) {
    const body = await readJsonObject(req);
    const id = typeof body.id === 'string' ? body.id.trim() : '';
    if (!SHARED_ID_RE.test(id)) throw new HttpError(400, '共享资料编号无效');
    let result;
    if (config.sharedAdminToken) {
      result = await sharedLibraryJson('/admin/items/' + encodeURIComponent(id), {
        method: 'DELETE',
        headers: { Authorization: 'Bearer ' + config.sharedAdminToken },
      });
    } else {
      result = await sharedLibraryJson('/v1/items/' + encodeURIComponent(id), {
        method: 'DELETE',
        headers: { 'X-Suance-User': admin.name },
      });
    }
    if (result.status === 404) throw new HttpError(404, '共享资料不存在');
    if (result.status < 200 || result.status >= 300) {
      throw new HttpError(502, '删除共享资料失败（HTTP ' + result.status + '）');
    }
    store.audit(admin.name, 'delete-shared-source', id, null);
    return sendJson(res, 200, { ok: true });
  }

  // ---------- sessions ----------

  function sessionFromRequest(req) {
    const cookies = parseCookies(req.headers.cookie);
    const token = cookies[SESSION_COOKIE];
    if (!token || typeof token !== 'string' || token.length > 200) return null;
    const session = store.getSession(token);
    if (!session) return null;
    if (Number(session.exp) <= nowSec()) {
      store.deleteSession(token);
      return null;
    }
    const user = store.getUser(session.name);
    if (!user || user.status !== 'approved') return null;
    return { token, session, user };
  }

  function issueSession(user, res) {
    store.cleanupSessions(nowSec());
    const token = newSessionToken();
    const exp = nowSec() + config.sessionTtlSec;
    store.createSession(token, user.name, exp);
    res.setHeader('Set-Cookie', sessionCookie(token, config, config.sessionTtlSec));
    return token;
  }

  function requireUser(req) {
    const auth = sessionFromRequest(req);
    if (!auth) throw new HttpError(401, '未登录或会话已过期');
    return auth.user;
  }

  function requireAdmin(req) {
    const user = requireUser(req);
    if (user.role !== 'admin') throw new HttpError(403, '需要管理员权限');
    return user;
  }

  // ---------- portal ----------

  async function handlePortal(req, res, { pathnameOverride } = {}) {
    const url = new URL(req.url || '/', 'http://portal.local');
    const pathname = pathnameOverride ?? url.pathname;
    const method = req.method || 'GET';

    if (method === 'GET' || method === 'HEAD') {
      if (pathname === '/' || pathname === '/index.html') {
        const html = renderPortalHtml({
          portalHost: config.portalHost,
          baseDomain: config.baseDomain,
          registrationMode: config.registrationMode,
          basePath: portalBasePath,
        });
        res.writeHead(200, {
          'Content-Type': 'text/html; charset=utf-8',
          'Content-Length': Buffer.byteLength(html),
          'Cache-Control': 'no-store',
          'X-Content-Type-Options': 'nosniff',
          'Referrer-Policy': 'same-origin',
          'Content-Security-Policy': HTML_CSP,
        });
        res.end(method === 'HEAD' ? undefined : html);
        return;
      }
      if (pathname === '/favicon.ico') {
        res.writeHead(204, { 'Cache-Control': 'public, max-age=3600' });
        res.end();
        return;
      }
    }

    if (pathname === '/api' || pathname.startsWith('/api/')) {
      assertPortalApiRequest(req);
      await handlePortalApi(req, res, { pathname, method, url });
      return;
    }

    req.resume();
    if (method === 'GET' || method === 'HEAD') sendText(res, 404, '未找到页面');
    else sendJson(res, 404, { ok: false, error: '接口不存在' });
  }

  async function handlePortalApi(req, res, { pathname, method, url }) {
    // ---- session / auth ----
    if (pathname === '/api/me' && method === 'GET') {
      const auth = sessionFromRequest(req);
      if (!auth) return sendJson(res, 401, { ok: false, error: '未登录或会话已过期' });
      return sendJson(res, 200, {
        ok: true,
        user: publicUser(auth.user),
        portalHost: config.portalHost,
        baseDomain: config.baseDomain,
        registrationMode: config.registrationMode,
      });
    }

    if (pathname === '/api/workspace-status' && method === 'GET') {
      const auth = sessionFromRequest(req);
      if (!auth) return sendJson(res, 401, { ok: false, error: '未登录或会话已过期' });
      const user = auth.user;
      const rt = runtimeOf(user.name);
      if (!rt.running && !rt.wake && !rt.wakeError) wakeTenant(user);
      touchActivity(user.name);
      const running = rt.running && !rt.wake;
      return sendJson(res, 200, {
        ok: true,
        running,
        starting: !running,
        error: rt.wakeError || null,
      });
    }

    if (pathname === '/api/login' && method === 'POST') {
      const body = await readJsonObject(req);
      const name = normalizeUserInput(body.name);
      const password = typeof body.password === 'string' ? body.password : '';
      const ipKey = `login:ip:${clientIp(req)}`;
      const userKey = `login:user:${name.slice(0, 40)}`;
      for (const key of [ipKey, userKey]) {
        const lim = loginLimiter.check(key);
        if (!lim.allowed) {
          return sendJson(
            res,
            429,
            { ok: false, error: `尝试次数过多，请 ${Math.max(1, Math.ceil(lim.retryAfterSec / 60))} 分钟后再试` },
            { 'Retry-After': String(lim.retryAfterSec) },
          );
        }
      }
      if (!USERNAME_RE.test(name) || !password) {
        loginLimiter.hit(ipKey);
        loginLimiter.hit(userKey);
        throw new HttpError(401, '用户名或密码错误');
      }
      const user = store.getUser(name);
      let verified = false;
      if (user && user.salt && user.hash) verified = await verifyPassword(password, user.salt, user.hash);
      else await hashPassword(password); // 用户不存在时也跑一次 scrypt，降低时序差异
      if (!verified) {
        loginLimiter.hit(ipKey);
        loginLimiter.hit(userKey);
        throw new HttpError(401, '用户名或密码错误');
      }
      loginLimiter.reset(ipKey);
      loginLimiter.reset(userKey);
      if (user.status === 'pending') throw new HttpError(403, '账号正在等待管理员审核，请稍后再试');
      if (user.status === 'disabled') throw new HttpError(403, '账号已被禁用，请联系管理员');
      if (user.status !== 'approved') throw new HttpError(403, '工作区开通失败，请联系管理员处理');
      const wasRunning = await inspectTenantRunning(user);
      let starting = false;
      if (wasRunning) {
        setTenantRunning(user.name, true);
        touchActivity(user.name, { persist: true });
      } else {
        setTenantRunning(user.name, false);
        starting = true;
        wakeTenant(user);
        touchActivity(user.name);
      }
      issueSession(user, res);
      store.audit(user.name, 'login', user.name, null);
      return sendJson(res, 200, {
        ok: true,
        starting,
        user: { name: user.name, role: user.role, status: user.status, workspaceUrl: workspaceUrl(user.name) },
      });
    }

    if (pathname === '/api/register' && method === 'POST') {
      if (config.registrationMode === 'closed') throw new HttpError(403, '当前未开放注册');
      const ipKey = `register:ip:${clientIp(req)}`;
      const lim = registerLimiter.check(ipKey);
      if (!lim.allowed) {
        return sendJson(
          res,
          429,
          { ok: false, error: '注册过于频繁，请稍后再试' },
          { 'Retry-After': String(lim.retryAfterSec) },
        );
      }
      registerLimiter.hit(ipKey);

      const body = await readJsonObject(req);
      const name = normalizeUserInput(body.name);
      const password = typeof body.password === 'string' ? body.password : '';
      const inviteCode = typeof body.invite === 'string' ? body.invite.trim() : '';

      const nameError = validateUsername(name);
      if (nameError) throw new HttpError(400, nameError);
      const pwError = validatePassword(password);
      if (pwError) throw new HttpError(400, pwError);
      if (store.getUser(name)) throw new HttpError(409, '用户名已被占用');

      let invite = null;
      if (inviteCode) {
        invite = store.getInvite(inviteCode);
        if (!invite || invite.used_by || (invite.expires_at && Number(invite.expires_at) <= nowSec())) {
          throw new HttpError(400, '邀请码无效或已过期');
        }
      }

      const { salt, hash } = await hashPassword(password);
      try {
        store.createUser({ name, salt, hash, status: 'pending' });
      } catch (err) {
        if (/UNIQUE|constraint/i.test(String(err && err.message))) throw new HttpError(409, '用户名已被占用');
        throw err;
      }

      if (invite) {
        const claimed = store.claimInvite(invite.code, name);
        if (!claimed) {
          store.deleteUser(name);
          throw new HttpError(400, '邀请码已被使用');
        }
      }
      store.audit(name, 'register', name, `mode=${config.registrationMode}${invite ? ';invite=1' : ''}`);

      const autoApprove = config.registrationMode === 'open' || Boolean(invite);
      if (!autoApprove) {
        return sendJson(res, 201, {
          ok: true,
          status: 'pending',
          message: '注册成功，等待管理员审核',
          user: { name, status: 'pending' },
        });
      }

      const result = await runProvision(name, { actor: 'system', action: 'register-provision' });
      if (result.ok) {
        return sendJson(res, 201, {
          ok: true,
          status: 'approved',
          message: '注册成功，工作区已开通',
          user: { name, status: 'approved', workspaceUrl: workspaceUrl(name) },
        });
      }
      return sendJson(res, 201, {
        ok: true,
        status: 'error',
        message: '账号已创建，但工作区开通失败，请联系管理员处理',
        user: { name, status: 'error' },
      });
    }

    if (pathname === '/api/logout' && method === 'POST') {
      req.resume();
      const token = parseCookies(req.headers.cookie)[SESSION_COOKIE];
      if (token) {
        const session = store.getSession(token);
        store.deleteSession(token);
        if (session) store.audit(session.name, 'logout', session.name, 'portal');
      }
      res.setHeader('Set-Cookie', clearSessionCookie(config));
      return sendJson(res, 200, { ok: true });
    }

    // ---- admin ----
    if (pathname === '/api/admin' || pathname.startsWith('/api/admin/')) {
      const admin = requireAdmin(req);

      if (pathname === '/api/admin/users' && method === 'GET') {
        const users = await Promise.all(
          store.listUsers().map(async (user) => {
            let containerState = 'none';
            if (user.tenant_port) {
              try {
                const status = await provisioner.tenantStatus(user.name);
                containerState = !status.exists ? 'missing' : status.running ? 'running' : 'stopped';
              } catch {
                containerState = 'unknown';
              }
            }
            const lastActiveAt = Number(store.getSetting('tenant_last_active:' + user.name)) || null;
            return { ...publicUser(user), containerState, lastActiveAt };
          }),
        );
        return sendJson(res, 200, { ok: true, users });
      }

      if (pathname === '/api/admin/users' && method === 'POST') {
        const body = await readJsonObject(req);
        const name = normalizeUserInput(body.name);
        const password = typeof body.password === 'string' ? body.password : '';
        const role = body.role === undefined ? 'user' : body.role;
        if (role !== 'user' && role !== 'admin') throw new HttpError(400, '角色无效，可选 user 或 admin');
        const nameError = validateUsername(name);
        if (nameError) throw new HttpError(400, nameError);
        const pwError = validatePassword(password);
        if (pwError) throw new HttpError(400, pwError);
        if (store.getUser(name)) throw new HttpError(409, '用户名已被占用');

        const { salt, hash } = await hashPassword(password);
        try {
          store.createUser({ name, role, salt, hash, status: 'pending' });
        } catch (err) {
          if (/UNIQUE|constraint/i.test(String(err && err.message))) throw new HttpError(409, '用户名已被占用');
          throw err;
        }
        store.audit(admin.name, 'create-user', name, `role=${role}`);
        const result = await runProvision(name, { actor: admin.name, action: 'approve' });
        if (result.ok) {
          setTenantRunning(name, true);
          touchActivity(name, { persist: true });
        }
        const payload = { ok: true, user: publicUser(result.user) };
        if (!result.ok) payload.error = result.error;
        return sendJson(res, 201, payload);
      }

      const actionMatch = /^\/api\/admin\/users\/([^/]+)\/action$/.exec(pathname);
      if (actionMatch && method === 'POST') {
        let target;
        try {
          target = decodeURIComponent(actionMatch[1]);
        } catch {
          throw new HttpError(400, '用户名编码无效');
        }
        return handleAdminAction(req, res, admin, target);
      }

      if (pathname === '/api/admin/tenant-docs' && method === 'GET') {
        return handleAdminTenantDocs(req, res);
      }

      if (pathname === '/api/admin/shared-docs' && method === 'GET') {
        return handleAdminSharedDocs(req, res);
      }

      if (pathname === '/api/admin/shared-docs/delete' && method === 'POST') {
        return handleAdminDeleteSharedDoc(req, res, admin);
      }

      if (pathname === '/api/admin/shared-products' && method === 'GET') {
        return handleAdminSharedProducts(req, res);
      }

      if (pathname === '/api/admin/shared-products' && method === 'POST') {
        return handleAdminSaveSharedProduct(req, res, admin);
      }

      if (pathname === '/api/admin/shared-products/delete' && method === 'POST') {
        const body = await readJsonObject(req);
        return handleAdminSetSharedProductHidden(res, admin, body.restore === true, body);
      }

      if (pathname === '/api/admin/shared-products/restore' && method === 'POST') {
        const body = await readJsonObject(req);
        return handleAdminSetSharedProductHidden(res, admin, true, body);
      }

      const sharedProductVersionsMatch = /^\/api\/admin\/shared-products\/([^/]+)\/versions$/.exec(pathname);
      if (sharedProductVersionsMatch && method === 'GET') {
        let productId;
        try {
          productId = decodeURIComponent(sharedProductVersionsMatch[1]);
        } catch {
          throw new HttpError(400, '共享产品编号编码无效');
        }
        return handleAdminSharedProductVersions(req, res, productId);
      }

      if (pathname === '/api/admin/shared-sources' && method === 'GET') {
        return handleAdminSharedSources(req, res);
      }

      if (pathname === '/api/admin/shared-sources/delete' && method === 'POST') {
        return handleAdminDeleteSharedSource(req, res, admin);
      }

      if (pathname === '/api/admin/audit' && method === 'GET') {
        const limit = Number.parseInt(url.searchParams.get('limit') || '100', 10);
        return sendJson(res, 200, { ok: true, entries: store.listAudit(limit) });
      }

      if (pathname === '/api/admin/invites' && method === 'GET') {
        return sendJson(res, 200, { ok: true, invites: store.listInvites().map(invitePublic) });
      }

      if (pathname === '/api/admin/invites' && method === 'POST') {
        const body = await readJsonObject(req);
        const hours = body.hours === undefined ? 72 : Number(body.hours);
        if (!Number.isFinite(hours) || hours <= 0 || hours > 2160) throw new HttpError(400, '有效期需在 1-2160 小时之间');
        const invite = createInvite(admin.name, hours);
        store.audit(admin.name, 'create-invite', invite.code, `hours=${Math.round(hours)}`);
        return sendJson(res, 201, { ok: true, invite: invitePublic(invite) });
      }

      throw new HttpError(404, '接口不存在');
    }

    throw new HttpError(404, '接口不存在');
  }

  async function runProvision(name, { actor, action, recreate = false }) {
    return provisionAndApprove({ config, store, provisioner, name, actor, action, recreate });
  }

  async function handleAdminAction(req, res, admin, name) {
    const body = await readJsonObject(req);
    const action = typeof body.action === 'string' ? body.action : '';
    const actor = admin.name;
    if (!USERNAME_RE.test(name)) throw new HttpError(400, '用户名格式无效');
    const user = store.getUser(name);
    if (!user) throw new HttpError(404, '用户不存在');

    switch (action) {
      case 'approve':
      case 'reprovision':
      case 'enable': {
        if ((action === 'approve' || action === 'reprovision') && user.status === 'disabled') {
          throw new HttpError(409, action === 'approve' ? '用户已被禁用，请使用启用操作' : '用户已被禁用，请先启用');
        }
        const result = await runProvision(name, { actor, action, recreate: action === 'reprovision' });
        if (!result.ok) {
          return sendJson(res, 502, { ok: false, error: result.error, user: publicUser(result.user) });
        }
        setTenantRunning(name, true);
        touchActivity(name, { persist: true });
        return sendJson(res, 200, { ok: true, user: publicUser(result.user) });
      }

      case 'reject': {
        if (user.status !== 'pending') throw new HttpError(409, '只能拒绝待审核的用户');
        store.deleteUser(name);
        store.audit(actor, 'reject', name, null);
        return sendJson(res, 200, { ok: true, deleted: true });
      }

      case 'disable': {
        if (name === actor) throw new HttpError(400, '不能禁用当前登录的管理员账号');
        store.updateUser(name, { status: 'disabled' });
        store.deleteSessionsByUser(name);
        let warning = null;
        try {
          const state = await provisioner.tenantStatus(name);
          if (state.exists) await provisioner.stopTenant(name);
        } catch (err) {
          warning = sanitize(err && err.message ? err.message : '停止容器失败');
          store.updateUser(name, { last_error: warning });
        }
        setTenantRunning(name, false);
        store.audit(actor, 'disable', name, warning ? `stop_failed: ${warning}` : null);
        const payload = { ok: true, user: publicUser(store.getUser(name)) };
        if (warning) payload.warning = warning;
        return sendJson(res, 200, payload);
      }

      case 'reset-password': {
        const password = typeof body.password === 'string' ? body.password : '';
        const pwError = validatePassword(password);
        if (pwError) throw new HttpError(400, pwError);
        const { salt, hash } = await hashPassword(password);
        store.updateUser(name, { salt, hash });
        store.deleteSessionsByUser(name);
        store.audit(actor, 'reset-password', name, null);
        return sendJson(res, 200, { ok: true });
      }

      case 'restart':
      case 'stop':
      case 'start': {
        const fn =
          action === 'restart' ? provisioner.restartTenant : action === 'stop' ? provisioner.stopTenant : provisioner.startTenant;
        try {
          await fn(name);
        } catch (err) {
          const msg = sanitize(err && err.message ? err.message : '容器操作失败');
          store.audit(actor, `${action}_failed`, name, msg);
          return sendJson(res, 502, { ok: false, error: msg });
        }
        if (action === 'stop') setTenantRunning(name, false);
        else {
          setTenantRunning(name, true);
          touchActivity(name, { persist: true });
        }
        store.audit(actor, action, name, null);
        return sendJson(res, 200, { ok: true, user: publicUser(store.getUser(name)) });
      }

      default:
        throw new HttpError(400, '未知操作');
    }
  }

  // ---------- registry ----------

  function handleRegistry(req, res) {
    const method = req.method || 'GET';
    const url = new URL(req.url || '/', 'http://registry.local');
    if (url.pathname === '/enabled' && (method === 'GET' || method === 'HEAD')) {
      const hosts = [config.portalHost];
      for (const user of store.listUsers()) {
        if (user.status === 'approved') hosts.push(`${user.name}.${config.baseDomain}`);
      }
      const body = JSON.stringify(hosts);
      res.writeHead(200, {
        'Content-Type': 'application/json; charset=utf-8',
        'Content-Length': Buffer.byteLength(body),
        'Cache-Control': 'no-store',
        'X-Content-Type-Options': 'nosniff',
      });
      res.end(method === 'HEAD' ? undefined : body);
      return;
    }
    req.resume();
    sendText(res, 404, 'not found');
  }

  // ---------- tenant proxy ----------

  function isApiRequest(pathname, method) {
    if (pathname === '/api' || pathname.startsWith('/api/')) return true;
    if (pathname === '/healthz') return true;
    if (method !== 'GET' && method !== 'HEAD') return true;
    return false;
  }

  function sendStarting(req, res, pathname, method) {
    if (isApiRequest(pathname, method) || !String(req.headers.accept || '').includes('text/html')) {
      req.resume();
      sendJson(
        res,
        503,
        { ok: false, starting: true, error: '工作区正在启动，请稍后…' },
        { 'Retry-After': '1' },
      );
      return;
    }
    const body = renderStartingHtml();
    res.writeHead(200, {
      'Content-Type': 'text/html; charset=utf-8',
      'Content-Length': Buffer.byteLength(body),
      'Cache-Control': 'no-store',
      'X-Content-Type-Options': 'nosniff',
    });
    res.end(method === 'HEAD' ? undefined : body);
  }

  function ensureAwakeOrStarting(req, res, user, pathname, method) {
    const rt = runtimeOf(user.name);
    if (rt.running && !rt.wake) return true;
    touchActivity(user.name);
    if (!rt.running && !rt.wake && !rt.wakeError) wakeTenant(user);
    sendStarting(req, res, pathname, method);
    return false;
  }

  function tenantLogout(req, res) {
    const token = parseCookies(req.headers.cookie)[SESSION_COOKIE];
    if (token) {
      const session = store.getSession(token);
      store.deleteSession(token);
      if (session) store.audit(session.name, 'logout', session.name, 'tenant');
    }
    res.setHeader('Set-Cookie', clearSessionCookie(config));
    req.resume();
    redirect(res, portalHome());
  }

  async function handleTenant(req, res, tenantName) {
    const method = req.method || 'GET';
    const rawUrl = req.url || '/';
    let url;
    try {
      url = new URL(rawUrl, `http://${tenantName}.${config.baseDomain}`);
    } catch {
      req.resume();
      sendText(res, 400, 'bad request');
      return;
    }
    const pathname = url.pathname;

    if ((pathname === '/logout' || pathname === '/logout/') && (method === 'GET' || method === 'POST')) {
      tenantLogout(req, res);
      return;
    }

    const auth = sessionFromRequest(req);
    const matched = Boolean(auth && auth.user.name === tenantName);
    if (!matched) {
      req.resume();
      if (isApiRequest(pathname, method)) {
        sendJson(res, 401, { ok: false, error: '未登录或无权访问该工作区', loginUrl: portalHome() });
      } else {
        const next = encodeURIComponent(`${pathname}${url.search}`);
        redirect(res, `${portalHome()}?next=${next}`);
      }
      return;
    }
    if (!auth.user.tenant_port) {
      req.resume();
      if (isApiRequest(pathname, method)) sendJson(res, 503, { ok: false, error: '工作区尚未就绪，请联系管理员' });
      else sendText(res, 503, '工作区尚未就绪，请联系管理员');
      return;
    }

    if (pathname === '/_gateway/shared/publish' && method === 'POST') {
      await handleSharedPublish(req, res, auth.user);
      return;
    }
    if (!ensureAwakeOrStarting(req, res, auth.user, pathname, method)) return;

    proxyToTenant(req, res, auth.user, tenantName);
  }

  function buildUpstreamHeaders(req, user, tenantName, { forUpgrade = false, canonicalHost: hostOverride } = {}) {
    const canonicalHost = hostOverride || `${tenantName}.${config.baseDomain}`;
    const headers = {};
    const connectionTokens = new Set(
      String(req.headers.connection || '')
        .toLowerCase()
        .split(',')
        .map((s) => s.trim())
        .filter(Boolean),
    );
    for (const [key, value] of Object.entries(req.headers)) {
      const lower = key.toLowerCase();
      if (lower.startsWith('x-suance-')) continue; // 禁止客户端伪造网关信任头
      if (HOP_BY_HOP.has(lower) || connectionTokens.has(lower)) continue;
      if (lower === 'host' || lower === 'x-forwarded-for' || lower === 'x-forwarded-host' || lower === 'x-forwarded-proto') continue;
      headers[lower] = value;
    }
    if (forUpgrade) {
      if (req.headers.connection !== undefined) headers.connection = req.headers.connection;
      if (req.headers.upgrade !== undefined) headers.upgrade = req.headers.upgrade;
    }
    const incomingXff = typeof req.headers['x-forwarded-for'] === 'string' && req.headers['x-forwarded-for'].trim();
    headers.host = canonicalHost;
    headers['x-suance-gateway'] = config.gatewayAuthSecret;
    headers['x-suance-user'] = user.name;
    headers['x-suance-role'] = user.role || 'user';
    headers['x-suance-portal-url'] = pathMode ? `${config.publicPrefix}/portal` : `https://${config.portalHost}/`;
    headers['x-forwarded-for'] = incomingXff ? `${incomingXff.trim()}, ${req.socket.remoteAddress || 'unknown'}` : req.socket.remoteAddress || 'unknown';
    headers['x-forwarded-host'] = canonicalHost;
    headers['x-forwarded-proto'] = 'https';
    return headers;
  }

  function proxyToTenant(req, res, user, tenantName, { upstreamPath, canonicalHost, rewriteLocation = false } = {}) {
    const releaseActivity = trackActivity(user.name);
    res.once('finish', releaseActivity);
    res.once('close', releaseActivity);
    const headers = buildUpstreamHeaders(req, user, tenantName, { canonicalHost });
    const upstream = http.request({
      host: '127.0.0.1',
      port: user.tenant_port,
      method: req.method,
      path: upstreamPath ?? req.url,
      headers,
      agent: false,
    });

    let clientGone = false;
    const abortUpstream = () => {
      if (!res.writableFinished) {
        clientGone = true;
        upstream.destroy();
      }
    };
    req.on('aborted', abortUpstream);
    res.on('close', abortUpstream);

    upstream.on('response', (upRes) => {
      if (clientGone) {
        upRes.destroy();
        return;
      }
      const outHeaders = { ...upRes.headers };
      delete outHeaders.connection;
      delete outHeaders['keep-alive'];
      delete outHeaders['transfer-encoding'];
      if (rewriteLocation && typeof outHeaders.location === 'string') {
        const loc = outHeaders.location;
        const prefix = config.publicPrefix;
        if (loc.startsWith('/') && !loc.startsWith(prefix + '/') && loc !== prefix) {
          outHeaders.location = prefix + loc;
        } else if (loc.startsWith(`https://${config.publicHost}/`)) {
          outHeaders.location = `https://${config.publicHost}${prefix}/${loc.slice(`https://${config.publicHost}/`.length)}`;
        }
      }
      res.writeHead(upRes.statusCode || 502, upRes.statusMessage, outHeaders);
      upRes.on('error', () => res.destroy());
      upRes.pipe(res);
    });

    upstream.on('error', () => {
      req.unpipe(upstream);
      req.resume();
      if (clientGone) return;
      if (res.headersSent) {
        if (!res.writableEnded) res.destroy();
        return;
      }
      const pathname = (() => {
        try {
          return new URL(req.url || '/', 'http://tenant.local').pathname;
        } catch {
          return '/';
        }
      })();
      if (isApiRequest(pathname, req.method || 'GET')) {
        sendJson(res, 502, { ok: false, error: '工作区暂时无法连接，请稍后重试' });
      } else {
        sendText(res, 502, '工作区暂时无法连接，请稍后重试');
      }
    });

    req.pipe(upstream);
  }

  function isPortalApiPath(pathname) {
    return (
      pathname === '/api/login' ||
      pathname === '/api/register' ||
      pathname === '/api/logout' ||
      pathname === '/api/me' ||
      pathname === '/api/workspace-status' ||
      pathname === '/api/admin' ||
      pathname.startsWith('/api/admin/')
    );
  }

  async function handlePrefixed(req, res) {
    const method = req.method || 'GET';
    let url;
    try {
      url = new URL(req.url || '/', `http://${config.publicHost}`);
    } catch {
      req.resume();
      sendText(res, 400, 'bad request');
      return;
    }
    const prefix = config.publicPrefix;
    const pathname = url.pathname;
    if (!pathname.startsWith(prefix)) {
      req.resume();
      sendText(res, 404, '未找到页面');
      return;
    }
    if (pathname === prefix) {
      req.resume();
      redirect(res, `${prefix}/${url.search || ''}`);
      return;
    }
    const sub = pathname.slice(prefix.length);
    if (sub === '/portal' || sub === '/portal/') {
      if (method === 'GET' || method === 'HEAD') {
        await handlePortal(req, res, { pathnameOverride: '/' });
        return;
      }
      req.resume();
      sendText(res, 404, '未找到页面');
      return;
    }
    if (isPortalApiPath(sub)) {
      assertPortalApiRequest(req);
      await handlePortalApi(req, res, { pathname: sub, method, url });
      return;
    }
    if ((sub === '/logout' || sub === '/logout/') && (method === 'GET' || method === 'POST')) {
      tenantLogout(req, res);
      return;
    }
    const auth = sessionFromRequest(req);
    if (!auth) {
      req.resume();
      if (sub === '/' && (method === 'GET' || method === 'HEAD')) {
        await handlePortal(req, res, { pathnameOverride: '/' });
        return;
      }
      if (isApiRequest(sub, method)) {
        sendJson(res, 401, { ok: false, error: '未登录或无权访问该工作区', loginUrl: portalHome() });
      } else {
        const next = encodeURIComponent(`${sub}${url.search}`);
        redirect(res, `${prefix}/?next=${next}`);
      }
      return;
    }
    if (!auth.user.tenant_port) {
      req.resume();
      if (isApiRequest(sub, method)) sendJson(res, 503, { ok: false, error: '工作区尚未就绪，请联系管理员' });
      else sendText(res, 503, '工作区尚未就绪，请联系管理员');
      return;
    }
    if (sub === '/_gateway/shared/publish' && method === 'POST') {
      await handleSharedPublish(req, res, auth.user);
      return;
    }
    if (!ensureAwakeOrStarting(req, res, auth.user, sub, method)) return;
    proxyToTenant(req, res, auth.user, auth.user.name, {
      upstreamPath: sub + (url.search || ''),
      canonicalHost: config.publicHost,
      rewriteLocation: true,
    });
  }

  function connectUpgrade(req, socket, head, user, tenantName, { upstreamPath, canonicalHost } = {}) {
    const releaseActivity = trackActivity(user.name);
    socket.once('close', releaseActivity);
    socket.pause();
    const upstream = net.connect({ host: '127.0.0.1', port: user.tenant_port });
    upstream.once('connect', () => {
      const headers = buildUpstreamHeaders(req, user, tenantName, { forUpgrade: true, canonicalHost });
      let text = `${req.method} ${upstreamPath ?? req.url} HTTP/1.1\r\n`;
      for (const [key, value] of Object.entries(headers)) {
        if (Array.isArray(value)) {
          for (const item of value) text += `${key}: ${item}\r\n`;
        } else if (value !== undefined) {
          text += `${key}: ${value}\r\n`;
        }
      }
      text += '\r\n';
      upstream.write(text);
      if (head && head.length) upstream.write(head);
      upstream.pipe(socket);
      socket.pipe(upstream);
      socket.resume();
    });
    upstream.on('error', () => socket.destroy());
    upstream.on('close', () => socket.destroy());
    socket.on('error', () => upstream.destroy());
    socket.on('close', () => upstream.destroy());
  }

  function handleUpgrade(req, socket, head) {
    const host = requestHost(req);
    if (pathMode) {
      if (host !== config.publicHost) {
        socket.end('HTTP/1.1 404 Not Found\r\nConnection: close\r\n\r\n');
        return;
      }
      let url;
      try {
        url = new URL(req.url || '/', `http://${config.publicHost}`);
      } catch {
        socket.end('HTTP/1.1 400 Bad Request\r\nConnection: close\r\n\r\n');
        return;
      }
      const sub =
        url.pathname.startsWith(config.publicPrefix + '/') ? url.pathname.slice(config.publicPrefix.length) : '';
      const auth = sessionFromRequest(req);
      if (!sub || !auth || !auth.user.tenant_port) {
        socket.end('HTTP/1.1 401 Unauthorized\r\nConnection: close\r\n\r\n');
        return;
      }
      connectUpgrade(req, socket, head, auth.user, auth.user.name, {
        upstreamPath: sub + (url.search || ''),
        canonicalHost: config.publicHost,
      });
      return;
    }
    const match = tenantHostRe.exec(host);
    if (!match) {
      socket.end('HTTP/1.1 404 Not Found\r\nConnection: close\r\n\r\n');
      return;
    }
    const tenantName = match[1];
    const auth = sessionFromRequest(req);
    if (!auth || auth.user.name !== tenantName || !auth.user.tenant_port) {
      socket.end('HTTP/1.1 401 Unauthorized\r\nConnection: close\r\n\r\n');
      return;
    }
    connectUpgrade(req, socket, head, auth.user, tenantName);
  }

  // ---------- dispatch ----------

  async function handleRequest(req, res) {
    const host = requestHost(req);
    if (!host) {
      req.resume();
      sendText(res, 400, '缺少 Host 请求头');
      return;
    }
    if (host === REGISTRY_HOST) {
      req.resume();
      handleRegistry(req, res);
      return;
    }
    if (pathMode) {
      if (host === config.publicHost) {
        await handlePrefixed(req, res);
        return;
      }
      req.resume();
      sendText(res, 404, '未找到站点');
      return;
    }
    if (host === config.portalHost) {
      await handlePortal(req, res);
      return;
    }
    const match = tenantHostRe.exec(host);
    if (match) {
      await handleTenant(req, res, match[1]);
      return;
    }
    req.resume();
    sendText(res, 404, '未找到站点');
  }

  function handleError(req, res, err) {
    req.resume();
    if (res.headersSent) {
      if (!res.writableEnded) res.end();
      return;
    }
    if (err instanceof HttpError) {
      sendJson(res, err.status, { ok: false, error: err.message });
      return;
    }
    const message = sanitize((err && err.message) || '服务器内部错误');
    logError(new Error(message));
    sendJson(res, 500, { ok: false, error: '服务器内部错误' });
  }

  const server = http.createServer((req, res) => {
    handleRequest(req, res).catch((err) => handleError(req, res, err));
  });
  server.on('upgrade', (req, socket, head) => {
    try {
      handleUpgrade(req, socket, head);
    } catch {
      socket.destroy();
    }
  });

  let idleTimer = null;

  async function listen(port = config.port, host = config.host) {
    await new Promise((resolve, reject) => {
      const onError = (err) => reject(err);
      server.once('error', onError);
      server.listen(port, host, () => {
        server.removeListener('error', onError);
        resolve();
      });
    });
    started = true;
    if (config.tenantIdleStopSec > 0 && !idleTimer) {
      idleTimer = setInterval(() => {
        scanIdleTenants().catch((err) => logError(err));
      }, Math.max(1, config.tenantIdleCheckSec) * 1000);
      idleTimer.unref?.();
    }
    const addr = server.address();
    return { host: addr.address, port: addr.port };
  }

  async function close() {
    if (closed) return;
    closed = true;
    if (idleTimer) {
      clearInterval(idleTimer);
      idleTimer = null;
    }
    if (started) {
      await new Promise((resolve) => {
        server.close(() => resolve());
        if (typeof server.closeAllConnections === 'function') server.closeAllConnections();
      });
      started = false;
    }
    store.close();
  }

  return {
    config,
    store,
    provisioner,
    server,
    listen,
    close,
    handleRequest,
    workspaceUrl,
    publicUser,
  };
}

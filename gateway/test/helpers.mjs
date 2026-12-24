import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';
import crypto from 'node:crypto';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';

export const GATEWAY_DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
export const SECRET = 'test-gateway-secret-0123456789';
export const SHARED_TOKEN = 'test-shared-token-987654';
export const PORTAL = 'app.suance.test';
export const ORIGIN = 'https://app.suance.test';
export const REGISTRY = 'registry.suance.internal';

export function makeTmp(prefix = 'suance-gw-') {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

export function baseEnv(tmp, docker, overrides = {}) {
  return {
    GATEWAY_AUTH_SECRET: SECRET,
    SHARED_SERVICE_TOKEN: SHARED_TOKEN,
    STATE_DIR: path.join(tmp, 'state'),
    TENANTS_ROOT: path.join(tmp, 'tenants'),
    BASE_DOMAIN: 'suance.test',
    PORTAL_HOST: PORTAL,
    COOKIE_DOMAIN: '',
    COOKIE_SECURE: '0',
    REGISTRATION_MODE: 'approval',
    DOCKER_BIN: docker.scriptPath,
    ...overrides,
  };
}

/**
 * 写一个纯 Node 的假 docker 脚本：记录全部参数，用 JSON 文件模拟 network / container 状态。
 * 设置 FAIL_RUN 文件后，`docker run` 会失败并在 stderr 回显参数（用于验证密钥脱敏）。
 */
export function writeFakeDocker(dir) {
  fs.mkdirSync(dir, { recursive: true });
  const scriptPath = path.join(dir, 'fake-docker.mjs');
  const statePath = path.join(dir, 'docker-state.json');
  const logPath = path.join(dir, 'docker-args.log');
  const failFlag = path.join(dir, 'docker-fail-run');

  const script = `import fs from 'node:fs';
const STATE = ${JSON.stringify(statePath)};
const LOG = ${JSON.stringify(logPath)};
const FAIL_FLAG = ${JSON.stringify(failFlag)};
const args = process.argv.slice(2);
fs.appendFileSync(LOG, JSON.stringify(args) + '\\n');
function load() {
  try { return JSON.parse(fs.readFileSync(STATE, 'utf8')); } catch { return { networks: [], containers: {} }; }
}
function save(state) { fs.writeFileSync(STATE, JSON.stringify(state)); }
function fail(msg) { process.stderr.write(msg + '\\n'); process.exit(1); }
function optValue(name) { const i = args.indexOf(name); return i >= 0 ? args[i + 1] : undefined; }
const state = load();
const cmd = args[0];
const rest = args.slice(1);
if (cmd === 'network' && rest[0] === 'inspect') {
  if (state.networks.includes(rest[1])) { process.stdout.write(rest[1] + '\\n'); process.exit(0); }
  fail('Error: No such network: ' + rest[1]);
} else if (cmd === 'network' && rest[0] === 'create') {
  if (state.networks.includes(rest[1])) fail('Error response from daemon: network with name ' + rest[1] + ' already exists');
  state.networks.push(rest[1]); save(state); process.stdout.write('net-' + rest[1] + '\\n'); process.exit(0);
} else if (cmd === 'inspect') {
  const name = rest[0];
  const c = state.containers[name];
  if (!c) fail('Error response from daemon: No such object: ' + name);
  process.stdout.write(JSON.stringify([{ Name: '/' + name, State: { Running: Boolean(c.running), Status: c.running ? 'running' : 'exited' } }]) + '\\n');
  process.exit(0);
} else if (cmd === 'run') {
  if (fs.existsSync(FAIL_FLAG)) fail('Error response from daemon: simulated failure args=' + JSON.stringify(args));
  const name = optValue('--name');
  if (!name) fail('missing --name');
  if (state.containers[name]) fail('Error response from daemon: Conflict. The container name "/' + name + '" is already in use');
  state.containers[name] = { running: true, publish: optValue('-p') || '', image: args[args.length - 1] };
  save(state); process.stdout.write('cid-' + name + '\\n'); process.exit(0);
} else if (cmd === 'start' || cmd === 'stop' || cmd === 'restart' || cmd === 'rm') {
  const name = args[args.length - 1];
  const c = state.containers[name];
  if (cmd === 'rm') {
    if (!c) fail('Error response from daemon: No such container: ' + name);
    delete state.containers[name]; save(state); process.stdout.write(name + '\\n'); process.exit(0);
  }
  if (!c) fail('Error response from daemon: No such container: ' + name);
  if (cmd === 'start' || cmd === 'restart') c.running = true;
  if (cmd === 'stop') c.running = false;
  save(state); process.stdout.write(name + '\\n'); process.exit(0);
} else {
  fail('fake-docker: unsupported command: ' + args.join(' '));
}
`;
  fs.writeFileSync(scriptPath, script);

  return {
    scriptPath,
    statePath,
    logPath,
    failFlag,
    readArgs() {
      if (!fs.existsSync(logPath)) return [];
      return fs
        .readFileSync(logPath, 'utf8')
        .split('\n')
        .filter(Boolean)
        .map((line) => JSON.parse(line));
    },
    readState() {
      if (!fs.existsSync(statePath)) return { networks: [], containers: {} };
      return JSON.parse(fs.readFileSync(statePath, 'utf8'));
    },
  };
}

export function request(port, { host = PORTAL, method = 'GET', path: reqPath = '/', headers = {}, body } = {}) {
  return new Promise((resolve, reject) => {
    const h = { Host: host, ...headers };
    let payload = null;
    if (body !== undefined) {
      payload = Buffer.isBuffer(body) ? body : Buffer.from(typeof body === 'string' ? body : JSON.stringify(body));
      if (!Object.keys(headers).some((k) => k.toLowerCase() === 'content-length')) {
        h['Content-Length'] = String(payload.length);
      }
    }
    const req = http.request({ host: '127.0.0.1', port, method, path: reqPath, headers: h, agent: false }, (res) => {
      const chunks = [];
      const chunkEvents = [];
      res.on('data', (chunk) => {
        const at = Date.now();
        chunks.push(chunk);
        chunkEvents.push({ at, text: chunk.toString('utf8') });
      });
      res.on('end', () => {
        const endAt = Date.now();
        const buf = Buffer.concat(chunks);
        const text = buf.toString('utf8');
        resolve({
          status: res.statusCode,
          headers: res.headers,
          body: text,
          buffer: buf,
          chunkEvents,
          endAt,
          json() {
            try {
              return JSON.parse(text);
            } catch {
              return null;
            }
          },
          cookies() {
            const sc = res.headers['set-cookie'] || [];
            return sc.map((item) => item.split(';')[0]);
          },
        });
      });
    });
    req.on('error', reject);
    if (payload) req.write(payload);
    req.end();
  });
}

export function portalPost(
  port,
  pathName,
  body,
  { cookie, origin = ORIGIN, host = PORTAL, headers = {}, json = true } = {},
) {
  const h = { Origin: origin, ...headers };
  if (json) h['Content-Type'] = 'application/json';
  if (cookie) h.Cookie = cookie;
  return request(port, { host, method: 'POST', path: pathName, headers: h, body: body === undefined ? {} : body });
}

export function startFakeTenant(port) {
  const state = { received: [], sseAborted: 0, sseCompleted: 0 };
  const server = http.createServer((req, res) => {
    const chunks = [];
    req.on('data', (chunk) => chunks.push(chunk));
    req.on('end', () => {
      const body = Buffer.concat(chunks);
      state.received.push({ method: req.method, url: req.url, headers: req.headers, body });

      if (req.url && req.url.startsWith('/api/studio/watch')) {
        res.writeHead(200, {
          'Content-Type': 'text/event-stream; charset=utf-8',
          'Cache-Control': 'no-cache',
        });
        res.write('data: one\n\n');
        const timer = setTimeout(() => {
          res.write('data: two\n\n');
          res.end();
        }, 250);
        res.on('close', () => {
          clearTimeout(timer);
          if (!res.writableFinished) state.sseAborted += 1;
          else state.sseCompleted += 1;
        });
        return;
      }

      if (req.url && req.url.startsWith('/api/echo')) {
        const payload = JSON.stringify({
          method: req.method,
          url: req.url,
          headers: req.headers,
          bodyLength: body.length,
          bodySha: crypto.createHash('sha256').update(body).digest('hex'),
          bodyText: body.length < 1024 ? body.toString('utf8') : null,
        });
        res.writeHead(200, {
          'Content-Type': 'application/json; charset=utf-8',
          'Set-Cookie': 'tenant_cookie=abc; Path=/; HttpOnly',
        });
        res.end(payload);
        return;
      }

      res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
      res.end('<h1>tenant ok</h1>');
    });
  });

  return new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(port, '127.0.0.1', () => {
      resolve({
        server,
        state,
        port,
        close: () =>
          new Promise((done) => {
            server.close(() => done());
            if (typeof server.closeAllConnections === 'function') server.closeAllConnections();
          }),
      });
    });
  });
}

export function runCli(env, args) {
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, [path.join(GATEWAY_DIR, 'cli.mjs'), ...args], {
      cwd: GATEWAY_DIR,
      env: { ...process.env, ...env },
      windowsHide: true,
    });
    let stdout = '';
    let stderr = '';
    child.stdout.on('data', (c) => {
      stdout += c;
    });
    child.stderr.on('data', (c) => {
      stderr += c;
    });
    child.on('error', reject);
    child.on('close', (code) => resolve({ code, stdout, stderr }));
  });
}

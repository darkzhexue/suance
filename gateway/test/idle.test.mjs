import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import http from 'node:http';
import { createGateway } from '../lib/gateway.mjs';
import {
  makeTmp,
  baseEnv,
  writeFakeDocker,
  request,
  portalPost,
  runCli,
} from './helpers.mjs';

function startFakeTenant(port) {
  const state = { busy: false, requests: [] };
  const server = http.createServer((req, res) => {
    state.requests.push({ method: req.method, url: req.url, headers: req.headers });
    if (req.url === '/healthz') {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ ok: true }));
      return;
    }
    if (req.url === '/api/gateway/busy') {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ busy: state.busy }));
      return;
    }
    res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
    res.end('<h1>tenant awake</h1>');
  });
  return new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(port, '127.0.0.1', () => {
      resolve({
        state,
        close: () =>
          new Promise((done) => {
            server.close(() => done());
            if (typeof server.closeAllConnections === 'function') server.closeAllConnections();
          }),
      });
    });
  });
}

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

async function waitFor(fn, timeoutMs = 6000, step = 100) {
  const until = Date.now() + timeoutMs;
  let last;
  while (Date.now() < until) {
    try {
      last = await fn();
      if (last) return last;
    } catch {}
    await sleep(step);
  }
  throw new Error('condition not met in time');
}

function idleEnv(tmp, docker, portBase) {
  return baseEnv(tmp, docker, {
    BASE_DOMAIN: 'portal.test',
    PORTAL_HOST: 'portal.test',
    PUBLIC_HOST: 'portal.test',
    PUBLIC_PREFIX: '/huawei',
    PORT_BASE: String(portBase),
    PORT_END: String(portBase + 10),
    TENANT_IDLE_STOP_SEC: '1',
    TENANT_IDLE_CHECK_SEC: '1',
  });
}

test('idle stop: stops after idle timeout, wakes on page/login with starting prompt', { timeout: 30000 }, async (t) => {
  const tmp = makeTmp();
  const docker = writeFakeDocker(path.join(tmp, 'docker'));
  const env = idleEnv(tmp, docker, 34400);
  const cli = await runCli(env, ['create-user', 'alice', 'alicepass']);
  assert.equal(cli.code, 0, cli.stderr + cli.stdout);
  const gw = createGateway({ env, onError: () => {} });
  const { port } = await gw.listen(0, '127.0.0.1');
  const user = gw.store.getUser('alice');
  const tenant = await startFakeTenant(Number(user.tenant_port));
  t.after(async () => {
    await gw.close();
    await tenant.close();
    fs.rmSync(tmp, { recursive: true, force: true });
  });
  const origin = 'https://portal.test';
  const containerName = 'suance-tenant-alice';
  const isRunning = () => Boolean(docker.readState().containers[containerName]?.running);

  // Login while running -> no starting flag; workspace request proxies normally.
  let r = await portalPost(port, '/huawei/api/login', { name: 'alice', password: 'alicepass' }, { host: 'portal.test', origin });
  assert.equal(r.status, 200, r.body);
  assert.equal(r.json().starting, false);
  const cookie = r.cookies().join('; ');
  r = await request(port, { host: 'portal.test', path: '/huawei/', headers: { cookie, accept: 'text/html' } });
  assert.equal(r.status, 200, r.body);
  assert.match(r.body, /tenant awake/);
  assert.equal(isRunning(), true);

  // After 1s idle + 1s scan, the container should be stopped without deleting data.
  await waitFor(() => !isRunning() && gw.store.getSetting('tenant_running:alice') === '0');
  assert.equal(gw.store.getUser('alice').status, 'approved');
  assert.ok(gw.store.listAudit(30).some((e) => e.action === 'idle-stop' && e.target === 'alice'));

  // Direct workspace visit while stopped returns a starting page and wakes the container.
  r = await request(port, { host: 'portal.test', path: '/huawei/', headers: { cookie, accept: 'text/html' } });
  assert.equal(r.status, 200, r.body);
  assert.match(r.body, /工作区正在启动，请稍后/);
  assert.match(r.headers['content-type'], /text\/html/);
  await waitFor(() => isRunning());
  r = await waitFor(async () => {
    const x = await request(port, { host: 'portal.test', path: '/huawei/', headers: { cookie, accept: 'text/html' } });
    return x.status === 200 && /tenant awake/.test(x.body) ? x : null;
  });
  assert.equal(r.status, 200);

  // API request while stopped returns JSON 503 starting:true.
  await waitFor(() => !isRunning() && gw.store.getSetting('tenant_running:alice') === '0');
  r = await request(port, { host: 'portal.test', path: '/huawei/api/state', headers: { cookie, accept: 'application/json' } });
  assert.equal(r.status, 503, r.body);
  assert.equal(r.json().starting, true);
  assert.match(r.json().error, /工作区正在启动，请稍后/);
  assert.equal(r.headers['retry-after'], '1');
  await waitFor(() => isRunning());

  // Login while stopped returns starting:true and workspace-status reports readiness.
  await waitFor(() => !isRunning() && gw.store.getSetting('tenant_running:alice') === '0');
  r = await portalPost(port, '/huawei/api/login', { name: 'alice', password: 'alicepass' }, { host: 'portal.test', origin });
  assert.equal(r.status, 200, r.body);
  assert.equal(r.json().starting, true);
  const cookie2 = r.cookies().join('; ');
  r = await waitFor(async () => {
    const x = await request(port, { host: 'portal.test', path: '/huawei/api/workspace-status', headers: { cookie: cookie2 } });
    return x.status === 200 && x.json().running ? x : null;
  });
  assert.equal(r.json().running, true);
  assert.equal(isRunning(), true);
  // Portal script contains the explicit startup prompt.
  r = await request(port, { host: 'portal.test', path: '/huawei/portal' });
  assert.equal(r.status, 200);
  assert.match(r.body, /工作区正在启动，请稍后/);
  assert.doesNotThrow(() => new Function([...r.body.matchAll(/<script>([\s\S]*?)<\/script>/g)].at(-1)[1]));
});

test('idle stop: busy tenant is not stopped until work finishes', { timeout: 25000 }, async (t) => {
  const tmp = makeTmp();
  const docker = writeFakeDocker(path.join(tmp, 'docker'));
  const env = idleEnv(tmp, docker, 34450);
  const cli = await runCli(env, ['create-user', 'bob', 'bobpass']);
  assert.equal(cli.code, 0, cli.stderr + cli.stdout);
  const gw = createGateway({ env, onError: () => {} });
  const { port } = await gw.listen(0, '127.0.0.1');
  const user = gw.store.getUser('bob');
  const tenant = await startFakeTenant(Number(user.tenant_port));
  t.after(async () => {
    await gw.close();
    await tenant.close();
    fs.rmSync(tmp, { recursive: true, force: true });
  });
  const origin = 'https://portal.test';
  const containerName = 'suance-tenant-bob';
  const isRunning = () => Boolean(docker.readState().containers[containerName]?.running);
  tenant.state.busy = true;
  const r = await portalPost(port, '/huawei/api/login', { name: 'bob', password: 'bobpass' }, { host: 'portal.test', origin });
  assert.equal(r.status, 200, r.body);
  const cookie = r.cookies().join('; ');
  await request(port, { host: 'portal.test', path: '/huawei/', headers: { cookie, accept: 'text/html' } });

  // Busy endpoint keeps it running past the idle window.
  await sleep(2600);
  assert.equal(isRunning(), true);
  assert.equal(gw.store.listAudit(50).filter((e) => e.action === 'idle-stop' && e.target === 'bob').length, 0);

  // Once work finishes, next idle scan stops it.
  tenant.state.busy = false;
  await waitFor(
    () => !isRunning() && gw.store.listAudit(50).some((e) => e.action === 'idle-stop' && e.target === 'bob'),
    8000,
  );
  assert.ok(gw.store.listAudit(50).some((e) => e.action === 'idle-stop' && e.target === 'bob'));
});

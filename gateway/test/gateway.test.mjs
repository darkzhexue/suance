import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import http from 'node:http';
import crypto from 'node:crypto';
import { createGateway } from '../lib/gateway.mjs';
import {
  SECRET,
  SHARED_TOKEN,
  PORTAL,
  ORIGIN,
  REGISTRY,
  makeTmp,
  baseEnv,
  writeFakeDocker,
  request,
  portalPost,
  startFakeTenant,
  runCli,
} from './helpers.mjs';

test('gateway: registration approval, provisioning, proxy, admin and security', async (t) => {
  const tmp = makeTmp();
  const docker = writeFakeDocker(path.join(tmp, 'docker'));
  const env = baseEnv(tmp, docker, { PORT_BASE: '34100', PORT_END: '34140' });
  const gw = createGateway({ env, onError: () => {} });
  const { port } = await gw.listen(0, '127.0.0.1');
  t.after(async () => {
    await gw.close();
    fs.rmSync(tmp, { recursive: true, force: true });
  });

  // ---- portal page ----
  let r = await request(port, { host: PORTAL, path: '/' });
  assert.equal(r.status, 200);
  assert.match(r.headers['content-type'], /text\/html/);
  assert.match(r.headers['content-security-policy'], /default-src 'self'/);
  assert.match(r.body, /算策/);
  assert.match(r.body, /id="loginForm"/);
  assert.match(r.body, /id="registerCard"/);
  assert.match(r.body, /id="adminPanel"/);
  assert.ok(!/https?:\/\/(cdn|unpkg|jsdelivr|cdnjs)/i.test(r.body), 'portal must not load external CDNs');
  assert.ok(!r.body.includes(SECRET));

  // ---- CSRF protection on portal APIs ----
  r = await portalPost(port, '/api/register', { name: 'alice', password: 'alicepass' }, { origin: 'https://evil.test' });
  assert.equal(r.status, 403);
  r = await request(port, {
    host: PORTAL,
    method: 'POST',
    path: '/api/register',
    headers: { 'Content-Type': 'application/json' },
    body: { name: 'alice', password: 'alicepass' },
  });
  assert.equal(r.status, 403, 'missing Origin/Referer must be rejected');
  r = await portalPost(port, '/api/register', { name: 'alice', password: 'alicepass' }, { json: false });
  assert.equal(r.status, 415, 'non-JSON content type must be rejected');

  // ---- registration validation ----
  r = await portalPost(port, '/api/register', { name: 'app', password: 'alicepass' });
  assert.equal(r.status, 400);
  assert.match(r.json().error, /保留/);
  r = await portalPost(port, '/api/register', { name: 'A!', password: 'alicepass' });
  assert.equal(r.status, 400);
  r = await portalPost(port, '/api/register', { name: 'alice', password: '123' });
  assert.equal(r.status, 400);
  assert.match(r.json().error, /6 位/);

  // ---- approval mode: register -> pending, no provisioning ----
  r = await portalPost(port, '/api/register', { name: 'alice', password: 'alicepass' });
  assert.equal(r.status, 201);
  assert.equal(r.json().status, 'pending');
  let row = gw.store.getUser('alice');
  assert.equal(row.status, 'pending');
  assert.equal(row.tenant_port, null);
  assert.notEqual(row.hash, 'alicepass');
  assert.equal(row.hash.length, 128);
  assert.equal(row.salt.length, 32);
  assert.ok(!docker.readArgs().some((a) => a[0] === 'run' && a.includes('suance-tenant-alice')), 'pending user must not be provisioned');

  r = await portalPost(port, '/api/register', { name: 'alice', password: 'alicepass' });
  assert.equal(r.status, 409);

  // pending user cannot login
  r = await portalPost(port, '/api/login', { name: 'alice', password: 'alicepass' });
  assert.equal(r.status, 403);
  assert.match(r.json().error, /审核/);

  // unauthenticated /api/me
  r = await request(port, { host: PORTAL, path: '/api/me' });
  assert.equal(r.status, 401);

  // ---- registry /enabled ----
  r = await request(port, { host: REGISTRY, path: '/enabled' });
  assert.equal(r.status, 200);
  assert.deepEqual(r.json(), [PORTAL]);
  // 非内网 registry 主机名不会返回列表：租户子域未登录时重定向到门户
  r = await request(port, { host: 'registry.suance.test', path: '/enabled' });
  assert.equal(r.status, 302);
  r = await request(port, { host: 'unknown.example.org', path: '/' });
  assert.equal(r.status, 404);
  r = await request(port, { host: PORTAL, path: '/enabled' });
  assert.equal(r.status, 404);

  // ---- admin via CLI (gateway already running, DB is WAL) ----
  const cliCreate = await runCli(env, ['create-user', 'admin', 'adminpass', '--admin']);
  assert.equal(cliCreate.code, 0, cliCreate.stderr);
  assert.ok(!cliCreate.stdout.includes('adminpass'));
  assert.ok(!cliCreate.stdout.includes(SECRET));
  assert.ok(!cliCreate.stderr.includes(SECRET));
  const adminRow = gw.store.getUser('admin');
  assert.equal(adminRow.role, 'admin');
  assert.equal(adminRow.status, 'approved');
  assert.ok(adminRow.tenant_port >= 34100 && adminRow.tenant_port <= 34140);
  assert.ok(fs.existsSync(path.join(env.TENANTS_ROOT, 'admin')));

  // admin login & cookie flags (COOKIE_DOMAIN='' and COOKIE_SECURE=0 in this env)
  r = await portalPost(port, '/api/login', { name: 'admin', password: 'adminpass' });
  assert.equal(r.status, 200);
  assert.equal(r.json().user.role, 'admin');
  const adminCookie = r.cookies().find((c) => c.startsWith('suance_session='));
  assert.ok(adminCookie);
  const adminSetCookie = r.headers['set-cookie'][0];
  assert.match(adminSetCookie, /HttpOnly/);
  assert.match(adminSetCookie, /SameSite=Lax/);
  assert.match(adminSetCookie, /Path=\//);
  assert.ok(!/Domain=/.test(adminSetCookie), 'empty COOKIE_DOMAIN must omit Domain');
  assert.ok(!/Secure/.test(adminSetCookie), 'COOKIE_SECURE=0 must omit Secure');

  // admin APIs require admin
  r = await request(port, { host: PORTAL, path: '/api/admin/users' });
  assert.equal(r.status, 401);
  r = await request(port, { host: PORTAL, path: '/api/admin/users', headers: { Cookie: adminCookie } });
  assert.equal(r.status, 200);
  let users = r.json().users;
  const aliceListed = users.find((u) => u.name === 'alice');
  assert.ok(aliceListed);
  assert.ok(!('hash' in aliceListed) && !('salt' in aliceListed));
  assert.ok(!r.body.includes(SECRET));
  assert.ok(!r.body.includes('alicepass'));

  // approve alice -> provision
  r = await portalPost(port, '/api/admin/users/alice/action', { action: 'approve' }, { cookie: adminCookie });
  assert.equal(r.status, 200);
  const approved = r.json().user;
  assert.equal(approved.status, 'approved');
  assert.equal(approved.container_name, 'suance-tenant-alice');
  assert.ok(Number.isInteger(approved.tenant_port));
  const alicePort = approved.tenant_port;
  assert.ok(alicePort >= 34100 && alicePort <= 34140);
  assert.notEqual(alicePort, adminRow.tenant_port);
  assert.ok(!r.body.includes(SECRET));

  const aliceRuns = docker.readArgs().filter((a) => a[0] === 'run' && a.includes('suance-tenant-alice'));
  assert.equal(aliceRuns.length, 1);
  const runArgs = aliceRuns[0];
  assert.ok(runArgs.includes('-d'));
  assert.ok(runArgs.includes('--restart') && runArgs.includes('unless-stopped'));
  assert.ok(runArgs.includes('--network') && runArgs.includes('suance-net'));
  assert.ok(runArgs.includes(`127.0.0.1:${alicePort}:3867`));
  assert.ok(runArgs.includes('--memory') && runArgs.includes('320m'));
  assert.ok(runArgs.includes('--cpus') && runArgs.includes('0.5'));
  assert.ok(runArgs.includes('--pids-limit') && runArgs.includes('64'));
  assert.ok(runArgs.includes('--read-only'));
  assert.ok(runArgs.includes('/tmp:rw,size=64m,mode=1777'));
  assert.ok(runArgs.includes('--cap-drop') && runArgs.includes('ALL'));
  assert.ok(runArgs.includes('--security-opt') && runArgs.includes('no-new-privileges'));
  assert.ok(runArgs.includes('--user') && runArgs.includes('1000:1000'));
  assert.ok(runArgs.includes(`${path.join(env.TENANTS_ROOT, 'alice')}:/data`));
  for (const pair of [
    'DATA_DIR=/data',
    'NODE_ENV=production',
    'HOST=0.0.0.0',
    'PORT=3867',
    `GATEWAY_AUTH_SECRET=${SECRET}`,
    'TENANT_USER=alice',
    `SHARED_LIBRARY_URL=${gw.config.sharedLibraryUrl}`,
    `SHARED_PRODUCTS_URL=${gw.config.sharedProductsUrl}`,
    `SHARED_DOCS_URL=${gw.config.sharedDocsUrl}`,
    `SHARED_SERVICE_TOKEN=${SHARED_TOKEN}`,
    `BROWSER_SERVICE_URL=${gw.config.sharedBrowserUrl}`,
    'NODE_OPTIONS=--max-old-space-size=192',
  ]) {
    assert.ok(runArgs.includes(pair), `docker run missing env ${pair}`);
  }
  assert.equal(runArgs[runArgs.length - 1], 'suance-tenant:latest');

  // enabled registry includes approved tenants (admin user also has its own workspace)
  r = await request(port, { host: REGISTRY, path: '/enabled' });
  assert.deepEqual(r.json(), [PORTAL, 'admin.suance.test', 'alice.suance.test']);

  // ---- login alice, /api/me ----
  r = await portalPost(port, '/api/login', { name: 'alice', password: 'alicepass' });
  assert.equal(r.status, 200);
  assert.equal(r.json().user.workspaceUrl, 'https://alice.suance.test/');
  let aliceCookie = r.cookies().find((c) => c.startsWith('suance_session='));
  assert.ok(aliceCookie);

  r = await request(port, { host: PORTAL, path: '/api/me', headers: { Cookie: aliceCookie } });
  assert.equal(r.status, 200);
  assert.equal(r.json().user.name, 'alice');
  assert.ok(!r.body.includes(SECRET));
  assert.ok(!/"hash"|"salt"/.test(r.body));

  // non-admin cannot use admin APIs
  r = await request(port, { host: PORTAL, path: '/api/admin/users', headers: { Cookie: aliceCookie } });
  assert.equal(r.status, 403);
  r = await portalPost(port, '/api/admin/users/alice/action', { action: 'disable' }, { cookie: aliceCookie });
  assert.equal(r.status, 403);

  // ---- tenant proxy ----
  const tenant = await startFakeTenant(alicePort);
  t.after(() => tenant.close());

  r = await request(port, {
    host: 'alice.suance.test',
    path: '/api/echo?x=1',
    headers: {
      Cookie: aliceCookie,
      'X-Suance-User': 'admin',
      'X-Suance-Gateway': 'spoofed-secret',
      'X-Suance-Admin': '1',
      'X-Forwarded-For': '198.51.100.7',
    },
  });
  assert.equal(r.status, 200);
  let echo = r.json();
  assert.equal(echo.method, 'GET');
  assert.equal(echo.url, '/api/echo?x=1');
  assert.equal(echo.headers.host, 'alice.suance.test');
  assert.equal(echo.headers['x-suance-gateway'], SECRET);
  assert.equal(echo.headers['x-suance-user'], 'alice');
  assert.equal(echo.headers['x-suance-admin'], undefined, 'client x-suance-* must be stripped');
  assert.equal(echo.headers['x-forwarded-host'], 'alice.suance.test');
  assert.equal(echo.headers['x-forwarded-proto'], 'https');
  assert.ok(echo.headers['x-forwarded-for'].startsWith('198.51.100.7'));
  const tenantSetCookie = r.headers['set-cookie'];
  assert.ok(tenantSetCookie && tenantSetCookie.some((c) => c.startsWith('tenant_cookie=abc')), 'upstream set-cookie preserved');

  // binary / large body streaming
  const binary = crypto.randomBytes(128 * 1024);
  r = await request(port, {
    host: 'alice.suance.test',
    method: 'POST',
    path: '/api/echo',
    headers: { Cookie: aliceCookie, 'Content-Type': 'application/octet-stream' },
    body: binary,
  });
  assert.equal(r.status, 200);
  echo = r.json();
  assert.equal(echo.method, 'POST');
  assert.equal(echo.headers['content-type'], 'application/octet-stream');
  assert.equal(echo.bodyLength, binary.length);
  assert.equal(echo.bodySha, crypto.createHash('sha256').update(binary).digest('hex'));

  // JSON body preserved
  r = await request(port, {
    host: 'alice.suance.test',
    method: 'POST',
    path: '/api/echo',
    headers: { Cookie: aliceCookie, 'Content-Type': 'application/json' },
    body: { hello: '世界' },
  });
  echo = r.json();
  assert.equal(echo.bodyText, JSON.stringify({ hello: '世界' }));

  // SSE streaming (first chunk must arrive before the stream ends)
  r = await request(port, { host: 'alice.suance.test', path: '/api/studio/watch', headers: { Cookie: aliceCookie } });
  assert.equal(r.status, 200);
  assert.match(r.headers['content-type'], /text\/event-stream/);
  assert.match(r.body, /data: one/);
  assert.match(r.body, /data: two/);
  assert.ok(r.chunkEvents.length >= 2, 'SSE must be streamed as multiple chunks');
  const streamSpread = r.chunkEvents[r.chunkEvents.length - 1].at - r.chunkEvents[0].at;
  assert.ok(streamSpread >= 80, `first SSE chunk should arrive early (spread=${streamSpread}ms)`);

  // /healthz for authorized tenant is proxied
  r = await request(port, { host: 'alice.suance.test', path: '/healthz', headers: { Cookie: aliceCookie } });
  assert.equal(r.status, 200);
  assert.match(r.body, /tenant ok/);

  // client abort destroys upstream SSE
  await new Promise((resolve, reject) => {
    const req = http.request(
      {
        host: '127.0.0.1',
        port,
        path: '/api/studio/watch',
        headers: { Host: 'alice.suance.test', Cookie: aliceCookie },
        agent: false,
      },
      (res) => {
        res.once('data', () => {
          req.destroy();
          const started = Date.now();
          const timer = setInterval(() => {
            if (tenant.state.sseAborted > 0) {
              clearInterval(timer);
              resolve();
            } else if (Date.now() - started > 3000) {
              clearInterval(timer);
              reject(new Error('upstream SSE was not aborted after client disconnect'));
            }
          }, 20);
        });
      },
    );
    req.on('error', () => {});
    req.end();
  });

  // ---- cross-tenant isolation ----
  r = await portalPost(port, '/api/admin/users', { name: 'bob', password: 'bobpass', role: 'user' }, { cookie: adminCookie });
  assert.equal(r.status, 201);
  assert.equal(r.json().user.status, 'approved');
  const bobPort = r.json().user.tenant_port;
  assert.notEqual(bobPort, alicePort);

  // alice cookie on bob host -> 401 (API) / 302 (page)
  r = await request(port, { host: 'bob.suance.test', path: '/api/echo', headers: { Cookie: aliceCookie } });
  assert.equal(r.status, 401);
  r = await request(port, { host: 'bob.suance.test', path: '/', headers: { Cookie: aliceCookie } });
  assert.equal(r.status, 302);
  assert.equal(r.headers.location, `${ORIGIN}/?next=%2F`);
  // admin session on another tenant host must also fail (no impersonation)
  r = await request(port, { host: 'bob.suance.test', path: '/api/echo', headers: { Cookie: adminCookie } });
  assert.equal(r.status, 401);
  r = await request(port, { host: 'bob.suance.test', path: '/', headers: { Cookie: adminCookie } });
  assert.equal(r.status, 302);
  // no cookie
  r = await request(port, { host: 'alice.suance.test', path: '/chat?x=1' });
  assert.equal(r.status, 302);
  assert.equal(r.headers.location, `${ORIGIN}/?next=${encodeURIComponent('/chat?x=1')}`);
  r = await request(port, { host: 'alice.suance.test', path: '/api/echo' });
  assert.equal(r.status, 401);
  assert.equal(r.json().ok, false);
  r = await request(port, {
    host: 'alice.suance.test',
    method: 'POST',
    path: '/some-form',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: 'a=1',
  });
  assert.equal(r.status, 401, 'unauthenticated non-GET request must get JSON 401');

  // tenant down -> 502
  r = await request(port, { host: 'bob.suance.test', path: '/api/echo', headers: { Cookie: adminCookie } });
  assert.equal(r.status, 401);
  r = await portalPost(port, '/api/login', { name: 'bob', password: 'bobpass' });
  assert.equal(r.status, 200);
  const bobCookie = r.cookies()[0];
  r = await request(port, { host: 'bob.suance.test', path: '/api/echo', headers: { Cookie: bobCookie } });
  assert.equal(r.status, 502);
  assert.equal(r.json().ok, false);
  // admin's own tenant has no listener either
  r = await request(port, { host: 'admin.suance.test', path: '/api/echo', headers: { Cookie: adminCookie } });
  assert.equal(r.status, 502);

  // ---- tenant /logout clears shared cookie and redirects to portal ----
  r = await request(port, { host: 'alice.suance.test', path: '/logout', headers: { Cookie: aliceCookie } });
  assert.equal(r.status, 302);
  assert.equal(r.headers.location, `${ORIGIN}/`);
  const cleared = r.headers['set-cookie'][0];
  assert.match(cleared, /suance_session=;/);
  assert.match(cleared, /Max-Age=0/);
  r = await request(port, { host: PORTAL, path: '/api/me', headers: { Cookie: aliceCookie } });
  assert.equal(r.status, 401, 'session must be deleted on logout');
  r = await request(port, { host: 'alice.suance.test', path: '/api/echo', headers: { Cookie: aliceCookie } });
  assert.equal(r.status, 401);

  // portal logout
  r = await portalPost(port, '/api/login', { name: 'admin', password: 'adminpass' });
  assert.equal(r.status, 200);
  let adminCookie2 = r.cookies()[0];
  r = await portalPost(port, '/api/logout', {}, { cookie: adminCookie2 });
  assert.equal(r.status, 200);
  assert.match(r.headers['set-cookie'][0], /suance_session=;/);
  r = await request(port, { host: PORTAL, path: '/api/me', headers: { Cookie: adminCookie2 } });
  assert.equal(r.status, 401);
  // fresh admin login for remaining tests
  r = await portalPost(port, '/api/login', { name: 'admin', password: 'adminpass' });
  assert.equal(r.status, 200);
  const adminCookie3 = r.cookies()[0];

  // ---- disable / enable ----
  r = await portalPost(port, '/api/login', { name: 'alice', password: 'alicepass' });
  const aliceCookie2 = r.cookies()[0];
  assert.ok(aliceCookie2);

  r = await portalPost(port, '/api/admin/users/alice/action', { action: 'disable' }, { cookie: adminCookie3 });
  assert.equal(r.status, 200);
  assert.equal(r.json().user.status, 'disabled');
  assert.ok(docker.readArgs().some((a) => a[0] === 'stop' && a[a.length - 1] === 'suance-tenant-alice'));
  assert.equal(docker.readState().containers['suance-tenant-alice'].running, false);

  r = await request(port, { host: PORTAL, path: '/api/me', headers: { Cookie: aliceCookie2 } });
  assert.equal(r.status, 401, 'disable must revoke sessions');
  r = await request(port, { host: 'alice.suance.test', path: '/api/echo', headers: { Cookie: aliceCookie2 } });
  assert.equal(r.status, 401);
  r = await portalPost(port, '/api/login', { name: 'alice', password: 'alicepass' });
  assert.equal(r.status, 403);
  assert.match(r.json().error, /禁用/);
  r = await request(port, { host: REGISTRY, path: '/enabled' });
  assert.deepEqual(r.json(), [PORTAL, 'admin.suance.test', 'bob.suance.test']);

  r = await portalPost(port, '/api/admin/users/alice/action', { action: 'enable' }, { cookie: adminCookie3 });
  assert.equal(r.status, 200);
  assert.equal(r.json().user.status, 'approved');
  assert.equal(docker.readState().containers['suance-tenant-alice'].running, true);
  r = await request(port, { host: REGISTRY, path: '/enabled' });
  assert.deepEqual(r.json(), [PORTAL, 'admin.suance.test', 'alice.suance.test', 'bob.suance.test']);

  // ---- reprovision / restart / stop / start ----
  r = await portalPost(port, '/api/admin/users/alice/action', { action: 'reprovision' }, { cookie: adminCookie3 });
  assert.equal(r.status, 200);
  assert.equal(r.json().user.status, 'approved');
  assert.equal(r.json().user.tenant_port, alicePort, 'reprovision keeps port');
  let argLog = docker.readArgs();
  assert.ok(argLog.some((a) => a[0] === 'rm' && a.includes('suance-tenant-alice')));
  assert.equal(argLog.filter((a) => a[0] === 'run' && a.includes('suance-tenant-alice')).length, 2);

  r = await portalPost(port, '/api/admin/users/alice/action', { action: 'restart' }, { cookie: adminCookie3 });
  assert.equal(r.status, 200);
  r = await portalPost(port, '/api/admin/users/alice/action', { action: 'stop' }, { cookie: adminCookie3 });
  assert.equal(r.status, 200);
  assert.equal(docker.readState().containers['suance-tenant-alice'].running, false);
  r = await portalPost(port, '/api/admin/users/alice/action', { action: 'start' }, { cookie: adminCookie3 });
  assert.equal(r.status, 200);
  assert.equal(docker.readState().containers['suance-tenant-alice'].running, true);
  assert.ok(docker.readArgs().some((a) => a[0] === 'restart' && a[a.length - 1] === 'suance-tenant-alice'));

  // unknown actions / missing users / validation
  r = await portalPost(port, '/api/admin/users/alice/action', { action: 'explode' }, { cookie: adminCookie3 });
  assert.equal(r.status, 400);
  r = await portalPost(port, '/api/admin/users/nobody/action', { action: 'approve' }, { cookie: adminCookie3 });
  assert.equal(r.status, 404);
  r = await portalPost(port, '/api/admin/users/alice/action', { action: 'disable' }, { cookie: adminCookie3 });
  assert.equal(r.status, 200);
  r = await portalPost(port, '/api/admin/users/alice/action', { action: 'enable' }, { cookie: adminCookie3 });
  assert.equal(r.status, 200);
  // cannot disable self
  r = await portalPost(port, '/api/admin/users/admin/action', { action: 'disable' }, { cookie: adminCookie3 });
  assert.equal(r.status, 400);

  // ---- reset password ----
  r = await portalPost(port, '/api/login', { name: 'alice', password: 'alicepass' });
  assert.equal(r.status, 200);
  const aliceCookie3 = r.cookies()[0];
  r = await portalPost(port, '/api/admin/users/alice/action', { action: 'reset-password', password: '12' }, { cookie: adminCookie3 });
  assert.equal(r.status, 400);
  r = await portalPost(port, '/api/admin/users/alice/action', { action: 'reset-password', password: 'newpass1' }, { cookie: adminCookie3 });
  assert.equal(r.status, 200);
  r = await request(port, { host: PORTAL, path: '/api/me', headers: { Cookie: aliceCookie3 } });
  assert.equal(r.status, 401, 'reset-password must revoke sessions');
  r = await portalPost(port, '/api/login', { name: 'alice', password: 'alicepass' });
  assert.equal(r.status, 401);
  r = await portalPost(port, '/api/login', { name: 'alice', password: 'newpass1' });
  assert.equal(r.status, 200);
  const aliceCookie4 = r.cookies()[0];

  // ---- reject ----
  r = await portalPost(port, '/api/register', { name: 'carol', password: 'carolpass' });
  assert.equal(r.status, 201);
  assert.equal(r.json().status, 'pending');
  r = await portalPost(port, '/api/admin/users/carol/action', { action: 'reject' }, { cookie: adminCookie3 });
  assert.equal(r.status, 200);
  assert.equal(r.json().deleted, true);
  assert.equal(gw.store.getUser('carol'), null);
  r = await portalPost(port, '/api/admin/users/alice/action', { action: 'reject' }, { cookie: adminCookie3 });
  assert.equal(r.status, 409);

  // ---- admin create user validation ----
  r = await portalPost(port, '/api/admin/users', { name: 'app', password: 'somepass' }, { cookie: adminCookie3 });
  assert.equal(r.status, 400);
  r = await portalPost(port, '/api/admin/users', { name: 'alice', password: 'somepass' }, { cookie: adminCookie3 });
  assert.equal(r.status, 409);
  r = await portalPost(port, '/api/admin/users', { name: 'newbie', password: 'somepass', role: 'root' }, { cookie: adminCookie3 });
  assert.equal(r.status, 400);
  // admin create admin allowed, avoid name conflict with reserved list
  r = await portalPost(port, '/api/admin/users', { name: 'ops-1', password: 'opspass1', role: 'admin' }, { cookie: adminCookie3 });
  assert.equal(r.status, 201);
  assert.equal(r.json().user.role, 'admin');
  assert.equal(r.json().user.status, 'approved');

  // ---- invite codes ----
  r = await portalPost(port, '/api/admin/invites', { hours: 2 }, { cookie: adminCookie3 });
  assert.equal(r.status, 201);
  const inviteCode = r.json().invite.code;
  assert.ok(inviteCode);
  r = await portalPost(port, '/api/register', { name: 'erin', password: 'erinpass', invite: inviteCode });
  assert.equal(r.status, 201);
  assert.equal(r.json().status, 'approved');
  assert.equal(gw.store.getUser('erin').status, 'approved');
  r = await portalPost(port, '/api/register', { name: 'frank', password: 'frankpass', invite: inviteCode });
  assert.equal(r.status, 400, 'used invite must be rejected');
  assert.equal(gw.store.getUser('frank'), null);
  r = await portalPost(port, '/api/register', { name: 'frank', password: 'frankpass', invite: 'bogus-code' });
  assert.equal(r.status, 400);
  r = await request(port, { host: PORTAL, path: '/api/admin/invites', headers: { Cookie: adminCookie3 } });
  assert.equal(r.status, 200);
  assert.equal(r.json().invites[0].used_by, 'erin');

  // ---- provisioning failure + secret redaction + retry ----
  fs.writeFileSync(docker.failFlag, '1');
  r = await portalPost(port, '/api/register', { name: 'dave', password: 'davepass' });
  assert.equal(r.status, 201);
  r = await portalPost(port, '/api/admin/users/dave/action', { action: 'approve' }, { cookie: adminCookie3 });
  assert.equal(r.status, 502);
  const failedBody = r.json();
  assert.equal(failedBody.ok, false);
  assert.equal(failedBody.user.status, 'error');
  assert.ok(failedBody.user.last_error);
  assert.match(failedBody.user.last_error, /simulated failure/);
  assert.ok(!r.body.includes(SECRET), 'error response must not leak GATEWAY_AUTH_SECRET');
  assert.ok(!r.body.includes(SHARED_TOKEN), 'error response must not leak SHARED_SERVICE_TOKEN');
  assert.equal(gw.store.getUser('dave').status, 'error');

  // login rejected with clear message for error state
  r = await portalPost(port, '/api/login', { name: 'dave', password: 'davepass' });
  assert.equal(r.status, 403);

  // audit log has no secrets and respects limit
  r = await request(port, { host: PORTAL, path: '/api/admin/audit?limit=200', headers: { Cookie: adminCookie3 } });
  assert.equal(r.status, 200);
  assert.ok(!r.body.includes(SECRET));
  assert.ok(!r.body.includes(SHARED_TOKEN));
  const auditActions = r.json().entries.map((e) => e.action);
  for (const expected of ['login', 'logout', 'register', 'approve', 'disable', 'enable', 'reprovision', 'restart', 'stop', 'start', 'reset-password', 'reject', 'create-user', 'create-invite', 'approve_failed']) {
    assert.ok(auditActions.includes(expected), `audit missing action ${expected}`);
  }
  r = await request(port, { host: PORTAL, path: '/api/admin/audit?limit=5', headers: { Cookie: adminCookie3 } });
  assert.equal(r.json().entries.length, 5);

  // retry after docker fixed
  fs.rmSync(docker.failFlag);
  r = await portalPost(port, '/api/admin/users/dave/action', { action: 'reprovision' }, { cookie: adminCookie3 });
  assert.equal(r.status, 200);
  assert.equal(r.json().user.status, 'approved');
  assert.equal(r.json().user.last_error, null);
  r = await portalPost(port, '/api/login', { name: 'dave', password: 'davepass' });
  assert.equal(r.status, 200);

  // ---- rate limiting: 10 failed attempts / 10 min per IP+account ----
  for (let i = 0; i < 10; i += 1) {
    r = await portalPost(
      port,
      '/api/login',
      { name: 'ghost-user', password: 'wrongpass' },
      { headers: { 'X-Forwarded-For': '203.0.113.50' } },
    );
    assert.equal(r.status, 401, `attempt ${i + 1}`);
  }
  r = await portalPost(
    port,
    '/api/login',
    { name: 'ghost-user', password: 'wrongpass' },
    { headers: { 'X-Forwarded-For': '203.0.113.50' } },
  );
  assert.equal(r.status, 429);
  assert.ok(Number(r.headers['retry-after']) > 0);
  // different IP still can try that account? account key was also hit, so also 429 (account protection)
  r = await portalPost(
    port,
    '/api/login',
    { name: 'ghost-user', password: 'wrongpass' },
    { headers: { 'X-Forwarded-For': '203.0.113.51' } },
  );
  assert.equal(r.status, 429);

  // alice's final session still proxies
  r = await request(port, { host: 'alice.suance.test', path: '/api/echo', headers: { Cookie: aliceCookie4 } });
  assert.equal(r.status, 200);
});

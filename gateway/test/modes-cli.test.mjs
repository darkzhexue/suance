import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { createGateway } from '../lib/gateway.mjs';
import { loadConfig } from '../lib/config.mjs';
import { Store } from '../lib/db.mjs';
import {
  hashPassword,
  verifyPassword,
  validateUsername,
  validatePassword,
  sessionCookie,
  clearSessionCookie,
  RateLimiter,
} from '../lib/auth.mjs';
import {
  SECRET,
  PORTAL,
  ORIGIN,
  REGISTRY,
  makeTmp,
  baseEnv,
  writeFakeDocker,
  request,
  portalPost,
  runCli,
} from './helpers.mjs';

test('auth unit: scrypt hashing, validation, cookie attributes, rate limiter', async () => {
  const { salt, hash } = await hashPassword('secret123');
  assert.notEqual(hash, 'secret123');
  assert.equal(salt.length, 32);
  assert.equal(hash.length, 128);
  assert.equal(await verifyPassword('secret123', salt, hash), true);
  assert.equal(await verifyPassword('secret124', salt, hash), false);
  const again = await hashPassword('secret123');
  assert.notEqual(again.hash, hash, 'random salt must produce different hashes');
  assert.equal(await verifyPassword('secret123', again.salt, again.hash), true);
  assert.equal(await verifyPassword('x', null, null), false);
  assert.equal(await verifyPassword('x', salt, 'zzzz'), false);

  assert.equal(validateUsername('alice'), null);
  assert.equal(validateUsername('admin'), null, 'admin is allowed as a normal username');
  assert.equal(validateUsername('a1-b2'), null);
  assert.match(validateUsername('app'), /保留/);
  for (const bad of ['registry', 'www', 'api', 'mail', 'root', 'suance']) {
    assert.match(validateUsername(bad), /保留/, bad);
  }
  for (const bad of ['A', '1abc', 'a', 'a_b', 'a'.repeat(21), 'ab cd']) {
    assert.ok(validateUsername(bad), `should reject ${bad}`);
  }
  assert.equal(validatePassword('123456'), null);
  assert.equal(validatePassword('密'.repeat(10)), null);
  assert.ok(validatePassword('12345'));
  assert.ok(validatePassword('x'.repeat(201)));
  assert.ok(validatePassword(null));

  const bare = sessionCookie('tok', { cookieDomain: '', cookieSecure: false });
  assert.equal(bare, 'suance_session=tok; Path=/; Max-Age=604800; HttpOnly; SameSite=Lax');
  const full = sessionCookie('tok', { cookieDomain: '.suance.test', cookieSecure: true });
  assert.match(full, /Domain=\.suance\.test/);
  assert.match(full, /Secure/);
  assert.match(full, /HttpOnly/);
  assert.match(full, /SameSite=Lax/);
  assert.match(clearSessionCookie({ cookieDomain: '.suance.test', cookieSecure: true }), /Max-Age=0/);

  let now = 1000;
  const lim = new RateLimiter({ max: 3, windowMs: 60000, now: () => now });
  assert.equal(lim.check('k').allowed, true);
  lim.hit('k');
  lim.hit('k');
  lim.hit('k');
  const blocked = lim.check('k');
  assert.equal(blocked.allowed, false);
  assert.ok(blocked.retryAfterSec > 0);
  now += 60001;
  assert.equal(lim.check('k').allowed, true, 'window must reset after windowMs');
  lim.hit('k');
  lim.reset('k');
  assert.equal(lim.check('k').allowed, true);
});

test('store unit: cross-process port claim is atomic and public queries hide hashes', () => {
  const tmp = makeTmp('suance-store-');
  const dbPath = path.join(tmp, 'portal.db');
  const a = new Store(dbPath);
  const b = new Store(dbPath);
  try {
    a.createUser({ name: 'u1', role: 'user', status: 'approved', salt: 's'.repeat(32), hash: 'h'.repeat(128) });
    a.createUser({ name: 'u2', role: 'user', status: 'approved', salt: 's'.repeat(32), hash: 'h'.repeat(128) });
    assert.equal(a.claimPort('u1', 40000), 40000);
    assert.equal(a.claimPort('u1', 40099), 40000, 'existing port is returned unchanged');
    assert.equal(b.claimPort('u2', 40000), false, 'port already used by another user');
    assert.equal(b.claimPort('u2', 40001), 40001);
    assert.equal(b.claimPort('ghost', 40002), null);
    assert.deepEqual([...b.usedPorts()].sort(), [40000, 40001]);

    // listUsers never selects salt/hash; getUser (internal) does
    const listed = a.listUsers().find((u) => u.name === 'u1');
    assert.ok(listed);
    assert.ok(!('salt' in listed) && !('hash' in listed));
    assert.equal(a.getUser('u1').hash, 'h'.repeat(128));

    a.audit('tester', 'approve', 'u1', 'port=40000');
    a.setSetting('k', 'v');
    assert.equal(a.getSetting('k'), 'v');
    assert.equal(b.listAudit(10).length, 1);
    assert.equal(b.listAudit(0).length, 1, 'limit is clamped to >= 1');

    // sessions + invites
    a.createSession('tok1', 'u1', Math.floor(Date.now() / 1000) + 60);
    assert.equal(b.getSession('tok1').name, 'u1');
    b.deleteSessionsByUser('u1');
    assert.equal(a.getSession('tok1'), null);
    a.createInvite({ code: 'inv1', createdBy: 'tester', expiresAt: Math.floor(Date.now() / 1000) + 60 });
    assert.equal(b.claimInvite('inv1', 'u1'), true);
    assert.equal(b.claimInvite('inv1', 'u2'), false, 'invite is single-use');
    assert.equal(b.listInvites()[0].used_by, 'u1');
  } finally {
    a.close();
    b.close();
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('config defaults and required secret', () => {
  assert.throws(() => loadConfig({}), /GATEWAY_AUTH_SECRET/);
  assert.throws(() => loadConfig({ GATEWAY_AUTH_SECRET: 'short' }), /GATEWAY_AUTH_SECRET/);
  const config = loadConfig({ GATEWAY_AUTH_SECRET: 'x'.repeat(24) });
  assert.equal(config.port, 3100);
  assert.equal(config.host, '127.0.0.1');
  assert.equal(config.baseDomain, 'example.com');
  assert.equal(config.portalHost, 'app.example.com');
  assert.equal(config.cookieDomain, '.example.com');
  assert.equal(config.cookieSecure, true);
  assert.equal(config.registrationMode, 'approval');
  assert.equal(config.portBase, 32100);
  assert.equal(config.portEnd, 32999);
  assert.equal(config.tenantImage, 'suance-tenant:latest');
  assert.equal(config.dockerNetwork, 'suance-net');
  assert.equal(config.sharedLibraryUrl, 'http://127.0.0.1:4101');
  assert.equal(config.sharedDocsUrl, 'http://127.0.0.1:4102');
  assert.equal(config.tenantUid, 1000);
  assert.equal(config.tenantGid, 1000);
  assert.equal(config.tenantMemory, '320m');
  assert.equal(config.tenantCpus, '0.5');
  assert.equal(config.tenantPidsLimit, 64);
  assert.ok(config.dbPath.endsWith(path.join('gateway', 'portal.db')));

  const local = loadConfig({ GATEWAY_AUTH_SECRET: 'x'.repeat(24), COOKIE_DOMAIN: '', COOKIE_SECURE: '0', BASE_DOMAIN: 'Example.Test' });
  assert.equal(local.cookieDomain, '');
  assert.equal(local.cookieSecure, false);
  assert.equal(local.baseDomain, 'example.test');
  assert.equal(local.portalHost, 'app.example.test');
});

test('open registration provisions immediately; failure marks status error', async (t) => {
  const tmp = makeTmp();
  const docker = writeFakeDocker(path.join(tmp, 'docker'));
  const env = baseEnv(tmp, docker, { REGISTRATION_MODE: 'open', PORT_BASE: '34200', PORT_END: '34220' });
  const gw = createGateway({ env, onError: () => {} });
  const { port } = await gw.listen(0, '127.0.0.1');
  t.after(async () => {
    await gw.close();
    fs.rmSync(tmp, { recursive: true, force: true });
  });

  let r = await request(port, { host: PORTAL, path: '/' });
  assert.match(r.body, /"registrationMode":"open"/);

  r = await portalPost(port, '/api/register', { name: 'eve', password: 'evepass1' });
  assert.equal(r.status, 201);
  assert.equal(r.json().status, 'approved');
  assert.equal(r.json().user.workspaceUrl, 'https://eve.suance.test/');
  const eve = gw.store.getUser('eve');
  assert.equal(eve.status, 'approved');
  assert.ok(eve.tenant_port >= 34200 && eve.tenant_port <= 34220);
  assert.ok(eve.approved_at);
  assert.ok(docker.readArgs().some((a) => a[0] === 'run' && a.includes('suance-tenant-eve')));

  // can log in right away
  r = await portalPost(port, '/api/login', { name: 'eve', password: 'evepass1' });
  assert.equal(r.status, 200);

  // registry includes approvded tenant
  r = await request(port, { host: REGISTRY, path: '/enabled' });
  assert.deepEqual(r.json(), [PORTAL, 'eve.suance.test']);

  // provisioning failure -> account created with status error, no secret leak
  fs.writeFileSync(docker.failFlag, '1');
  r = await portalPost(port, '/api/register', { name: 'slow-user', password: 'slowpass1' });
  assert.equal(r.status, 201);
  assert.equal(r.json().status, 'error');
  const failed = gw.store.getUser('slow-user');
  assert.equal(failed.status, 'error');
  assert.ok(failed.last_error);
  assert.ok(!failed.last_error.includes(SECRET));
  assert.ok(!r.body.includes(SECRET));
  r = await request(port, { host: REGISTRY, path: '/enabled' });
  assert.deepEqual(r.json(), [PORTAL, 'eve.suance.test'], 'error users must not be in /enabled');
});

test('closed registration rejects new accounts', async (t) => {
  const tmp = makeTmp();
  const docker = writeFakeDocker(path.join(tmp, 'docker'));
  const env = baseEnv(tmp, docker, { REGISTRATION_MODE: 'closed', PORT_BASE: '34250', PORT_END: '34260' });
  const gw = createGateway({ env, onError: () => {} });
  const { port } = await gw.listen(0, '127.0.0.1');
  t.after(async () => {
    await gw.close();
    fs.rmSync(tmp, { recursive: true, force: true });
  });

  let r = await request(port, { host: PORTAL, path: '/' });
  assert.equal(r.status, 200);
  assert.match(r.body, /"registrationMode":"closed"/);

  r = await portalPost(port, '/api/register', { name: 'zed', password: 'zedpass1' });
  assert.equal(r.status, 403);
  assert.match(r.json().error, /未开放注册/);
  assert.equal(gw.store.getUser('zed'), null);
  assert.ok(!docker.readArgs().some((a) => a[0] === 'run'));

  // invite code cannot bypass closed mode
  const invited = gw.store.createInvite({ code: 'closed-invite', createdBy: 'test', expiresAt: Math.floor(Date.now() / 1000) + 3600 });
  assert.ok(invited);
  r = await portalPost(port, '/api/register', { name: 'zed', password: 'zedpass1', invite: 'closed-invite' });
  assert.equal(r.status, 403);
  assert.equal(gw.store.getUser('zed'), null);

  r = await request(port, { host: REGISTRY, path: '/enabled' });
  assert.deepEqual(r.json(), [PORTAL]);
});

test('cookie defaults (Domain + Secure) and CLI management', async (t) => {
  const tmp = makeTmp();
  const docker = writeFakeDocker(path.join(tmp, 'docker'));
  const env = baseEnv(tmp, docker, { PORT_BASE: '34300', PORT_END: '34320' });
  delete env.COOKIE_DOMAIN;
  delete env.COOKIE_SECURE;

  // CLI works while gateway is stopped
  let cli = await runCli(env, ['create-user', 'admin', 'adminpass', '--admin']);
  assert.equal(cli.code, 0, cli.stderr);
  assert.ok(!cli.stdout.includes('adminpass'));
  assert.ok(!cli.stdout.includes(SECRET));
  assert.ok(!cli.stdout.includes('GATEWAY_AUTH_SECRET'));

  const gw = createGateway({ env, onError: () => {} });
  const { port } = await gw.listen(0, '127.0.0.1');
  t.after(async () => {
    await gw.close();
    fs.rmSync(tmp, { recursive: true, force: true });
  });

  // default cookie: Domain=.suance.test + Secure
  let r = await portalPost(port, '/api/login', { name: 'admin', password: 'adminpass' });
  assert.equal(r.status, 200);
  const sc = r.headers['set-cookie'][0];
  assert.match(sc, /Domain=\.suance\.test/);
  assert.match(sc, /Secure/);
  assert.match(sc, /HttpOnly/);
  assert.match(sc, /SameSite=Lax/);
  assert.equal(gw.store.getUser('admin').role, 'admin');
  assert.equal(gw.store.getUser('admin').status, 'approved');

  // CLI works while gateway is running (WAL): register pending, approve via CLI
  r = await portalPost(port, '/api/register', { name: 'gina', password: 'ginapass' });
  assert.equal(r.status, 201);
  assert.equal(gw.store.getUser('gina').status, 'pending');
  cli = await runCli(env, ['approve', 'gina']);
  assert.equal(cli.code, 0, cli.stderr);
  assert.equal(gw.store.getUser('gina').status, 'approved');
  r = await portalPost(port, '/api/login', { name: 'gina', password: 'ginapass' });
  assert.equal(r.status, 200);

  // list: no hashes / passwords / secrets
  cli = await runCli(env, ['list']);
  assert.equal(cli.code, 0, cli.stderr);
  assert.match(cli.stdout, /gina/);
  assert.match(cli.stdout, /approved/);
  assert.ok(!cli.stdout.includes('ginapass'));
  assert.ok(!cli.stdout.includes(SECRET));
  assert.ok(!/salt|hash/i.test(cli.stdout));

  // create-invite
  cli = await runCli(env, ['create-invite', '--hours', '2']);
  assert.equal(cli.code, 0, cli.stderr);
  assert.match(cli.stdout, /邀请码/);
  const invites = gw.store.listInvites();
  assert.equal(invites.length, 1);
  assert.ok(cli.stdout.includes(invites[0].code));
  const ttl = invites[0].expires_at - Math.floor(Date.now() / 1000);
  assert.ok(ttl > 7000 && ttl <= 7200, `invite ttl ${ttl}`);

  // CLI disable / enable / reprovision
  cli = await runCli(env, ['disable', 'gina']);
  assert.equal(cli.code, 0, cli.stderr);
  assert.equal(gw.store.getUser('gina').status, 'disabled');
  assert.equal(docker.readState().containers['suance-tenant-gina'].running, false);
  r = await portalPost(port, '/api/login', { name: 'gina', password: 'ginapass' });
  assert.equal(r.status, 403);

  cli = await runCli(env, ['enable', 'gina']);
  assert.equal(cli.code, 0, cli.stderr);
  assert.equal(gw.store.getUser('gina').status, 'approved');
  assert.equal(docker.readState().containers['suance-tenant-gina'].running, true);

  cli = await runCli(env, ['reprovision', 'gina']);
  assert.equal(cli.code, 0, cli.stderr);
  assert.equal(gw.store.getUser('gina').status, 'approved');
  assert.ok(docker.readArgs().filter((a) => a[0] === 'run' && a.includes('suance-tenant-gina')).length >= 2);

  // CLI reset-password
  r = await portalPost(port, '/api/login', { name: 'gina', password: 'ginapass' });
  const ginaCookie = r.cookies()[0];
  assert.ok(ginaCookie);
  cli = await runCli(env, ['reset-password', 'gina', 'ginapass2']);
  assert.equal(cli.code, 0, cli.stderr);
  assert.ok(!cli.stdout.includes('ginapass2'));
  r = await request(port, { host: PORTAL, path: '/api/me', headers: { Cookie: ginaCookie } });
  assert.equal(r.status, 401);
  r = await portalPost(port, '/api/login', { name: 'gina', password: 'ginapass2' });
  assert.equal(r.status, 200);

  // CLI create-user normal + validation errors
  cli = await runCli(env, ['create-user', 'henry', 'henrypass']);
  assert.equal(cli.code, 0, cli.stderr);
  assert.equal(gw.store.getUser('henry').role, 'user');
  assert.equal(gw.store.getUser('henry').status, 'approved');
  assert.ok(!cli.stdout.includes('henrypass'));

  cli = await runCli(env, ['create-user', 'app', 'henrypass']);
  assert.notEqual(cli.code, 0);
  assert.match(cli.stderr, /保留/);
  cli = await runCli(env, ['create-user', 'henry', 'anotherpass']);
  assert.notEqual(cli.code, 0);
  cli = await runCli(env, ['create-user', 'bad-name', '123']);
  assert.notEqual(cli.code, 0);
  cli = await runCli(env, ['approve', 'ghost']);
  assert.notEqual(cli.code, 0);
  cli = await runCli(env, ['nonsense']);
  assert.equal(cli.code, 2);

  // failing CLI provision exits non-zero without leaking secrets
  fs.writeFileSync(docker.failFlag, '1');
  cli = await runCli(env, ['create-user', 'ivan', 'ivanpass']);
  assert.equal(cli.code, 1);
  assert.ok(!cli.stdout.includes(SECRET) && !cli.stderr.includes(SECRET));
  assert.ok(!cli.stderr.includes('ivanpass'));
  assert.equal(gw.store.getUser('ivan').status, 'error');
  assert.ok(gw.store.getUser('ivan').last_error);
});

test('deployment env overrides (portal host, base domain, custom secret)', async (t) => {
  const tmp = makeTmp();
  const docker = writeFakeDocker(path.join(tmp, 'docker'));
  const customSecret = 'another-secret-value-abcdefgh';
  const env = baseEnv(tmp, docker, {
    BASE_DOMAIN: 'example.org',
    PORTAL_HOST: 'portal.example.org',
    GATEWAY_AUTH_SECRET: customSecret,
    PORT_BASE: '34400',
    PORT_END: '34410',
  });
  const gw = createGateway({ env, onError: () => {} });
  const { port } = await gw.listen(0, '127.0.0.1');
  t.after(async () => {
    await gw.close();
    fs.rmSync(tmp, { recursive: true, force: true });
  });

  // old portal host is unknown now
  let r = await request(port, { host: PORTAL, path: '/' });
  assert.equal(r.status, 404);
  r = await request(port, { host: 'portal.example.org', path: '/' });
  assert.equal(r.status, 200);
  assert.match(r.body, /"portalHost":"portal.example.org"/);

  r = await portalPost(port, '/api/register', { name: 'zoe', password: 'zoepass1' }, { host: 'portal.example.org', origin: 'https://portal.example.org' });
  assert.equal(r.status, 201);
  assert.equal(r.json().status, 'pending');

  // cross-origin from old domain rejected
  r = await portalPost(port, '/api/login', { name: 'zoe', password: 'zoepass1' }, { host: 'portal.example.org', origin: ORIGIN });
  assert.equal(r.status, 403);

  // tenant host regex follows BASE_DOMAIN
  r = await request(port, { host: 'zoe.example.org', path: '/api/echo' });
  assert.equal(r.status, 401);
  r = await request(port, { host: 'zoe.suance.test', path: '/api/echo' });
  assert.equal(r.status, 404);

  r = await request(port, { host: REGISTRY, path: '/enabled' });
  assert.deepEqual(r.json(), ['portal.example.org']);
});

import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { createGateway } from '../lib/gateway.mjs';
import {
  makeTmp,
  baseEnv,
  writeFakeDocker,
  request,
  portalPost,
  startFakeTenant,
  runCli,
} from './helpers.mjs';

test('gateway path mode: /huawei portal + same-path tenant, no subdomains', async (t) => {
  const tmp = makeTmp();
  const docker = writeFakeDocker(path.join(tmp, 'docker'));
  const env = baseEnv(tmp, docker, {
    BASE_DOMAIN: 'portal.test',
    PORTAL_HOST: 'portal.test',
    PUBLIC_HOST: 'portal.test',
    PUBLIC_PREFIX: '/huawei',
    ORIGIN: 'https://portal.test',
    PORT_BASE: '34200',
    PORT_END: '34240',
  });
  const cli = await runCli(env, ['create-user', 'admin', 'adminpass', '--admin']);
  assert.equal(cli.code, 0, cli.stderr + cli.stdout);
  const gw = createGateway({ env, onError: () => {} });
  const { port } = await gw.listen(0, '127.0.0.1');
  const adminUser = gw.store.getUser('admin');
  assert.equal(Number(adminUser.tenant_port), 34200);
  const tenant = await startFakeTenant(Number(adminUser.tenant_port));
  t.after(async () => {
    await gw.close();
    await tenant.close();
    fs.rmSync(tmp, { recursive: true, force: true });
  });
  const origin = 'https://portal.test';

  let r = await request(port, { host: 'portal.test', path: '/huawei' });
  assert.equal(r.status, 302);
  assert.equal(r.headers.location, '/huawei/');

  r = await request(port, { host: 'portal.test', path: '/huawei/' });
  assert.equal(r.status, 200);
  assert.match(r.body, /id="loginForm"/);
  assert.match(r.body, /"basePath":"\/huawei\/"/);
  const scripts = [...r.body.matchAll(/<script>([\s\S]*?)<\/script>/g)].map((m) => m[1]);
  assert.ok(scripts.length >= 2);
  assert.doesNotThrow(() => new Function(scripts[scripts.length - 1]), 'portal inline script must compile');

  r = await request(port, { host: 'portal.test', path: '/huawei/api/me' });
  assert.equal(r.status, 401);

  r = await portalPost(port, '/huawei/api/login', { name: 'admin', password: 'adminpass' }, {
    host: 'portal.test',
    origin,
  });
  assert.equal(r.status, 200);
  const cookie = r.cookies().join('; ');
  assert.match(cookie, /^suance_session=/);
  assert.match(r.json().user.workspaceUrl, /^https:\/\/portal\.test\/huawei\/$/);

  r = await request(port, { host: 'portal.test', path: '/huawei/', headers: { cookie } });
  assert.equal(r.status, 200);
  assert.match(r.body, /tenant ok/);
  assert.equal(tenant.state.received.at(-1).url, '/');
  assert.equal(tenant.state.received.at(-1).headers.host, 'portal.test');
  assert.equal(tenant.state.received.at(-1).headers['x-suance-user'], 'admin');

  r = await request(port, { host: 'portal.test', path: '/huawei/api/state?x=1', headers: { cookie } });
  assert.equal(r.status, 200);
  const last = tenant.state.received.at(-1);
  assert.equal(last.url, '/api/state?x=1');
  assert.equal(last.headers.host, 'portal.test');

  r = await request(port, { host: 'portal.test', path: '/huawei/portal', headers: { cookie } });
  assert.equal(r.status, 200);
  assert.match(r.body, /id="adminPanel"/);

  r = await request(port, { host: 'portal.test', path: '/huawei/logout', headers: { cookie } });
  assert.equal(r.status, 302);
  assert.equal(r.headers.location, '/huawei/');
  assert.match((r.headers['set-cookie'] || []).join(';'), /Max-Age=0/);

  r = await request(port, { host: 'portal.test', path: '/huawei/' });
  assert.match(r.body, /id="loginForm"/);

  r = await request(port, { host: 'admin.portal.test', path: '/' });
  assert.equal(r.status, 404);
  r = await request(port, { host: 'admin.portal.test', path: '/huawei/', headers: { cookie } });
  assert.equal(r.status, 404);
});

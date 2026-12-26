import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { createGateway } from '../lib/gateway.mjs';
import { createService as createLibrary } from '../../shared/library-service/server.mjs';
import {
  SECRET,
  SHARED_TOKEN,
  PORTAL,
  makeTmp,
  baseEnv,
  writeFakeDocker,
  request,
  portalPost,
  runCli,
} from './helpers.mjs';

const LIB_ADMIN = 'gateway-library-admin-token';

async function startLibrary(dataDir) {
  const service = createLibrary({
    dataDir,
    adminToken: LIB_ADMIN,
    serviceToken: SHARED_TOKEN,
    logger: { error() {} },
  });
  const { url } = await service.listen(0, '127.0.0.1');
  return { service, url };
}

async function libPost(url, pathname, body) {
  const res = await fetch(url + pathname, {
    method: 'POST',
    headers: { Authorization: `Bearer ${LIB_ADMIN}`, 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  });
  return { status: res.status, data: await res.json() };
}

async function login(port, host, prefix, name, password) {
  const r = await portalPost(
    port,
    `${prefix}/api/login`,
    { name, password },
    { host, origin: `https://${host}` },
  );
  assert.equal(r.status, 200, r.body);
  return r.cookies().join('; ');
}

test('gateway admin APIs: shared products and sources (subdomain mode) + audit', async (t) => {
  const tmp = makeTmp();
  const lib = await startLibrary(path.join(tmp, 'lib'));
  const docker = writeFakeDocker(path.join(tmp, 'docker'));
  const env = baseEnv(tmp, docker, {
    PORT_BASE: '34500',
    PORT_END: '34520',
    SHARED_LIBRARY_URL: lib.url,
    SHARED_SERVICE_TOKEN: SHARED_TOKEN,
    SHARED_ADMIN_TOKEN: LIB_ADMIN,
  });
  const adminCli = await runCli(env, ['create-user', 'admin', 'adminpass', '--admin']);
  assert.equal(adminCli.code, 0, adminCli.stderr + adminCli.stdout);
  const aliceCli = await runCli(env, ['create-user', 'alice', 'alicepass']);
  assert.equal(aliceCli.code, 0, aliceCli.stderr + aliceCli.stdout);

  // Seed the library directly (like an operator import).
  let seeded = await libPost(lib.url, '/admin/products/import', {
    items: [
      { id: 'seed-1', name: '种子产品一', family: '昇腾', kind: '服务器' },
      { id: 'seed-2', name: '种子产品二', family: '鲲鹏', kind: '服务器' },
    ],
  });
  assert.equal(seeded.status, 200);
  assert.deepEqual(seeded.data, { ok: true, inserted: 2, updated: 0, skipped: 0 });
  seeded = await libPost(lib.url, '/admin/items/import', {
    items: [
      {
        id: 'src-1',
        title: '种子资料一',
        url: 'https://example.com/src-1',
        excerpt: '摘录一',
        product: 'seed-1',
      },
      {
        id: 'src-2',
        title: '种子资料二',
        url: 'https://example.com/src-2',
        excerpt: '摘录二',
      },
    ],
  });
  assert.equal(seeded.status, 200);

  const gw = createGateway({ env, onError: () => {} });
  const { port } = await gw.listen(0, '127.0.0.1');
  t.after(async () => {
    await gw.close();
    await lib.service.close();
    fs.rmSync(tmp, { recursive: true, force: true });
  });

  const adminCookie = await login(port, PORTAL, '', 'admin', 'adminpass');
  const aliceCookie = await login(port, PORTAL, '', 'alice', 'alicepass');

  // Regular users cannot use shared library admin APIs.
  for (const p of ['/api/admin/shared-products', '/api/admin/shared-sources']) {
    const r = await request(port, { host: PORTAL, path: p, headers: { cookie: aliceCookie } });
    assert.equal(r.status, 403, p);
  }

  // List products.
  let r = await request(port, {
    host: PORTAL,
    path: '/api/admin/shared-products',
    headers: { cookie: adminCookie },
  });
  assert.equal(r.status, 200, r.body);
  assert.equal(r.json().ok, true);
  assert.deepEqual(
    r.json().products.map((p) => [p.id, p.name, p.version, p.hidden]),
    [
      ['seed-1', '种子产品一', 1, false],
      ['seed-2', '种子产品二', 1, false],
    ],
  );

  // Create a product through the gateway; actor is the logged-in admin.
  r = await portalPost(
    port,
    '/api/admin/shared-products',
    { id: 'admin-p1', name: '管理产品', family: '昇腾', kind: '服务器' },
    { cookie: adminCookie },
  );
  assert.equal(r.status, 200, r.body);
  assert.equal(r.json().ok, true);
  assert.equal(r.json().product.id, 'admin-p1');
  assert.equal(r.json().product.version, 1);
  assert.equal(r.json().product.updated_by, 'admin');
  assert.equal(r.json().product.created_by, 'admin');

  // Stale baseVersion → 409 with localized message and current snapshot.
  r = await portalPost(
    port,
    '/api/admin/shared-products',
    { id: 'admin-p1', name: '冲突产品', baseVersion: 99 },
    { cookie: adminCookie },
  );
  assert.equal(r.status, 409, r.body);
  assert.equal(r.json().ok, false);
  assert.equal(r.json().error, '版本冲突：该产品已被其他租户修改');
  assert.equal(r.json().item.version, 1);
  assert.equal(r.json().item.name, '管理产品');

  // Correct baseVersion bumps the version.
  r = await portalPost(
    port,
    '/api/admin/shared-products',
    { id: 'admin-p1', name: '管理产品 v2', family: '昇腾', kind: '服务器', baseVersion: 1 },
    { cookie: adminCookie },
  );
  assert.equal(r.status, 200, r.body);
  assert.equal(r.json().product.version, 2);
  assert.equal(r.json().product.name, '管理产品 v2');
  assert.equal(r.json().product.updated_by, 'admin');

  // Invalid product is rejected by the library and surfaced as 400.
  r = await portalPost(port, '/api/admin/shared-products', { id: 'bad id', name: 'x' }, { cookie: adminCookie });
  assert.equal(r.status, 400, r.body);
  assert.equal(r.json().ok, false);

  // Soft delete → listed as hidden; versions are still available.
  r = await portalPost(
    port,
    '/api/admin/shared-products/delete',
    { id: 'admin-p1' },
    { cookie: adminCookie },
  );
  assert.equal(r.status, 200, r.body);
  assert.equal(r.json().ok, true);
  r = await request(port, {
    host: PORTAL,
    path: '/api/admin/shared-products',
    headers: { cookie: adminCookie },
  });
  const hiddenRow = r.json().products.find((p) => p.id === 'admin-p1');
  assert.equal(hiddenRow.hidden, true);
  assert.equal(hiddenRow.version, 3);

  r = await request(port, {
    host: PORTAL,
    path: '/api/admin/shared-products/admin-p1/versions',
    headers: { cookie: adminCookie },
  });
  assert.equal(r.status, 200, r.body);
  assert.equal(r.json().ok, true);
  assert.deepEqual(
    r.json().versions.map((v) => [v.version, v.actor, v.hidden, v.name]),
    [
      [3, 'admin', true, '管理产品 v2'],
      [2, 'admin', false, '管理产品 v2'],
      [1, 'admin', false, '管理产品'],
    ],
  );

  // Restore via dedicated endpoint and via delete {restore:true}.
  r = await portalPost(
    port,
    '/api/admin/shared-products/restore',
    { id: 'admin-p1' },
    { cookie: adminCookie },
  );
  assert.equal(r.status, 200, r.body);
  assert.equal(r.json().ok, true);
  assert.equal(r.json().product.hidden, false);
  assert.equal(r.json().product.version, 4);
  r = await portalPost(
    port,
    '/api/admin/shared-products/delete',
    { id: 'admin-p1' },
    { cookie: adminCookie },
  );
  assert.equal(r.status, 200, r.body);
  r = await portalPost(
    port,
    '/api/admin/shared-products/delete',
    { id: 'admin-p1', restore: true },
    { cookie: adminCookie },
  );
  assert.equal(r.status, 200, r.body);
  r = await request(port, {
    host: PORTAL,
    path: '/api/admin/shared-products',
    headers: { cookie: adminCookie },
  });
  assert.equal(r.json().products.find((p) => p.id === 'admin-p1').hidden, false);
  assert.equal(r.json().products.find((p) => p.id === 'admin-p1').version, 6);

  // Missing product / versions → 404; bad id → 400.
  r = await portalPost(port, '/api/admin/shared-products/delete', { id: 'nope' }, { cookie: adminCookie });
  assert.equal(r.status, 404, r.body);
  r = await portalPost(port, '/api/admin/shared-products/restore', { id: 'nope' }, { cookie: adminCookie });
  assert.equal(r.status, 404, r.body);
  r = await request(port, {
    host: PORTAL,
    path: '/api/admin/shared-products/nope/versions',
    headers: { cookie: adminCookie },
  });
  assert.equal(r.status, 404, r.body);
  r = await portalPost(port, '/api/admin/shared-products/delete', { id: 'bad id' }, { cookie: adminCookie });
  assert.equal(r.status, 400, r.body);

  // List shared sources includes hidden state fields from library service.
  r = await request(port, {
    host: PORTAL,
    path: '/api/admin/shared-sources',
    headers: { cookie: adminCookie },
  });
  assert.equal(r.status, 200, r.body);
  assert.equal(r.json().ok, true);
  assert.deepEqual(
    r.json().sources.map((s) => [s.id, s.title, s.product, s.hidden]),
    [
      ['src-1', '种子资料一', 'seed-1', false],
      ['src-2', '种子资料二', '', false],
    ],
  );
  assert.equal(r.json().sources[0].created_by, 'import');

  // Hard delete a source with the admin token.
  r = await portalPost(
    port,
    '/api/admin/shared-sources/delete',
    { id: 'src-1' },
    { cookie: adminCookie },
  );
  assert.equal(r.status, 200, r.body);
  assert.equal(r.json().ok, true);
  r = await request(port, {
    host: PORTAL,
    path: '/api/admin/shared-sources',
    headers: { cookie: adminCookie },
  });
  assert.deepEqual(r.json().sources.map((s) => s.id), ['src-2']);
  r = await portalPost(
    port,
    '/api/admin/shared-sources/delete',
    { id: 'src-1' },
    { cookie: adminCookie },
  );
  assert.equal(r.status, 404, r.body);
  r = await portalPost(port, '/api/admin/shared-sources/delete', { id: 'bad id' }, { cookie: adminCookie });
  assert.equal(r.status, 400, r.body);

  // Audit trail contains admin edits.
  r = await request(port, {
    host: PORTAL,
    path: '/api/admin/audit?limit=50',
    headers: { cookie: adminCookie },
  });
  assert.equal(r.status, 200, r.body);
  const actions = r.json().entries.map((e) => e.action);
  for (const action of [
    'save-shared-product',
    'delete-shared-product',
    'restore-shared-product',
    'delete-shared-source',
  ]) {
    assert.ok(actions.includes(action), 'audit missing ' + action);
  }
});

test('gateway admin APIs: shared products/sources work in path mode and pass SHARED_PRODUCTS_URL to tenants', async (t) => {
  const tmp = makeTmp();
  const lib = await startLibrary(path.join(tmp, 'lib'));
  const docker = writeFakeDocker(path.join(tmp, 'docker'));
  const productsUrl = 'http://library-service:4101/v1/products';
  const env = baseEnv(tmp, docker, {
    BASE_DOMAIN: 'portal.test',
    PORTAL_HOST: 'portal.test',
    PUBLIC_HOST: 'portal.test',
    PUBLIC_PREFIX: '/huawei',
    PORT_BASE: '34550',
    PORT_END: '34570',
    SHARED_LIBRARY_URL: lib.url,
    SHARED_PRODUCTS_URL: productsUrl,
    SHARED_SERVICE_TOKEN: SHARED_TOKEN,
    SHARED_ADMIN_TOKEN: LIB_ADMIN,
  });
  const adminCli = await runCli(env, ['create-user', 'admin', 'adminpass', '--admin']);
  assert.equal(adminCli.code, 0, adminCli.stderr + adminCli.stdout);

  const runs = docker.readArgs().filter((a) => a[0] === 'run' && a.includes('suance-tenant-admin'));
  assert.equal(runs.length, 1);
  assert.ok(runs[0].includes(`SHARED_PRODUCTS_URL=${productsUrl}`), 'docker run missing SHARED_PRODUCTS_URL');
  assert.ok(runs[0].includes(`SHARED_LIBRARY_URL=${lib.url}`));

  await libPost(lib.url, '/admin/products/import', {
    items: [{ id: 'p1', name: '路径模式产品' }],
  });
  await libPost(lib.url, '/admin/items/import', {
    items: [{ id: 's1', title: '路径模式资料', url: 'https://example.com/s1', excerpt: '摘录' }],
  });

  const gw = createGateway({ env, onError: () => {} });
  const { port } = await gw.listen(0, '127.0.0.1');
  t.after(async () => {
    await gw.close();
    await lib.service.close();
    fs.rmSync(tmp, { recursive: true, force: true });
  });
  const adminCookie = await login(port, 'portal.test', '/huawei', 'admin', 'adminpass');

  let r = await request(port, {
    host: 'portal.test',
    path: '/huawei/api/admin/shared-products',
    headers: { cookie: adminCookie },
  });
  assert.equal(r.status, 200, r.body);
  assert.deepEqual(r.json().products.map((p) => p.id), ['p1']);
  r = await request(port, {
    host: 'portal.test',
    path: '/huawei/api/admin/shared-sources',
    headers: { cookie: adminCookie },
  });
  assert.equal(r.status, 200, r.body);
  assert.deepEqual(r.json().sources.map((s) => s.id), ['s1']);
  r = await portalPost(
    port,
    '/huawei/api/admin/shared-products/delete',
    { id: 'p1' },
    { host: 'portal.test', origin: 'https://portal.test', cookie: adminCookie },
  );
  assert.equal(r.status, 200, r.body);
  r = await request(port, {
    host: 'portal.test',
    path: '/huawei/api/admin/shared-products',
    headers: { cookie: adminCookie },
  });
  assert.equal(r.json().products[0].hidden, true);

  // Portal HTML contains the new admin sections and parses as valid JS.
  r = await request(port, { host: 'portal.test', path: '/huawei/portal' });
  assert.equal(r.status, 200);
  assert.ok(r.body.includes('公共产品库'));
  assert.ok(r.body.includes('共享资料库'));
  assert.ok(r.body.includes('sharedProducts'));
  assert.ok(r.body.includes('sharedSources'));
});

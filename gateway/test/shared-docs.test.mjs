import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import http from 'node:http';
import { once } from 'node:events';
import { createGateway } from '../lib/gateway.mjs';
import {
  SECRET,
  makeTmp,
  baseEnv,
  writeFakeDocker,
  request,
  portalPost,
  runCli,
} from './helpers.mjs';

const ADMIN_TOKEN = 'shared-admin-token-for-tests';
const SERVICE_TOKEN = 'shared-service-token-for-tests';

function startFakeDocsService() {
  const requests = [];
  const docs = new Map();
  const server = http.createServer(async (req, res) => {
    const chunks = [];
    for await (const chunk of req) chunks.push(chunk);
    const raw = Buffer.concat(chunks).toString('utf8');
    const body = raw ? JSON.parse(raw) : null;
    const url = new URL(req.url || '/', 'http://docs.local');
    requests.push({
      method: req.method,
      path: url.pathname,
      search: url.search,
      authorization: req.headers.authorization,
      service: req.headers['x-suance-service'],
      body,
    });
    const json = (status, payload, headers = {}) => {
      const text = JSON.stringify(payload);
      res.writeHead(status, { 'Content-Type': 'application/json', ...headers });
      res.end(text);
    };
    if (url.pathname === '/admin/docs' && req.method === 'POST') {
      if (req.headers.authorization !== `Bearer ${ADMIN_TOKEN}`) return json(401, { error: 'unauthorized' });
      const now = new Date().toISOString();
      const existing = docs.get(body.id);
      const doc = {
        id: body.id,
        title: body.title,
        type: body.type || '工作稿',
        format: body.format || 'docx',
        deal: body.deal || '',
        version: existing ? existing.version + 1 : 1,
        updated: now,
        created: existing ? existing.created : now,
        shared: true,
        readOnly: true,
        body: body.body,
      };
      docs.set(doc.id, doc);
      return json(200, doc);
    }
    if (url.pathname.startsWith('/admin/docs/') && req.method === 'DELETE') {
      if (req.headers.authorization !== `Bearer ${ADMIN_TOKEN}`) return json(401, { error: 'unauthorized' });
      const id = decodeURIComponent(url.pathname.slice('/admin/docs/'.length));
      if (!docs.delete(id)) return json(404, { error: 'doc not found' });
      return json(200, { ok: true, id });
    }
    if (url.pathname === '/v1/docs' && req.method === 'GET') {
      if (req.headers['x-suance-service'] !== SERVICE_TOKEN) return json(401, { error: 'unauthorized' });
      const items = [...docs.values()];
      return json(200, { items, total: items.length });
    }
    return json(404, { error: 'not found' });
  });
  return new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', () => {
      resolve({
        url: `http://127.0.0.1:${server.address().port}`,
        requests,
        docs,
        close: () =>
          new Promise((done) => {
            server.close(() => done());
            if (typeof server.closeAllConnections === 'function') server.closeAllConnections();
          }),
      });
    });
  });
}

function startFakeTenant(port, docs) {
  const requests = [];
  const server = http.createServer((req, res) => {
    requests.push({ method: req.method, url: req.url, headers: req.headers });
    if (req.url === '/api/gateway/docs' && req.method === 'GET') {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ docs }));
      return;
    }
    res.writeHead(200, { 'Content-Type': 'text/html' });
    res.end('ok');
  });
  return new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(port, '127.0.0.1', () => {
      resolve({
        requests,
        close: () =>
          new Promise((done) => {
            server.close(() => done());
            if (typeof server.closeAllConnections === 'function') server.closeAllConnections();
          }),
      });
    });
  });
}

test('shared docs publishing + admin visibility and shared library management', async (t) => {
  const tmp = makeTmp();
  const docker = writeFakeDocker(path.join(tmp, 'docker'));
  const docsService = await startFakeDocsService();
  const env = baseEnv(tmp, docker, {
    BASE_DOMAIN: 'portal.test',
    PORTAL_HOST: 'portal.test',
    PUBLIC_HOST: 'portal.test',
    PUBLIC_PREFIX: '/huawei',
    PORT_BASE: '34300',
    PORT_END: '34320',
    SHARED_DOCS_ADMIN_URL: docsService.url,
    SHARED_ADMIN_TOKEN: ADMIN_TOKEN,
    SHARED_SERVICE_TOKEN: SERVICE_TOKEN,
  });
  const adminCli = await runCli(env, ['create-user', 'admin', 'adminpass', '--admin']);
  assert.equal(adminCli.code, 0, adminCli.stderr + adminCli.stdout);
  const aliceCli = await runCli(env, ['create-user', 'alice', 'alicepass']);
  assert.equal(aliceCli.code, 0, aliceCli.stderr + aliceCli.stdout);
  const gw = createGateway({ env, onError: () => {} });
  const { port } = await gw.listen(0, '127.0.0.1');
  const adminUser = gw.store.getUser('admin');
  const aliceUser = gw.store.getUser('alice');
  const aliceDocs = [
    {
      id: 'doc-1',
      title: '客户汇报稿',
      type: '汇报演示',
      format: 'pptx',
      version: 2,
      updated: '2026-12-24T10:00:00.000Z',
      body: '# 客户汇报\n正文',
    },
  ];
  const adminTenant = await startFakeTenant(Number(adminUser.tenant_port), []);
  const aliceTenant = await startFakeTenant(Number(aliceUser.tenant_port), aliceDocs);
  t.after(async () => {
    await gw.close();
    await adminTenant.close();
    await aliceTenant.close();
    await docsService.close();
    fs.rmSync(tmp, { recursive: true, force: true });
  });
  const origin = 'https://portal.test';

  const login = async (name, password) => {
    const r = await portalPost(port, '/huawei/api/login', { name, password }, { host: 'portal.test', origin });
    assert.equal(r.status, 200);
    return r.cookies().join('; ');
  };
  const aliceCookie = await login('alice', 'alicepass');
  const adminCookie = await login('admin', 'adminpass');

  // Publish alice's local doc through the gateway (audience: other tenants).
  const publishBody = {
    docId: 'doc-1',
    title: '客户汇报稿',
    type: '汇报演示',
    format: 'pptx',
    body: '# 客户汇报\n正文',
  };
  let r = await portalPost(port, '/huawei/_gateway/shared/publish', publishBody, {
    host: 'portal.test',
    origin,
    cookie: aliceCookie,
  });
  assert.equal(r.status, 200, r.body);
  assert.equal(r.json().ok, true);
  assert.equal(r.json().doc.id, 'share:alice:doc-1');
  assert.equal(docsService.requests.at(-1).method, 'POST');
  assert.equal(docsService.requests.at(-1).path, '/admin/docs');
  assert.equal(docsService.requests.at(-1).authorization, `Bearer ${ADMIN_TOKEN}`);
  assert.equal(docsService.requests.at(-1).body.id, 'share:alice:doc-1');
  assert.equal(docsService.requests.at(-1).body.deal, '');
  assert.equal(docsService.requests.at(-1).body.body, publishBody.body);

  // Publishing again updates the same shared document version.
  r = await portalPost(port, '/huawei/_gateway/shared/publish', { ...publishBody, body: '# 客户汇报\n更新' }, {
    host: 'portal.test',
    origin,
    cookie: aliceCookie,
  });
  assert.equal(r.status, 200, r.body);
  assert.equal(r.json().doc.version, 2);

  // Cross-site writes are rejected.
  r = await portalPost(port, '/huawei/_gateway/shared/publish', publishBody, {
    host: 'portal.test',
    origin: 'https://evil.test',
    cookie: aliceCookie,
  });
  assert.equal(r.status, 403);

  // Admin can see every tenant's local docs (including unshared docs).
  r = await request(port, {
    host: 'portal.test',
    path: '/huawei/api/admin/tenant-docs',
    headers: { cookie: adminCookie },
  });
  assert.equal(r.status, 200, r.body);
  const aliceEntry = r.json().users.find((u) => u.name === 'alice');
  assert.ok(aliceEntry);
  assert.equal(aliceEntry.docs.length, 1);
  assert.equal(aliceEntry.docs[0].id, 'doc-1');
  assert.equal(aliceEntry.docs[0].body, '# 客户汇报\n正文');
  assert.equal(aliceTenant.requests.at(-1).headers['x-suance-gateway'], SECRET);
  assert.equal(aliceTenant.requests.at(-1).headers['x-suance-user'], 'alice');

  // Regular users cannot access the admin listing.
  r = await request(port, {
    host: 'portal.test',
    path: '/huawei/api/admin/tenant-docs',
    headers: { cookie: aliceCookie },
  });
  assert.equal(r.status, 403);

  // Admin can list shared docs and delete one.
  r = await request(port, {
    host: 'portal.test',
    path: '/huawei/api/admin/shared-docs',
    headers: { cookie: adminCookie },
  });
  assert.equal(r.status, 200, r.body);
  assert.equal(r.json().docs.length, 1);
  assert.equal(r.json().docs[0].id, 'share:alice:doc-1');
  assert.equal(r.json().docs[0].body, '# 客户汇报\n更新');
  assert.equal(docsService.requests.findLast((x) => x.path === '/v1/docs').service, SERVICE_TOKEN);

  r = await portalPost(port, '/huawei/api/admin/shared-docs/delete', { id: 'share:alice:doc-1' }, {
    host: 'portal.test',
    origin,
    cookie: adminCookie,
  });
  assert.equal(r.status, 200, r.body);
  assert.equal(docsService.docs.size, 0);
});

import { test, before, after, beforeEach } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createService } from '../server.mjs'

const ADMIN = 'admin-token-for-tests'
const SERVICE = 'service-token-for-tests'

const tempDirs = []
function makeTempDir() {
  const dir = mkdtempSync(join(tmpdir(), 'library-service-test-'))
  tempDirs.push(dir)
  return dir
}

async function start(opts = {}) {
  const dataDir = opts.dataDir ?? makeTempDir()
  const service = createService({
    dataDir,
    adminToken: ADMIN,
    serviceToken: SERVICE,
    logger: { error() {} },
    ...opts,
  })
  const bound = await service.listen(0, '127.0.0.1')
  return { service, url: bound.url, dataDir }
}

let svc
let base
let dataDir

before(async () => {
  const started = await start()
  svc = started.service
  base = started.url
  dataDir = started.dataDir
})

after(async () => {
  await svc?.close()
  for (const dir of tempDirs) rmSync(dir, { recursive: true, force: true })
})

beforeEach(() => {
  svc.db.exec('DELETE FROM items')
})

function call(path, { method = 'GET', token, serviceToken, body, rawBody, headers = {} } = {}) {
  const h = { ...headers }
  if (token) h.Authorization = `Bearer ${token}`
  if (serviceToken) h['X-Suance-Service'] = serviceToken
  let payload
  if (rawBody !== undefined) payload = rawBody
  else if (body !== undefined) {
    payload = JSON.stringify(body)
    h['Content-Type'] = 'application/json'
  }
  return fetch(base + path, { method, headers: h, body: payload })
}

async function adminPost(body, headers = {}) {
  const res = await call('/admin/items', { method: 'POST', token: ADMIN, body, headers })
  return { status: res.status, data: await res.json() }
}

const validItem = (overrides = {}) => ({
  title: 'FusionServer 报价参考',
  edition: '2026 版',
  url: 'https://e.huawei.com/cn/products/servers',
  excerpt: 'FusionServer 2280 价格与配置说明',
  date: '2026-12-20',
  hash: 'abc123',
  tags: ['FusionServer', '报价'],
  ...overrides,
})

test('GET /healthz is open, no-store, and reports item count', async () => {
  const res = await call('/healthz')
  assert.equal(res.status, 200)
  assert.equal(res.headers.get('cache-control'), 'no-store')
  assert.match(res.headers.get('content-type'), /application\/json/)
  assert.deepEqual(await res.json(), { ok: true, service: 'library-service', items: 0, products: 0 })

  const post = await call('/healthz', { method: 'POST' })
  assert.equal(post.status, 405)
  assert.equal(post.headers.get('allow'), 'GET')
})

test('read endpoints require X-Suance-Service only when SERVICE_TOKEN is set', async () => {
  const noHeader = await call('/v1/items')
  assert.equal(noHeader.status, 401)
  assert.deepEqual(await noHeader.json(), { error: 'unauthorized' })

  const wrong = await call('/v1/items', { serviceToken: 'wrong' })
  assert.equal(wrong.status, 401)

  const ok = await call('/v1/items', { serviceToken: SERVICE })
  assert.equal(ok.status, 200)
  assert.deepEqual(await ok.json(), { items: [], total: 0 })

  const single = await call('/v1/items/nope', { serviceToken: SERVICE })
  assert.equal(single.status, 404)
  assert.deepEqual(await single.json(), { error: 'item not found' })

  const singleNoAuth = await call('/v1/items/nope')
  assert.equal(singleNoAuth.status, 401)
})

test('admin endpoints require a configured token and reject bad/missing credentials', async () => {
  const noToken = await call('/admin/items', { method: 'POST', body: validItem() })
  assert.equal(noToken.status, 401)
  assert.deepEqual(await noToken.json(), { error: 'unauthorized' })

  const wrong = await call('/admin/items', {
    method: 'POST',
    token: 'wrong-token',
    body: validItem(),
  })
  assert.equal(wrong.status, 401)

  const serviceOnly = await call('/admin/items', {
    method: 'POST',
    serviceToken: SERVICE,
    body: validItem(),
  })
  assert.equal(serviceOnly.status, 401)

  const viaHeader = await call('/admin/items', {
    method: 'POST',
    headers: { 'X-Admin-Token': ADMIN },
    body: validItem({ id: 'header-auth' }),
  })
  assert.equal(viaHeader.status, 200)
  assert.equal((await viaHeader.json()).id, 'header-auth')
})

test('admin disabled when ADMIN_TOKEN is empty: reads stay open, writes get 403', async () => {
  const open = await start({ adminToken: '', serviceToken: '' })
  try {
    const health = await fetch(`${open.url}/healthz`)
    assert.equal(health.status, 200)

    const list = await fetch(`${open.url}/v1/items`)
    assert.equal(list.status, 200)
    assert.deepEqual(await list.json(), { items: [], total: 0 })

    const post = await fetch(`${open.url}/admin/items`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(validItem()),
    })
    assert.equal(post.status, 403)
    assert.deepEqual(await post.json(), { error: 'admin disabled' })

    const del = await fetch(`${open.url}/admin/items/x`, { method: 'DELETE' })
    assert.equal(del.status, 403)
  } finally {
    await open.service.close()
  }
})

test('POST /admin/items creates, reads back, and returns the full item shape', async () => {
  const payload = validItem({ id: 'source-1' })
  const created = await adminPost(payload)
  assert.equal(created.status, 200)
  assert.equal(created.data.id, 'source-1')
  assert.equal(created.data.title, payload.title)
  assert.equal(created.data.edition, payload.edition)
  assert.equal(created.data.url, payload.url)
  assert.equal(created.data.excerpt, payload.excerpt)
  assert.equal(created.data.date, payload.date)
  assert.equal(created.data.hash, payload.hash)
  assert.deepEqual(created.data.tags, ['FusionServer', '报价'])
  assert.equal(created.data.version, 1)
  assert.equal(created.data.published, true)
  assert.ok(!Number.isNaN(Date.parse(created.data.created_at)))
  assert.equal(created.data.created_at, created.data.updated_at)

  const read = await call('/v1/items/source-1', { serviceToken: SERVICE })
  assert.equal(read.status, 200)
  assert.deepEqual(await read.json(), created.data)

  const list = await call('/v1/items', { serviceToken: SERVICE })
  assert.equal(list.status, 200)
  assert.deepEqual(await list.json(), { items: [created.data], total: 1 })

  const adminRead = await call('/admin/items/source-1', { token: ADMIN })
  assert.equal(adminRead.status, 200)
  assert.deepEqual(await adminRead.json(), created.data)

  // Auto id + optional fields default to empty values.
  const auto = await adminPost({ title: '无编号资料', url: 'https://example.com/a', excerpt: '摘要' })
  assert.equal(auto.status, 200)
  assert.match(auto.data.id, /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/)
  assert.equal(auto.data.edition, '')
  assert.equal(auto.data.date, '')
  assert.equal(auto.data.hash, '')
  assert.deepEqual(auto.data.tags, [])
  assert.equal(auto.data.version, 1)
})

test('search covers title, excerpt, url, tags case-insensitively; domain and paging work', async () => {
  await adminPost({
    id: 'a',
    title: 'Alpha Report',
    url: 'https://news.example.com/a',
    excerpt: 'Server pricing 中文说明',
    tags: ['GPU'],
  })
  await adminPost({
    id: 'b',
    title: 'Beta Guide',
    url: 'https://docs.vendor.org/b',
    excerpt: 'Storage benchmark results',
    tags: ['CPU'],
  })
  await adminPost({
    id: 'c',
    title: 'Gamma 中文标题',
    url: 'https://sub.example.com/c',
    excerpt: '其他说明',
    tags: ['报价'],
  })
  await adminPost({
    id: 'd',
    title: 'Über Café Guide',
    url: 'https://unicode.example.net/d',
    excerpt: 'unicode folding case',
    tags: [],
  })

  const search = async (params) => {
    const res = await call(`/v1/items?${params}`, { serviceToken: SERVICE })
    assert.equal(res.status, 200)
    const data = await res.json()
    return { total: data.total, ids: data.items.map((x) => x.id).sort() }
  }

  assert.deepEqual(await search('query=alpha'), { total: 1, ids: ['a'] })
  assert.deepEqual(await search('query=STORAGE'), { total: 1, ids: ['b'] })
  assert.deepEqual(await search('query=vendor.org'), { total: 1, ids: ['b'] })
  assert.deepEqual(await search('query=gpu'), { total: 1, ids: ['a'] })
  assert.deepEqual(await search('query=' + encodeURIComponent('中文')), { total: 2, ids: ['a', 'c'] })
  assert.deepEqual(await search('query=' + encodeURIComponent('ÜBER CAFÉ')), { total: 1, ids: ['d'] })
  assert.deepEqual(await search('query=does-not-exist'), { total: 0, ids: [] })
  assert.deepEqual(await search('query=' + encodeURIComponent("' OR 1=1 --")), { total: 0, ids: [] })
  assert.deepEqual(await search('query=' + encodeURIComponent('%')), { total: 0, ids: [] })

  assert.deepEqual(await search('domain=example.com'), { total: 2, ids: ['a', 'c'] })
  assert.deepEqual(await search('domain=vendor.org'), { total: 1, ids: ['b'] })
  assert.deepEqual(await search('domain=notexample.com'), { total: 0, ids: [] })
  assert.deepEqual(await search('query=server&domain=example.com'), { total: 1, ids: ['a'] })

  const p1 = await (await call('/v1/items?limit=2', { serviceToken: SERVICE })).json()
  assert.equal(p1.total, 4)
  assert.equal(p1.items.length, 2)
  const p2 = await (await call('/v1/items?limit=2&offset=2', { serviceToken: SERVICE })).json()
  assert.equal(p2.total, 4)
  assert.equal(p2.items.length, 2)
  assert.equal(new Set([...p1.items, ...p2.items].map((x) => x.id)).size, 4)

  const clamped = await (await call('/v1/items?limit=9999', { serviceToken: SERVICE })).json()
  assert.equal(clamped.items.length, 4)

  const badLimit = await call('/v1/items?limit=abc', { serviceToken: SERVICE })
  assert.equal(badLimit.status, 400)
  const badOffset = await call('/v1/items?offset=-1', { serviceToken: SERVICE })
  assert.equal(badOffset.status, 400)
})

test('upsert increments version, preserves created_at, and records audit history', async () => {
  const first = await adminPost(validItem({ id: 'upd-1', title: 'V1' }))
  assert.equal(first.data.version, 1)

  const second = await adminPost(
    validItem({ id: 'upd-1', title: 'V2', excerpt: '更新后的摘要', tags: 'a, b，c' }),
  )
  assert.equal(second.status, 200)
  assert.equal(second.data.version, 2)
  assert.equal(second.data.title, 'V2')
  assert.equal(second.data.excerpt, '更新后的摘要')
  assert.deepEqual(second.data.tags, ['a', 'b', 'c'])
  assert.equal(second.data.created_at, first.data.created_at)
  assert.ok(Date.parse(second.data.updated_at) >= Date.parse(first.data.updated_at))

  const list = await (await call('/v1/items', { serviceToken: SERVICE })).json()
  assert.equal(list.total, 1)
  assert.equal(list.items[0].version, 2)

  const versions = await call('/admin/items/upd-1/versions', { token: ADMIN })
  assert.equal(versions.status, 200)
  const body = await versions.json()
  assert.equal(body.id, 'upd-1')
  assert.equal(body.versions.length, 2)
  assert.equal(body.versions[0].version, 2)
  assert.equal(body.versions[0].title, 'V2')
  assert.equal(body.versions[0].actor, 'admin')
  assert.equal(body.versions[1].version, 1)
  assert.equal(body.versions[1].title, 'V1')

  const missing = await call('/admin/items/not-there/versions', { token: ADMIN })
  assert.equal(missing.status, 404)
})

test('validation rejects bad input and malformed JSON without leaking internals', async () => {
  const bad = async (body, expect = 400) => {
    const res = await adminPost(body)
    assert.equal(res.status, expect, JSON.stringify(body).slice(0, 120))
    assert.equal(typeof res.data.error, 'string')
    assert.ok(!('stack' in res.data))
  }

  await bad({ url: 'https://example.com', excerpt: 'x' })
  await bad({ title: 'x', excerpt: 'x' })
  await bad({ title: 'x', url: 'https://example.com' })
  await bad({ title: '   ', url: 'https://example.com', excerpt: 'x' })
  await bad({ title: 'x', url: 'https://example.com', excerpt: '   ' })
  await bad({ title: 123, url: 'https://example.com', excerpt: 'x' })
  await bad({ title: 'x', url: 'javascript:alert(1)', excerpt: 'x' })
  await bad({ title: 'x', url: 'ftp://example.com/a', excerpt: 'x' })
  await bad({ title: 'x', url: 'not a url', excerpt: 'x' })
  await bad({ title: 'x', url: 'https://exa mple.com/a', excerpt: 'x' })
  await bad({ title: 'x'.repeat(301), url: 'https://example.com', excerpt: 'x' })
  await bad({ title: 'x', edition: 'e'.repeat(201), url: 'https://example.com', excerpt: 'x' })
  await bad({ title: 'x', url: 'https://example.com/' + 'a'.repeat(2000), excerpt: 'x' })
  await bad({ title: 'x', url: 'https://example.com', excerpt: 'x'.repeat(200001) })
  await bad({ title: 'x', url: 'https://example.com', excerpt: 'x', hash: 'h'.repeat(129) })
  await bad({ title: 'x', url: 'https://example.com', excerpt: 'x', tags: 't'.repeat(1001) })
  await bad({ title: 'x', url: 'https://example.com', excerpt: 'x', tags: 42 })
  await bad({ id: 'bad id', title: 'x', url: 'https://example.com', excerpt: 'x' })
  await bad({ id: 'x'.repeat(101), title: 'x', url: 'https://example.com', excerpt: 'x' })

  // Boundary values that must be accepted.
  const okRes = await adminPost({
    id: 'limits-ok',
    title: 't'.repeat(300),
    url: 'https://example.com/' + 'u'.repeat(2000 - 'https://example.com/'.length),
    excerpt: 'e'.repeat(200000),
    hash: 'h'.repeat(128),
  })
  assert.equal(okRes.status, 200)
  assert.equal(okRes.data.excerpt.length, 200000)

  const malformed = await call('/admin/items', {
    method: 'POST',
    token: ADMIN,
    rawBody: '{"title":',
    headers: { 'Content-Type': 'application/json' },
  })
  assert.equal(malformed.status, 400)
  assert.deepEqual(await malformed.json(), { error: 'invalid JSON' })

  const arrayBody = await call('/admin/items', {
    method: 'POST',
    token: ADMIN,
    rawBody: '[]',
    headers: { 'Content-Type': 'application/json' },
  })
  assert.equal(arrayBody.status, 400)
  assert.deepEqual(await arrayBody.json(), { error: 'JSON body must be an object' })

  const tooBig = await call('/admin/items', {
    method: 'POST',
    token: ADMIN,
    rawBody: JSON.stringify({
      title: 'big',
      url: 'https://example.com',
      excerpt: 'a'.repeat(2 * 1024 * 1024 + 1024),
    }),
    headers: { 'Content-Type': 'application/json' },
  })
  assert.equal(tooBig.status, 413)
  assert.equal((await tooBig.json()).error, 'request body too large')
})

test('404/405 handling and JSON errors', async () => {
  const missing = await call('/does-not-exist')
  assert.equal(missing.status, 404)
  assert.deepEqual(await missing.json(), { error: 'not found' })
  assert.equal(missing.headers.get('cache-control'), 'no-store')

  const wrongMethod = await call('/admin/items', { method: 'PUT' })
  assert.equal(wrongMethod.status, 405)
  assert.equal(wrongMethod.headers.get('allow'), 'POST')

  const wrongReadMethod = await call('/v1/items/x', { method: 'PUT', serviceToken: SERVICE })
  assert.equal(wrongReadMethod.status, 405)
  assert.equal(wrongReadMethod.headers.get('allow'), 'GET, DELETE')

  const wrongVersionsMethod = await call('/admin/items/x/versions', { method: 'POST', token: ADMIN })
  assert.equal(wrongVersionsMethod.status, 405)
  assert.equal(wrongVersionsMethod.headers.get('allow'), 'GET')
})

test('DELETE /admin/items/:id removes the item and its history', async () => {
  await adminPost(validItem({ id: 'del-1' }))
  const noAuth = await call('/admin/items/del-1', { method: 'DELETE' })
  assert.equal(noAuth.status, 401)

  const del = await call('/admin/items/del-1', {
    method: 'DELETE',
    headers: { 'X-Admin-Token': ADMIN },
  })
  assert.equal(del.status, 200)
  assert.deepEqual(await del.json(), { ok: true, id: 'del-1' })

  const gone = await call('/v1/items/del-1', { serviceToken: SERVICE })
  assert.equal(gone.status, 404)
  assert.deepEqual(await gone.json(), { error: 'item not found' })

  const delAgain = await call('/admin/items/del-1', { method: 'DELETE', token: ADMIN })
  assert.equal(delAgain.status, 404)

  const versions = await call('/admin/items/del-1/versions', { token: ADMIN })
  assert.equal(versions.status, 404)

  const health = await (await call('/healthz')).json()
  assert.equal(health.items, 0)
})

test('internal errors return generic JSON without a stack trace', async () => {
  const broken = await start()
  try {
    broken.service.db.close()
    const res = await fetch(`${broken.url}/healthz`)
    assert.equal(res.status, 500)
    const data = await res.json()
    assert.deepEqual(data, { error: 'internal error' })
  } finally {
    await broken.service.close()
  }
})

test('data persists across a restart on the same DATA_DIR', async () => {
  await adminPost(validItem({ id: 'persist-1', title: '持久化条目' }))
  await svc.close()

  const restarted = await start({ dataDir })
  try {
    const health = await fetch(`${restarted.url}/healthz`)
    assert.deepEqual(await health.json(), { ok: true, service: 'library-service', items: 1, products: 0 })

    const res = await fetch(`${restarted.url}/v1/items/persist-1`, {
      headers: { 'X-Suance-Service': SERVICE },
    })
    assert.equal(res.status, 200)
    const item = await res.json()
    assert.equal(item.title, '持久化条目')
    assert.equal(item.version, 1)
  } finally {
    await restarted.service.close()
  }
})

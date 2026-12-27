import { test, before, after, beforeEach } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { createService } from '../server.mjs'

const ADMIN = 'admin-token-for-collab-tests'
const SERVICE = 'service-token-for-collab-tests'

const tempDirs = []
function makeTempDir() {
  const dir = mkdtempSync(join(tmpdir(), 'library-collab-test-'))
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

before(async () => {
  const started = await start()
  svc = started.service
  base = started.url
})

after(async () => {
  await svc?.close()
  for (const dir of tempDirs) rmSync(dir, { recursive: true, force: true })
})

beforeEach(() => {
  svc.db.exec('DELETE FROM items; DELETE FROM products;')
})

function call(path, { method = 'GET', token, serviceToken, actor, body, rawBody, headers = {} } = {}) {
  const h = { ...headers }
  if (token) h.Authorization = `Bearer ${token}`
  if (serviceToken) h['X-Suance-Service'] = serviceToken
  if (actor) h['X-Suance-User'] = actor
  let payload
  if (rawBody !== undefined) payload = rawBody
  else if (body !== undefined) {
    payload = JSON.stringify(body)
    h['Content-Type'] = 'application/json'
  }
  return fetch(base + path, { method, headers: h, body: payload })
}

const servicePost = (path, body, actor, extra = {}) =>
  call(path, { method: 'POST', serviceToken: SERVICE, actor, body, ...extra })

const validSource = (overrides = {}) => ({
  title: '共享资料标题',
  edition: '2026 版',
  url: 'https://example.com/doc-1',
  excerpt: '共享资料摘录',
  date: '2026-12-20',
  hash: 'h1',
  tags: ['算力'],
  product: 'ascend950dt',
  ...overrides,
})

const validProduct = (overrides = {}) => ({
  id: 'prod-1',
  name: 'Atlas 950 服务器',
  family: '昇腾',
  kind: '服务器',
  profile: 'rack',
  extra: { nested: true },
  ...overrides,
})

// ---------------- shared sources (collaborative) ----------------

test('POST /v1/items creates with actor metadata and updates by id with optimistic locking', async () => {
  const noAuth = await call('/v1/items', { method: 'POST', body: validSource() })
  assert.equal(noAuth.status, 401)

  const created = await servicePost('/v1/items', validSource({ id: 'src-1' }), 'alice')
  assert.equal(created.status, 200)
  const item = await created.json()
  assert.equal(item.id, 'src-1')
  assert.equal(item.version, 1)
  assert.equal(item.created_by, 'alice')
  assert.equal(item.updated_by, 'alice')
  assert.equal(item.product, 'ascend950dt')
  assert.equal(item.hidden, false)
  assert.deepEqual(item.tags, ['算力'])

  // baseVersion mismatch → 409 with current item snapshot, nothing written.
  const conflict = await servicePost(
    '/v1/items',
    validSource({ id: 'src-1', title: '旧版本覆盖', baseVersion: 9 }),
    'bob',
  )
  assert.equal(conflict.status, 409)
  const conflictBody = await conflict.json()
  assert.equal(conflictBody.error, 'version conflict')
  assert.equal(conflictBody.item.version, 1)
  assert.equal(conflictBody.item.updated_by, 'alice')

  const updated = await servicePost(
    '/v1/items',
    validSource({ title: '更新后的标题', product: 'atlas950', baseVersion: 1 }),
    'bob',
  )
  assert.equal(updated.status, 200)
  const item2 = await updated.json()
  assert.equal(item2.version, 2)
  assert.equal(item2.title, '更新后的标题')
  assert.equal(item2.product, 'atlas950')
  assert.equal(item2.created_by, 'alice')
  assert.equal(item2.updated_by, 'bob')
  assert.equal(item2.created_at, item.created_at)

  const versions = await call('/v1/items/src-1', { serviceToken: SERVICE })
  assert.equal((await versions.json()).updated_by, 'bob')

  const adminVersions = await (await call('/admin/items/src-1/versions', { token: ADMIN })).json()
  assert.deepEqual(
    adminVersions.versions.map((v) => [v.version, v.actor, v.product]),
    [
      [2, 'bob', 'atlas950'],
      [1, 'alice', 'ascend950dt'],
    ],
  )

  // Actor falls back to body.actor, then 'unknown'.
  const viaBody = await servicePost('/v1/items', validSource({ id: 'src-2', actor: 'carol' }), null)
  assert.equal((await viaBody.json()).updated_by, 'carol')
  const unknown = await servicePost('/v1/items', validSource({ id: 'src-3' }), null)
  assert.equal((await unknown.json()).updated_by, 'unknown')
})

test('POST /v1/items without id deduplicates by exact url and matches stored sources', async () => {
  const first = await (
    await servicePost('/v1/items', validSource({ title: '第一版' }), 'alice')
  ).json()
  assert.match(first.id, /^[0-9a-f-]{36}$/)
  assert.equal(first.version, 1)

  const second = await (
    await servicePost('/v1/items', validSource({ title: '第二版', excerpt: '更新' }), 'bob')
  ).json()
  assert.equal(second.id, first.id)
  assert.equal(second.version, 2)
  assert.equal(second.title, '第二版')
  assert.equal(second.updated_by, 'bob')

  // Explicit baseVersion is respected on URL lookup too.
  const conflict = await servicePost(
    '/v1/items',
    validSource({ title: '冲突', baseVersion: 1 }),
    'carol',
  )
  assert.equal(conflict.status, 409)
  assert.equal((await conflict.json()).item.version, 2)

  // Different URL creates a new item.
  const other = await (
    await servicePost('/v1/items', validSource({ url: 'https://example.com/doc-2' }), 'alice')
  ).json()
  assert.notEqual(other.id, first.id)
})

test('DELETE /v1/items/:id soft-deletes; includeHidden reveals; resaving same URL restores visibility', async () => {
  await servicePost('/v1/items', validSource({ id: 'hide-1', url: 'https://example.com/hide' }), 'alice')

  const missing = await call('/v1/items/nope', {
    method: 'DELETE',
    serviceToken: SERVICE,
    actor: 'bob',
  })
  assert.equal(missing.status, 404)
  assert.equal((await missing.json()).error, 'item not found')

  const del = await call('/v1/items/hide-1', {
    method: 'DELETE',
    serviceToken: SERVICE,
    actor: 'bob',
  })
  assert.equal(del.status, 200)
  assert.deepEqual(await del.json(), { ok: true, id: 'hide-1' })

  const hiddenItem = await (await call('/v1/items/hide-1', { serviceToken: SERVICE })).json()
  assert.equal(hiddenItem.hidden, true)
  assert.equal(hiddenItem.version, 2)
  assert.equal(hiddenItem.updated_by, 'bob')
  const versions = await (await call('/admin/items/hide-1/versions', { token: ADMIN })).json()
  assert.deepEqual(
    versions.versions.map((v) => [v.version, v.actor]),
    [
      [2, 'bob'],
      [1, 'alice'],
    ],
  )

  const list = await (await call('/v1/items', { serviceToken: SERVICE })).json()
  assert.deepEqual(list, { items: [], total: 0 })
  const withHidden = await (
    await call('/v1/items?includeHidden=1', { serviceToken: SERVICE })
  ).json()
  assert.equal(withHidden.total, 1)
  assert.equal(withHidden.items[0].id, 'hide-1')
  assert.equal(withHidden.items[0].hidden, true)

  // A hidden item is still readable by id (needed for admin/version inspection).
  assert.equal((await call('/v1/items/hide-1', { serviceToken: SERVICE })).status, 200)

  // Saving the same URL again updates the hidden row and makes it active again.
  const restored = await (
    await servicePost('/v1/items', validSource({ url: 'https://example.com/hide', title: '重新保存' }), 'carol')
  ).json()
  assert.equal(restored.id, 'hide-1')
  assert.equal(restored.hidden, false)
  assert.equal(restored.version, 3)
  const visible = await (await call('/v1/items', { serviceToken: SERVICE })).json()
  assert.equal(visible.total, 1)
  assert.equal(visible.items[0].title, '重新保存')

  // Admin hard delete remains available.
  const hard = await call('/admin/items/hide-1', { method: 'DELETE', token: ADMIN })
  assert.equal(hard.status, 200)
  assert.equal((await call('/v1/items/hide-1', { serviceToken: SERVICE })).status, 404)
})

test('concurrent collaborative source writes with the same baseVersion let exactly one win', async () => {
  await servicePost('/v1/items', validSource({ id: 'race-1' }), 'seed')
  const results = await Promise.all(
    Array.from({ length: 6 }, (_, i) =>
      servicePost(
        '/v1/items',
        validSource({ id: 'race-1', title: '并发 ' + i, baseVersion: 1 }),
        'tenant-' + i,
      ).then(async (r) => ({ status: r.status, body: await r.json() })),
    ),
  )
  const ok = results.filter((r) => r.status === 200)
  const conflicts = results.filter((r) => r.status === 409)
  assert.equal(ok.length, 1)
  assert.equal(conflicts.length, 5)
  assert.equal(ok[0].body.version, 2)
  assert.ok(conflicts.every((c) => c.body.error === 'version conflict' && c.body.item.version === 2))

  const list = await (await call('/v1/items?limit=500', { serviceToken: SERVICE })).json()
  assert.equal(list.total, 1)
  assert.equal(list.items[0].version, 2)
  const versions = await (await call('/admin/items/race-1/versions', { token: ADMIN })).json()
  assert.equal(versions.versions.length, 2)
})

test('POST /admin/items/import upserts by id with overwrite control and actor import', async () => {
  const noAuth = await call('/admin/items/import', {
    method: 'POST',
    body: { items: [validSource({ id: 'imp-1' })] },
  })
  assert.equal(noAuth.status, 401)

  const batch = [
    validSource({ id: 'imp-1', title: '导入一' }),
    validSource({ id: 'imp-2', title: '导入二', url: 'https://example.com/imp-2' }),
  ]
  const first = await call('/admin/items/import', { method: 'POST', token: ADMIN, body: { items: batch } })
  assert.equal(first.status, 200)
  assert.deepEqual(await first.json(), { ok: true, inserted: 2, updated: 0, skipped: 0 })

  const again = await call('/admin/items/import', { method: 'POST', token: ADMIN, body: { items: batch } })
  assert.deepEqual(await again.json(), { ok: true, inserted: 0, updated: 0, skipped: 2 })

  const overwrite = await call('/admin/items/import', {
    method: 'POST',
    token: ADMIN,
    body: { items: [validSource({ id: 'imp-1', title: '覆盖一' })], overwrite: true },
  })
  assert.deepEqual(await overwrite.json(), { ok: true, inserted: 0, updated: 1, skipped: 0 })
  const item = await (await call('/v1/items/imp-1', { serviceToken: SERVICE })).json()
  assert.equal(item.title, '覆盖一')
  assert.equal(item.version, 2)
  assert.equal(item.created_by, 'import')
  assert.equal(item.updated_by, 'import')
  const versions = await (await call('/admin/items/imp-1/versions', { token: ADMIN })).json()
  assert.equal(versions.versions[0].actor, 'import')

  const missingId = await call('/admin/items/import', {
    method: 'POST',
    token: ADMIN,
    body: { items: [validSource({ id: undefined })] },
  })
  assert.equal(missingId.status, 400)
  const badShape = await call('/admin/items/import', {
    method: 'POST',
    token: ADMIN,
    body: { items: 'nope' },
  })
  assert.equal(badShape.status, 400)
})

// ---------------- shared products ----------------

test('products: create, read, list, order, search and hidden filtering', async () => {
  const noAuth = await call('/v1/products')
  assert.equal(noAuth.status, 401)

  const empty = await (await call('/v1/products', { serviceToken: SERVICE })).json()
  assert.deepEqual(empty, { items: [], total: 0 })

  const p1res = await servicePost('/v1/products', validProduct({ id: 'prod-1', name: 'Atlas 950' }), 'alice')
  assert.equal(p1res.status, 200)
  const p1 = await p1res.json()
  assert.equal(p1.id, 'prod-1')
  assert.equal(p1.name, 'Atlas 950')
  assert.equal(p1.version, 1)
  assert.equal(p1.hidden, false)
  assert.equal(p1.created_by, 'alice')
  assert.equal(p1.updated_by, 'alice')
  assert.deepEqual(p1.extra, { nested: true })
  assert.equal('body' in p1, false)
  assert.ok(!Number.isNaN(Date.parse(p1.created_at)))
  assert.equal(p1.created_at, p1.updated_at)

  // Auto-generated id uses p-<uuid>; body.id fallback accepted in {product} form.
  const auto = await (
    await servicePost('/v1/products', validProduct({ id: undefined, name: 'Auto Product' }), 'bob')
  ).json()
  assert.match(auto.id, /^p-[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/)
  assert.equal(auto.created_by, 'bob')

  const wrap = await (
    await servicePost(
      '/v1/products',
      { product: { name: 'Wrapped Product', keywords: 'GPU 服务器' }, id: 'prod-wrap', baseVersion: 0 },
      'carol',
    )
  ).json()
  assert.equal(wrap.id, 'prod-wrap')
  assert.equal(wrap.version, 1)
  assert.equal(wrap.name, 'Wrapped Product')

  const hidden = await (
    await servicePost('/v1/products', validProduct({ id: 'prod-hidden', name: '隐藏产品', hidden: true }), 'dave')
  ).json()
  assert.equal(hidden.hidden, true)

  const list = await (await call('/v1/products', { serviceToken: SERVICE })).json()
  assert.deepEqual(
    list.items.map((x) => x.id),
    ['prod-1', auto.id, 'prod-wrap'],
  )
  assert.equal(list.total, 3)

  const withHidden = await (
    await call('/v1/products?includeHidden=1', { serviceToken: SERVICE })
  ).json()
  assert.deepEqual(
    withHidden.items.map((x) => x.id),
    ['prod-1', auto.id, 'prod-wrap', 'prod-hidden'],
  )
  assert.equal(withHidden.total, 4)

  const single = await call('/v1/products/prod-1', { serviceToken: SERVICE })
  assert.equal(single.status, 200)
  assert.deepEqual(await single.json(), p1)
  const missing = await call('/v1/products/nope', { serviceToken: SERVICE })
  assert.equal(missing.status, 404)
  assert.equal((await missing.json()).error, 'product not found')

  const search = async (q) => {
    const data = await (
      await call('/v1/products?query=' + encodeURIComponent(q), { serviceToken: SERVICE })
    ).json()
    return data.items.map((x) => x.id)
  }
  assert.deepEqual(await search('PROD-1'), ['prod-1'])
  assert.deepEqual(await search('wrapped'), ['prod-wrap'])
  assert.deepEqual(await search('gpu'), ['prod-wrap'])
  assert.deepEqual(await search('隐藏'), [])
  const hiddenSearch = await (
    await call('/v1/products?includeHidden=1&query=' + encodeURIComponent('隐藏'), {
      serviceToken: SERVICE,
    })
  ).json()
  assert.deepEqual(hiddenSearch.items.map((x) => x.id), ['prod-hidden'])
})

test('products: update with baseVersion/conflict, hidden transitions, soft delete/restore and versions', async () => {
  await servicePost('/v1/products', validProduct({ id: 'prod-1', name: 'V1' }), 'alice')

  const conflict = await servicePost(
    '/v1/products',
    validProduct({ id: 'prod-1', name: '冲突', baseVersion: 5 }),
    'bob',
  )
  assert.equal(conflict.status, 409)
  const conflictBody = await conflict.json()
  assert.equal(conflictBody.error, 'version conflict')
  assert.equal(conflictBody.item.version, 1)
  assert.equal(conflictBody.item.name, 'V1')

  const updated = await (
    await servicePost(
      '/v1/products',
      validProduct({ id: 'prod-1', name: 'V2', family: '昇腾', extra: { rev: 2 }, baseVersion: 1 }),
      'bob',
    )
  ).json()
  assert.equal(updated.version, 2)
  assert.equal(updated.name, 'V2')
  assert.deepEqual(updated.extra, { rev: 2 })
  assert.equal(updated.created_by, 'alice')
  assert.equal(updated.updated_by, 'bob')
  assert.equal(updated.hidden, false)

  // Hidden can be toggled through the product body; omitted on update it is preserved.
  const hidden = await (
    await servicePost('/v1/products', validProduct({ id: 'prod-1', name: 'V3', hidden: true, baseVersion: 2 }), 'carol')
  ).json()
  assert.equal(hidden.hidden, true)
  assert.equal(hidden.version, 3)
  const stillHidden = await (
    await servicePost('/v1/products', validProduct({ id: 'prod-1', name: 'V4', baseVersion: 3 }), 'dave')
  ).json()
  assert.equal(stillHidden.hidden, true)
  assert.equal(stillHidden.version, 4)
  const visibleAgain = await (
    await servicePost('/v1/products', validProduct({ id: 'prod-1', name: 'V5', hidden: false, baseVersion: 4 }), 'erin')
  ).json()
  assert.equal(visibleAgain.hidden, false)
  assert.equal(visibleAgain.version, 5)

  // Soft delete.
  const missingDelete = await call('/v1/products/nope', {
    method: 'DELETE',
    serviceToken: SERVICE,
    actor: 'bob',
  })
  assert.equal(missingDelete.status, 404)
  const del = await call('/v1/products/prod-1', {
    method: 'DELETE',
    serviceToken: SERVICE,
    actor: 'frank',
  })
  assert.equal(del.status, 200)
  assert.deepEqual(await del.json(), { ok: true, id: 'prod-1' })
  assert.equal((await (await call('/v1/products', { serviceToken: SERVICE })).json()).total, 0)
  const hiddenRow = await (await call('/v1/products/prod-1', { serviceToken: SERVICE })).json()
  assert.equal(hiddenRow.hidden, true)
  assert.equal(hiddenRow.version, 6)
  assert.equal(hiddenRow.updated_by, 'frank')

  // Restore (also supports body.actor when no header).
  const restore = await call('/v1/products/prod-1/restore', {
    method: 'POST',
    serviceToken: SERVICE,
    body: { actor: 'grace' },
  })
  assert.equal(restore.status, 200)
  const restored = await restore.json()
  assert.equal(restored.id, 'prod-1')
  assert.equal(restored.hidden, false)
  assert.equal(restored.version, 7)
  assert.equal(restored.updated_by, 'grace')

  const missingRestore = await call('/v1/products/nope/restore', {
    method: 'POST',
    serviceToken: SERVICE,
  })
  assert.equal(missingRestore.status, 404)

  // Versions: newest first, with actor, hidden flag and parsed product snapshot.
  const versionsRes = await call('/v1/products/prod-1/versions', { serviceToken: SERVICE })
  assert.equal(versionsRes.status, 200)
  const { versions } = await versionsRes.json()
  assert.equal(versions.length, 7)
  assert.equal(versions[0].version, 7)
  assert.equal(versions[0].actor, 'grace')
  assert.equal(versions[0].hidden, false)
  assert.equal(versions[0].name, 'V5')
  assert.equal(versions[0].product.id, 'prod-1')
  assert.equal(versions[0].product.name, 'V5')
  assert.equal('body' in versions[0].product, false)
  assert.equal(versions[1].version, 6)
  assert.equal(versions[1].hidden, true)
  assert.equal(versions[1].actor, 'frank')
  assert.equal(versions.at(-1).version, 1)
  assert.equal(versions.at(-1).actor, 'alice')

  const missingVersions = await call('/v1/products/nope/versions', { serviceToken: SERVICE })
  assert.equal(missingVersions.status, 404)

  // Rollback via POST using the old snapshot and the current baseVersion works.
  const oldSnapshot = versions.at(-1).product
  const rollback = await (
    await servicePost('/v1/products', { ...oldSnapshot, baseVersion: 7 }, 'alice')
  ).json()
  assert.equal(rollback.version, 8)
  assert.equal(rollback.name, 'V1')
})

test('products: auth accepts admin token on writes, rejects bad input and oversized bodies', async () => {
  // Admin token alone can write.
  const viaAdmin = await call('/v1/products', {
    method: 'POST',
    token: ADMIN,
    actor: 'admin',
    body: validProduct({ id: 'prod-admin', name: '管理员写入' }),
  })
  assert.equal(viaAdmin.status, 200)
  assert.equal((await viaAdmin.json()).updated_by, 'admin')

  const bad = async (body, status = 400) => {
    const res = await servicePost('/v1/products', body, 'tester')
    assert.equal(res.status, status, JSON.stringify(body).slice(0, 120))
    const data = await res.json()
    assert.equal(typeof data.error, 'string')
    assert.ok(!('stack' in data))
  }
  await bad({ id: 'bad id', name: 'x' })
  await bad({ id: 'ok-id' })
  await bad({ id: 'ok-id', name: '   ' })
  await bad({ id: 'ok-id', name: 'x'.repeat(301) })
  await bad({ id: 'ok-id', name: 'x', pad: 'a'.repeat(310000) })
  await bad({ product: 'not-an-object' })
  await bad({ id: 'ok-id', name: 'x', baseVersion: -1 })
  await bad({ id: 'ok-id', name: 'x', baseVersion: 'abc' })

  // Invalid id/name via import also rejected.
  const badImport = await call('/admin/products/import', {
    method: 'POST',
    token: ADMIN,
    body: { items: [{ name: 'no id' }] },
  })
  assert.equal(badImport.status, 400)
  const badImportName = await call('/admin/products/import', {
    method: 'POST',
    token: ADMIN,
    body: { items: [{ id: 'p-x' }] },
  })
  assert.equal(badImportName.status, 400)
})

test('POST /admin/products/import is idempotent, supports overwrite, and DELETE /admin/products/:id is hard', async () => {
  const noAuth = await call('/admin/products/import', {
    method: 'POST',
    body: { items: [validProduct()] },
  })
  assert.equal(noAuth.status, 401)

  const batch = [
    validProduct({ id: 'seed-1', name: '种子一' }),
    validProduct({ id: 'seed-2', name: '种子二' }),
  ]
  const first = await call('/admin/products/import', {
    method: 'POST',
    token: ADMIN,
    body: { items: batch },
  })
  assert.equal(first.status, 200)
  assert.deepEqual(await first.json(), { ok: true, inserted: 2, updated: 0, skipped: 0 })

  const again = await call('/admin/products/import', {
    method: 'POST',
    token: ADMIN,
    body: { items: batch },
  })
  assert.deepEqual(await again.json(), { ok: true, inserted: 0, updated: 0, skipped: 2 })
  const list = await (await call('/v1/products', { serviceToken: SERVICE })).json()
  assert.deepEqual(list.items.map((x) => x.id), ['seed-1', 'seed-2'])

  const overwrite = await call('/admin/products/import', {
    method: 'POST',
    token: ADMIN,
    body: {
      items: [
        validProduct({ id: 'seed-1', name: '种子一（修订）' }),
        validProduct({ id: 'seed-3', name: '种子三' }),
      ],
      overwrite: true,
    },
  })
  assert.deepEqual(await overwrite.json(), { ok: true, inserted: 1, updated: 1, skipped: 0 })
  const seed1 = await (await call('/v1/products/seed-1', { serviceToken: SERVICE })).json()
  assert.equal(seed1.name, '种子一（修订）')
  assert.equal(seed1.version, 2)
  assert.equal(seed1.created_by, 'import')
  assert.equal(seed1.updated_by, 'import')
  const versions = await (await call('/v1/products/seed-1/versions', { serviceToken: SERVICE })).json()
  assert.deepEqual(
    versions.versions.map((v) => [v.version, v.actor]),
    [
      [2, 'import'],
      [1, 'import'],
    ],
  )

  const health = await (await call('/healthz')).json()
  assert.equal(health.products, 3)
  assert.equal(health.items, 0)

  const del = await call('/admin/products/seed-2', { method: 'DELETE', token: ADMIN })
  assert.equal(del.status, 200)
  assert.deepEqual(await del.json(), { ok: true, id: 'seed-2' })
  assert.equal((await call('/v1/products/seed-2', { serviceToken: SERVICE })).status, 404)
  assert.equal((await call('/v1/products/seed-2/versions', { serviceToken: SERVICE })).status, 404)
  assert.equal((await call('/admin/products/seed-2', { method: 'DELETE', token: ADMIN })).status, 404)
})

test('concurrent product writes with the same baseVersion let exactly one win', async () => {
  await servicePost('/v1/products', validProduct({ id: 'race-p', name: '初始' }), 'seed')
  const results = await Promise.all(
    Array.from({ length: 6 }, (_, i) =>
      servicePost(
        '/v1/products',
        validProduct({ id: 'race-p', name: '并发 ' + i, baseVersion: 1 }),
        'tenant-' + i,
      ).then(async (r) => ({ status: r.status, body: await r.json() })),
    ),
  )
  const ok = results.filter((r) => r.status === 200)
  const conflicts = results.filter((r) => r.status === 409)
  assert.equal(ok.length, 1)
  assert.equal(conflicts.length, 5)
  assert.equal(ok[0].body.version, 2)
  assert.ok(conflicts.every((c) => c.body.error === 'version conflict' && c.body.item.version === 2))
  const versions = await (await call('/v1/products/race-p/versions', { serviceToken: SERVICE })).json()
  assert.equal(versions.versions.length, 2)
  assert.equal(versions.versions[0].version, 2)
})

// ---------------- migration ----------------

test('v1 database migrates in place, keeps rows, and gains collaborative columns', async () => {
  const dir = makeTempDir()
  const db = new DatabaseSync(join(dir, 'library.db'))
  db.exec(`
    PRAGMA user_version = 1;
    CREATE TABLE items (
      id TEXT PRIMARY KEY,
      title TEXT NOT NULL,
      edition TEXT NOT NULL DEFAULT '',
      url TEXT NOT NULL,
      excerpt TEXT NOT NULL,
      date TEXT NOT NULL DEFAULT '',
      hash TEXT NOT NULL DEFAULT '',
      tags TEXT NOT NULL DEFAULT '[]',
      version INTEGER NOT NULL DEFAULT 1,
      published INTEGER NOT NULL DEFAULT 1,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );
    CREATE TABLE item_versions (
      item_id TEXT NOT NULL,
      version INTEGER NOT NULL,
      title TEXT NOT NULL,
      edition TEXT NOT NULL DEFAULT '',
      url TEXT NOT NULL,
      excerpt TEXT NOT NULL,
      date TEXT NOT NULL DEFAULT '',
      hash TEXT NOT NULL DEFAULT '',
      tags TEXT NOT NULL DEFAULT '[]',
      published INTEGER NOT NULL DEFAULT 1,
      actor TEXT NOT NULL DEFAULT 'admin',
      created_at TEXT NOT NULL,
      PRIMARY KEY (item_id, version),
      FOREIGN KEY (item_id) REFERENCES items(id) ON DELETE CASCADE
    );
    CREATE INDEX idx_items_updated ON items(updated_at DESC);
    CREATE INDEX idx_item_versions_item ON item_versions(item_id);
    INSERT INTO items (id, title, edition, url, excerpt, date, hash, tags, version, published, created_at, updated_at)
      VALUES ('legacy-1', '旧条目', 'v1', 'https://legacy.example.com/a', '旧摘要', '2025-01-01', 'h', '["old"]', 1, 1, '2025-01-01T00:00:00.000Z', '2025-01-01T00:00:00.000Z');
    INSERT INTO item_versions (item_id, version, title, edition, url, excerpt, date, hash, tags, published, actor, created_at)
      VALUES ('legacy-1', 1, '旧条目', 'v1', 'https://legacy.example.com/a', '旧摘要', '2025-01-01', 'h', '["old"]', 1, 'admin', '2025-01-01T00:00:00.000Z');
  `)
  db.close()

  const migrated = await start({ dataDir: dir })
  try {
    assert.equal(migrated.service.db.prepare('PRAGMA user_version').get().user_version, 3)
    const list = await (
      await fetch(migrated.url + '/v1/items', {
        headers: { 'X-Suance-Service': SERVICE },
      })
    ).json()
    assert.equal(list.total, 1)
    assert.equal(list.items[0].id, 'legacy-1')
    assert.equal(list.items[0].hidden, false)
    assert.equal(list.items[0].updated_by, '')
    assert.equal(list.items[0].created_by, '')
    assert.equal(list.items[0].product, '')
    assert.equal(list.items[0].has_content, false)
    assert.equal(list.items[0].content_chars, 0)
    assert.equal('content' in list.items[0], false)

    const legacyFull = await (
      await fetch(migrated.url + '/v1/items/legacy-1?includeContent=1', {
        headers: { 'X-Suance-Service': SERVICE },
      })
    ).json()
    assert.equal(legacyFull.content, '')
    assert.equal(legacyFull.has_content, false)

    const write = await fetch(migrated.url + '/v1/items', {
      method: 'POST',
      headers: {
        'X-Suance-Service': SERVICE,
        'X-Suance-User': 'alice',
        'Content-Type': 'application/json',
      },
      body: JSON.stringify(validSource({ id: 'legacy-1', title: '迁移后更新', baseVersion: 1 })),
    })
    assert.equal(write.status, 200)
    const updated = await write.json()
    assert.equal(updated.version, 2)
    assert.equal(updated.updated_by, 'alice')
    assert.equal(updated.created_by, '')
    assert.equal(updated.title, '迁移后更新')

    const product = await fetch(migrated.url + '/v1/products', {
      method: 'POST',
      headers: {
        'X-Suance-Service': SERVICE,
        'X-Suance-User': 'alice',
        'Content-Type': 'application/json',
      },
      body: JSON.stringify(validProduct({ id: 'mig-prod', name: '迁移产品' })),
    })
    assert.equal(product.status, 200)
    assert.equal((await product.json()).id, 'mig-prod')
  } finally {
    await migrated.service.close()
  }
})

test('DELETE /v1/items/:id and /v1/products/:id honor optional baseVersion optimistic locking', async () => {
  // Shared sources: v1 -> v2, stale v1 delete conflicts, malformed version conflicts, current version deletes.
  await servicePost('/v1/items', validSource({ id: 'lock-src', url: 'https://example.com/lock-src' }), 'alice')
  const srcV2 = await (
    await servicePost(
      '/v1/items',
      validSource({ id: 'lock-src', url: 'https://example.com/lock-src', title: 'v2', baseVersion: 1 }),
      'bob',
    )
  ).json()
  assert.equal(srcV2.version, 2)

  const staleItemDelete = await call('/v1/items/lock-src', {
    method: 'DELETE',
    serviceToken: SERVICE,
    actor: 'carol',
    body: { baseVersion: 1 },
  })
  assert.equal(staleItemDelete.status, 409)
  const staleItemBody = await staleItemDelete.json()
  assert.equal(staleItemBody.error, 'version conflict')
  assert.equal(staleItemBody.item.id, 'lock-src')
  assert.equal(staleItemBody.item.version, 2)
  assert.equal(staleItemBody.item.hidden, false)
  const stillVisible = await (await call('/v1/items/lock-src', { serviceToken: SERVICE })).json()
  assert.equal(stillVisible.version, 2)
  assert.equal(stillVisible.hidden, false)

  const invalidItemDelete = await call('/v1/items/lock-src', {
    method: 'DELETE',
    serviceToken: SERVICE,
    actor: 'carol',
    body: { baseVersion: 'not-a-number' },
  })
  assert.equal(invalidItemDelete.status, 409)
  assert.equal((await invalidItemDelete.json()).item.version, 2)

  const currentItemDelete = await call('/v1/items/lock-src', {
    method: 'DELETE',
    serviceToken: SERVICE,
    actor: 'carol',
    body: { baseVersion: 2 },
  })
  assert.equal(currentItemDelete.status, 200)
  assert.deepEqual(await currentItemDelete.json(), { ok: true, id: 'lock-src' })
  const hiddenItem = await (await call('/v1/items/lock-src', { serviceToken: SERVICE })).json()
  assert.equal(hiddenItem.hidden, true)
  assert.equal(hiddenItem.version, 3)
  assert.equal(hiddenItem.updated_by, 'carol')
  const itemVersions = await (await call('/admin/items/lock-src/versions', { token: ADMIN })).json()
  assert.deepEqual(
    itemVersions.versions.slice(0, 2).map((v) => [v.version, v.actor]),
    [[3, 'carol'], [2, 'bob']],
  )

  const missingItemDelete = await call('/v1/items/nope', {
    method: 'DELETE',
    serviceToken: SERVICE,
    body: { baseVersion: 1 },
  })
  assert.equal(missingItemDelete.status, 404)

  // Compatibility: deleting without baseVersion still succeeds and soft-deletes.
  await servicePost('/v1/items', validSource({ id: 'compat-src', url: 'https://example.com/compat-src' }), 'alice')
  const compatDelete = await call('/v1/items/compat-src', {
    method: 'DELETE',
    serviceToken: SERVICE,
    actor: 'bob',
  })
  assert.equal(compatDelete.status, 200)
  assert.equal((await (await call('/v1/items/compat-src', { serviceToken: SERVICE })).json()).hidden, true)

  // Shared products: v1 -> v2, stale v1 delete conflicts, malformed version conflicts, current version deletes.
  await servicePost('/v1/products', validProduct({ id: 'lock-prod', name: 'V1' }), 'alice')
  const prodV2 = await (
    await servicePost(
      '/v1/products',
      validProduct({ id: 'lock-prod', name: 'V2', baseVersion: 1 }),
      'bob',
    )
  ).json()
  assert.equal(prodV2.version, 2)

  const staleProductDelete = await call('/v1/products/lock-prod', {
    method: 'DELETE',
    serviceToken: SERVICE,
    actor: 'carol',
    body: { baseVersion: 1 },
  })
  assert.equal(staleProductDelete.status, 409)
  const staleProductBody = await staleProductDelete.json()
  assert.equal(staleProductBody.error, 'version conflict')
  assert.equal(staleProductBody.item.id, 'lock-prod')
  assert.equal(staleProductBody.item.version, 2)
  assert.equal(staleProductBody.item.hidden, false)
  const stillVisibleProduct = await (
    await call('/v1/products/lock-prod', { serviceToken: SERVICE })
  ).json()
  assert.equal(stillVisibleProduct.version, 2)
  assert.equal(stillVisibleProduct.hidden, false)

  const invalidProductDelete = await call('/v1/products/lock-prod', {
    method: 'DELETE',
    serviceToken: SERVICE,
    actor: 'carol',
    body: { baseVersion: 'oops' },
  })
  assert.equal(invalidProductDelete.status, 409)
  assert.equal((await invalidProductDelete.json()).item.version, 2)

  const currentProductDelete = await call('/v1/products/lock-prod', {
    method: 'DELETE',
    serviceToken: SERVICE,
    actor: 'carol',
    body: { baseVersion: 2 },
  })
  assert.equal(currentProductDelete.status, 200)
  assert.deepEqual(await currentProductDelete.json(), { ok: true, id: 'lock-prod' })
  const hiddenProduct = await (
    await call('/v1/products/lock-prod', { serviceToken: SERVICE })
  ).json()
  assert.equal(hiddenProduct.hidden, true)
  assert.equal(hiddenProduct.version, 3)
  assert.equal(hiddenProduct.updated_by, 'carol')
  const productVersions = await (
    await call('/v1/products/lock-prod/versions', { serviceToken: SERVICE })
  ).json()
  assert.deepEqual(
    productVersions.versions.slice(0, 2).map((v) => [v.version, v.actor, v.hidden]),
    [[3, 'carol', true], [2, 'bob', false]],
  )

  const missingProductDelete = await call('/v1/products/nope', {
    method: 'DELETE',
    serviceToken: SERVICE,
    body: { baseVersion: 1 },
  })
  assert.equal(missingProductDelete.status, 404)
})

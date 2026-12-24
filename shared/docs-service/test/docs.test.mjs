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
  const dir = mkdtempSync(join(tmpdir(), 'docs-service-test-'))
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
  svc.db.exec('DELETE FROM docs')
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
  const res = await call('/admin/docs', { method: 'POST', token: ADMIN, body, headers })
  return { status: res.status, data: await res.json() }
}

const validDoc = (overrides = {}) => ({
  title: '汇报稿',
  type: '汇报演示',
  format: 'pptx',
  deal: 'deal-1',
  body: '# 标题\n\n正文内容',
  ...overrides,
})

test('GET /healthz is open, no-store, and reports doc count', async () => {
  const res = await call('/healthz')
  assert.equal(res.status, 200)
  assert.equal(res.headers.get('cache-control'), 'no-store')
  assert.match(res.headers.get('content-type'), /application\/json/)
  assert.deepEqual(await res.json(), { ok: true, service: 'docs-service', docs: 0 })

  const post = await call('/healthz', { method: 'POST' })
  assert.equal(post.status, 405)
  assert.equal(post.headers.get('allow'), 'GET')
})

test('read endpoints require X-Suance-Service only when SERVICE_TOKEN is set', async () => {
  const noHeader = await call('/v1/docs')
  assert.equal(noHeader.status, 401)
  assert.deepEqual(await noHeader.json(), { error: 'unauthorized' })

  const wrong = await call('/v1/docs', { serviceToken: 'wrong' })
  assert.equal(wrong.status, 401)

  const ok = await call('/v1/docs', { serviceToken: SERVICE })
  assert.equal(ok.status, 200)
  assert.deepEqual(await ok.json(), { items: [], total: 0 })

  const singleNoAuth = await call('/v1/docs/nope')
  assert.equal(singleNoAuth.status, 401)

  const single = await call('/v1/docs/nope', { serviceToken: SERVICE })
  assert.equal(single.status, 404)
  assert.deepEqual(await single.json(), { error: 'doc not found' })
})

test('admin endpoints require a configured token and reject bad/missing credentials', async () => {
  const noToken = await call('/admin/docs', { method: 'POST', body: validDoc() })
  assert.equal(noToken.status, 401)
  assert.deepEqual(await noToken.json(), { error: 'unauthorized' })

  const wrong = await call('/admin/docs', { method: 'POST', token: 'wrong', body: validDoc() })
  assert.equal(wrong.status, 401)

  const serviceOnly = await call('/admin/docs', {
    method: 'POST',
    serviceToken: SERVICE,
    body: validDoc(),
  })
  assert.equal(serviceOnly.status, 401)

  const viaHeader = await call('/admin/docs', {
    method: 'POST',
    headers: { 'X-Admin-Token': ADMIN },
    body: validDoc({ id: 'header-auth' }),
  })
  assert.equal(viaHeader.status, 200)
  assert.equal((await viaHeader.json()).id, 'header-auth')

  const versionsNoAuth = await call('/admin/docs/header-auth/versions')
  assert.equal(versionsNoAuth.status, 401)
})

test('admin disabled when ADMIN_TOKEN is empty: reads stay open, writes get 403', async () => {
  const open = await start({ adminToken: '', serviceToken: '' })
  try {
    const health = await fetch(`${open.url}/healthz`)
    assert.equal(health.status, 200)

    const list = await fetch(`${open.url}/v1/docs`)
    assert.equal(list.status, 200)
    assert.deepEqual(await list.json(), { items: [], total: 0 })

    const post = await fetch(`${open.url}/admin/docs`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(validDoc()),
    })
    assert.equal(post.status, 403)
    assert.deepEqual(await post.json(), { error: 'admin disabled' })

    const del = await fetch(`${open.url}/admin/docs/x`, { method: 'DELETE' })
    assert.equal(del.status, 403)
  } finally {
    await open.service.close()
  }
})

test('POST /admin/docs creates version 1 and reads back with body', async () => {
  const payload = validDoc({ id: 'shared:doc-1' })
  const created = await adminPost(payload)
  assert.equal(created.status, 200)
  assert.equal(created.data.id, 'shared:doc-1')
  assert.equal(created.data.title, payload.title)
  assert.equal(created.data.type, payload.type)
  assert.equal(created.data.format, payload.format)
  assert.equal(created.data.deal, payload.deal)
  assert.equal(created.data.body, payload.body)
  assert.equal(created.data.version, 1)
  assert.equal(created.data.shared, true)
  assert.equal(created.data.readOnly, true)
  assert.ok(!Number.isNaN(Date.parse(created.data.created)))
  assert.equal(created.data.created, created.data.updated)

  const read = await call('/v1/docs/shared%3Adoc-1', { serviceToken: SERVICE })
  assert.equal(read.status, 200)
  assert.deepEqual(await read.json(), created.data)

  const versions = await call('/admin/docs/shared%3Adoc-1/versions', { token: ADMIN })
  assert.equal(versions.status, 200)
  const vdata = await versions.json()
  assert.equal(vdata.id, 'shared:doc-1')
  assert.equal(vdata.current_version, 1)
  assert.equal(vdata.total, 1)
  assert.equal(vdata.versions.length, 1)
  assert.equal(vdata.versions[0].version, 1)
  assert.equal(vdata.versions[0].body, payload.body)

  // Auto id + defaults.
  const auto = await adminPost({ title: '自动编号', body: '正文' })
  assert.equal(auto.status, 200)
  assert.match(auto.data.id, /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/)
  assert.equal(auto.data.type, '工作稿')
  assert.equal(auto.data.format, 'docx')
  assert.equal(auto.data.deal, '')
  assert.equal(auto.data.version, 1)
})

test('GET /v1/docs returns includeBody (default 1), pagination, and read-only flags', async () => {
  await adminPost(validDoc({ id: 'd1', title: '文档一', body: 'BODY-1' }))
  await adminPost(validDoc({ id: 'd2', title: '文档二', body: 'BODY-2', type: 'Word 方案', format: 'docx' }))
  await adminPost(validDoc({ id: 'd3', title: '文档三', body: 'BODY-3', type: '工作稿', format: 'md', deal: '' }))

  const all = await (await call('/v1/docs', { serviceToken: SERVICE })).json()
  assert.equal(all.total, 3)
  assert.equal(all.items.length, 3)
  const byId = Object.fromEntries(all.items.map((x) => [x.id, x]))
  assert.equal(byId.d1.body, 'BODY-1')
  assert.equal(byId.d2.body, 'BODY-2')
  assert.equal(byId.d3.body, 'BODY-3')
  assert.equal(byId.d1.shared, true)
  assert.equal(byId.d1.readOnly, true)
  assert.equal(byId.d1.version, 1)

  const withBodies = await (await call('/v1/docs?includeBody=1', { serviceToken: SERVICE })).json()
  assert.equal(withBodies.items.length, 3)
  assert.ok(withBodies.items.every((x) => typeof x.body === 'string'))

  const metaOnly = await (await call('/v1/docs?includeBody=0', { serviceToken: SERVICE })).json()
  assert.equal(metaOnly.total, 3)
  assert.equal(metaOnly.items.length, 3)
  assert.ok(metaOnly.items.every((x) => !('body' in x)))
  assert.ok(metaOnly.items.every((x) => x.shared === true && x.readOnly === true))

  const page1 = await (await call('/v1/docs?limit=1', { serviceToken: SERVICE })).json()
  assert.equal(page1.total, 3)
  assert.equal(page1.items.length, 1)
  const page2 = await (await call('/v1/docs?limit=1&offset=1', { serviceToken: SERVICE })).json()
  assert.equal(page2.total, 3)
  assert.equal(page2.items.length, 1)
  assert.notEqual(page1.items[0].id, page2.items[0].id)
  const page3 = await (await call('/v1/docs?limit=1&offset=2', { serviceToken: SERVICE })).json()
  assert.equal(page3.items.length, 1)
  assert.equal(new Set([page1.items[0].id, page2.items[0].id, page3.items[0].id]).size, 3)

  const clamped = await (await call('/v1/docs?limit=9999', { serviceToken: SERVICE })).json()
  assert.equal(clamped.items.length, 3)

  const badLimit = await call('/v1/docs?limit=abc', { serviceToken: SERVICE })
  assert.equal(badLimit.status, 400)
  const badBodyFlag = await call('/v1/docs?includeBody=maybe', { serviceToken: SERVICE })
  assert.equal(badBodyFlag.status, 400)
})

test('updating appends versions; identical re-publish is a no-op; title-only change bumps', async () => {
  const first = await adminPost(validDoc({ id: 'hist-1', title: '标题一', body: '原始正文' }))
  assert.equal(first.data.version, 1)
  const createdAt = first.data.created

  const second = await adminPost(
    validDoc({ id: 'hist-1', title: '标题二', body: '修订正文', type: 'Word 方案', format: 'docx', deal: '' }),
  )
  assert.equal(second.status, 200)
  assert.equal(second.data.version, 2)
  assert.equal(second.data.title, '标题二')
  assert.equal(second.data.body, '修订正文')
  assert.equal(second.data.type, 'Word 方案')
  assert.equal(second.data.format, 'docx')
  assert.equal(second.data.deal, '')
  assert.equal(second.data.created, createdAt)
  assert.ok(Date.parse(second.data.updated) >= Date.parse(first.data.updated))

  const doc = await (await call('/v1/docs/hist-1', { serviceToken: SERVICE })).json()
  assert.equal(doc.version, 2)
  assert.equal(doc.body, '修订正文')

  // Exactly identical payload: no version bump, no new history row.
  const identical = await adminPost(
    validDoc({ id: 'hist-1', title: '标题二', body: '修订正文', type: 'Word 方案', format: 'docx', deal: '' }),
  )
  assert.equal(identical.status, 200)
  assert.equal(identical.data.version, 2)
  assert.equal(identical.data.body, '修订正文')

  const versions = await (await call('/admin/docs/hist-1/versions', { token: ADMIN })).json()
  assert.equal(versions.total, 2)
  assert.equal(versions.versions[0].version, 2)
  assert.equal(versions.versions[0].title, '标题二')
  assert.equal(versions.versions[0].body, '修订正文')
  assert.equal(versions.versions[0].type, 'Word 方案')
  assert.equal(versions.versions[0].format, 'docx')
  assert.equal(versions.versions[1].version, 1)
  assert.equal(versions.versions[1].title, '标题一')
  assert.equal(versions.versions[1].body, '原始正文')
  assert.equal(versions.versions[1].type, '汇报演示')
  assert.equal(versions.versions[1].format, 'pptx')

  // Same body, new title -> new version, optional fields preserved when omitted.
  const third = await adminPost({ id: 'hist-1', title: '标题三', body: '修订正文' })
  assert.equal(third.data.version, 3)
  assert.equal(third.data.type, 'Word 方案')
  assert.equal(third.data.format, 'docx')
  assert.equal(third.data.deal, '')

  const versions3 = await (await call('/admin/docs/hist-1/versions', { token: ADMIN })).json()
  assert.equal(versions3.total, 3)
  assert.equal(versions3.current_version, 3)
  assert.equal(versions3.versions.map((v) => v.version).join(','), '3,2,1')
})

test('validation rejects bad input, malformed JSON, oversized payloads', async () => {
  const bad = async (body) => {
    const res = await adminPost(body)
    assert.equal(res.status, 400, JSON.stringify(body).slice(0, 120))
    assert.equal(typeof res.data.error, 'string')
    assert.ok(!('stack' in res.data))
  }

  await bad({ body: '正文' })
  await bad({ title: '有标题' })
  await bad({ title: '   ', body: '正文' })
  await bad({ title: '有标题', body: '   ' })
  await bad({ title: 'x'.repeat(301), body: '正文' })
  await bad({ title: 123, body: '正文' })
  await bad({ title: '有标题', body: 456 })
  await bad({ title: '有标题', body: 'x'.repeat(300001) })
  await bad({ title: '有标题', body: '正文', type: 't'.repeat(101) })
  await bad({ title: '有标题', body: '正文', format: 'f'.repeat(41) })
  await bad({ title: '有标题', body: '正文', deal: 'd'.repeat(201) })
  await bad({ id: 'bad id', title: '有标题', body: '正文' })
  await bad({ id: 'bad/id', title: '有标题', body: '正文' })
  await bad({ id: 'x'.repeat(101), title: '有标题', body: '正文' })

  // Boundary: exactly 300k body chars, 300-char title are accepted.
  const ok = await adminPost({ id: 'limits-ok', title: 't'.repeat(300), body: 'b'.repeat(300000) })
  assert.equal(ok.status, 200)
  assert.equal(ok.data.body.length, 300000)
  assert.equal(ok.data.version, 1)

  const malformed = await call('/admin/docs', {
    method: 'POST',
    token: ADMIN,
    rawBody: '{"title":',
    headers: { 'Content-Type': 'application/json' },
  })
  assert.equal(malformed.status, 400)
  assert.deepEqual(await malformed.json(), { error: 'invalid JSON' })

  const arrayBody = await call('/admin/docs', {
    method: 'POST',
    token: ADMIN,
    rawBody: '[]',
    headers: { 'Content-Type': 'application/json' },
  })
  assert.equal(arrayBody.status, 400)
  assert.deepEqual(await arrayBody.json(), { error: 'JSON body must be an object' })

  const tooBig = await call('/admin/docs', {
    method: 'POST',
    token: ADMIN,
    rawBody: JSON.stringify({ title: 'big', body: 'a'.repeat(1100000) }),
    headers: { 'Content-Type': 'application/json' },
  })
  assert.equal(tooBig.status, 413)
  assert.equal((await tooBig.json()).error, 'request body too large')
})

test('404/405 handling', async () => {
  const missing = await call('/does-not-exist')
  assert.equal(missing.status, 404)
  assert.deepEqual(await missing.json(), { error: 'not found' })
  assert.equal(missing.headers.get('cache-control'), 'no-store')

  const wrongPost = await call('/admin/docs', { method: 'PUT' })
  assert.equal(wrongPost.status, 405)
  assert.equal(wrongPost.headers.get('allow'), 'POST')

  const wrongDelete = await call('/admin/docs/x', { method: 'GET', token: ADMIN })
  assert.equal(wrongDelete.status, 405)
  assert.equal(wrongDelete.headers.get('allow'), 'DELETE')

  const wrongRead = await call('/v1/docs/x', { method: 'DELETE', serviceToken: SERVICE })
  assert.equal(wrongRead.status, 405)
  assert.equal(wrongRead.headers.get('allow'), 'GET')

  const wrongVersions = await call('/admin/docs/x/versions', { method: 'POST', token: ADMIN })
  assert.equal(wrongVersions.status, 405)
  assert.equal(wrongVersions.headers.get('allow'), 'GET')
})

test('DELETE /admin/docs/:id removes doc and versions; id can be reused from version 1', async () => {
  await adminPost(validDoc({ id: 'del-1', body: 'v1' }))
  await adminPost(validDoc({ id: 'del-1', body: 'v2' }))
  assert.equal(svc.db.prepare('SELECT COUNT(*) AS n FROM doc_versions WHERE doc_id = ?').get('del-1').n, 2)

  const noAuth = await call('/admin/docs/del-1', { method: 'DELETE' })
  assert.equal(noAuth.status, 401)

  const del = await call('/admin/docs/del-1', {
    method: 'DELETE',
    headers: { 'X-Admin-Token': ADMIN },
  })
  assert.equal(del.status, 200)
  assert.deepEqual(await del.json(), { ok: true, id: 'del-1' })

  const gone = await call('/v1/docs/del-1', { serviceToken: SERVICE })
  assert.equal(gone.status, 404)
  assert.deepEqual(await gone.json(), { error: 'doc not found' })

  const versions = await call('/admin/docs/del-1/versions', { token: ADMIN })
  assert.equal(versions.status, 404)

  assert.equal(svc.db.prepare('SELECT COUNT(*) AS n FROM doc_versions WHERE doc_id = ?').get('del-1').n, 0)

  const delAgain = await call('/admin/docs/del-1', { method: 'DELETE', token: ADMIN })
  assert.equal(delAgain.status, 404)

  const recreated = await adminPost(validDoc({ id: 'del-1', title: '重建', body: 'new' }))
  assert.equal(recreated.data.version, 1)
  assert.equal(recreated.data.title, '重建')
})

test('internal errors return generic JSON without a stack trace', async () => {
  const broken = await start()
  try {
    broken.service.db.close()
    const res = await fetch(`${broken.url}/healthz`)
    assert.equal(res.status, 500)
    assert.deepEqual(await res.json(), { error: 'internal error' })
  } finally {
    await broken.service.close()
  }
})

test('data persists across a restart on the same DATA_DIR', async () => {
  await adminPost(validDoc({ id: 'persist-1', title: '持久化文档', body: '持久正文' }))
  await adminPost(validDoc({ id: 'persist-1', title: '持久化文档', body: '更新后的正文' }))
  await svc.close()

  const restarted = await start({ dataDir })
  try {
    const health = await fetch(`${restarted.url}/healthz`)
    assert.deepEqual(await health.json(), { ok: true, service: 'docs-service', docs: 1 })

    const res = await fetch(`${restarted.url}/v1/docs/persist-1`, {
      headers: { 'X-Suance-Service': SERVICE },
    })
    assert.equal(res.status, 200)
    const doc = await res.json()
    assert.equal(doc.title, '持久化文档')
    assert.equal(doc.version, 2)
    assert.equal(doc.body, '更新后的正文')

    const versions = await fetch(`${restarted.url}/admin/docs/persist-1/versions`, {
      headers: { Authorization: `Bearer ${ADMIN}` },
    })
    const vdata = await versions.json()
    assert.equal(vdata.total, 2)
  } finally {
    await restarted.service.close()
  }
})

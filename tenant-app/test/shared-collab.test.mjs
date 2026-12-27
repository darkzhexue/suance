import test from 'node:test'
import assert from 'node:assert/strict'
import { createServer } from 'node:http'
import { spawn } from 'node:child_process'
import { once } from 'node:events'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { randomUUID } from 'node:crypto'
import { DatabaseSync } from 'node:sqlite'
import { createService as createLibraryService } from '../../shared/library-service/server.mjs'
import { createSharedFeed } from '../lib/shared.mjs'

const LIB_ADMIN = 'collab-lib-admin-token'
const SERVICE_TOKEN = 'collab-service-token'

async function freePort() {
  const srv = createServer().listen(0, '127.0.0.1')
  await once(srv, 'listening')
  const port = srv.address().port
  await new Promise((resolve) => srv.close(resolve))
  return port
}

const seedProduct = (id, name, extra = {}) => ({
  id,
  name,
  family: '昇腾',
  vendor: '华为',
  section: '技术规格',
  kind: '服务器',
  profile: 'rack',
  u: 2,
  sockets: 2,
  cpu: '鲲鹏 920',
  memory: 'DDR5 16 槽',
  ram: ['DDR5/32'],
  drives: ['8×2.5 英寸 SAS/SATA/8'],
  cores: [64],
  sizes: [],
  aliases: [],
  date: '2026-12-20',
  url: 'https://e.huawei.com/cn/products/servers/' + id,
  whitepaper: '',
  status: 'spec',
  ...extra,
})

test('协作模式 · 共享产品/资料读写、版本冲突、软删除与对话工具', { timeout: 45000 }, async (t) => {
  const dir = await mkdtemp(join(tmpdir(), 'shared-collab-'))
  const libDir = await mkdtemp(join(tmpdir(), 'shared-collab-lib-'))
  const lib = createLibraryService({
    dataDir: libDir,
    adminToken: LIB_ADMIN,
    serviceToken: SERVICE_TOKEN,
    logger: { error() {} },
  })
  const { url: libUrl } = await lib.listen(0, '127.0.0.1')
  const libAdmin = async (path, body) => {
    const res = await fetch(libUrl + path, {
      method: 'POST',
      headers: { Authorization: 'Bearer ' + LIB_ADMIN, 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    })
    const data = await res.json()
    assert.equal(res.status, 200, JSON.stringify(data).slice(0, 300))
    return data
  }
  const libService = async (path, body, actor = 'other-tenant') => {
    const res = await fetch(libUrl + path, {
      method: body === undefined ? 'GET' : 'POST',
      headers: {
        'X-Suance-Service': SERVICE_TOKEN,
        'X-Suance-User': actor,
        ...(body === undefined ? {} : { 'Content-Type': 'application/json' }),
      },
      body: body === undefined ? undefined : JSON.stringify(body),
    })
    return { status: res.status, data: await res.json() }
  }

  const seedUrl = 'https://github.com/example/seed-source'
  await libAdmin('/admin/products/import', {
    items: [
      seedProduct('p1', '共享产品一'),
      seedProduct('p2', '共享产品二'),
      seedProduct('p3', '共享产品三'),
      seedProduct('p-hidden', '隐藏产品', { hidden: true }),
    ],
  })
  await libAdmin('/admin/items/import', {
    items: [
      {
        id: 's-seed',
        title: '共享种子资料',
        url: seedUrl,
        excerpt: '初始共享摘录',
        product: 'p1',
      },
    ],
  })

  // Fake OpenAI-compatible model endpoint driving save_source + library_search.
  const wire = []
  const collabContent = '# 协作对话资料\n\n| 指标 | 数值 |\n|---|---|\n| tokens | 950 |\n\n- 正文唯一词 COLLAB-BODY-TOKEN-8\n'
  const scripts = [
    {
      tool: 'save_source',
      args: {
        title: '协作对话资料',
        url: 'https://github.com/example/studio-source',
        excerpt: '来自对话的共享摘录 950 tokens',
        content: collabContent,
        edition: '2026-12-20',
        product: 'p1',
      },
    },
    { tool: 'library_search', args: { query: '协作对话' } },
    { text: '已保存到共享资料库' },
  ]
  const model = createServer(async (req, res) => {
    let raw = ''
    for await (const part of req) raw += part
    const body = JSON.parse(raw)
    wire.push(body)
    const next = scripts.shift() || { text: '完成' }
    res.writeHead(200, { 'Content-Type': 'text/event-stream' })
    const send = (delta, finish_reason) =>
      res.write('data: ' + JSON.stringify({ choices: [{ delta, finish_reason }] }) + '\n\n')
    if (next.tool) {
      send(
        {
          tool_calls: [
            {
              index: 0,
              id: 'call_' + wire.length,
              function: { name: next.tool, arguments: JSON.stringify(next.args) },
            },
          ],
        },
        'tool_calls',
      )
    } else {
      send({ content: next.text }, 'stop')
    }
    res.end('data: [DONE]\n\n')
  })
  model.listen(0, '127.0.0.1')
  await once(model, 'listening')

  const port = await freePort()
  const base = 'http://127.0.0.1:' + port + '/api/'
  const proc = spawn(process.execPath, ['server.mjs'], {
    windowsHide: true,
    env: {
      ...process.env,
      NODE_ENV: 'development',
      APP_PASSWORD: '',
      APP_PASSWORD_HASHES: '',
      STUDIO_TEST: '1',
      DATA_DIR: dir,
      PORT: String(port),
      HOST: '127.0.0.1',
      GATEWAY_AUTH_SECRET: '',
      TENANT_USER: 'alice',
      SHARED_LIBRARY_URL: libUrl + '/v1/items',
      SHARED_PRODUCTS_URL: libUrl + '/v1/products',
      SHARED_SERVICE_TOKEN: SERVICE_TOKEN,
      DEEPSEEK_BASE_URL: 'http://127.0.0.1:' + model.address().port,
      DEEPSEEK_MODEL: 'deepseek-flash',
      DEEPSEEK_API_KEY: randomUUID(),
      DEEPSEEK_MODEL_PROFILES: '',
      DEEPSEEK_GATEWAY_THINKING: '',
      BRAVE_SEARCH_API_KEY: '',
    },
  })
  let stderr = ''
  proc.stderr.on('data', (d) => (stderr += d.toString()))
  await Promise.race([
    once(proc.stdout, 'data'),
    once(proc, 'exit').then((code) => {
      throw Error('启动失败 (' + code + ')：' + stderr.slice(0, 500))
    }),
  ])
  t.after(async () => {
    if (proc.exitCode === null) {
      const exited = once(proc, 'exit')
      proc.kill()
      await exited
    }
    model.closeAllConnections()
    model.close()
    await lib.close()
    await rm(dir, { recursive: true, force: true, maxRetries: 3 })
    await rm(libDir, { recursive: true, force: true, maxRetries: 3 })
  })

  const api = async (path, body) => {
    const r = await fetch(base + path, {
      headers: {
        'X-Compute': '1',
        ...(body === undefined ? {} : { 'Content-Type': 'application/json' }),
      },
      method: body === undefined ? 'GET' : 'POST',
      body: body === undefined ? undefined : JSON.stringify(body),
    })
    return { status: r.status, data: await r.json() }
  }
  const ok = async (path, body) => {
    const r = await api(path, body)
    assert.equal(r.status, 200, JSON.stringify(r.data).slice(0, 300))
    return r.data
  }
  const done = async (id) => {
    const r = await (await fetch(base + 'studio/watch/' + id)).text()
    return JSON.parse(r.trim().split('\n').at(-1).slice(6)).v
  }

  // ---- 1. state uses shared catalog + shared sources ----
  const initial = await ok('state')
  assert.deepEqual(
    initial.products.map((p) => p.id),
    ['p1', 'p2', 'p3'],
    'shared products drive catalog; hidden product excluded',
  )
  for (const p of initial.products) {
    assert.equal(p.version, 1)
    assert.equal(p.updated_by, 'import')
    assert.ok(p.updated_at)
    assert.equal(p.family, '昇腾')
  }
  const seedSource = initial.sources.find((s) => s.url === seedUrl)
  assert.ok(seedSource)
  assert.equal(seedSource.id, 'shared:src:s-seed')
  assert.equal(seedSource.sharedId, 's-seed')
  assert.equal(seedSource.shared, true)
  assert.equal(seedSource.readOnly, false)
  assert.equal(seedSource.version, 1)
  assert.equal(seedSource.updated_by, 'import')
  assert.equal(seedSource.product, 'p1')

  // ---- 2. collaborative source save / list (state) / conflict / delete ----
  const newUrl = 'https://github.com/example/new-source'
  const createdSource = await ok('save/sources', {
    title: '新增共享资料',
    url: newUrl,
    excerpt: '新增共享摘录',
    edition: '2026 版',
    hash: 'h-new',
    product: 'p1',
  })
  assert.equal(createdSource.shared, true)
  assert.equal(createdSource.version, 1)
  assert.equal(createdSource.updated_by, 'alice')
  assert.equal(createdSource.created_by, 'alice')
  assert.match(createdSource.date, /^\d{4}-\d{2}-\d{2}$/)
  const newLibId = createdSource.id
  assert.ok(newLibId)

  let state = await ok('state')
  let newSource = state.sources.find((s) => s.url === newUrl)
  assert.ok(newSource, 'new shared source appears in state')
  assert.equal(newSource.id, 'shared:src:' + newLibId)
  assert.equal(newSource.shared, true)
  assert.equal(newSource.readOnly, false)
  assert.equal(newSource.version, 1)
  assert.equal(newSource.updated_by, 'alice')
  assert.equal(newSource.product, 'p1')

  // Updating by normalized shared id (shared:src:...) targets the library id.
  const updatedSeed = await ok('save/sources', {
    id: 'shared:src:s-seed',
    version: 1,
    title: '共享种子资料（已修订）',
    url: seedUrl,
    excerpt: '修订摘录',
    product: 'p2',
  })
  assert.equal(updatedSeed.id, 's-seed')
  assert.equal(updatedSeed.version, 2)
  assert.equal(updatedSeed.updated_by, 'alice')
  state = await ok('state')
  const seedAfter = state.sources.find((s) => s.url === seedUrl)
  assert.equal(seedAfter.title, '共享种子资料（已修订）')
  assert.equal(seedAfter.version, 2)
  assert.equal(seedAfter.product, 'p2')

  // Stale baseVersion → 409 conflict.
  const conflict = await api('save/sources', {
    id: 's-seed',
    version: 1,
    title: '过期写入',
    url: seedUrl,
    excerpt: '不应写入',
  })
  assert.equal(conflict.status, 409)
  assert.match(conflict.data.error, /版本冲突/)

  // Delete: soft-hides in library and disappears from state; stale client version conflicts.
  const newSourceV2 = await libService(
    '/v1/items',
    {
      id: newLibId,
      title: '新增共享资料（v2）',
      url: newUrl,
      excerpt: '其他租户更新后的摘录',
      baseVersion: 1,
    },
    'bob',
  )
  assert.equal(newSourceV2.status, 200)
  assert.equal(newSourceV2.data.version, 2)
  const staleSourceDelete = await api('remove/sources', {
    id: 'shared:src:' + newLibId,
    version: 1,
  })
  assert.equal(staleSourceDelete.status, 409)
  assert.match(staleSourceDelete.data.error, /版本冲突/)
  assert.equal(staleSourceDelete.data.item.version, 2)
  const stillNotHidden = await libService('/v1/items/' + newLibId)
  assert.equal(stillNotHidden.data.hidden, false)
  assert.equal(stillNotHidden.data.version, 2)
  await ok('shared/refresh', {})
  const removed = await ok('remove/sources', {
    id: 'shared:src:' + newLibId,
    version: 2,
  })
  assert.deepEqual(removed, { ok: true })
  state = await ok('state')
  assert.equal(state.sources.some((s) => s.url === newUrl), false)
  const hiddenCheck = await libService('/v1/items/' + newLibId)
  assert.equal(hiddenCheck.data.hidden, true)
  assert.equal(hiddenCheck.data.version, 3)
  assert.equal(hiddenCheck.data.updated_by, 'alice')
  // Removing a missing id surfaces 404 cleanly.
  const missingSource = await api('remove/sources', { id: 'shared:src:nope', version: 1 })
  assert.equal(missingSource.status, 404)

  // ---- 3. collaborative product edit (actor + version), conflict 409 ----
  const p1 = state.products.find((p) => p.id === 'p1')
  assert.equal(p1.version, 1)
  const p1Edit = { ...p1, name: '共享产品一（修订）', note: '多租户共同编辑' }
  const savedP1 = await ok('save/products', p1Edit)
  assert.equal(savedP1.id, 'p1')
  assert.equal(savedP1.name, '共享产品一（修订）')
  assert.equal(savedP1.version, 2)
  assert.equal(savedP1.updated_by, 'alice')
  assert.equal(savedP1.created_by, 'import')
  assert.equal(savedP1.note, '多租户共同编辑')
  state = await ok('state')
  assert.equal(state.products.find((p) => p.id === 'p1').version, 2)
  assert.equal(state.products.find((p) => p.id === 'p1').name, '共享产品一（修订）')

  // Another tenant updates p2 directly in the library after this tenant cached it.
  const other = await libService(
    '/v1/products',
    { ...seedProduct('p2', '其他租户改名'), baseVersion: 1 },
    'bob',
  )
  assert.equal(other.status, 200)
  assert.equal(other.data.version, 2)
  // Tenant still has p2 v1 cached → save sends baseVersion 1 → library 409 → tenant 409.
  const staleP2 = state.products.find((p) => p.id === 'p2')
  assert.equal(staleP2.version, 1)
  const pConflict = await api('save/products', { ...staleP2, name: '过期改名' })
  assert.equal(pConflict.status, 409)
  assert.equal(pConflict.data.error, '版本冲突：该产品已被其他租户修改，请刷新后重试')
  await ok('shared/refresh', {})
  state = await ok('state')
  assert.equal(state.products.find((p) => p.id === 'p2').name, '其他租户改名')
  assert.equal(state.products.find((p) => p.id === 'p2').version, 2)
  assert.equal(state.products.find((p) => p.id === 'p2').updated_by, 'bob')

  // New product creation posts to the shared library with actor metadata.
  const fresh = seedProduct(undefined, '新建共享产品')
  delete fresh.id
  const createdProduct = await ok('save/products', fresh)
  assert.match(createdProduct.id, /^[0-9a-f-]{36}$/)
  assert.equal(createdProduct.name, '新建共享产品')
  assert.equal(createdProduct.version, 1)
  assert.equal(createdProduct.created_by, 'alice')
  assert.equal(createdProduct.updated_by, 'alice')
  state = await ok('state')
  assert.ok(state.products.some((p) => p.id === createdProduct.id))

  // Remove hides the shared product (soft delete) and drops it from state; stale version conflicts.
  const p3 = state.products.find((p) => p.id === 'p3')
  assert.equal(p3.version, 1)
  const p3v2 = await libService(
    '/v1/products',
    { ...seedProduct('p3', '共享产品三（v2）'), baseVersion: 1 },
    'bob',
  )
  assert.equal(p3v2.status, 200)
  assert.equal(p3v2.data.version, 2)
  const staleProductDelete = await api('remove/products', { id: 'p3', version: 1 })
  assert.equal(staleProductDelete.status, 409)
  assert.match(staleProductDelete.data.error, /版本冲突/)
  assert.equal(staleProductDelete.data.item.version, 2)
  const p3StillVisible = await libService('/v1/products/p3')
  assert.equal(p3StillVisible.data.hidden, false)
  assert.equal(p3StillVisible.data.version, 2)
  await ok('shared/refresh', {})
  state = await ok('state')
  const p3current = state.products.find((p) => p.id === 'p3')
  assert.equal(p3current.version, 2)
  const p3removed = await ok('remove/products', { id: 'p3', version: p3current.version })
  assert.deepEqual(p3removed, { ok: true })
  state = await ok('state')
  assert.equal(state.products.some((p) => p.id === 'p3'), false)
  const p3hidden = await libService('/v1/products/p3')
  assert.equal(p3hidden.data.hidden, true)
  assert.equal(p3hidden.data.version, 3)
  assert.equal(p3hidden.data.updated_by, 'alice')
  const missingProduct = await api('remove/products', { id: 'no-such-product', version: 1 })
  assert.equal(missingProduct.status, 404)

  // Library version history records the tenant actors.
  const p1versions = await libService('/v1/products/p1/versions')
  assert.deepEqual(
    p1versions.data.versions.map((v) => [v.version, v.actor, v.name]),
    [
      [2, 'alice', '共享产品一（修订）'],
      [1, 'import', '共享产品一'],
    ],
  )

  // ---- 4. studio save_source / library_search use the shared library ----
  const run = await ok('studio/run', { text: '把这条资料写进资料库并检索', mode: 'agent', web: false })
  const thread = await done(run.id)
  const answer = thread.messages.at(-1)
  assert.equal(answer.error, undefined)
  assert.equal(answer.text, '已保存到共享资料库')
  const saveStep = answer.steps.find((s) => s.name === 'save_source')
  assert.ok(saveStep && saveStep.ok, JSON.stringify(saveStep))
  assert.match(saveStep.preview, /已保存到共享资料库/)
  const searchStep = answer.steps.find((s) => s.name === 'library_search')
  assert.ok(searchStep && searchStep.ok, JSON.stringify(searchStep))
  assert.match(searchStep.preview, /协作对话资料/)

  const studioItem = await libService('/v1/items?query=' + encodeURIComponent('协作对话资料'))
  assert.equal(studioItem.data.total, 1)
  const studioSource = studioItem.data.items[0]
  assert.equal(studioSource.url, 'https://github.com/example/studio-source')
  assert.equal(studioSource.updated_by, 'alice')
  assert.equal(studioSource.created_by, 'alice')
  assert.equal(studioSource.product, 'p1')
  assert.equal(studioSource.version, 1)
  assert.equal(studioSource.has_content, true)
  assert.equal(studioSource.content_chars, collabContent.length)
  assert.equal('content' in studioSource, false)
  const studioFull = await libService('/v1/items/' + studioSource.id + '?includeContent=1')
  assert.equal(studioFull.data.content, collabContent)

  // Content-only token is searchable through the shared library.
  const contentSearch = await libService('/v1/items?query=' + encodeURIComponent('COLLAB-BODY-TOKEN-8'))
  assert.equal(contentSearch.data.total, 1)
  assert.equal(contentSearch.data.items[0].id, studioSource.id)

  state = await ok('state')
  const studioState = state.sources.find((s) => s.url === 'https://github.com/example/studio-source')
  assert.ok(studioState)
  assert.equal(studioState.id, 'shared:src:' + studioSource.id)
  assert.equal(studioState.shared, true)
  assert.equal(studioState.readOnly, false)
  assert.equal(studioState.version, 1)
  assert.equal(studioState.has_content, true)
  assert.equal(studioState.content_chars, collabContent.length)
  assert.equal('content' in studioState, false)

  // delete_source passes version through the collaborative tool: stale version conflicts, current version succeeds.
  scripts.push(
    { tool: 'delete_source', args: { id: studioSource.id, version: 999 } },
    { tool: 'delete_source', args: { id: studioSource.id, version: studioSource.version } },
    { text: '已删除共享条目' },
  )
  const deleteRun = await ok('studio/run', {
    id: thread.id,
    text: '删除这条旧的共享条目',
    mode: 'agent',
    web: false,
  })
  const deleteThread = await done(deleteRun.id)
  const deleteAnswer = deleteThread.messages.at(-1)
  assert.equal(deleteAnswer.error, undefined)
  const deleteSteps = deleteAnswer.steps.filter((s) => s.name === 'delete_source')
  assert.equal(deleteSteps.length, 2)
  assert.equal(deleteSteps[0].ok, false)
  assert.match(deleteSteps[0].preview, /版本冲突/)
  assert.ok(deleteSteps[1].ok, JSON.stringify(deleteSteps[1]))
  assert.match(deleteSteps[1].preview, /已从共享资料库删除/)
  const deletedItem = await libService('/v1/items/' + studioSource.id)
  assert.equal(deletedItem.data.hidden, true)
  assert.equal(deletedItem.data.version, 2)
  assert.equal(deletedItem.data.updated_by, 'alice')
  state = await ok('state')
  assert.equal(state.sources.some((s) => s.url === 'https://github.com/example/studio-source'), false)

  // Collaborative mode: URL deletion of a local legacy source must stay local and never hit the shared service.
  const localUrl = 'https://github.com/example/local-only-source'
  const localSourceId = 'local-collab-source-1'
  {
    const localDb = new DatabaseSync(join(dir, 'hub.db'))
    try {
      localDb
        .prepare('INSERT OR REPLACE INTO items(space,kind,id,body) VALUES(?,?,?,?)')
        .run(
          'real',
          'sources',
          localSourceId,
          JSON.stringify({
            id: localSourceId,
            title: '租户本地资料',
            url: localUrl,
            excerpt: '仅租户本地的资料',
            content: '',
            version: 1,
            updated: new Date().toISOString(),
          }),
        )
    } finally {
      localDb.close()
    }
  }
  scripts.push(
    { tool: 'delete_source', args: { url: localUrl } },
    { text: '已删除本地资料' },
  )
  const localRun = await ok('studio/run', {
    id: thread.id,
    text: '按链接删除租户本地资料',
    mode: 'agent',
    web: false,
  })
  const localThread = await done(localRun.id)
  const localAnswer = localThread.messages.at(-1)
  assert.equal(localAnswer.error, undefined)
  const localDeleteStep = localAnswer.steps.find((s) => s.name === 'delete_source')
  assert.ok(localDeleteStep && localDeleteStep.ok, JSON.stringify(localDeleteStep))
  assert.match(localDeleteStep.preview, /已删除资料库中的该条目/)
  state = await ok('state')
  assert.equal(state.sources.some((s) => s.url === localUrl), false)
  const sharedLookup = await libService('/v1/items?query=' + encodeURIComponent(localSourceId))
  assert.equal(sharedLookup.data.total, 0, 'shared service must not receive the local source id')

  // Collaborative mode: URL deletion of a shared source uses baseVersion and returns 409 on stale version.
  const sharedUrl = 'https://github.com/example/url-delete-conflict'
  const sharedSaved = await ok('save/sources', {
    title: '共享 URL 删除测试',
    url: sharedUrl,
    excerpt: 'v1',
  })
  const sharedDeleteId = sharedSaved.id
  assert.ok(sharedDeleteId)
  const sharedUrlV2 = await libService(
    '/v1/items',
    {
      id: sharedDeleteId,
      title: '共享 URL 删除测试 v2',
      url: sharedUrl,
      excerpt: 'v2',
      baseVersion: 1,
    },
    'bob',
  )
  assert.equal(sharedUrlV2.status, 200)
  assert.equal(sharedUrlV2.data.version, 2)
  await ok('shared/refresh', {})
  scripts.push(
    { tool: 'delete_source', args: { url: sharedUrl, version: 1 } },
    { text: '冲突' },
  )
  const urlConflictRun = await ok('studio/run', {
    id: thread.id,
    text: '用旧版本按链接删除共享资料',
    mode: 'agent',
    web: false,
  })
  const urlConflictThread = await done(urlConflictRun.id)
  const urlConflictStep = urlConflictThread.messages.at(-1).steps.find((s) => s.name === 'delete_source')
  assert.equal(urlConflictStep.ok, false)
  assert.match(urlConflictStep.preview, /版本冲突/)
  const stillShared = await libService('/v1/items/' + sharedDeleteId)
  assert.equal(stillShared.data.hidden, false)
  assert.equal(stillShared.data.version, 2)

  scripts.push(
    { tool: 'delete_source', args: { url: sharedUrl, version: 2 } },
    { text: '已按链接删除共享资料' },
  )
  const urlDeleteRun = await ok('studio/run', {
    id: thread.id,
    text: '按链接删除共享资料',
    mode: 'agent',
    web: false,
  })
  const urlDeleteThread = await done(urlDeleteRun.id)
  const urlDeleteStep = urlDeleteThread.messages.at(-1).steps.find((s) => s.name === 'delete_source')
  assert.ok(urlDeleteStep && urlDeleteStep.ok, JSON.stringify(urlDeleteStep))
  const hiddenUrlItem = await libService('/v1/items/' + sharedDeleteId)
  assert.equal(hiddenUrlItem.data.hidden, true)
  assert.equal(hiddenUrlItem.data.version, 3)

  scripts.push(
    { tool: 'delete_source', args: { url: 'https://github.com/example/no-such-source-xyz' } },
    { text: '未找到' },
  )
  const missingUrlRun = await ok('studio/run', {
    id: thread.id,
    text: '删除不存在的 URL',
    mode: 'agent',
    web: false,
  })
  const missingUrlThread = await done(missingUrlRun.id)
  const missingUrlStep = missingUrlThread.messages.at(-1).steps.find((s) => s.name === 'delete_source')
  assert.equal(missingUrlStep.ok, false)
  assert.match(missingUrlStep.preview, /找不到对应资料/)

  // ---- 5. createSharedFeed derives /v1/items from a bare library base URL ----
  const feed = createSharedFeed({
    libraryUrl: libUrl,
    productsUrl: libUrl + '/v1/products',
    serviceToken: SERVICE_TOKEN,
    log: { warn: () => assert.fail('不应出现警告') },
  })
  assert.equal(feed.collaborative, true)
  assert.equal(feed.enabled, true)
  const legacyShape = createSharedFeed({})
  assert.equal(legacyShape.collaborative, false)
  assert.equal('products' in legacyShape.current(), false)
  await feed.refresh()
  const current = feed.current()
  assert.ok(Array.isArray(current.products) && current.products.length >= 1)
  assert.ok(Array.isArray(current.sources) && current.sources.length >= 1)
  assert.ok(current.sources.every((s) => s.readOnly === false && s.shared === true))
  assert.ok(current.products.every((p) => typeof p.name === 'string' && p.version >= 1))
})

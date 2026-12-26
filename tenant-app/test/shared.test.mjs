import test from 'node:test'
import assert from 'node:assert/strict'
import { createServer as createHttpServer } from 'node:http'
import { createServer as createNetServer } from 'node:net'
import { spawn } from 'node:child_process'
import { once } from 'node:events'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { randomUUID } from 'node:crypto'
import { createSharedFeed } from '../lib/shared.mjs'

const READONLY = '共享内容只读，请复制为自己的草稿'

async function freePort() {
  const socket = createNetServer().listen(0, '127.0.0.1')
  await once(socket, 'listening')
  const port = socket.address().port
  await new Promise((resolve) => socket.close(resolve))
  return port
}

async function boot(env) {
  const proc = spawn(process.execPath, ['server.mjs'], {
    windowsHide: true,
    env: { ...process.env, ...env },
  })
  let stderr = ''
  proc.stderr.on('data', (d) => (stderr += d.toString()))
  await Promise.race([
    once(proc.stdout, 'data'),
    once(proc, 'exit').then((code) => {
      throw Error('启动失败 (' + code + ')：' + stderr.slice(0, 500))
    }),
  ])
  return proc
}

async function stop(proc) {
  if (proc && proc.exitCode === null) {
    const exited = once(proc, 'exit')
    proc.kill()
    await exited
  }
}

test('共享 feed · 规范化、服务令牌、缓存 TTL 与超时降级', { timeout: 15000 }, async (t) => {
  let generation = 1
  const requests = []
  const source = (title) => ({
    id: 7,
    title,
    url: 'https://shared.example.com/950',
    edition: 'v2',
    excerpt: '昇腾 950 摘录',
    date: '2026-01-02',
    hash: 'hash-7',
    tags: ['ascend', '950'],
  })
  const doc = {
    id: 'd1',
    title: '共享方案',
    type: '方案',
    format: 'docx',
    deal: '',
    version: 3,
    updated: '2026-01-03T00:00:00Z',
    created: '2026-01-01T00:00:00Z',
    body: '## 节\n\n正文',
  }
  const server = createHttpServer((req, res) => {
    requests.push({ path: req.url, token: req.headers['x-suance-service'] })
    if (req.url === '/sources') {
      res.writeHead(200, { 'Content-Type': 'application/json' })
      res.end(JSON.stringify([source(generation === 1 ? '共享白皮书' : '更新后的共享白皮书')]))
    } else if (req.url === '/docs') {
      res.writeHead(200, { 'Content-Type': 'application/json' })
      res.end(JSON.stringify({ docs: [doc] }))
    } else {
      res.writeHead(404, { 'Content-Type': 'application/json' })
      res.end('{}')
    }
  })
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  t.after(() => {
    server.closeAllConnections()
    server.close()
  })
  const base = 'http://127.0.0.1:' + server.address().port
  const feed = createSharedFeed({
    libraryUrl: base,
    docsUrl: base,
    serviceToken: 'svc-token',
    ttl: 40,
    timeout: 1000,
    log: { warn: () => assert.fail('不应出现警告') },
  })
  assert.equal(feed.enabled, true)
  assert.deepEqual(feed.current(), { sources: [], docs: [] })
  await feed.refresh()
  const loaded = feed.current()
  assert.deepEqual(loaded.sources, [
    {
      id: 'shared:src:7',
      sharedId: 7,
      shared: true,
      readOnly: true,
      title: '共享白皮书',
      url: 'https://shared.example.com/950',
      edition: 'v2',
      excerpt: '昇腾 950 摘录',
      date: '2026-01-02',
      hash: 'hash-7',
      tags: ['ascend', '950'],
      has_content: false,
      content_chars: 0,
    },
  ])
  assert.deepEqual(loaded.docs, [
    {
      id: 'shared:doc:d1',
      sharedId: 'd1',
      shared: true,
      readOnly: true,
      title: '共享方案',
      type: '方案',
      format: 'docx',
      deal: '',
      version: 3,
      updated: '2026-01-03T00:00:00Z',
      created: '2026-01-01T00:00:00Z',
      body: '## 节\n\n正文',
    },
  ])
  assert.ok(requests.every((r) => r.token === 'svc-token'))
  const hits = () => requests.filter((r) => r.path === '/sources').length
  assert.equal(hits(), 1)
  await feed.ensureFresh()
  assert.equal(hits(), 1, 'TTL 内不重复请求')
  generation = 2
  await new Promise((resolve) => setTimeout(resolve, 60))
  await feed.ensureFresh()
  assert.equal(hits(), 2, '过期后刷新')
  assert.equal(feed.current().sources[0].title, '更新后的共享白皮书')

  // Token empty: no header sent.
  requests.length = 0
  const plain = createSharedFeed({ libraryUrl: base, docsUrl: base, timeout: 1000 })
  await plain.refresh()
  assert.ok(requests.length > 0)
  assert.ok(requests.every((r) => r.token === undefined))

  // Disabled when both URLs are absent.
  requests.length = 0
  const off = createSharedFeed({})
  assert.equal(off.enabled, false)
  assert.deepEqual(await off.refresh(), { sources: [], docs: [] })
  assert.equal(requests.length, 0)

  // Hanging server times out; closed port fails; warnings are logged once per service.
  const hang = createHttpServer(() => {})
  hang.listen(0, '127.0.0.1')
  await once(hang, 'listening')
  t.after(() => {
    hang.closeAllConnections()
    hang.close()
  })
  const closed = await freePort()
  const warnings = []
  const bad = createSharedFeed({
    libraryUrl: 'http://127.0.0.1:' + hang.address().port,
    docsUrl: 'http://127.0.0.1:' + closed,
    serviceToken: 'x',
    timeout: 80,
    log: { warn: (line) => warnings.push(line) },
  })
  const started = Date.now()
  await bad.refresh()
  assert.ok(Date.now() - started < 4000)
  assert.deepEqual(bad.current(), { sources: [], docs: [] })
  assert.equal(warnings.length, 1)
  await bad.refresh()
  assert.equal(warnings.length, 1)
})

test('容器租户服务 · 共享资料合并、library_search、只读保护与网关协作', { timeout: 30000 }, async (t) => {
  const dir = await mkdtemp(join(tmpdir(), 'shared-'))
  const secret = randomUUID()
  const token = 'service-token-' + randomUUID().slice(0, 8)
  const sharedRequests = []
  const modelRequests = []
  let modelCalls = 0
  const sources = [
    {
      id: 's1',
      title: '共享昇腾 950 白皮书',
      url: 'https://shared.example.com/950',
      edition: '2026 版',
      excerpt: '昇腾 950 推理性能与显存说明',
      date: '2026-11-01',
      hash: 'hash-s1',
      tags: ['ascend', '950'],
    },
    {
      id: 's2',
      title: '共享鲲鹏迁移指南',
      url: 'https://shared.example.com/kunpeng',
      edition: 'v3',
      excerpt: '鲲鹏服务器迁移检查清单',
      date: '2026-11-02',
      hash: 'hash-s2',
      tags: [],
    },
  ]
  const docs = [
    {
      id: 'd1',
      title: '共享智算方案',
      type: '方案',
      format: 'docx',
      deal: '',
      version: 2,
      updated: '2026-11-02T08:00:00.000Z',
      created: '2026-11-01T08:00:00.000Z',
      body: '## 共享方案\n\n这是共享文档正文',
    },
  ]
  const service = createHttpServer(async (req, res) => {
    const path = new URL(req.url, 'http://localhost').pathname
    if (req.method === 'POST' && path === '/chat/completions') {
      let raw = ''
      for await (const part of req) raw += part
      modelRequests.push(JSON.parse(raw))
      modelCalls++
      res.writeHead(200, { 'Content-Type': 'text/event-stream' })
      const send = (delta, finish_reason) =>
        res.write('data: ' + JSON.stringify({ choices: [{ delta, finish_reason }] }) + '\n\n')
      if (modelCalls === 1)
        send(
          {
            tool_calls: [
              {
                index: 0,
                id: 'call_lib_1',
                function: {
                  name: 'library_search',
                  arguments: JSON.stringify({ query: '昇腾 950' }),
                },
              },
            ],
          },
          'tool_calls',
        )
      else send({ content: '已查阅共享资料' }, 'stop')
      res.end('data: [DONE]\n\n')
      return
    }
    sharedRequests.push({ path, token: req.headers['x-suance-service'] })
    if (req.headers['x-suance-service'] !== token) {
      res.writeHead(401, { 'Content-Type': 'application/json' })
      res.end(JSON.stringify({ error: 'unauthorized' }))
      return
    }
    res.setHeader('Content-Type', 'application/json')
    if (path === '/sources') res.end(JSON.stringify(sources))
    else if (path === '/docs') res.end(JSON.stringify({ docs }))
    else {
      res.statusCode = 404
      res.end('{}')
    }
  })
  service.listen(0, '127.0.0.1')
  await once(service, 'listening')
  const sharedBase = 'http://127.0.0.1:' + service.address().port
  const port = await freePort()
  const base = 'http://127.0.0.1:' + port + '/api/'
  const proc = await boot({
    APP_PASSWORD: '',
    APP_PASSWORD_HASHES: '',
    NODE_ENV: 'production',
    PORT: String(port),
    HOST: '127.0.0.1',
    DATA_DIR: dir,
    GATEWAY_AUTH_SECRET: secret,
    TENANT_USER: 'tenant-shared',
    SHARED_LIBRARY_URL: sharedBase,
    SHARED_DOCS_URL: sharedBase,
    SHARED_SERVICE_TOKEN: token,
    DEEPSEEK_BASE_URL: sharedBase,
    DEEPSEEK_MODEL: 'shared-test-model',
    DEEPSEEK_API_KEY: 'shared-test-key',
    DEEPSEEK_MODEL_PROFILES: '',
    BRAVE_SEARCH_API_KEY: '',
    COOKIE_SECURE: '0',
  })
  t.after(async () => {
    await stop(proc)
    service.closeAllConnections()
    service.close()
    await rm(dir, { recursive: true, force: true, maxRetries: 3 })
  })
  const auth = { 'x-suance-gateway': secret }
  const call = (path, body) =>
    fetch(base + path, {
      method: body === undefined ? 'GET' : 'POST',
      headers: {
        ...auth,
        ...(body !== undefined ? { 'Content-Type': 'application/json', 'X-Compute': '1' } : {}),
      },
      body: body !== undefined ? JSON.stringify(body) : undefined,
    })
  const api = async (path, body) => {
    const r = await call(path, body)
    const value = await r.json()
    assert.equal(r.status, 200, JSON.stringify(value).slice(0, 300))
    return value
  }
  const rejectReadonly = async (path, body) => {
    const r = await call(path, body)
    assert.equal(r.status, 400)
    assert.equal((await r.json()).error, READONLY)
  }

  const initial = await api('state')
  assert.equal(initial.gateway, true)
  assert.deepEqual(initial.sources, [
    {
      id: 'shared:src:s1',
      sharedId: 's1',
      shared: true,
      readOnly: true,
      title: '共享昇腾 950 白皮书',
      url: 'https://shared.example.com/950',
      edition: '2026 版',
      excerpt: '昇腾 950 推理性能与显存说明',
      date: '2026-11-01',
      hash: 'hash-s1',
      tags: ['ascend', '950'],
      has_content: false,
      content_chars: 0,
    },
    {
      id: 'shared:src:s2',
      sharedId: 's2',
      shared: true,
      readOnly: true,
      title: '共享鲲鹏迁移指南',
      url: 'https://shared.example.com/kunpeng',
      edition: 'v3',
      excerpt: '鲲鹏服务器迁移检查清单',
      date: '2026-11-02',
      hash: 'hash-s2',
      tags: [],
      has_content: false,
      content_chars: 0,
    },
  ])
  assert.deepEqual(initial.docs, [
    {
      id: 'shared:doc:d1',
      sharedId: 'd1',
      shared: true,
      readOnly: true,
      title: '共享智算方案',
      type: '方案',
      format: 'docx',
      deal: '',
      version: 2,
      updated: '2026-11-02T08:00:00.000Z',
      created: '2026-11-01T08:00:00.000Z',
      body: '## 共享方案\n\n这是共享文档正文',
    },
  ])
  assert.ok(sharedRequests.length > 0)
  assert.ok(sharedRequests.every((r) => r.token === token))

  // library_search in the agent sees shared sources through j.sources.
  const run = await api('studio/run', { text: '查一下共享资料', mode: 'agent', web: false })
  const watched = await (await call('studio/watch/' + run.id)).text()
  const thread = JSON.parse(watched.trim().split('\n').at(-1).slice(6)).v
  assert.equal(thread.messages.at(-1).text, '已查阅共享资料')
  assert.equal(thread.messages.at(-1).error, undefined)
  assert.equal(modelRequests.length, 2)
  const toolMessage = modelRequests[1].messages.at(-1)
  assert.equal(toolMessage.role, 'tool')
  assert.match(toolMessage.content, /共享昇腾 950 白皮书/)
  assert.match(toolMessage.content, /昇腾 950 推理性能与显存说明/)

  // Local items stay first, shared items follow, and ids are unique.
  const localDoc = await api('save/docs', {
    title: '本地文稿',
    body: '本地正文',
    format: 'md',
    type: '工作稿',
  })
  // Gateway-only local docs endpoint used by admin visibility (excludes shared docs).
  const gateDocs = await api('gateway/docs')
  assert.equal(gateDocs.docs.length, 1)
  assert.equal(gateDocs.docs[0].id, localDoc.id)
  assert.equal(gateDocs.docs[0].body, '本地正文')
  const wrongUser = await fetch(base + 'gateway/docs', {
    headers: { ...auth, 'x-suance-user': 'someone-else' },
  })
  assert.equal(wrongUser.status, 403)
  const busy = await api('gateway/busy')
  assert.deepEqual(busy, { busy: false })
  const wrongBusyUser = await fetch(base + 'gateway/busy', {
    headers: { ...auth, 'x-suance-user': 'someone-else' },
  })
  assert.equal(wrongBusyUser.status, 403)
  const localSource = await api('save/sources', {
    title: '本地资料',
    url: 'https://e.huawei.com/local-source',
    excerpt: '本地摘录',
    edition: 'v1',
    hash: 'localhash',
  })
  const merged = await api('state')
  assert.equal(merged.docs[0].id, localDoc.id)
  assert.equal(merged.docs[0].shared, undefined)
  assert.equal(merged.docs[1].id, 'shared:doc:d1')
  assert.equal(merged.sources[0].id, localSource.id)
  assert.equal(merged.sources[1].id, 'shared:src:s1')
  assert.equal(merged.sources.at(-1).id, 'shared:src:s2')
  assert.equal(new Set(merged.docs.map((d) => d.id)).size, merged.docs.length)
  assert.equal(new Set(merged.sources.map((s) => s.id)).size, merged.sources.length)

  // Force-refresh pulls newly published shared docs into the tenant feed.
  docs.push({
    id: 'd2',
    title: '刚发布的共享方案',
    type: '方案',
    format: 'docx',
    deal: '',
    version: 1,
    updated: '2026-11-03T08:00:00.000Z',
    created: '2026-11-03T08:00:00.000Z',
    body: '## 新共享文档\n\n正文',
  })
  await api('shared/refresh', {})
  const refreshed = await api('state')
  assert.ok(refreshed.docs.some((d) => d.id === 'shared:doc:d2'))

  // Write paths reject shared ids with a clear read-only error.
  await rejectReadonly('save/sources', {
    id: 'shared:src:s1',
    title: '篡改',
    url: 'https://e.huawei.com/x',
    version: 1,
  })
  await rejectReadonly('save/docs', {
    id: 'shared:doc:d1',
    version: 2,
    title: '篡改',
    body: '篡改',
  })
  await rejectReadonly('remove/docs', { id: 'shared:doc:d1', version: 2 })
  await rejectReadonly('remove/sources', { id: 'shared:src:s1', version: 1 })
  await rejectReadonly('studio/doc', { id: run.id, doc: 'shared:doc:d1' })
  await rejectReadonly('studio/run', { id: run.id, text: '改写共享文档', doc: 'shared:doc:d1' })
  await rejectReadonly('studio/versions/shared:doc:d1')

  // Local delete still works.
  await api('remove/sources', { id: localSource.id, version: localSource.version })
  const after = await api('state')
  assert.equal(after.sources.some((s) => s.id === localSource.id), false)
  assert.equal(after.sources.some((s) => s.id === 'shared:src:s1'), true)
})

test('共享服务不可用 · 容器仍可启动并返回空共享数组', { timeout: 25000 }, async (t) => {
  const dir = await mkdtemp(join(tmpdir(), 'shared-down-'))
  const port = await freePort()
  const closed = await freePort()
  const base = 'http://127.0.0.1:' + port + '/api/'
  const proc = await boot({
    APP_PASSWORD: '',
    APP_PASSWORD_HASHES: '',
    NODE_ENV: 'development',
    PORT: String(port),
    HOST: '127.0.0.1',
    DATA_DIR: dir,
    GATEWAY_AUTH_SECRET: '',
    SHARED_LIBRARY_URL: 'http://127.0.0.1:' + closed,
    SHARED_DOCS_URL: 'http://127.0.0.1:' + closed,
    SHARED_SERVICE_TOKEN: '',
    DEEPSEEK_MODEL: '',
    DEEPSEEK_API_KEY: '',
    DEEPSEEK_MODEL_PROFILES: '',
    BRAVE_SEARCH_API_KEY: '',
  })
  t.after(async () => {
    await stop(proc)
    await rm(dir, { recursive: true, force: true, maxRetries: 3 })
  })
  const state = await fetch(base + 'state')
  assert.equal(state.status, 200)
  const body = await state.json()
  assert.equal(body.preview, true)
  assert.equal(body.gateway, false)
  assert.equal(body.login, false)
  assert.equal(body.canConfigure, false)
  assert.equal(body.user, '')
  assert.equal(body.logoutUrl, '')
  assert.deepEqual(body.sources, [])
  assert.deepEqual(body.docs, [])
  assert.equal((await fetch(base + 'state')).status, 200)
})

import test from 'node:test'
import assert from 'node:assert/strict'
import { createServer } from 'node:http'
import { spawn } from 'node:child_process'
import { once } from 'node:events'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { randomUUID } from 'node:crypto'
import { createService as createLibraryService } from '../../shared/library-service/server.mjs'

const LIB_ADMIN = 'sources-content-lib-admin'
const SERVICE_TOKEN = 'sources-content-service-token'

async function freePort() {
  const srv = createServer().listen(0, '127.0.0.1')
  await once(srv, 'listening')
  const port = srv.address().port
  await new Promise((resolve) => srv.close(resolve))
  return port
}

const SHARED_MD = [
  '# 共享正文资料',
  '',
  '> 来源：https://github.com/example/content-source',
  '> 原来源版本：2026 版',
  '',
  '## 关键数据表',
  '',
  '| 指标 | 数值 |',
  '|---|---|',
  '| 吞吐 | 4096 tokens/s |',
  '',
  '- 原文证据：SHARED-BODY-TOKEN-9 只出现在完整正文中。',
  '',
  '待核：测试口径。',
].join('\n')

const CREATED_MD = '# 对话新增正文\n\n- 第一条\n- 第二条 CREATED-BODY-TOKEN-3\n'
const UPDATED_MD = '# 更新后的正文\n\n新正文 UPDATED-BODY-TOKEN-4\n'
const TOOL_MD = [
  '# 工具保存带正文',
  '',
  '> 来源：https://github.com/example/tool-content',
  '',
  '| 列一 | 列二 |',
  '|---|---|',
  '| A | 1 |',
  '',
  '- 工具正文唯一词 TOOL-BODY-TOKEN-5',
].join('\n')

test('共享资料正文 · 内容读取、全文搜索、保存保留/清空、抓取失败保护与 library_search/library_read', { timeout: 50000 }, async (t) => {
  const dir = await mkdtemp(join(tmpdir(), 'sources-content-'))
  const libDir = await mkdtemp(join(tmpdir(), 'sources-content-lib-'))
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
  const libGet = async (path) => {
    const res = await fetch(libUrl + path, {
      headers: { 'X-Suance-Service': SERVICE_TOKEN },
    })
    return { status: res.status, data: await res.json() }
  }

  await libAdmin('/admin/items/import', {
    items: [
      {
        id: 's-content',
        title: '共享正文资料',
        edition: '2026 版',
        url: 'https://github.com/example/content-source',
        excerpt: '简短摘录',
        product: 'p1',
        tags: ['正文', '共享'],
        content: SHARED_MD,
      },
      {
        id: 's-meta',
        title: '仅摘要资料',
        url: 'https://github.com/example/meta-source',
        excerpt: '只有摘要没有正文',
        tags: [],
      },
      {
        id: 's-bad',
        title: '无法抓取资料',
        url: 'https://not-a-public.invalid/doc',
        excerpt: '原文不可抓',
        content: '# 已有正文\n\n不能丢失',
      },
    ],
  })

  // Fake OpenAI-compatible model endpoint driving save_source/library_search/library_read.
  const scripts = []
  const model = createServer(async (req, res) => {
    let raw = ''
    for await (const part of req) raw += part
    const body = JSON.parse(raw)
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
              id: 'call_' + randomUUID().slice(0, 8),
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

  // ---- 1. state list metadata only ----
  let state = await ok('state')
  const sharedMeta = state.sources.find((s) => s.id === 'shared:src:s-content')
  assert.ok(sharedMeta)
  assert.equal(sharedMeta.has_content, true)
  assert.equal(sharedMeta.content_chars, SHARED_MD.length)
  assert.equal('content' in sharedMeta, false, 'state list excludes full content')
  const plainMeta = state.sources.find((s) => s.id === 'shared:src:s-meta')
  assert.equal(plainMeta.has_content, false)
  assert.equal(plainMeta.content_chars, 0)

  // ---- 2. content endpoint (shared:src: prefix or raw id) ----
  const byPrefixed = await ok('sources/shared:src:s-content/content')
  assert.equal(byPrefixed.ok, true)
  assert.equal(byPrefixed.source.id, 'shared:src:s-content')
  assert.equal(byPrefixed.source.shared, true)
  assert.equal(byPrefixed.source.readOnly, false)
  assert.equal(byPrefixed.source.content, SHARED_MD)
  assert.equal(byPrefixed.source.has_content, true)
  assert.equal(byPrefixed.source.content_chars, SHARED_MD.length)
  assert.equal(byPrefixed.source.version, 1)

  const byRaw = await ok('sources/s-content/content')
  assert.equal(byRaw.source.id, 'shared:src:s-content')
  assert.equal(byRaw.source.content, SHARED_MD)

  const metaContent = await ok('sources/shared:src:s-meta/content')
  assert.equal(metaContent.source.content, '')
  assert.equal(metaContent.source.has_content, false)
  assert.equal(metaContent.source.content_chars, 0)

  const missingContent = await api('sources/shared:src:nope/content')
  assert.equal(missingContent.status, 404)

  // ---- 3. search endpoint ----
  const hit = await ok('sources/search?q=' + encodeURIComponent('shared-body-token-9'))
  assert.equal(hit.ok, true)
  const hitItem = hit.items.find((x) => x.id === 'shared:src:s-content')
  assert.ok(hitItem, 'content-only token matches')
  assert.equal(hitItem.shared, true)
  assert.equal(hitItem.readOnly, false)
  assert.equal(hitItem.title, '共享正文资料')
  assert.equal(hitItem.url, 'https://github.com/example/content-source')
  assert.equal(hitItem.edition, '2026 版')
  assert.equal(hitItem.excerpt, '简短摘录')
  assert.deepEqual(hitItem.tags, ['正文', '共享'])
  assert.equal(hitItem.product, 'p1')
  assert.equal(hitItem.version, 1)
  assert.equal(hitItem.updated_by, 'import')
  assert.ok(hitItem.updated_at)
  assert.equal(hitItem.has_content, true)
  assert.equal(hitItem.content_chars, SHARED_MD.length)
  assert.equal('content' in hitItem, false)

  const titleHit = await ok('sources/search?q=' + encodeURIComponent('仅摘要资料'))
  assert.equal(titleHit.items.some((x) => x.id === 'shared:src:s-meta' && x.has_content === false), true)
  assert.deepEqual((await ok('sources/search?q=')).items, [])
  const tooLongQ = await api('sources/search?q=' + encodeURIComponent('x'.repeat(131)))
  assert.equal(tooLongQ.status, 400)

  // ---- 4. POST save/sources content create / preserve / clear / replace ----
  const created = await ok('save/sources', {
    title: '对话新增带正文',
    url: 'https://github.com/example/created-content',
    excerpt: '新摘录',
    edition: '2026 版',
    hash: 'h-new',
    tags: ['正文'],
    content: CREATED_MD,
  })
  assert.equal(created.shared, true)
  assert.equal(created.readOnly, false)
  assert.equal(created.has_content, true)
  assert.equal(created.content_chars, CREATED_MD.length)
  assert.equal(created.version, 1)
  assert.equal('content' in created, false)
  const createdId = created.id

  let content = await ok('sources/shared:src:' + createdId + '/content')
  assert.equal(content.source.content, CREATED_MD)

  // Update without content preserves the Markdown body.
  const nameOnly = await ok('save/sources', {
    id: 'shared:src:' + createdId,
    version: 1,
    title: '对话新增带正文（改名）',
    url: 'https://github.com/example/created-content',
    excerpt: '改摘要',
    tags: ['正文'],
  })
  assert.equal(nameOnly.version, 2)
  assert.equal(nameOnly.title, '对话新增带正文（改名）')
  assert.equal(nameOnly.has_content, true)
  assert.equal(nameOnly.content_chars, CREATED_MD.length)
  content = await ok('sources/' + createdId + '/content')
  assert.equal(content.source.content, CREATED_MD)

  // Explicit empty content clears it.
  const cleared = await ok('save/sources', {
    id: createdId,
    version: 2,
    title: '对话新增带正文（改名）',
    url: 'https://github.com/example/created-content',
    excerpt: '改摘要',
    content: '',
  })
  assert.equal(cleared.version, 3)
  assert.equal(cleared.has_content, false)
  assert.equal(cleared.content_chars, 0)
  content = await ok('sources/' + createdId + '/content')
  assert.equal(content.source.content, '')
  assert.equal(content.source.has_content, false)

  // Explicit content replaces it.
  const replaced = await ok('save/sources', {
    id: createdId,
    version: 3,
    title: '对话新增带正文（改名）',
    url: 'https://github.com/example/created-content',
    excerpt: '改摘要',
    content: UPDATED_MD,
  })
  assert.equal(replaced.version, 4)
  assert.equal(replaced.has_content, true)
  assert.equal(replaced.content_chars, UPDATED_MD.length)
  content = await ok('sources/' + createdId + '/content')
  assert.equal(content.source.content, UPDATED_MD)
  state = await ok('state')
  const stateCreated = state.sources.find((s) => s.id === 'shared:src:' + createdId)
  assert.equal(stateCreated.has_content, true)
  assert.equal(stateCreated.content_chars, UPDATED_MD.length)
  assert.equal('content' in stateCreated, false)

  // ---- 5. crawl endpoint error paths never wipe stored content ----
  const missingCrawl = await api('sources/nope/crawl', {})
  assert.equal(missingCrawl.status, 404)
  const badCrawl = await api('sources/shared:src:s-bad/crawl', {})
  assert.equal(badCrawl.status, 400)
  assert.match(badCrawl.data.error, /^抓取原文失败：/)
  assert.match(badCrawl.data.error, /公开网站|HTTPS/)
  const badAfter = await ok('sources/s-bad/content')
  assert.equal(badAfter.source.content, '# 已有正文\n\n不能丢失')
  const libBad = await libGet('/v1/items/s-bad?includeContent=1')
  assert.equal(libBad.data.content, '# 已有正文\n\n不能丢失')
  assert.equal(libBad.data.version, 1)

  // ---- 6. studio tools: save_source(content) / library_search(content) / library_read ----
  scripts.push(
    {
      tool: 'save_source',
      args: {
        title: '工具保存带正文',
        url: 'https://github.com/example/tool-content',
        excerpt: '工具摘录',
        content: TOOL_MD,
        edition: '2026-12-27',
      },
    },
    { tool: 'library_search', args: { query: 'TOOL-BODY-TOKEN-5' } },
    { tool: 'library_read', args: { id: 's-content' } },
    { tool: 'library_read', args: { id: 's-meta' } },
    { text: '已完成资料库操作' },
  )
  const run = await ok('studio/run', {
    text: '把资料写进资料库，检索并读取全文',
    mode: 'agent',
    web: false,
  })
  const thread = await done(run.id)
  const answer = thread.messages.at(-1)
  assert.equal(answer.error, undefined)
  assert.equal(answer.text, '已完成资料库操作')

  const saveStep = answer.steps.find((s) => s.name === 'save_source')
  assert.ok(saveStep && saveStep.ok, JSON.stringify(saveStep))
  assert.match(saveStep.preview, /已保存到共享资料库/)

  const searchStep = answer.steps.find((s) => s.name === 'library_search')
  assert.ok(searchStep && searchStep.ok, JSON.stringify(searchStep))
  assert.match(searchStep.preview, /工具保存带正文/)
  assert.match(searchStep.preview, /"has_content": true/)
  assert.match(searchStep.preview, /"content_chars": \d+/)

  const readSteps = answer.steps.filter((s) => s.name === 'library_read')
  assert.equal(readSteps.length, 2)
  assert.ok(readSteps[0].ok, JSON.stringify(readSteps[0]))
  assert.match(readSteps[0].preview, /SHARED-BODY-TOKEN-9/)
  assert.match(readSteps[0].preview, /"has_content": true/)
  assert.ok(readSteps[1].ok, JSON.stringify(readSteps[1]))
  assert.match(readSteps[1].preview, /该资料仅有短摘录/)
  assert.match(readSteps[1].preview, /"content": ""/)
  assert.equal(
    answer.refs.some((r) => r.url === 'https://github.com/example/content-source'),
    true,
    'library_read cites the source url',
  )

  const toolItem = await libGet('/v1/items?query=' + encodeURIComponent('TOOL-BODY-TOKEN-5'))
  assert.equal(toolItem.status, 200)
  assert.equal(toolItem.data.total, 1)
  assert.equal(toolItem.data.items[0].title, '工具保存带正文')
  assert.equal(toolItem.data.items[0].has_content, true)
  const toolFull = await libGet('/v1/items/' + toolItem.data.items[0].id + '?includeContent=1')
  assert.equal(toolFull.data.content, TOOL_MD)

  // save_source again without content keeps the tool-written body.
  scripts.push(
    {
      tool: 'save_source',
      args: {
        title: '工具保存带正文（仅改摘要）',
        url: 'https://github.com/example/tool-content',
        excerpt: '只更新摘要',
      },
    },
    { text: '已更新' },
  )
  const run2 = await ok('studio/run', { id: thread.id, text: '只更新摘要', mode: 'agent', web: false })
  const thread2 = await done(run2.id)
  assert.equal(thread2.messages.at(-1).error, undefined)
  const toolFull2 = await libGet('/v1/items/' + toolItem.data.items[0].id + '?includeContent=1')
  assert.equal(toolFull2.data.title, '工具保存带正文（仅改摘要）')
  assert.equal(toolFull2.data.content, TOOL_MD)
  assert.equal(toolFull2.data.has_content, true)
})

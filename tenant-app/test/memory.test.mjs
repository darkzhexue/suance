import test from 'node:test'
import assert from 'node:assert/strict'
import { createServer } from 'node:http'
import { spawn } from 'node:child_process'
import { once } from 'node:events'
import { existsSync } from 'node:fs'
import { mkdtemp, rm, readFile, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { randomUUID } from 'node:crypto'
import { createMemory } from '../lib/memory.mjs'

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/

test('记忆上下文 · 重要度排序、预算截断、模块总开关与迁移', async (t) => {
  const dir = await mkdtemp(join(tmpdir(), 'memory-unit-'))
  // Empty legacy memory.md is renamed on boot; projection appears on first runtime mutation.
  await writeFile(join(dir, 'memory.md'), '\n  \n')
  const mem = createMemory({ dataDir: dir })
  t.after(async () => {
    mem.close()
    await rm(dir, { recursive: true, force: true, maxRetries: 3 })
  })
  assert.equal(mem.getState().runtime.length, 0)
  assert.ok(existsSync(join(dir, 'memory.md.migrated')))
  assert.equal(existsSync(join(dir, 'memory.md')), false)
  assert.deepEqual(mem.getSettings(), {
    runtime_enabled: true,
    documents_enabled: true,
    spaces_enabled: true,
    auto_recall_enabled: true,
    runtime_budget_chars: 4000,
    recall_budget_chars: 2000,
    recall_max_items: 4,
  })

  const low = mem.addRuntime({ text: '低优先级的补充说明内容', importance: 'low' })
  const med = mem.addRuntime({ text: '中优先级的普通约定内容', importance: 'medium' })
  const high = mem.addRuntime({ text: '高优先级的核心偏好内容', importance: 'high' })
  assert.match(mem.runtimeText(), /- \[\d{4}-\d{2}-\d{2}\] 高优先级的核心偏好内容/)
  const ctx = mem.buildContext({ query: '' })
  assert.match(ctx.prompt, /^## 运行时记忆（长期有效；与当前用户要求冲突时以当前要求为准）/)
  const iHigh = ctx.prompt.indexOf('高优先级的核心偏好内容')
  const iMed = ctx.prompt.indexOf('中优先级的普通约定内容')
  const iLow = ctx.prompt.indexOf('低优先级的补充说明内容')
  assert.ok(iHigh > 0 && iHigh < iMed && iMed < iLow, 'high > medium > low ordering')
  assert.match(ctx.prompt, /- \[高\] 高优先级的核心偏好内容/)
  assert.match(ctx.prompt, /- \[中\] 中优先级的普通约定内容/)
  assert.match(ctx.prompt, /- \[低\] 低优先级的补充说明内容/)
  assert.equal(ctx.refs.length, 3)
  assert.ok(ctx.refs.every((r) => r.action === 'injected' && r.kind === 'runtime'))

  // Budget fits only the first (high) entry: 11 chars + 8 overhead = 19.
  mem.updateSettings({ runtime_budget_chars: 19 })
  const small = mem.buildContext({ query: '' })
  assert.match(small.prompt, /高优先级的核心偏好内容/)
  assert.doesNotMatch(small.prompt, /中优先级的普通约定内容/)
  assert.doesNotMatch(small.prompt, /低优先级的补充说明内容/)
  assert.deepEqual(small.refs.map((r) => r.id), [high.id])
  mem.updateSettings({ runtime_budget_chars: 0 })
  assert.deepEqual(mem.buildContext({ query: '' }), { prompt: '', refs: [] })
  mem.updateSettings({ runtime_budget_chars: 4000 })

  // Runtime master switch removes the whole section from the prompt and compatibility text.
  mem.updateSettings({ runtime_enabled: false })
  assert.deepEqual(mem.buildContext({ query: '' }), { prompt: '', refs: [] })
  assert.equal(mem.runtimeText(), '', 'read_memory compatibility text must honor runtime_enabled')
  assert.throws(() => mem.read('runtime', high.id), /总开关已关闭/)
  mem.updateSettings({ runtime_enabled: true })
  assert.match(mem.runtimeText(), /高优先级的核心偏好内容/)

  const docHigh = mem.createDocument({
    title: '政务云报价高优档案',
    body: '政务云报价口径与三年 TCO。',
    summary: '政务云报价摘要',
    importance: 'high',
  })
  const docLow = mem.createDocument({
    title: '政务云报价低优档案',
    body: '政务云报价历史备注。',
    summary: '历史备注',
    importance: 'low',
  })
  const space = mem.createSpace({ name: '政务云空间', description: '空间说明' })
  const entry = mem.createSpaceEntry(space.id, {
    title: '政务云案例条目',
    content: '政务云报价案例与运维说明。',
    importance: 'medium',
  })

  // keyword search ranks match score + importance; scope + module switches respected.
  let hits = mem.search({ query: '政务云报价' })
  assert.equal(hits.length, 3)
  assert.equal(hits[0].kind, 'document')
  assert.equal(hits[0].id, docHigh.id)
  assert.ok(hits.findIndex((h) => h.id === docHigh.id) < hits.findIndex((h) => h.id === docLow.id))
  assert.ok(hits.find((h) => h.id === entry.id).spaceId === space.id)
  assert.ok(mem.search({ query: '政务云报价', scope: 'documents' }).every((h) => h.kind === 'document'))
  assert.ok(mem.search({ query: '政务云报价', scope: 'spaces' }).every((h) => h.kind === 'space_entry'))
  assert.ok(mem.search({ query: '政务云报价', scope: 'runtime' }).length === 0)

  // auto recall injects matching docs/space entries and records recalled refs.
  const auto = mem.buildContext({ query: '政务云报价' })
  assert.match(auto.prompt, /## 运行时记忆/)
  assert.match(auto.prompt, /## 可能相关的项目档案 \/ 记忆空间（需要全文时用 memory_read）/)
  assert.match(auto.prompt, /- \[档案 id=[^\]]+\] 政务云报价高优档案：政务云报价摘要/)
  assert.match(auto.prompt, /- \[记忆空间 id=[^\]]+\] 政务云案例条目：政务云报价案例与运维说明。/)
  const recalled = auto.refs.filter((r) => r.action === 'recalled')
  assert.ok(recalled.some((r) => r.kind === 'document' && r.id === docHigh.id && r.importance === 'high'))
  assert.ok(
    recalled.some(
      (r) => r.kind === 'space_entry' && r.id === entry.id && r.spaceId === space.id && r.importance === 'medium',
    ),
  )
  assert.ok(auto.refs.some((r) => r.kind === 'runtime' && r.action === 'injected'))

  mem.updateSettings({ recall_max_items: 1 })
  assert.equal(
    mem.buildContext({ query: '政务云报价' }).refs.filter((r) => r.action === 'recalled').length,
    1,
  )
  mem.updateSettings({ recall_max_items: 4, recall_budget_chars: 5 })
  assert.equal(
    mem.buildContext({ query: '政务云报价' }).refs.filter((r) => r.action === 'recalled').length,
    0,
  )
  mem.updateSettings({ recall_budget_chars: 2000 })
  mem.updateSettings({ auto_recall_enabled: false })
  assert.equal(
    mem.buildContext({ query: '政务云报价' }).refs.filter((r) => r.action === 'recalled').length,
    0,
  )
  mem.updateSettings({ auto_recall_enabled: true })

  // Module master switches block search, recall and read, while keeping data.
  mem.updateSettings({ documents_enabled: false })
  const noDocs = mem.buildContext({ query: '政务云报价' })
  assert.ok(!noDocs.refs.some((r) => r.kind === 'document'))
  assert.ok(noDocs.refs.some((r) => r.kind === 'space_entry'))
  assert.ok(mem.search({ query: '政务云报价' }).every((h) => h.kind !== 'document'))
  assert.throws(() => mem.read('document', docHigh.id), /项目档案总开关已关闭/)
  mem.updateSettings({ documents_enabled: true })

  mem.updateSettings({ spaces_enabled: false })
  const noSpaces = mem.buildContext({ query: '政务云报价' })
  assert.ok(!noSpaces.refs.some((r) => r.kind === 'space_entry'))
  assert.throws(() => mem.read('space_entry', entry.id), /记忆空间总开关已关闭/)
  mem.updateSettings({ spaces_enabled: true })

  // Disabled entries stay in state but are excluded from search and read.
  mem.updateSpaceEntry(entry.id, { enabled: false })
  assert.throws(() => mem.read('space_entry', entry.id), /已停用/)
  assert.ok(!mem.search({ query: '政务云报价' }).some((h) => h.id === entry.id))
  assert.equal(mem.getState().spaces[0].entries.length, 1)
  mem.createDocument({
    id: docHigh.id,
    baseVersion: 1,
    title: docHigh.title,
    body: docHigh.body,
    summary: docHigh.summary,
    enabled: false,
  })
  assert.ok(!mem.search({ query: '政务云报价' }).some((h) => h.id === docHigh.id))
  assert.equal(mem.getState().documents.find((d) => d.id === docHigh.id).enabled, false)
  assert.equal(mem.read('runtime', high.id).text, '高优先级的核心偏好内容')
  mem.updateRuntime(high.id, { enabled: false })
  assert.throws(() => mem.read('runtime', high.id), /已停用/)
  assert.doesNotMatch(mem.runtimeText(), /高优先级的核心偏好内容/)
  mem.updateRuntime(high.id, { enabled: true })
  assert.match(mem.runtimeText(), /高优先级的核心偏好内容/)
  assert.match(mem.buildContext({ query: '' }).prompt, /高优先级的核心偏好内容/)
  mem.updateRuntime(high.id, { enabled: false })

  // saveTarget targets + validation.
  const sr = mem.saveTarget({ target: 'runtime', text: '保存到运行时', importance: 'high' })
  assert.equal(sr.kind, 'runtime')
  assert.equal(sr.message, '已存入运行时记忆')
  const sd = mem.saveTarget({ target: 'document', text: '这是保存到项目档案的较长内容文本', tags: ['保存'] })
  assert.equal(sd.kind, 'document')
  assert.equal(sd.title, '这是保存到项目档案的较长内容文本')
  assert.equal(sd.message, '已存入项目档案')
  const se = mem.saveTarget({ target: 'space', spaceId: space.id, text: '这是保存到记忆空间的内容' })
  assert.equal(se.kind, 'space_entry')
  assert.equal(se.spaceId, space.id)
  assert.equal(se.message, '已存入记忆空间')
  assert.throws(() => mem.saveTarget({ target: 'space', text: 'x' }), /spaceId/)
  assert.throws(() => mem.saveTarget({ target: 'nowhere', text: 'x' }), /保存位置/)

  // Legacy forgetRuntime + projection excludes disabled entries.
  assert.equal(mem.forgetRuntime('保存到运行时').removed, 1)
  assert.doesNotMatch(mem.runtimeText(), /高优先级的核心偏好内容/)
  assert.match(mem.runtimeText(), /- \[\d{4}-\d{2}-\d{2}\] 中优先级的普通约定内容/)
  assert.match(mem.runtimeText(), /低优先级的补充说明内容/)
  // Revision retention: keep only the latest 20 revisions.
  const revDoc = mem.createDocument({ title: '版本归档测试', body: 'v1' })
  let base = 1
  for (let i = 2; i <= 25; i++) {
    const next = mem.createDocument({ id: revDoc.id, baseVersion: base, title: '版本归档测试', body: 'v' + i })
    base = next.version
  }
  const revs = mem.getDocument(revDoc.id).revisions
  assert.equal(revs.length, 20)
  assert.equal(revs[0].version, 24)
  assert.equal(revs.at(-1).version, 5)
  assert.equal(mem.getDocument(revDoc.id).document.version, 25)
})

test('记忆系统 · 迁移、CRUD、召回、记忆工具与 save-turn', { timeout: 80000 }, async (t) => {
  const dir = await mkdtemp(join(tmpdir(), 'memory-'))
  await writeFile(
    join(dir, 'memory.md'),
    '- [2026-01-02] 旧偏好：汇报先给结论\n客户偏好国产化方案\n',
  )
  const key = randomUUID()
  const wire = []
  const scripts = []
  const model = createServer(async (req, res) => {
    let raw = ''
    for await (const part of req) raw += part
    const p = JSON.parse(raw)
    wire.push(p)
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
  const free = createServer().listen(0, '127.0.0.1')
  await once(free, 'listening')
  const port = free.address().port
  free.close()
  let proc
  const url = 'http://127.0.0.1:' + port + '/api/'
  const boot = async () => {
    proc = spawn(process.execPath, ['server.mjs'], {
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
        TENANT_USER: '',
        SHARED_LIBRARY_URL: '',
        SHARED_DOCS_URL: '',
        SHARED_PRODUCTS_URL: '',
        SHARED_SERVICE_TOKEN: '',
        DEEPSEEK_BASE_URL: 'http://127.0.0.1:' + model.address().port,
        DEEPSEEK_MODEL: 'demo-model',
        DEEPSEEK_API_KEY: key,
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
  }
  const stop = async () => {
    if (proc?.exitCode === null) {
      const p = once(proc, 'exit')
      proc.kill()
      await p
    }
  }
  t.after(async () => {
    await stop()
    model.closeAllConnections()
    model.close()
    await rm(dir, { force: true, recursive: true, maxRetries: 3 })
  })
  const api = async (path, body, method) => {
    const verb = method || (body === undefined ? 'GET' : 'POST')
    const r = await fetch(url + path, {
      headers: { 'X-Compute': '1', 'Content-Type': 'application/json' },
      method: verb,
      body: body === undefined ? undefined : JSON.stringify(body),
    })
    return { status: r.status, data: await r.json() }
  }
  const ok = async (path, body, method) => {
    const r = await api(path, body, method)
    assert.equal(r.status, 200, path + ' ' + JSON.stringify(r.data).slice(0, 300))
    return r.data
  }
  const done = async (id) => {
    const r = await (await fetch(url + 'studio/watch/' + id)).text()
    return JSON.parse(r.trim().split('\n').at(-1).slice(6)).v
  }
  const systemOf = (requests) =>
    requests[0]?.messages
      ?.filter((m) => m.role === 'system' || m.role === 'developer')
      .map((m) => String(m.content))
      .join('\n') || ''
  const runChat = async (text) => {
    const before = wire.length
    scripts.push({ text: '完成' })
    const run = await ok('studio/run', { text, mode: 'agent', web: false })
    const thread = await done(run.id)
    return { thread, answer: thread.messages.at(-1), system: systemOf(wire.slice(before)) }
  }

  await boot()

  // ---- legacy memory.md migration ----
  assert.ok(existsSync(join(dir, 'memory.md.migrated')))
  assert.equal(existsSync(join(dir, 'memory.md')), false, 'projection is written on first runtime mutation only')
  let state = await ok('memory/state')
  assert.deepEqual(state.settings, {
    runtime_enabled: true,
    documents_enabled: true,
    spaces_enabled: true,
    auto_recall_enabled: true,
    runtime_budget_chars: 4000,
    recall_budget_chars: 2000,
    recall_max_items: 4,
  })
  assert.equal(state.runtime.length, 2)
  assert.deepEqual(state.runtime.map((x) => x.text).sort(), ['旧偏好：汇报先给结论', '客户偏好国产化方案'].sort())
  for (const item of state.runtime) {
    assert.equal(item.source, 'legacy')
    assert.equal(item.importance, 'medium')
    assert.equal(item.enabled, true)
  }
  assert.deepEqual(state.documents, [])
  assert.deepEqual(state.spaces, [])

  // ---- runtime CRUD + validation ----
  const high = (
    await ok('memory/runtime', { text: '优先推荐昇腾 950 系列', importance: 'high', enabled: true })
  ).item
  assert.match(high.id, UUID)
  assert.equal(high.importance, 'high')
  assert.equal(high.enabled, true)
  assert.equal(high.source, 'manual')
  assert.ok(existsSync(join(dir, 'memory.md')))
  assert.match(await readFile(join(dir, 'memory.md'), 'utf8'), /优先推荐昇腾 950 系列/)
  const low = (await ok('memory/runtime', { text: '低优先级备注：周末不打扰', importance: 'low' })).item
  let updated = (await ok('memory/runtime/' + high.id, { enabled: false })).item
  assert.equal(updated.enabled, false)
  assert.equal(updated.text, '优先推荐昇腾 950 系列')
  updated = (await ok('memory/runtime/' + high.id, { enabled: true })).item
  assert.equal(updated.enabled, true)
  assert.equal(updated.importance, 'high')
  const temp = (await ok('memory/runtime', { text: '临时记忆待删除', importance: 'low' })).item
  const tempUpdated = (await ok('memory/runtime/' + temp.id, { importance: 'high' })).item
  assert.equal(tempUpdated.importance, 'high')
  assert.deepEqual(await ok('memory/runtime/' + temp.id, undefined, 'DELETE'), { ok: true })
  assert.equal((await api('memory/runtime/' + temp.id, { importance: 'low' })).status, 404)
  assert.equal((await api('memory/runtime', { text: 'x', importance: 'urgent' })).status, 400)
  assert.equal((await api('memory/runtime', { text: 'x'.repeat(3001) })).status, 400)
  assert.equal((await api('memory/runtime', { text: 'x', enabled: 'yes' })).status, 400)
  state = await ok('memory/state')
  assert.equal(state.runtime.length, 4) // 2 legacy + high + low
  assert.ok(!state.runtime.some((x) => x.id === temp.id))

  // ---- settings partial update + validation ----
  let res = await ok('memory/settings', { recall_max_items: 3 })
  assert.equal(res.ok, true)
  assert.equal(res.settings.recall_max_items, 3)
  assert.equal(res.settings.runtime_budget_chars, 4000)
  assert.equal(res.settings.auto_recall_enabled, true)
  assert.equal((await api('memory/settings', { runtime_budget_chars: -1 })).status, 400)
  assert.equal((await api('memory/settings', { runtime_enabled: 'yes' })).status, 400)
  await ok('memory/settings', { recall_max_items: 4 })

  // ---- runtime master switch removes runtime entries from the injected prompt ----
  await ok('memory/settings', { runtime_enabled: false })
  let chat = await runChat('你好，先打个招呼')
  assert.equal(chat.answer.text, '完成')
  assert.doesNotMatch(chat.system, /## 运行时记忆/)
  assert.doesNotMatch(chat.system, /优先推荐昇腾 950 系列/)
  assert.ok(!(chat.answer.memoryRefs || []).some((r) => r.action === 'injected'))

  // Legacy read_memory tool also honors runtime_enabled (no runtime text while disabled).
  scripts.push({ tool: 'read_memory', args: {} }, { text: '读取完成' })
  const readDisabledRun = await ok('studio/run', {
    text: '读取长期记忆',
    mode: 'agent',
    web: false,
  })
  const readDisabledThread = await done(readDisabledRun.id)
  const readDisabledStep = readDisabledThread.messages
    .at(-1)
    .steps.find((s) => s.name === 'read_memory')
  assert.ok(readDisabledStep && readDisabledStep.ok, JSON.stringify(readDisabledStep))
  assert.doesNotMatch(readDisabledStep.preview, /优先推荐昇腾 950 系列/)
  assert.match(readDisabledStep.preview, /"text":\s*""/)

  await ok('memory/settings', { runtime_enabled: true })
  scripts.push({ tool: 'read_memory', args: {} }, { text: '读取完成' })
  const readEnabledRun = await ok('studio/run', {
    text: '再次读取长期记忆',
    mode: 'agent',
    web: false,
  })
  const readEnabledThread = await done(readEnabledRun.id)
  const readEnabledStep = readEnabledThread.messages
    .at(-1)
    .steps.find((s) => s.name === 'read_memory')
  assert.ok(readEnabledStep && readEnabledStep.ok, JSON.stringify(readEnabledStep))
  assert.match(readEnabledStep.preview, /优先推荐昇腾 950 系列/)
  chat = await runChat('你好，先打个招呼')
  assert.match(chat.system, /## 运行时记忆（长期有效；与当前用户要求冲突时以当前要求为准）/)
  assert.match(chat.system, /- \[高\] 优先推荐昇腾 950 系列/)
  assert.match(chat.system, /- \[低\] 低优先级备注：周末不打扰/)
  assert.ok(chat.answer.memoryRefs.some((r) => r.kind === 'runtime' && r.action === 'injected' && r.id === high.id))

  // ---- project documents: create / revisions / conflict / restore / toggle ----
  let doc = (
    await ok('memory/documents', {
      title: '政务云扩容项目背景',
      body: '某市政务云扩容项目，关注国产化算力与交付周期。',
      summary: '政务云项目背景摘要',
      tags: ['政务云', '背景'],
      importance: 'high',
      enabled: true,
    })
  ).document
  assert.match(doc.id, UUID)
  assert.equal(doc.version, 1)
  assert.deepEqual(doc.tags, ['政务云', '背景'])
  assert.equal(doc.importance, 'high')
  assert.equal(doc.enabled, true)
  let full = await ok('memory/documents/' + doc.id)
  assert.equal(full.document.body, '某市政务云扩容项目，关注国产化算力与交付周期。')
  assert.deepEqual(full.revisions, [])

  let docV2 = (
    await ok('memory/documents', {
      id: doc.id,
      baseVersion: 1,
      title: '政务云扩容项目背景（修订）',
      body: '某市政务云扩容项目：政务云报价口径为三年 TCO（含运维），关注国产化算力。',
      summary: '政务云报价项目摘要',
      tags: '政务云,报价',
      importance: 'high',
      enabled: true,
    })
  ).document
  assert.equal(docV2.version, 2)
  assert.deepEqual(docV2.tags, ['政务云', '报价'])
  full = await ok('memory/documents/' + doc.id)
  assert.equal(full.revisions.length, 1)
  assert.equal(full.revisions[0].version, 1)
  assert.equal(full.revisions[0].title, '政务云扩容项目背景')
  assert.ok(full.revisions[0].created_at)

  let conflict = await api('memory/documents', {
    id: doc.id,
    baseVersion: 1,
    title: '过期写入',
    body: '不应写入',
  })
  assert.equal(conflict.status, 409)
  assert.equal(conflict.data.error, '版本冲突，请刷新后重试')
  conflict = await api('memory/documents', { id: doc.id, title: '无版本写入', body: '不应写入' })
  assert.equal(conflict.status, 409)
  assert.equal(conflict.data.error, '版本冲突，请刷新后重试')

  const docV3 = (
    await ok('memory/documents', {
      id: doc.id,
      baseVersion: 2,
      title: '政务云扩容项目背景（三版）',
      body: '第三版正文：交付周期与验收标准。',
      summary: '第三版摘要',
      tags: ['交付'],
      importance: 'low',
      enabled: true,
    })
  ).document
  assert.equal(docV3.version, 3)
  full = await ok('memory/documents/' + doc.id)
  assert.deepEqual(full.revisions.map((r) => r.version), [2, 1])

  let restored = (await ok('memory/documents/' + doc.id + '/restore', { version: 2 })).document
  assert.equal(restored.version, 4)
  assert.equal(restored.title, '政务云扩容项目背景（修订）')
  assert.match(restored.body, /政务云报价口径为三年 TCO/)
  assert.deepEqual(restored.tags, ['政务云', '报价'])
  full = await ok('memory/documents/' + doc.id)
  assert.deepEqual(full.revisions.map((r) => r.version), [3, 2, 1])
  assert.equal(full.document.version, 4)
  assert.equal((await api('memory/documents/' + doc.id + '/restore', { version: 99 })).status, 404)
  assert.equal((await api('memory/documents', { title: 'x'.repeat(201), body: 'b' })).status, 400)
  assert.equal(
    (await api('memory/documents', { title: 't', body: 'b', tags: Array.from({ length: 21 }, (_, i) => 't' + i) }))
      .status,
    400,
  )
  assert.equal((await api('memory/documents', { title: 't', body: 'b', tags: ['x'.repeat(61)] })).status, 400)
  assert.equal((await api('memory/documents/no-such-id')).status, 404)

  let toggled = (
    await ok('memory/documents', {
      id: doc.id,
      baseVersion: 4,
      title: restored.title,
      body: restored.body,
      summary: restored.summary,
      tags: restored.tags,
      importance: restored.importance,
      enabled: false,
    })
  ).document
  assert.equal(toggled.enabled, false)
  assert.equal(toggled.version, 5)
  toggled = (
    await ok('memory/documents', {
      id: doc.id,
      baseVersion: 5,
      title: toggled.title,
      body: toggled.body,
      summary: toggled.summary,
      tags: toggled.tags,
      importance: toggled.importance,
      enabled: true,
    })
  ).document
  assert.equal(toggled.enabled, true)
  assert.equal(toggled.version, 6)

  // ---- memory spaces + entries ----
  let space = (
    await ok('memory/spaces', { name: '政务云案例库', description: '政务云投标与报价案例', enabled: true })
  ).space
  assert.match(space.id, UUID)
  assert.deepEqual(space.entries, [])
  assert.equal(space.enabled, true)
  let entry = (
    await ok('memory/spaces/' + space.id + '/entries', {
      title: '某政务云扩容案例',
      content: '客户关注国产化算力与三年 TCO，政务云报价需包含运维服务。',
      tags: ['政务云', '案例'],
      importance: 'high',
      enabled: true,
    })
  ).entry
  assert.match(entry.id, UUID)
  assert.equal(entry.space_id, space.id)
  assert.deepEqual(entry.tags, ['政务云', '案例'])
  entry = (await ok('memory/space-entries/' + entry.id, { importance: 'medium' })).entry
  assert.equal(entry.importance, 'medium')
  assert.equal(entry.enabled, true)
  state = await ok('memory/state')
  assert.equal(state.spaces.length, 1)
  assert.equal(state.spaces[0].entries.length, 1)
  assert.match(state.spaces[0].entries[0].content, /政务云报价/)
  let sp = (await ok('memory/spaces/' + space.id, { enabled: false })).space
  assert.equal(sp.enabled, false)
  assert.equal(sp.entries.length, 1)
  sp = (await ok('memory/spaces/' + space.id, { enabled: true })).space
  assert.equal(sp.enabled, true)
  assert.equal((await api('memory/spaces', { name: 'x'.repeat(101) })).status, 400)
  assert.equal(
    (await api('memory/spaces/' + space.id + '/entries', { title: 't', content: 'c'.repeat(20001) })).status,
    400,
  )
  assert.equal(
    (await api('memory/spaces/no-such-space/entries', { title: 't', content: 'c' })).status,
    404,
  )
  assert.equal((await api('memory/space-entries/no-such-entry', { enabled: false })).status, 404)

  // ---- auto recall injects matching documents and space entries ----
  chat = await runChat('政务云报价怎么报？')
  assert.match(chat.system, /## 可能相关的项目档案 \/ 记忆空间（需要全文时用 memory_read）/)
  assert.ok(chat.system.includes('- [档案 id=' + doc.id + '] ' + restored.title))
  assert.ok(chat.system.includes('- [记忆空间 id=' + entry.id + '] 某政务云扩容案例'))
  const chatRefs = chat.answer.memoryRefs || []
  assert.ok(chatRefs.some((r) => r.kind === 'runtime' && r.action === 'injected'))
  assert.ok(chatRefs.some((r) => r.kind === 'document' && r.id === doc.id && r.action === 'recalled'))
  assert.ok(
    chatRefs.some(
      (r) => r.kind === 'space_entry' && r.id === entry.id && r.action === 'recalled' && r.spaceId === space.id,
    ),
  )
  // persisted on the thread as well
  let thread = await ok('studio/thread/' + chat.thread.id)
  assert.ok(
    thread.messages
      .at(-1)
      .memoryRefs.some((r) => r.kind === 'document' && r.id === doc.id && r.action === 'recalled'),
  )

  // ---- memory tools: search / read / save + message.memoryRefs ----
  scripts.push(
    { tool: 'memory_search', args: { query: '政务云报价' } },
    { tool: 'memory_read', args: { kind: 'document', id: doc.id } },
    { tool: 'memory_save', args: { target: 'runtime', text: '客户偏好三年 TCO 报价口径', importance: 'high' } },
    {
      tool: 'memory_save',
      args: {
        target: 'document',
        title: '工具写入档案',
        text: '由 memory_save 写入的项目档案正文：概算与验收。',
        tags: '工具,档案',
        importance: 'medium',
      },
    },
    {
      tool: 'memory_save',
      args: {
        target: 'space',
        spaceId: space.id,
        title: '工具写入条目',
        text: '由 memory_save 写入的空间条目内容。',
        importance: 'low',
      },
    },
    { text: '记忆工具完成' },
  )
  const toolRun = await ok('studio/run', {
    text: '请检索并保存政务云记忆',
    mode: 'agent',
    web: false,
  })
  const toolThread = await done(toolRun.id)
  const toolAnswer = toolThread.messages.at(-1)
  assert.equal(toolAnswer.error, undefined)
  assert.equal(toolAnswer.text, '记忆工具完成')
  const searchStep = toolAnswer.steps.find((s) => s.name === 'memory_search')
  assert.ok(searchStep && searchStep.ok, JSON.stringify(searchStep))
  assert.match(searchStep.preview, /政务云扩容项目背景/)
  const readStep = toolAnswer.steps.find((s) => s.name === 'memory_read')
  assert.ok(readStep && readStep.ok, JSON.stringify(readStep))
  assert.match(readStep.preview, /政务云报价口径为三年 TCO/)
  const saveSteps = toolAnswer.steps.filter((s) => s.name === 'memory_save')
  assert.equal(saveSteps.length, 3)
  assert.ok(saveSteps.every((s) => s.ok), JSON.stringify(saveSteps))
  const toolRefs = toolAnswer.memoryRefs || []
  assert.ok(toolRefs.some((r) => r.kind === 'document' && r.id === doc.id && r.action === 'read'))
  assert.ok(
    toolRefs.some(
      (r) => r.kind === 'runtime' && r.action === 'written' && r.title.includes('三年 TCO'),
    ),
  )
  assert.ok(
    toolRefs.some((r) => r.kind === 'document' && r.action === 'written' && r.title === '工具写入档案'),
  )
  assert.ok(
    toolRefs.some(
      (r) =>
        r.kind === 'space_entry' &&
        r.action === 'written' &&
        r.title === '工具写入条目' &&
        r.spaceId === space.id,
    ),
  )
  const toolRuntimeId = toolRefs.find((r) => r.kind === 'runtime' && r.action === 'written').id
  const toolDocId = toolRefs.find((r) => r.kind === 'document' && r.action === 'written').id
  const toolEntryId = toolRefs.find((r) => r.kind === 'space_entry' && r.action === 'written').id

  state = await ok('memory/state')
  const savedRuntime = state.runtime.find((x) => x.id === toolRuntimeId)
  assert.ok(savedRuntime)
  assert.equal(savedRuntime.source, 'memory_tool')
  assert.equal(savedRuntime.importance, 'high')
  const savedDoc = state.documents.find((x) => x.id === toolDocId)
  assert.ok(savedDoc)
  assert.equal(savedDoc.title, '工具写入档案')
  assert.deepEqual(savedDoc.tags, ['工具', '档案'])
  assert.equal(savedDoc.version, 1)
  assert.equal('body' in savedDoc, false, 'state documents are metadata only')
  const savedEntry = state.spaces.find((s) => s.id === space.id).entries.find((e) => e.id === toolEntryId)
  assert.ok(savedEntry)
  assert.equal(savedEntry.title, '工具写入条目')
  assert.equal(savedEntry.importance, 'low')

  // ---- save-turn attaches written refs to the conversation message ----
  const threadId = toolThread.id
  const messageId = toolAnswer.id
  const savedTurnDoc = await ok('memory/save-turn', {
    threadId,
    messageId,
    target: 'document',
    text: '从对话保存的项目背景：客户已立项。',
    title: '对话保存档案',
    tags: ['对话保存'],
    importance: 'medium',
  })
  assert.equal(savedTurnDoc.ok, true)
  assert.equal(savedTurnDoc.target, 'document')
  assert.equal(savedTurnDoc.kind, 'document')
  assert.equal(savedTurnDoc.message, '已存入项目档案')
  const savedTurnRuntime = await ok('memory/save-turn', {
    threadId,
    messageId,
    target: 'runtime',
    text: '对话保存的偏好：报价含三年运维',
    importance: 'high',
  })
  assert.equal(savedTurnRuntime.kind, 'runtime')
  assert.equal(savedTurnRuntime.message, '已存入运行时记忆')
  const savedTurnSpace = await ok('memory/save-turn', {
    threadId,
    messageId,
    target: 'space',
    spaceId: space.id,
    text: '对话保存的空间条目内容',
    title: '对话保存条目',
    importance: 'low',
  })
  assert.equal(savedTurnSpace.kind, 'space_entry')
  assert.equal(savedTurnSpace.message, '已存入记忆空间')

  thread = await ok('studio/thread/' + threadId)
  const savedMsg = thread.messages.find((m) => m.id === messageId)
  assert.ok(savedMsg)
  assert.ok(
    savedMsg.memoryRefs.some(
      (r) => r.kind === 'document' && r.id === savedTurnDoc.id && r.action === 'written' && r.title === '对话保存档案',
    ),
  )
  assert.ok(
    savedMsg.memoryRefs.some((r) => r.kind === 'runtime' && r.id === savedTurnRuntime.id && r.action === 'written'),
  )
  assert.ok(
    savedMsg.memoryRefs.some(
      (r) =>
        r.kind === 'space_entry' &&
        r.id === savedTurnSpace.id &&
        r.action === 'written' &&
        r.spaceId === space.id,
    ),
  )
  assert.ok(savedMsg.memoryRefs.some((r) => r.id === doc.id && r.action === 'read'))
  assert.ok(savedMsg.memoryRefs.some((r) => r.id === toolDocId && r.action === 'written'))
  state = await ok('memory/state')
  assert.ok(state.documents.some((d) => d.id === savedTurnDoc.id && d.title === '对话保存档案'))
  assert.ok(
    state.spaces.find((s) => s.id === space.id).entries.some((e) => e.id === savedTurnSpace.id),
  )

  // ---- existing skills API stays untouched ----
  state = await ok('state')
  const skill = state.skills.find((s) => s.name === 'business-ppt') || state.skills[0]
  assert.ok(skill)
  let sk = await ok('skills/toggle', { name: skill.name, enabled: false })
  assert.equal(sk.ok, true)
  assert.equal(sk.skills.find((s) => s.name === skill.name).enabled, false)
  sk = await ok('skills/toggle', { name: skill.name, enabled: true })
  assert.equal(sk.skills.find((s) => s.name === skill.name).enabled, true)

  // ---- restart: data, refs and projection persist; migration does not repeat ----
  await stop()
  await boot()
  state = await ok('memory/state')
  assert.ok(state.runtime.some((x) => x.id === high.id && x.text === '优先推荐昇腾 950 系列'))
  assert.ok(state.runtime.some((x) => x.id === savedTurnRuntime.id && x.source === 'save_turn'))
  assert.ok(state.documents.some((d) => d.id === savedTurnDoc.id && d.title === '对话保存档案'))
  assert.ok(state.spaces.find((s) => s.id === space.id).entries.some((e) => e.id === savedTurnSpace.id))
  assert.ok(existsSync(join(dir, 'memory.md.migrated')))
  assert.match(await readFile(join(dir, 'memory.md'), 'utf8'), /优先推荐昇腾 950 系列/)
  thread = await ok('studio/thread/' + threadId)
  const reloaded = thread.messages.find((m) => m.id === messageId)
  assert.ok(reloaded.memoryRefs.some((r) => r.id === savedTurnDoc.id && r.action === 'written'))
  assert.ok(reloaded.memoryRefs.some((r) => r.id === toolEntryId && r.action === 'written'))
})

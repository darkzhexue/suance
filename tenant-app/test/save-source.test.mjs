import test from 'node:test'
import assert from 'node:assert/strict'
import { createServer } from 'node:http'
import { spawn } from 'node:child_process'
import { once } from 'node:events'
import { existsSync } from 'node:fs'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { randomUUID } from 'node:crypto'

test('save_source 对话工具 · 写入资料库、按 URL 更新、不写长期记忆且可被 library_search 检索', { timeout: 40000 }, async (t) => {
  const dir = await mkdtemp(join(tmpdir(), 'save-source-'))
  const key = randomUUID()
  const wire = []
  const scripts = []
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
  const free = createServer().listen(0, '127.0.0.1')
  await once(free, 'listening')
  const port = free.address().port
  free.close()
  const url = 'http://127.0.0.1:' + port + '/api/'
  let proc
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
      DEEPSEEK_BASE_URL: 'http://127.0.0.1:' + model.address().port,
      DEEPSEEK_MODEL: 'deepseek-flash',
      DEEPSEEK_API_KEY: key,
      DEEPSEEK_MODEL_PROFILES: '',
      DEEPSEEK_GATEWAY_THINKING: '',
      BRAVE_SEARCH_API_KEY: '',
    },
  })
  proc.stderr.on('data', (d) => console.log(d.toString().slice(0, 300)))
  await once(proc.stdout, 'data')
  t.after(async () => {
    if (proc?.exitCode === null) {
      const exited = once(proc, 'exit')
      proc.kill()
      await exited
    }
    model.closeAllConnections()
    model.close()
    await rm(dir, { recursive: true, force: true, maxRetries: 3 })
  })
  const api = async (path, body) => {
    const r = await fetch(url + path, {
      headers: { 'X-Compute': '1', 'Content-Type': 'application/json' },
      method: body ? 'POST' : 'GET',
      body: body ? JSON.stringify(body) : undefined,
    })
    const data = await r.json()
    assert.equal(r.status, 200, JSON.stringify(data).slice(0, 300))
    return data
  }
  const done = async (id) => {
    const r = await (await fetch(url + 'studio/watch/' + id)).text()
    return JSON.parse(r.trim().split('\n').at(-1).slice(6)).v
  }

  const markdownContent = [
    '# Atlas 950 官方规格与性能基线',
    '',
    '> 来源：https://github.com/vllm-project/vllm-ascend/releases/tag/v0.9.0#bench',
    '> 发布日期：2026-12-14',
    '',
    '## 关键数据表',
    '',
    '| 指标 | 数值 | 口径 |',
    '|---|---|---|',
    '| decode | 7,409 tokens/s | 单卡 950DT |',
    '| prefill | 26,030 tokens/s | 单卡 950DT |',
    '',
    '- 原文摘录：64 卡 SuperPoD，2026-12-14。',
    '- 内容专用词 CONTENT-ONLY-77，用于验证全文检索。',
    '',
    '待核：测试批次与输入长度需对照原发布说明。',
  ].join('\n')
  scripts.push(
    {
      tool: 'save_source',
      args: {
        title: 'Atlas 950 官方规格与性能基线',
        url: 'https://github.com/vllm-project/vllm-ascend/releases/tag/v0.9.0#bench',
        excerpt:
          'DeepSeek-V4.1-Flash 在 950DT 上单卡 decode 7,409 tokens/s、prefill 26,030 tokens/s；64 卡 SuperPoD，2026-12-14。',
        content: markdownContent,
        edition: 'vLLM-Ascend 官方发布说明 · 2026-12-14',
      },
    },
    { tool: 'library_search', args: { query: 'Atlas' } },
    { text: '已收录到资料库' },
  )
  let run = await api('studio/run', { text: '把性能基线写进资料库', mode: 'agent', web: false })
  let thread = await done(run.id)
  let answer = thread.messages.at(-1)
  assert.equal(answer.error, undefined)
  assert.equal(answer.text, '已收录到资料库')
  const saveStep = answer.steps.find((s) => s.name === 'save_source')
  assert.ok(saveStep && saveStep.ok, JSON.stringify(saveStep))
  assert.match(saveStep.preview, /已收录到资料库/)
  const searchStep = answer.steps.find((s) => s.name === 'library_search')
  assert.ok(searchStep && searchStep.ok)
  assert.match(searchStep.preview, /Atlas 950 官方规格与性能基线/)
  assert.equal(answer.refs.some((r) => r.url === 'https://github.com/vllm-project/vllm-ascend/releases/tag/v0.9.0'), true)

  let state = await api('state')
  let saved = state.sources.find((s) => s.url.includes('vllm-ascend/releases/tag/v0.9.0'))
  assert.ok(saved, 'source should be in 资料库')
  assert.equal(saved.title, 'Atlas 950 官方规格与性能基线')
  assert.equal(saved.origin, 'chat')
  assert.equal(saved.edition, 'vLLM-Ascend 官方发布说明 · 2026-12-14')
  assert.equal(saved.hash, '')
  assert.match(saved.excerpt, /7,409 tokens\/s/)
  assert.equal(saved.version, 1)
  assert.equal(saved.has_content, true)
  assert.equal(saved.content_chars, markdownContent.length)
  assert.equal('content' in saved, false, 'state list must not include full local content')
  assert.equal(existsSync(join(dir, 'memory.md')), false, 'save_source must not write long-term memory')

  const contentRes = await api('sources/' + saved.id + '/content')
  assert.equal(contentRes.ok, true)
  assert.equal(contentRes.source.id, saved.id)
  assert.equal(contentRes.source.content, markdownContent)
  assert.equal(contentRes.source.has_content, true)
  assert.equal(contentRes.source.content_chars, markdownContent.length)

  // Full-text search endpoint matches content-only words and returns metadata only.
  const searched = await api('sources/search?q=' + encodeURIComponent('content-only-77'))
  assert.equal(searched.ok, true)
  const searchHit = searched.items.find((x) => x.id === saved.id)
  assert.ok(searchHit, 'local source matched by content')
  assert.equal(searchHit.has_content, true)
  assert.equal(searchHit.content_chars, markdownContent.length)
  assert.equal('content' in searchHit, false)
  assert.deepEqual((await api('sources/search?q=')).items, [])

  // Save without content on an existing URL must preserve the full Markdown body.
  scripts.push(
    {
      tool: 'save_source',
      args: {
        title: 'Atlas 950 官方规格与性能基线（更新）',
        url: 'https://github.com/vllm-project/vllm-ascend/releases/tag/v0.9.0',
        excerpt: '更新后的数据：decode 7,409 tokens/s，prefill 26,030 tokens/s。',
        edition: 'vLLM-Ascend · 2026-12-14',
      },
    },
    { text: '已更新资料库' },
  )
  run = await api('studio/run', { id: thread.id, text: '更新刚才那条来源', mode: 'agent', web: false })
  thread = await done(run.id)
  state = await api('state')
  const matches = state.sources.filter((s) => s.url.includes('vllm-ascend/releases/tag/v0.9.0'))
  assert.equal(matches.length, 1)
  assert.equal(matches[0].id, saved.id)
  assert.equal(matches[0].version, 2)
  assert.match(matches[0].excerpt, /更新后的数据/)
  assert.equal(matches[0].title, 'Atlas 950 官方规格与性能基线（更新）')
  assert.equal(matches[0].has_content, true, 'partial update without content preserves stored Markdown')
  assert.equal(matches[0].content_chars, markdownContent.length)
  assert.equal('content' in matches[0], false)
  const preservedRes = await api('sources/' + saved.id + '/content')
  assert.equal(preservedRes.source.content, markdownContent)
  assert.equal(existsSync(join(dir, 'memory.md')), false)

  // library_search finds content-only words; library_read returns the full Markdown body and cites it.
  scripts.push(
    { tool: 'library_search', args: { query: 'CONTENT-ONLY-77' } },
    { tool: 'library_read', args: { id: saved.id } },
    { text: '已读取全文' },
  )
  run = await api('studio/run', { id: thread.id, text: '按正文关键词检索并读取全文', mode: 'agent', web: false })
  thread = await done(run.id)
  answer = thread.messages.at(-1)
  assert.equal(answer.error, undefined)
  assert.equal(answer.text, '已读取全文')
  const fullSearchStep = answer.steps.find((s) => s.name === 'library_search')
  assert.ok(fullSearchStep && fullSearchStep.ok, JSON.stringify(fullSearchStep))
  assert.match(fullSearchStep.preview, /Atlas 950 官方规格与性能基线/)
  assert.match(fullSearchStep.preview, /"has_content": true/)
  const readStep = answer.steps.find((s) => s.name === 'library_read')
  assert.ok(readStep && readStep.ok, JSON.stringify(readStep))
  assert.match(readStep.preview, /内容专用词 CONTENT-ONLY-77/)
  assert.match(readStep.preview, /已读取全文|content_chars/)
  assert.equal(answer.refs.some((r) => r.url === 'https://github.com/vllm-project/vllm-ascend/releases/tag/v0.9.0'), true)

  // library_read on a missing source fails cleanly.
  scripts.push(
    { tool: 'library_read', args: { id: 'no-such-source' } },
    { text: '未找到' },
  )
  run = await api('studio/run', { id: thread.id, text: '读取不存在的资料', mode: 'agent', web: false })
  thread = await done(run.id)
  answer = thread.messages.at(-1)
  const missingRead = answer.steps.find((s) => s.name === 'library_read')
  assert.equal(missingRead.ok, false)
  assert.match(missingRead.preview, /资料不存在/)

  // Invalid or private URLs are rejected with a clear validation message.
  scripts.push(
    {
      tool: 'save_source',
      args: { title: '内网地址', url: 'http://127.0.0.1/private', excerpt: '不应收录' },
    },
    { text: '地址无效' },
  )
  run = await api('studio/run', { id: thread.id, text: '尝试保存错误地址', mode: 'agent', web: false })
  thread = await done(run.id)
  answer = thread.messages.at(-1)
  const badStep = answer.steps.find((s) => s.name === 'save_source')
  assert.equal(badStep.ok, false)
  assert.match(badStep.preview, /公开网站/)
  state = await api('state')
  assert.equal(state.sources.some((s) => s.url.includes('127.0.0.1')), false)

  // Manual/API source saves also accept general public HTTPS sources now.
  const added = await api('save/sources', {
    title: 'GitHub 公开资料',
    url: 'https://github.com/example/repo',
    excerpt: '公开摘录',
    edition: 'GitHub',
    content: '# 手动正文\n\n- 条目一\n- 条目二',
  })
  assert.equal(added.url, 'https://github.com/example/repo')
  assert.equal(added.has_content, true)
  assert.equal(added.content_chars, '# 手动正文\n\n- 条目一\n- 条目二'.length)
  const addedContent = await api('sources/' + added.id + '/content')
  assert.equal(addedContent.source.content, '# 手动正文\n\n- 条目一\n- 条目二')
  const rejected = await fetch(url + 'save/sources', {
    headers: { 'X-Compute': '1', 'Content-Type': 'application/json' },
    method: 'POST',
    body: JSON.stringify({ title: '内网', url: 'https://127.0.0.1/x', excerpt: 'x' }),
  })
  assert.equal(rejected.status, 400)
  const tooLong = await fetch(url + 'save/sources', {
    headers: { 'X-Compute': '1', 'Content-Type': 'application/json' },
    method: 'POST',
    body: JSON.stringify({
      title: '过长正文',
      url: 'https://github.com/example/too-long',
      excerpt: 'x',
      content: 'x'.repeat(200001),
    }),
  })
  assert.equal(tooLong.status, 400)
  assert.match((await tooLong.json()).error, /200000/)

  // delete_source works by id and URL, and reports missing entries cleanly.
  scripts.push(
    { tool: 'delete_source', args: { id: saved.id } },
    { tool: 'library_search', args: { query: 'CONTENT-ONLY-77' } },
    { text: '已删除旧条目' },
  )
  run = await api('studio/run', { id: thread.id, text: '删除旧的单独条目', mode: 'agent', web: false })
  thread = await done(run.id)
  answer = thread.messages.at(-1)
  assert.equal(answer.error, undefined)
  const deleteStep = answer.steps.find((s) => s.name === 'delete_source')
  assert.ok(deleteStep && deleteStep.ok, JSON.stringify(deleteStep))
  assert.match(deleteStep.preview, /已删除/)
  const afterDeleteSearch = answer.steps.find((s) => s.name === 'library_search')
  assert.ok(afterDeleteSearch && afterDeleteSearch.ok)
  assert.doesNotMatch(afterDeleteSearch.preview, /Atlas 950/)
  state = await api('state')
  assert.equal(state.sources.some((s) => s.id === saved.id), false)

  scripts.push(
    { tool: 'delete_source', args: { url: 'https://github.com/example/repo' } },
    { text: '已按链接删除' },
  )
  run = await api('studio/run', { id: thread.id, text: '按链接删除手动资料', mode: 'agent', web: false })
  thread = await done(run.id)
  state = await api('state')
  assert.equal(state.sources.some((s) => s.url === 'https://github.com/example/repo'), false)

  scripts.push(
    { tool: 'delete_source', args: { id: 'no-such-source' } },
    { text: '未找到' },
  )
  run = await api('studio/run', { id: thread.id, text: '删除不存在的资料', mode: 'agent', web: false })
  thread = await done(run.id)
  answer = thread.messages.at(-1)
  const missingDelete = answer.steps.find((s) => s.name === 'delete_source')
  assert.equal(missingDelete.ok, false)
  assert.match(missingDelete.preview, /找不到对应资料/)
})

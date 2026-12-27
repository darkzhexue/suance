import test from 'node:test'
import assert from 'node:assert/strict'
import { createServer } from 'node:http'
import { spawn } from 'node:child_process'
import { once } from 'node:events'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { randomUUID } from 'node:crypto'
import { createCompactionLedger } from '../lib/conversations.mjs'

const isCompactionRequest = (body) =>
  (body.messages || []).some(
    (m) => typeof m.content === 'string' && m.content.includes('CONTEXT CHECKPOINT COMPACTION'),
  )

test('DeepSeek 缓存命中不重复计入上下文压力，且账单输入口径不变', { timeout: 30000 }, async (t) => {
  const dir = await mkdtemp(join(tmpdir(), 'usage-pressure-'))
  const key = randomUUID()
  const requests = []
  const model = createServer(async (req, res) => {
    let raw = ''
    for await (const part of req) raw += part
    const body = JSON.parse(raw)
    const compaction = isCompactionRequest(body)
    requests.push({ compaction })
    res.writeHead(200, { 'Content-Type': 'text/event-stream' })
    const write = (delta, finish, usage) => {
      const row = { choices: [{ delta, finish_reason: finish }], ...(usage ? { usage } : {}) }
      res.write('data: ' + JSON.stringify(row) + '\n\n')
    }
    if (compaction) {
      write({ content: '## 压缩摘要\n\n测试压缩。' }, 'stop', {
        prompt_tokens: 100000,
        completion_tokens: 100,
        prompt_cache_hit_tokens: 0,
      })
    } else {
      // 真实 prompt 50 万 tokens，其中 49 万命中缓存；按 DSH 的互斥口径，
      // inputTokens=1 万、cacheReadTokens=49 万，压力应为 50 万而不是 99 万。
      write({ content: '第 ' + requests.filter((r) => !r.compaction).length + ' 轮完成' }, 'stop', {
        prompt_tokens: 500000,
        completion_tokens: 10,
        prompt_cache_hit_tokens: 490000,
      })
    }
    res.end('data: [DONE]\n\n')
  })
  model.listen(0, '127.0.0.1')
  await once(model, 'listening')
  const free = createServer().listen(0, '127.0.0.1')
  await once(free, 'listening')
  const port = free.address().port
  free.close()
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
      DEEPSEEK_BASE_URL: 'http://127.0.0.1:' + model.address().port,
      DEEPSEEK_MODEL: 'deepseek-flash',
      DEEPSEEK_API_KEY: key,
      DEEPSEEK_MODEL_PROFILES: JSON.stringify({
        'deepseek-flash': {
          contextWindow: 1000000,
          maxOutput: 393216,
          levels: ['off', 'standard'],
          params: { off: { thinking: { type: 'disabled' } }, standard: {} },
        },
      }),
      DEEPSEEK_GATEWAY_THINKING: 'deepseek',
      BRAVE_SEARCH_API_KEY: '',
      COMPACTION_THRESHOLD_RATIO: '0.6',
      COMPACTION_HEADROOM_TOKENS: '0',
      COMPACTION_MAX_TOKENS: '65536',
      COMPACTION_RETAIN_RATIO: '0.000001',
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
    await rm(dir, { force: true, recursive: true, maxRetries: 3 })
  })
  const api = async (path, b) => {
    const r = await fetch('http://127.0.0.1:' + port + '/api/' + path, {
      headers: { 'X-Compute': '1', 'Content-Type': 'application/json' },
      method: b ? 'POST' : 'GET',
      body: b ? JSON.stringify(b) : undefined,
    })
    const v = await r.json()
    assert.equal(r.status, 200, JSON.stringify(v).slice(0, 300))
    return v
  }
  const done = async (id) => {
    const r = await (await fetch('http://127.0.0.1:' + port + '/api/studio/watch/' + id)).text()
    return JSON.parse(r.trim().split('\n').at(-1).slice(6)).v
  }
  const first = await api('studio/run', {
    text: '测试第一轮缓存命中',
    mode: 'agent',
    web: false,
    thinking: 'off',
  })
  let thread = await done(first.id)
  const second = await api('studio/run', {
    id: first.id,
    text: '测试第二轮不应被重复计费的压力触发压缩',
    mode: 'agent',
    web: false,
    thinking: 'off',
  })
  thread = await done(second.id || first.id)
  const answer = thread.messages.at(-1)
  assert.equal(answer.error, undefined)
  assert.match(answer.text, /第 2 轮完成/)
  assert.equal(requests.filter((r) => r.compaction).length, 0, '50 万真实输入不应在 60% 阈值触发压缩')
  assert.equal((answer.compactions || []).length, 0)
  for (const m of thread.messages.filter((x) => x.role === 'assistant')) {
    assert.equal(m.tokens.input, 500000)
    assert.equal(m.tokens.cached, 490000)
    assert.equal(m.billing.inputTokens, 500000)
    assert.equal(m.billing.cacheHitTokens, 490000)
    assert.equal(m.billing.cacheMissTokens, 10000)
    assert.equal(m.billing.totalTokens, 500010)
  }
})

test('压缩 baseline 记账 · 摘要请求不覆盖普通请求基线，savedTokens 精确且不被后续覆盖', () => {
  const ledger = createCompactionLedger()
  // Normal request: 10k uncached + 490k cache read = 500k total input.
  assert.equal(
    ledger.recordUsage({ inputTokens: 10000, cacheReadTokens: 490000, outputTokens: 10 }),
    500000,
  )
  assert.equal(ledger.lastNormalInput, 500000)

  // Summary request usage has a different prompt (100k) and must not overwrite the normal baseline.
  assert.equal(
    ledger.recordUsage({ inputTokens: 100000, outputTokens: 50 }, { compaction: true }),
    100000,
  )
  assert.equal(ledger.lastNormalInput, 500000)

  // With shadowedTokenCount: savedTokens is the exact shadowed count and is not overwritten later.
  ledger.startCompaction('c1')
  ledger.noteCompactionSummary('c1', 67794)
  const compactions = [ledger.endCompaction('c1', { entryId: 'c1', at: '2026-12-27T00:00:00Z' })]
  assert.equal(compactions[0].savedTokens, 67794)
  assert.equal(compactions[0].baselineInput, 500000)
  const postInput = ledger.recordUsage(
    { inputTokens: 170000, cacheReadTokens: 10000, outputTokens: 20 },
    {},
  )
  assert.equal(postInput, 180000)
  assert.equal(ledger.applyPostCompactionUsage(compactions, postInput), true)
  assert.equal(compactions[0].measuredSavedTokens, 320000)
  assert.equal(compactions[0].savedTokens, 67794)
  assert.equal(ledger.applyPostCompactionUsage(compactions, 190000), false, 'later usage must not overwrite')
  assert.equal(compactions[0].measuredSavedTokens, 320000)

  // Missing shadowedTokenCount: use the normal baseline captured at compaction/start, not summary usage.
  assert.equal(
    ledger.recordUsage({ inputTokens: 500000, cacheReadTokens: 0, outputTokens: 10 }),
    500000,
  )
  ledger.startCompaction('c2')
  ledger.recordUsage({ inputTokens: 80000, outputTokens: 20 }, { compaction: true })
  assert.equal(ledger.lastNormalInput, 500000)
  ledger.noteCompactionSummary('c2', undefined)
  const all = [...compactions, ledger.endCompaction('c2', { entryId: 'c2', at: '2026-12-27T00:00:01Z' })]
  const fallback = all.at(-1)
  assert.equal(fallback.baselineInput, 500000)
  assert.equal(fallback.savedTokens, 0)
  assert.equal(ledger.applyPostCompactionUsage(all, 120000), true)
  assert.equal(fallback.savedTokens, 380000)
  assert.equal(ledger.applyPostCompactionUsage(all, 125000), false)
  assert.equal(fallback.savedTokens, 380000)

  // Billing input total counts input + cacheRead + cacheWrite.
  const ledger3 = createCompactionLedger()
  assert.equal(
    ledger3.recordUsage({
      inputTokens: 1000,
      cacheReadTokens: 200,
      cacheWriteTokens: 50,
      outputTokens: 10,
    }),
    1250,
  )
})

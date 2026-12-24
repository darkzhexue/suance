import test from 'node:test'
import assert from 'node:assert/strict'
import { createServer } from 'node:http'
import { spawn } from 'node:child_process'
import { once } from 'node:events'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { randomUUID } from 'node:crypto'

const isCompactionRequest = (body) =>
  (body.messages || []).some(
    (m) => typeof m.content === 'string' && m.content.includes('CONTEXT CHECKPOINT COMPACTION'),
  )

test('上下文达到阈值自动压缩，摘要请求计入账单，不污染回答', { timeout: 40000 }, async (t) => {
  const dir = await mkdtemp(join(tmpdir(), 'compact-'))
  const key = randomUUID()
  const requests = []
  const model = createServer(async (req, res) => {
    let raw = ''
    for await (const part of req) raw += part
    const body = JSON.parse(raw)
    const compaction = isCompactionRequest(body)
    requests.push({ compaction, messages: body.messages, max_tokens: body.max_tokens })
    res.writeHead(200, { 'Content-Type': 'text/event-stream' })
    const write = (delta, finish, usage) => {
      const row = { choices: [{ delta, finish_reason: finish }] }
      if (usage) row.usage = usage
      res.write('data: ' + JSON.stringify(row) + '\n\n')
    }
    if (compaction) {
      write({ content: '## 压缩摘要\n\n早前的调研任务与关键数据已总结，后续继续。' }, 'stop', {
        prompt_tokens: 16000,
        completion_tokens: 40,
        prompt_cache_hit_tokens: 4000,
      })
    } else {
      write({ content: '压缩后的第二轮回复' }, 'stop', {
        prompt_tokens: 1000,
        completion_tokens: 20,
        prompt_cache_hit_tokens: 100,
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
  let proc
  const url = 'http://127.0.0.1:' + port + '/api/'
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
      DEEPSEEK_MODEL_PROFILES: JSON.stringify({
        'deepseek-flash': {
          contextWindow: 30000,
          maxOutput: 1000,
          levels: ['off', 'standard'],
          params: { off: { thinking: { type: 'disabled' } }, standard: {} },
        },
      }),
      DEEPSEEK_GATEWAY_THINKING: 'deepseek',
      BRAVE_SEARCH_API_KEY: '',
      COMPACTION_THRESHOLD_RATIO: '0.6',
      COMPACTION_HEADROOM_TOKENS: '0',
      COMPACTION_MAX_TOKENS: '2000',
      COMPACTION_RETAIN_RATIO: '0.16',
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
    const r = await fetch(url + path, {
      headers: { 'X-Compute': '1', 'Content-Type': 'application/json' },
      method: b ? 'POST' : 'GET',
      body: b ? JSON.stringify(b) : undefined,
    })
    const v = await r.json()
    assert.equal(r.status, 200, JSON.stringify(v).slice(0, 200))
    return v
  }
  const done = async (id) => {
    const r = await (await fetch(url + 'studio/watch/' + id)).text()
    return JSON.parse(r.trim().split('\n').at(-1).slice(6)).v
  }

  // Several turns push history above 60% of the 30k window; the next pre-step
  // compacts older turns while retaining the recent tail.
  let id = ''
  let thread = null
  for (let turn = 1; turn <= 5; turn += 1) {
    const run = await api('studio/run', {
      ...(id ? { id } : {}),
      text: '任务第' + turn + '轮。' + '甲'.repeat(15000),
      mode: 'agent',
      web: false,
      thinking: 'off',
    })
    id = run.id || id
    thread = await done(id)
    assert.equal(thread.messages.at(-1).error, undefined)
  }
  assert.equal(requests.filter((r) => r.compaction).length, 0)
  const beforeCount = requests.length
  await api('studio/run', {
    id,
    text: '最后一轮 继续推进',
    mode: 'agent',
    web: false,
    thinking: 'off',
  })
  thread = await done(id)
  const answer = thread.messages.at(-1)
  assert.equal(answer.error, undefined)
  assert.equal(answer.text, '压缩后的第二轮回复')
  const lastRequests = requests.slice(beforeCount)
  const compactions = lastRequests.filter((r) => r.compaction)
  const normalRequests = lastRequests.length - compactions.length
  assert.ok(compactions.length >= 1, 'should issue a compaction summary request')
  assert.ok(answer.billing, 'billing should be recorded')
  assert.ok(answer.billing.compactionRequests >= 1)
  assert.ok(Array.isArray(answer.compactions) && answer.compactions.length >= 1)
  assert.ok(answer.compactions[0].savedTokens > 0)
  assert.equal(answer.billing.requests, lastRequests.length)
  assert.equal(answer.tokens.input, normalRequests * 1000 + compactions.length * 16000)
  assert.equal(answer.tokens.output, normalRequests * 20 + compactions.length * 40)
  assert.ok(answer.billing.totalTokens === answer.tokens.input + answer.tokens.output)
  assert.ok(answer.billing.costCNY > 0)
})

import test from 'node:test'
import assert from 'node:assert/strict'
import { createServer } from 'node:http'
import { spawn } from 'node:child_process'
import { once } from 'node:events'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { randomUUID } from 'node:crypto'

test('Ultra 长程模式不限制模型步数/工具调用次数，可超过 AGENT_STEP_LIMIT', { timeout: 30000 }, async (t) => {
  const dir = await mkdtemp(join(tmpdir(), 'ultra-'))
  const key = randomUUID()
  let calls = 0
  const model = createServer(async (req, res) => {
    let raw = ''
    for await (const part of req) raw += part
    calls += 1
    const n = calls
    res.writeHead(200, { 'Content-Type': 'text/event-stream' })
    const send = (delta, finish_reason, usage) => {
      const row = { choices: [{ delta, finish_reason }] }
      if (usage)
        row.usage = {
          prompt_tokens: 1000,
          completion_tokens: 10,
          prompt_cache_hit_tokens: 100,
          ...usage,
        }
      res.write('data: ' + JSON.stringify(row) + '\n\n')
    }
    if (n <= 24) {
      send(
        {
          tool_calls: [
            {
              index: 0,
              id: 'call_' + n,
              function: { name: 'work_plan', arguments: JSON.stringify({ steps: '- [ ] 步骤 ' + n }) },
            },
          ],
        },
        'tool_calls',
        { prompt_tokens: 1000, completion_tokens: 10, prompt_cache_hit_tokens: 100 },
      )
    } else {
      send({ content: '长程任务完成，共推进 ' + (n - 1) + ' 步。' }, 'stop', { prompt_tokens: 1000, completion_tokens: 10, prompt_cache_hit_tokens: 100 })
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
      AGENT_STEP_LIMIT: '20',
      DEEPSEEK_BASE_URL: 'http://127.0.0.1:' + model.address().port,
      DEEPSEEK_MODEL: 'deepseek-flash',
      DEEPSEEK_API_KEY: key,
      DEEPSEEK_MODEL_PROFILES: '',
      DEEPSEEK_GATEWAY_THINKING: 'deepseek',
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
  const run = await api('studio/run', {
    text: '执行一个需要很多步骤的长程任务',
    mode: 'ultra',
    thinking: 'max',
    web: false,
  })
  const thread = await done(run.id)
  const answer = thread.messages.at(-1)
  assert.equal(answer.error, undefined)
  assert.match(answer.text, /长程任务完成/)
  assert.ok(answer.calls > 20, 'Ultra should exceed the normal 20-step limit, got ' + answer.calls)
  assert.ok(calls >= 25)
  assert.equal(answer.billing.priced, true)
  assert.ok(answer.billing.costCNY > 0)
  assert.equal(thread.messages[0].mode, 'ultra')
})

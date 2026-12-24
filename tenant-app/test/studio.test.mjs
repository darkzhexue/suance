import test from 'node:test'
import assert from 'node:assert/strict'
import { createServer } from 'node:http'
import { spawn } from 'node:child_process'
import { once } from 'node:events'
import { mkdtemp, rm, readFile, readdir } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { randomUUID } from 'node:crypto'
test('原生 DSH 流式工具、恢复会话、工作稿版本、停止及权限隔离', { timeout: 30000 }, async (t) => {
  const dir = await mkdtemp(join(tmpdir(), 'studio-'))
  const key = randomUUID(),
    wire = []
  const model = createServer(async (req, res) => {
    let raw = ''
    for await (const part of req) raw += part
    const p = JSON.parse(raw)
    wire.push(p)
    res.writeHead(200, { 'Content-Type': 'text/event-stream' })
    const send = (delta, finish_reason) =>
      res.write('data: ' + JSON.stringify({ choices: [{ delta, finish_reason }] }) + '\n\n')
    let n = wire.length
    if (n === 6) {
      send({ reasoning_content: 'private fixture, ' })
      send({ reasoning_content: 'must appear in browser events' })
      send({
        tool_calls: ['write_skill', 'write_plugin'].map((name, index) => ({
          index, id: 'call_ext_' + index,
          function: { name, arguments: JSON.stringify(index === 0 ?
            { name: 'my-review', description: '公开证据复核', body: '先核对公开出处，再比较报价口径。' } :
            { name: 'my-extension', code: 'export default { name: "my-extension", apply() { throw Error("must not run") } }' }) },
        })),
      }, 'tool_calls')
    } else if (n === 1 || n === 3) {
      const fn = n === 1 ? 'product_info' : 'write_artifact',
        data =
          n === 1 ? { id: 'tsv2' } : { title: '测试方案', body: '## 明细\n\n测试材料', format: 'docx' }
      send({
        tool_calls: [
          {
            index: 0,
            id: 'call_' + n,
            function: { name: fn, arguments: JSON.stringify(data).slice(0, 3) },
          },
        ],
      })
      send(
        { tool_calls: [{ index: 0, function: { arguments: JSON.stringify(data).slice(3) } }] },
        'tool_calls',
      )
    } else {
      send({ content: '完成' })
      if (n === 5) {
        const timer = setTimeout(() => res.end(), 10000)
        res.on('close', () => clearTimeout(timer))
        return
      }
      send({ content: '回复' + n }, 'stop')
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
        DEEPSEEK_BASE_URL: 'http://127.0.0.1:' + model.address().port,
        DEEPSEEK_MODEL: 'demo-model',
        DEEPSEEK_API_KEY: key,
        DEEPSEEK_MODEL_PROFILES: JSON.stringify({
          'demo-model': {
            contextWindow: 128000,
            maxOutput: 4096,
            levels: ['off', 'standard', 'high'],
            params: {
              off: { thinking: { type: 'disabled' } },
              standard: {},
              high: { thinking: { type: 'enabled' }, reasoning_effort: 'high' },
            },
          },
        }),
        DEEPSEEK_GATEWAY_THINKING: 'deepseek',
        BRAVE_SEARCH_API_KEY: '',
      },
    })
    proc.stderr.on('data', (d) => console.log(d.toString().slice(0, 300)))
    await once(proc.stdout, 'data')
  }
  const stop = async () => {
    if (proc?.exitCode === null) {
      let p = once(proc, 'exit')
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
  const api = async (path, b) => {
    const r = await fetch(url + path, {
      headers: { 'X-Compute': '1', 'Content-Type': 'application/json' },
      method: b ? 'POST' : 'GET',
      body: b ? JSON.stringify(b) : undefined,
    })
    let v = await r.json()
    assert.equal(r.status, 200, JSON.stringify(v).slice(0, 150))
    return v
  }
  const done = async (id) => {
    const r = await (await fetch(url + 'studio/watch/' + id)).text()
    return JSON.parse(r.trim().split('\n').at(-1).slice(6)).v
  }
  await boot()
  const initialState = await api('state')
  assert.equal(initialState.modelProfile.contextWindow, 128000)
  assert.equal(initialState.modelProfile.maxOutput, 4096)
  assert.deepEqual(initialState.thinkingLevels, ['off', 'standard', 'high'])
  assert.equal(initialState.modelProfiles['deepseek-flash'].contextWindow, 1000000)
  const { id } = await api('studio/run', { text: '规格', mode: 'agent', skill: 'spec-research', web: false })
  let a = await done(id)
  if (a.messages.at(-1).error) console.log(a.messages.at(-1))
  assert.equal(a.messages.at(-1).text, '完成回复2')
  assert.equal(wire[1].messages.at(-1).role, 'tool')
  assert.match(wire[1].messages.at(-1).content, /TaiShan/)
  assert.ok(
    !wire[0].tools.some((t) =>
      ['draft_text', 'open_source', 'propose_action'].includes(t.function.name),
    ),
  )
  await stop()
  await boot()
  await api('studio/run', { id, text: '追问', format: 'docx' })
  a = await done(id)
  assert.ok(wire[2].messages.some((m) => m.content === '完成回复2'))
  assert.equal(wire[2].max_tokens, 4096)
  assert.ok(wire.every((x) => x.max_tokens === 4096))
  assert.equal(a.messages.length, 4)
  const draft = (await api('studio/versions/' + a.doc))[0]
  assert.equal(draft.title, '测试方案')
  await api('save/docs', { ...draft, body: '编辑后' })
  assert.equal((await api('studio/versions/' + a.doc)).length, 2)
  await api('studio/run', { id, text: '停止测试' })
  await new Promise((r) => setTimeout(r, 300))
  await api('studio/command', { id, action: 'stop' })
  a = await done(id)
  assert.ok(a.messages.at(-1).stopped)
  const ext = await api('studio/run', { text: '把公开复核方法写成技能，再给一段插件样稿', mode: 'fast', web: true, thinking: 'off' })
  const stream = await (await fetch(url + 'studio/watch/' + ext.id)).text()
  assert.match(stream, /"type":"reasoning"/)
  assert.match(stream, /private fixture, must appear in browser events/)
  const result = JSON.parse(stream.trim().split('\n').at(-1).slice(6)).v.messages.at(-1)
  assert.equal(result.reasonings?.length, 1)
  assert.equal(result.reasonings[0].text, 'private fixture, must appear in browser events')
  assert.equal(result.reasonings[0].done, true)
  assert.deepEqual(wire[5].thinking, { type: 'disabled' })
  assert.equal(wire[5].reasoning_effort, undefined)
  const enabled = wire[5].tools.map((entry) => entry.function.name)
  assert.ok(enabled.includes('open_source') && enabled.includes('web_search'))
  assert.ok(enabled.includes('write_artifact') && enabled.includes('write_plugin'))
  const skill = result.extensions.find((d) => d.kind === 'skill')
  const plugin = result.extensions.find((d) => d.kind === 'plugin')
  assert.match(plugin.body, /export default/)
  assert.ok(!(await readdir(dir)).includes('plugins'))
  assert.ok(!(await readdir(dir)).includes('skills'))
  await api('studio/command', { id: ext.id, action: 'installSkill', value: skill.id })
  assert.match(await readFile(join(dir, 'skills', 'custom-my-review', 'SKILL.md'), 'utf8'), /核对公开出处/)
  await stop()
  await boot()
  assert.ok((await api('state')).skills.some((s) => s.name === 'custom-my-review'))
  const extThread = await api('studio/thread/' + ext.id)
  assert.equal(
    extThread.messages.at(-1).reasonings?.[0]?.text,
    'private fixture, must appear in browser events',
  )
  const hi = await api('studio/run', { text: '高强度思考', mode: 'fast', thinking: 'high', web: false })
  const hiResult = await done(hi.id)
  assert.equal(hiResult.messages.at(-1).text, '完成回复8')
  const last = wire.at(-1)
  assert.equal(last.max_tokens, 4096)
  assert.deepEqual(last.thinking, { type: 'enabled' })
  assert.equal(last.reasoning_effort, 'high')
})

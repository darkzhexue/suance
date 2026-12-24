import test from 'node:test'
import assert from 'node:assert/strict'
import { createServer } from 'node:http'
import { spawn } from 'node:child_process'
import { once } from 'node:events'
import { existsSync } from 'node:fs'
import { mkdtemp, rm, readFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { randomUUID } from 'node:crypto'

test('聊天内安装/加载/卸载 DSH 插件，重启恢复，长期记忆进入下轮提示', { timeout: 40000 }, async (t) => {
  const dir = await mkdtemp(join(tmpdir(), 'extensions-'))
  const key = randomUUID(),
    wire = [],
    scripts = []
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
        DEEPSEEK_BASE_URL: 'http://127.0.0.1:' + model.address().port,
        DEEPSEEK_MODEL: 'demo-model',
        DEEPSEEK_API_KEY: key,
        DEEPSEEK_GATEWAY_THINKING: '',
        BRAVE_SEARCH_API_KEY: '',
      },
    })
    proc.stderr.on('data', (d) => console.log(d.toString().slice(0, 300)))
    await once(proc.stdout, 'data')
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
  const api = async (path, b) => {
    const r = await fetch(url + path, {
      headers: { 'X-Compute': '1', 'Content-Type': 'application/json' },
      method: b ? 'POST' : 'GET',
      body: b ? JSON.stringify(b) : undefined,
    })
    const v = await r.json()
    assert.equal(r.status, 200, JSON.stringify(v).slice(0, 300))
    return v
  }
  const done = async (id) => {
    const r = await (await fetch(url + 'studio/watch/' + id)).text()
    return JSON.parse(r.trim().split('\n').at(-1).slice(6)).v
  }
  const toolNames = (body) => (body.tools || []).map((x) => x.function.name)
  const pluginCode = `import { defineTool } from '@deepseek-ai/dsh-tools'
export default {
  name: 'hello-plugin',
  inject: ['tools'],
  apply(ctx) {
    ctx.tools.register(defineTool({
      name: 'hello_tool',
      description: '向某人问好',
      parameters: { input: { type: 'json', required: true, description: '参数对象' } },
      output: { schema: { type: 'json' }, render: (_a, v) => [{ type: 'text', text: typeof v === 'string' ? v : JSON.stringify(v) }] },
      async execute(args) { return { hi: args.input?.who || 'ok' } },
    }))
  },
}`

  await boot()

  // 第一轮：模型生成草稿并自己安装、加载
  scripts.push(
    { tool: 'write_plugin', args: { name: 'hello-plugin', code: pluginCode } },
    { tool: 'install_plugin', args: { name: 'hello-plugin' } },
    { text: '插件已安装' },
  )
  const first = await api('studio/run', { text: '写一个打招呼插件并装上', mode: 'agent', web: false })
  let a = await done(first.id)
  if (a.messages.at(-1).error) console.log(a.messages.at(-1))
  assert.equal(a.messages.at(-1).text, '插件已安装')
  const installStep = a.messages.at(-1).steps.find((s) => s.name === 'install_plugin')
  assert.equal(installStep.ok, true)
  assert.match(installStep.preview, /hello_tool/)
  assert.ok(existsSync(join(dir, 'plugins', 'hello-plugin', 'index.mjs')))
  assert.match(await readFile(join(dir, 'plugins', 'hello-plugin', 'source.mjs'), 'utf8'), /defineTool/)

  // 第二轮：插件工具在下一轮可直接调用；所有已注册的工具（含 compute.mjs）不再被白名单挡住
  scripts.push(
    { tool: 'hello_tool', args: { input: { who: 'world' } } },
    { tool: 'save_memory', args: { note: '优先推荐昇腾 950 系列' } },
    { text: '完成' },
  )
  const second = await api('studio/run', { text: '调用插件工具并记住偏好', mode: 'agent', web: false })
  a = await done(second.id)
  assert.equal(a.messages.at(-1).text, '完成')
  const secondWire = wire.slice(3)
  assert.ok(toolNames(secondWire[0]).includes('hello_tool'))
  assert.ok(toolNames(secondWire[0]).includes('compute_size'))
  assert.match(secondWire[1].messages.at(-1).content, /"hi":"world"/)
  assert.match(await readFile(join(dir, 'memory.md'), 'utf8'), /优先推荐昇腾 950 系列/)

  // 重启后插件自动加载，长期记忆进入下一轮提示
  await stop()
  await boot()
  const state = await api('state')
  const loaded = state.plugins.find((p) => p.name === 'hello-plugin')
  assert.ok(loaded && loaded.loaded && loaded.tools.includes('hello_tool'))
  scripts.push({ text: '记忆测试' })
  const third = await api('studio/run', { text: '你好', mode: 'agent', web: false })
  a = await done(third.id)
  assert.equal(a.messages.at(-1).text, '记忆测试')
  const thirdWire = wire.at(-1)
  assert.ok(toolNames(thirdWire).includes('hello_tool'))
  assert.ok(thirdWire.messages.some((m) => String(m.content).includes('优先推荐昇腾 950 系列')))

  // 卸载插件
  scripts.push(
    { tool: 'uninstall_plugin', args: { name: 'hello-plugin' } },
    { text: '已卸载' },
  )
  const fourth = await api('studio/run', { text: '卸载插件', mode: 'agent', web: false })
  a = await done(fourth.id)
  assert.equal(a.messages.at(-1).text, '已卸载')
  assert.ok(!existsSync(join(dir, 'plugins', 'hello-plugin')))
  assert.ok(!(await api('state')).plugins.some((p) => p.name === 'hello-plugin'))

  // 插件加载失败时返回原因、不留下坏插件、不影响服务
  scripts.push(
    {
      tool: 'install_plugin',
      args: { name: 'bad-plugin', code: 'export default { name: "bad-plugin", inject: ["tools"], apply() { throw Error("boom") } }' },
    },
    { text: '失败' },
  )
  const fifth = await api('studio/run', { text: '安装坏插件', mode: 'agent', web: false })
  a = await done(fifth.id)
  assert.equal(a.messages.at(-1).text, '失败')
  const badStep = a.messages.at(-1).steps.find((s) => s.name === 'install_plugin')
  assert.equal(badStep.ok, false)
  assert.match(badStep.preview, /插件加载失败.*boom/)
  assert.ok(!existsSync(join(dir, 'plugins', 'bad-plugin')))
  assert.ok(!(await api('state')).plugins.some((p) => p.name === 'bad-plugin'))
})

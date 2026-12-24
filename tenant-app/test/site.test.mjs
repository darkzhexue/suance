import test from 'node:test'
import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { once } from 'node:events'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { randomUUID, randomBytes, scryptSync } from 'node:crypto'
import { createServer } from 'node:net'
import { demos } from '../lib/logic.mjs'

test('独立生产进程 · 登录、空白工作区、更新冲突、重启恢复与注销', { timeout: 25000 }, async (t) => {
  const dir = await mkdtemp(join(tmpdir(), 'compute-test-'))
  const password = randomUUID().slice(0, 10)
  const alternate = randomUUID().slice(0, 9)
  const hashes = [password, alternate]
    .map((input) => {
      const salt = randomBytes(16)
      const key = scryptSync(input, salt, 32, { N: 32768, r: 8, p: 3, maxmem: 64 * 1024 * 1024 })
      return ['s1', salt.toString('hex'), key.toString('hex')].join(':')
    })
    .join(',')
  const socket = createServer().listen(0, '127.0.0.1')
  await once(socket, 'listening')
  const port = socket.address().port
  await new Promise((r) => socket.close(r))
  const url = 'http://127.0.0.1:' + port + '/api/'
  let processRef,
    cookie = ''
  async function start() {
    processRef = spawn(process.execPath, ['server.mjs'], {
      windowsHide: true,
      env: {
        ...process.env,
        APP_PASSWORD: '',
        APP_PASSWORD_HASHES: hashes,
        NODE_ENV: 'production',
        PORT: String(port),
        DATA_DIR: dir,
        COOKIE_SECURE: '0',
        DEEPSEEK_MODEL: '',
        DEEPSEEK_API_KEY: '',
        DEEPSEEK_MODEL_PROFILES: '',
        BRAVE_SEARCH_API_KEY: '',
      },
    })
    await Promise.race([
      once(processRef.stdout, 'data'),
      once(processRef, 'exit').then(() => {
        throw Error('启动失败')
      }),
    ])
  }
  async function stop() {
    if (processRef && processRef.exitCode === null) {
      const exited = once(processRef, 'exit')
      processRef.kill()
      await exited
    }
  }
  t.after(async () => {
    await stop()
    await rm(dir, { recursive: true, force: true, maxRetries: 3 })
  })
  const api = (path, body) =>
    fetch(url + path, {
      headers: { 'Content-Type': 'application/json', 'X-Compute': '1', 'X-Space': 'demo', cookie },
      method: body ? 'POST' : 'GET',
      body: body ? JSON.stringify(body) : undefined,
    })
  const login = async (input = password) => {
    const r = await api('login', { password: input })
    assert.equal(r.status, 200)
    cookie = r.headers.get('set-cookie').split(';')[0]
  }
  await start()
  assert.equal((await api('state')).status, 401)
  assert.equal((await api('login', { password: '' })).status, 403)
  assert.equal((await api('login', { password: randomUUID() })).status, 403)
  await login()
  const initial = await (await api('state')).json()
  assert.equal(initial.space, 'real')
  assert.equal(initial.appVersion, '3.0.0')
  assert.equal(initial.deals.length, 0)
  assert.equal(initial.model, '')
  assert.equal(initial.modelKeyConfigured, false)
  assert.equal(initial.defaultModel, 'deepseek-flash')
  assert.equal(initial.modelProfiles['deepseek-flash'].contextWindow, 1000000)
  assert.equal(initial.modelProfiles['deepseek-flash'].maxOutput, 393216)
  assert.deepEqual(initial.thinkingLevels, ['off', 'low', 'standard', 'high', 'max'])
  assert.deepEqual(initial.officialModels.map((x) => x.id), ['deepseek-flash', 'deepseek-v4-pro'])
  const testSecret = randomUUID()
  assert.equal(
    (await api('provider', { password: 'wrong', model: 'example', key: testSecret })).status,
    403,
  )
  assert.equal((await api('provider', { password, model: 'example', key: testSecret })).status, 200)
  assert.equal((await (await api('state')).text()).includes(testSecret), false)
  const exampleProfile = {
    contextWindow: 128000,
    maxOutput: 8192,
    levels: ['off', 'low', 'high'],
    params: {
      off: { thinking: { type: 'disabled' } },
      low: { reasoning_effort: 'low' },
      high: { thinking: { type: 'enabled' }, reasoning_effort: 'high' },
    },
  }
  assert.equal(
    (await api('provider', { password, model: 'example', profiles: { example: exampleProfile } })).status,
    200,
  )
  const configuredState = await (await api('state')).json()
  assert.equal(configuredState.model, 'example')
  assert.equal(configuredState.modelKeyConfigured, true)
  assert.equal(configuredState.modelProfile.contextWindow, 128000)
  assert.equal(configuredState.modelProfile.maxOutput, 8192)
  assert.deepEqual(configuredState.thinkingLevels, ['off', 'low', 'high'])
  assert.equal(configuredState.modelProfiles['deepseek-flash'].maxOutput, 393216)
  assert.equal(configuredState.modelProfiles.example.contextWindow, 128000)
  assert.equal(JSON.stringify(configuredState).includes(testSecret), false)
  assert.equal(
    (await api('provider', {
      password,
      model: 'example',
      profiles: { example: { contextWindow: 1000, maxOutput: 2000 } },
    })).status,
    400,
  )
  assert.equal((await (await api('state')).json()).modelProfile.maxOutput, 8192)
  const x = demos()[0]
  delete x.id
  const saved = await (await api('save/deals', x)).json()
  assert.equal(saved.version, 1)
  assert.equal((await api('save/deals', { ...saved, amount: 99 })).status, 200)
  assert.equal((await api('save/deals', saved)).status, 400)
  await stop()
  await start()
  assert.equal((await api('state')).status, 401)
  await login(alternate)
  const stored = await (await api('state')).json()
  assert.equal(stored.deals[0].amount, 99)
  assert.equal(stored.model, 'example')
  assert.equal(stored.modelProfile.contextWindow, 128000)
  assert.equal(stored.modelProfile.maxOutput, 8192)
  assert.deepEqual(stored.thinkingLevels, ['off', 'low', 'high'])
  assert.equal((await api('provider', { password: alternate, reset: true })).status, 200)
  const resetState = await (await api('state')).json()
  assert.equal(resetState.model, '')
  assert.equal(resetState.modelKeyConfigured, false)
  assert.equal(resetState.modelProfiles.example, undefined)
  assert.equal(resetState.modelProfiles['deepseek-flash'].contextWindow, 1000000)
  assert.equal(resetState.modelProfile.maxOutput, 393216)
  assert.equal((await api('provider', { password: alternate, key: randomUUID() })).status, 200)
  const defaultState = await (await api('state')).json()
  assert.equal(defaultState.model, 'deepseek-flash')
  assert.equal(defaultState.modelKeyConfigured, true)
  assert.equal(defaultState.modelProfile.maxOutput, 393216)
  assert.equal(defaultState.deepseekSearch, true)
  assert.equal(defaultState.deepseekSearchKey, false)
  assert.equal((await api('provider', { password: alternate, searchKey: 'search-fixture' })).status, 200)
  let searchState = await (await api('state')).json()
  assert.equal(searchState.deepseekSearch, true)
  assert.equal(searchState.deepseekSearchKey, true)
  assert.equal(JSON.stringify(searchState).includes('search-fixture'), false)
  assert.equal((await api('provider', { password: alternate, reuseSearchKey: true })).status, 200)
  searchState = await (await api('state')).json()
  assert.equal(searchState.deepseekSearch, true)
  assert.equal(searchState.deepseekSearchKey, false)
  await api('logout', {})
  assert.equal((await api('state')).status, 401)
})

import test from 'node:test'
import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { once } from 'node:events'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { randomUUID } from 'node:crypto'
import { createServer } from 'node:net'

async function freePort() {
  const socket = createServer().listen(0, '127.0.0.1')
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

const cleanEnv = {
  APP_PASSWORD: '',
  APP_PASSWORD_HASHES: '',
  DEEPSEEK_MODEL: '',
  DEEPSEEK_API_KEY: '',
  DEEPSEEK_MODEL_PROFILES: '',
  BRAVE_SEARCH_API_KEY: '',
  SHARED_LIBRARY_URL: '',
  SHARED_DOCS_URL: '',
  SHARED_SERVICE_TOKEN: '',
  COOKIE_SECURE: '0',
}

test('网关认证容器模式 · 免本地密码、请求头校验、登录与配置持久化', { timeout: 25000 }, async (t) => {
  const dir = await mkdtemp(join(tmpdir(), 'gateway-'))
  const port = await freePort()
  const secret = randomUUID()
  const tenant = 'tenant-alice'
  const base = 'http://127.0.0.1:' + port + '/api/'
  const env = {
    ...cleanEnv,
    NODE_ENV: 'production',
    PORT: String(port),
    HOST: '0.0.0.0',
    DATA_DIR: dir,
    GATEWAY_AUTH_SECRET: secret,
    TENANT_USER: tenant,
  }
  let proc
  t.after(async () => {
    await stop(proc)
    await rm(dir, { recursive: true, force: true, maxRetries: 3 })
  })
  const auth = { 'x-suance-gateway': secret }
  const call = (path, { method = 'GET', body, headers = {} } = {}) =>
    fetch(base + path, {
      method,
      headers: {
        ...(body !== undefined ? { 'Content-Type': 'application/json', 'X-Compute': '1' } : {}),
        ...headers,
      },
      body: body !== undefined ? JSON.stringify(body) : undefined,
    })
  const denied = async (res) => {
    assert.equal(res.status, 401)
    assert.deepEqual(await res.json(), { error: '请先登录' })
  }

  proc = await boot(env)

  // /api/* is closed without the exact gateway header.
  await denied(await call('state'))
  await denied(await call('state', { headers: { 'x-suance-gateway': randomUUID() } }))
  await denied(await call('state', { headers: { 'x-suance-gateway': secret.slice(1) } }))
  const opened = await call('state', { headers: auth })
  assert.equal(opened.status, 200)
  const initial = await opened.json()
  assert.equal(initial.gateway, true)
  assert.equal(initial.login, false)
  assert.equal(initial.canConfigure, true)
  assert.equal(initial.preview, false)
  assert.equal(initial.user, tenant)
  assert.equal(initial.logoutUrl, '/logout')
  assert.equal(initial.space, 'real')
  assert.equal(initial.deals.length, 0)
  const demoSpace = await (await call('state', { headers: { ...auth, 'X-Space': 'demo' } })).json()
  assert.equal(demoSpace.space, 'real')
  const named = await (
    await call('state', { headers: { ...auth, 'x-suance-user': 'guest-2' } })
  ).json()
  assert.equal(named.user, 'guest-2')

  // Static file middleware uses the same gateway check.
  await denied(await call('studio/file'))
  const passed = await call('studio/file', { headers: auth })
  assert.notEqual(passed.status, 401)

  // Login/logout endpoints exist for gateway mode without exposing a local bypass.
  await denied(await call('login', { method: 'POST', body: {} }))
  const login = await call('login', { method: 'POST', body: {}, headers: auth })
  assert.equal(login.status, 200)
  assert.deepEqual(await login.json(), { ok: true, gateway: true })
  await denied(await call('logout', { method: 'POST', body: {} }))
  const logout = await call('logout', { method: 'POST', body: {}, headers: auth })
  assert.equal(logout.status, 200)
  assert.deepEqual(await logout.json(), { ok: true, logoutUrl: '/logout' })

  // Provider settings work through the gateway without a local site password.
  const apiKey = 'sk-gateway-' + randomUUID()
  await denied(await call('provider', { method: 'POST', body: { model: 'gateway-model', key: apiKey } }))
  const saved = await call('provider', {
    method: 'POST',
    body: { model: 'gateway-model', key: apiKey },
    headers: auth,
  })
  assert.equal(saved.status, 200)
  const configured = await (await call('state', { headers: auth })).json()
  assert.equal(configured.model, 'gateway-model')
  assert.equal(configured.hasOverrides, true)
  assert.equal(JSON.stringify(configured).includes(apiKey), false)

  await stop(proc)
  proc = await boot(env)
  await denied(await call('state'))
  const restarted = await (await call('state', { headers: auth })).json()
  assert.equal(restarted.model, 'gateway-model')
  assert.equal(restarted.gateway, true)
})

test('旧登录模式 · 未设置网关密钥时不接受网关头绕过', { timeout: 25000 }, async (t) => {
  const dir = await mkdtemp(join(tmpdir(), 'gateway-legacy-'))
  const port = await freePort()
  const password = 'legacy-password-12345'
  const base = 'http://127.0.0.1:' + port + '/api/'
  const proc = await boot({
    ...cleanEnv,
    NODE_ENV: 'production',
    PORT: String(port),
    DATA_DIR: dir,
    APP_PASSWORD: password,
    GATEWAY_AUTH_SECRET: '',
    TENANT_USER: 'ignored',
  })
  t.after(async () => {
    await stop(proc)
    await rm(dir, { recursive: true, force: true, maxRetries: 3 })
  })
  const call = (path, { method = 'GET', body, headers = {} } = {}) =>
    fetch(base + path, {
      method,
      headers: {
        ...(body !== undefined ? { 'Content-Type': 'application/json', 'X-Compute': '1' } : {}),
        ...headers,
      },
      body: body !== undefined ? JSON.stringify(body) : undefined,
    })
  assert.equal((await call('state')).status, 401)
  assert.equal(
    (
      await call('state', {
        headers: { 'x-suance-gateway': 'anything', 'x-suance-user': 'intruder' },
      })
    ).status,
    401,
  )
  const login = await call('login', { method: 'POST', body: { password } })
  assert.equal(login.status, 200)
  const cookie = login.headers.get('set-cookie').split(';')[0]
  const state = await (await call('state', { headers: { cookie } })).json()
  assert.equal(state.gateway, false)
  assert.equal(state.login, true)
  assert.equal(state.user, '')
  assert.equal(state.logoutUrl, '')
  assert.equal(state.canConfigure, true)
})

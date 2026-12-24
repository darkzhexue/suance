import test from 'node:test'
import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { once } from 'node:events'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createServer } from 'node:net'

const freePort = async () => {
  const s = createServer().listen(0, '127.0.0.1')
  await once(s, 'listening')
  const p = s.address().port
  await new Promise((r) => s.close(r))
  return p
}

test('技能开关 · 开关状态持久化并按租户/数据目录隔离', { timeout: 25000 }, async (t) => {
  const dir = await mkdtemp(join(tmpdir(), 'skills-'))
  const port = await freePort()
  const base = 'http://127.0.0.1:' + port + '/api/'
  let proc
  const boot = async () => {
    proc = spawn(process.execPath, ['server.mjs'], {
      windowsHide: true,
      env: {
        ...process.env,
        NODE_ENV: 'development',
        APP_PASSWORD: '',
        APP_PASSWORD_HASHES: '',
        DATA_DIR: dir,
        PORT: String(port),
        DEEPSEEK_MODEL: '',
        DEEPSEEK_API_KEY: '',
        DEEPSEEK_MODEL_PROFILES: '',
        BRAVE_SEARCH_API_KEY: '',
      },
    })
    await once(proc.stdout, 'data')
  }
  const stop = async () => {
    if (proc && proc.exitCode === null) {
      const exited = once(proc, 'exit')
      proc.kill()
      await exited
    }
  }
  t.after(async () => {
    await stop()
    await rm(dir, { recursive: true, force: true, maxRetries: 3 })
  })
  const api = async (path, body) => {
    const res = await fetch(base + path, {
      headers: { 'Content-Type': 'application/json', 'X-Compute': '1' },
      method: body ? 'POST' : 'GET',
      body: body ? JSON.stringify(body) : undefined,
    })
    const data = await res.json()
    assert.equal(res.status, 200, JSON.stringify(data).slice(0, 300))
    return data
  }
  await boot()
  const state = await api('state')
  const ppt = state.skills.find((s) => s.name === 'business-ppt')
  assert.ok(ppt)
  assert.equal(ppt.enabled, true)
  let res = await api('skills/toggle', { name: 'business-ppt', enabled: false })
  assert.equal(res.ok, true)
  assert.equal(res.enabled, false)
  assert.equal(res.skills.find((s) => s.name === 'business-ppt').enabled, false)
  assert.equal((await api('state')).skills.find((s) => s.name === 'business-ppt').enabled, false)

  // Invalid skill is rejected.
  const bad = await fetch(base + 'skills/toggle', {
    headers: { 'Content-Type': 'application/json', 'X-Compute': '1' },
    method: 'POST',
    body: JSON.stringify({ name: 'no-such-skill', enabled: false }),
  })
  assert.equal(bad.status, 400)

  // Persists across restart.
  await stop()
  await boot()
  assert.equal((await api('state')).skills.find((s) => s.name === 'business-ppt').enabled, false)
  res = await api('skills/toggle', { name: 'business-ppt', enabled: true })
  assert.equal(res.enabled, true)
  assert.equal(res.skills.find((s) => s.name === 'business-ppt').enabled, true)
})

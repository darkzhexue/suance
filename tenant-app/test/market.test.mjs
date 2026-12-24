import test from 'node:test'
import assert from 'node:assert/strict'
import { createServer } from 'node:http'
import { spawn } from 'node:child_process'
import { once } from 'node:events'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { dshMarketMeta, dshMarketSearch, dshMarketPlugin } from '../lib/dsh-market.mjs'

test('DSH Market 目录：真实社区插件、搜索、分类、排序、分页与详情', () => {
  const { meta, categories } = dshMarketMeta()
  assert.match(meta.title, /DSH Market/)
  assert.ok(meta.count >= 16000, '目录条目数 ' + meta.count)
  assert.ok(meta.updated >= '2026-12-01')
  assert.ok(categories.some((c) => c.id === 'ui') && categories.some((c) => c.id === 'tools'))
  assert.equal(
    categories.reduce((sum, c) => sum + c.count, 0),
    meta.count,
  )

  const first = dshMarketSearch({ sort: 'popular', page: 1, limit: 10 })
  assert.equal(first.items.length, 10)
  assert.ok(first.total >= 16000)
  assert.ok(first.pages > 100)
  assert.ok(first.items[0].downloads >= first.items[9].downloads)
  assert.match(first.items[0].install, /^dsh plugin --profile web add /)
  const secondPage = dshMarketSearch({ sort: 'popular', page: 2, limit: 10 })
  assert.notEqual(secondPage.items[0].name, first.items[0].name)

  const found = dshMarketSearch({ q: 'dshmarket', sort: 'stars', limit: 10 })
  const dshmarket = found.items.find((x) => x.npm === 'dshmarket')
  assert.ok(dshmarket, '应能搜到 dshmarket 插件')
  assert.equal(dshmarket.install, 'dsh plugin --profile web add dshmarket')
  assert.ok(dshmarket.stars > 1000)

  const zh = dshMarketSearch({ q: '上下文 压缩', sort: 'popular', limit: 10 })
  assert.ok(zh.total > 0)
  assert.ok(zh.items.some((x) => x.name === 'billion-context'))

  const cat = dshMarketSearch({ category: 'theme', sort: 'newest', limit: 5 })
  assert.ok(cat.total > 100)
  assert.ok(cat.items.every((x) => x.category === 'theme'))

  const detail = dshMarketPlugin('dsh-market')
  assert.equal(detail.npm, 'dshmarket')
  assert.equal(detail.categoryZh, '插件市场与管理')
  assert.ok(detail.url.startsWith('https://github.com/'))
  assert.equal(dshMarketPlugin('does-not-exist-plugin-xyz'), null)
})

test('DSH Market HTTP 接口：列表查询与插件详情', { timeout: 30000 }, async (t) => {
  const dir = await mkdtemp(join(tmpdir(), 'dsh-market-http-'))
  const free = createServer().listen(0, '127.0.0.1')
  await once(free, 'listening')
  const port = free.address().port
  free.close()
  let proc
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
        DEEPSEEK_BASE_URL: 'http://127.0.0.1:1',
        DEEPSEEK_MODEL: '',
        DEEPSEEK_API_KEY: '',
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
    await rm(dir, { force: true, recursive: true, maxRetries: 3 })
  })
  const url = 'http://127.0.0.1:' + port + '/api/'
  const get = async (path, expect = 200) => {
    const r = await fetch(url + path, { headers: { 'X-Compute': '1' } })
    const data = await r.json()
    assert.equal(r.status, expect, JSON.stringify(data).slice(0, 300))
    return data
  }
  await boot()
  const meta = await get('market/meta')
  assert.ok(meta.meta.count >= 16000)
  const list = await get('market/list?sort=stars&category=tools&page=1&limit=12')
  assert.equal(list.items.length, 12)
  assert.ok(list.items.every((x) => x.category === 'tools'))
  assert.ok(list.items[0].stars >= list.items[1].stars)
  const search = await get('market/list?q=' + encodeURIComponent('billion-context'))
  assert.ok(search.items.some((x) => x.name === 'billion-context'))
  const detail = await get('market/plugin?name=dshmarket')
  assert.equal(detail.install, 'dsh plugin --profile web add dshmarket')
  const missing = await get('market/plugin?name=no-such-plugin-xxx', 404)
  assert.match(missing.error, /插件不存在/)
})

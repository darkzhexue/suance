import test from 'node:test'
import assert from 'node:assert/strict'
import { products, compare, size } from '../lib/logic.mjs'
import { identify, searchProducts, canSize } from '../public/product-model.js'
import { guardedReference } from '../lib/research.mjs'
const get = (q) => identify(products, q)
test('完整型号可反查，950 平台与 E 后缀隔离', () => {
  assert.equal(new Set(products.map((x) => x.id)).size, products.length)
  for (const p of products) {
    assert.equal(get(p.name)?.id, p.id)
    if (p.status !== 'spec') assert.ok(!canSize(p))
    for (const x of p.resources) assert.ok(x.url.startsWith('https://support.huawei.com/'))
  }
  for (const [q, id] of Object.entries({
    atlas950: 'atlas950',
    '950 DT': 'ascend950dt',
    昇腾950PR: 'ascend950pr',
    '850E': 'atlas850e',
    '650E': 'atlas650e',
    150: 'atlas150',
    'Atlas 850': 'atlas850',
    'Atlas 650': 'atlas650',
    'Atlas950 Flex': 'atlas950flex',
  }))
    assert.equal(get(q)?.id, id)
  assert.equal(get('950'), null)
  assert.ok(searchProducts(products, '950PR').some((p) => p.name === 'Atlas 150'))
  assert.ok(!searchProducts(products, '850').some((p) => p.id === 'atlas850e'))
  assert.deepEqual(
    searchProducts(products, '').slice(0, 14).map((p) => p.id),
    [
      'atlas950',
      'ascend950dt',
      'ascend950pr',
      'atlas950flex',
      'kp950',
      'ts950pod',
      's950x00',
      'ts9502280',
      'atlas850e',
      'atlas650e',
      'atlas150',
      'atlas350',
      'atlas850',
      'atlas650',
    ],
  )
})
test('动态页签不会误采默认机型', () => {
  for (const key of ['Atlas 150', '950DT', '850E', 'Atlas 800T A2']) {
    const p = get(key),
      r = guardedReference(new URL(key==='Atlas 800T A2'?p.refs.find(x=>x.url.includes('ai-server?tag=')).url:p.url))
    assert.equal(r.mode, 'snapshot')
    assert.ok(r.title.startsWith(p.name))
  }
  assert.match(guardedReference(new URL(get('150').url)).excerpt, /84 GB/)
  assert.throws(() => guardedReference(new URL('https://www.hiascend.com/hardware/cluster?tag=missing')))
})
test('节点与板卡用量，按档位校验电力和物理内存', () => {
  const rack = (q, n) => {
    const p = get(q)
    return size(p, {
      ram: p.ram[0],
      drive: p.drives[0],
      slots: 24,
      gb: 64,
      disks: 4,
      tb: 3.84,
      raid: '直通',
      reserve: 0,
      groupSize: n,
    })
  }
  assert.equal(rack('850E', 96).nodes, 12)
  assert.equal(rack('650E', 16).nodes, 2)
  assert.throws(() => rack('650E', 96))
  assert.match(size(get('Atlas950'), { groupSize: 1024 }).body, /98,304/)
  assert.doesNotMatch(size(get('Atlas950'), { groupSize: 64 }).summary, /20 柜/)
  assert.match(size(get('150'), { nodes: 4, groupSize: 4 }).summary, /336 GB/)
  assert.match(size(get('350'), { nodes: 4, groupSize: 4 }).summary, /448 GB/)
  assert.throws(() => size(get('950DT'), { nodes: 1 }))
  const c = compare(...['150', '350', '850E', '650E'].map(get))
  assert.ok(c.rows.every((r) => r.length === 5))
  assert.ok(!/nullU|undefined/.test(c.body))
})

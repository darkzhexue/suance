import test from 'node:test'
import assert from 'node:assert/strict'
import { products, size, compare, validateProduct, validateDeal, demos, day } from '../lib/logic.mjs'
import { bootstrap } from '../harness.mjs'
import { publicUrl } from '../lib/research.mjs'
import { word } from '../lib/word.mjs'
import { once } from 'node:events'
import http from 'node:http'

const p = products[0],
  base = {
    ram: p.ram[0],
    drive: p.drives[0],
    nodes: 2,
    reserve: 1,
    gb: 64,
    slots: 16,
    disks: 4,
    raid: 'RAID 6',
    tb: 3.84,
    core: 64,
  }
test('内置规格遵守与手工维护相同的结构', () => {
  for (const item of products) {
    const result = validateProduct(item)
    assert.equal(result.name, item.name)
    publicUrl(result.url)
  }
  assert.notEqual(products[0].url, products[1].url)
})
test('按单一瓶颈向上取整，采购计冗余，业务容量排除冗余', () => {
  const v = size(p, { ...base, needRam: 2049, needDisk: 31, throughput: 400, perNode: 110 })
  assert.equal(v.nodes, 5)
  assert.equal(v.rows[1][2], '6 台')
  assert.match(v.summary, /38.4 TB/)
  assert.match(v.summary, /5120 GB/)
})
test('拒绝跨代内存、错误 RAID 和未经验证的单机吞吐', () => {
  for (const change of [
    { ram: 'DDR4/16', slots: 32 },
    { ram: 'DDR3/16' },
    { raid: 'RAID 10', disks: 5 },
    { raid: 'RAID 5', disks: 2 },
    { disks: 9 },
    { throughput: 100, perNode: 0 },
    { core: 53 },
  ])
    assert.throws(() => size(p, { ...base, ...change }), /校验/)
  assert.throws(
    () => size(products[4], { ...base, ram: 'DDR4/32', drive: products[4].drives[0], gb: 128 }),
    /容量/,
  )
})
test('对比保留双来源，不能自行和自身比较', () => {
  const c = compare(p, products[6])
  assert.ok(c.body.includes(p.url) && c.body.includes(products[6].url))
  assert.throws(() => compare(p, p))
})
test('商机阶段与历史保留，校验日期和待办', () => {
  const d = demos()[0]
  const changed = validateDeal({ ...d, stage: 4, log: '核对交付日期' }, d)
  assert.match(changed.history[0].text, /核对交付日期/)
  assert.throws(() => validateDeal({ ...d, due: '2026-02-30' }))
  assert.throws(() => validateDeal({ ...d, next: '' }))
  assert.equal(validateDeal({ ...d, stage: 6, next: '', due: '' }).due, '')
  assert.equal(day().length, 10)
})
test('公开资料限定原厂 HTTPS 站点', () => {
  for (const s of [
    'file:///x',
    'http://e.huawei.com',
    'https://localhost',
    'https://e.huawei.com:99',
    'https://e.huawei.com.other.test',
    'https://u@e.huawei.com',
  ])
    assert.throws(() => publicUrl(s))
})
test('DSH 实际注册、原生批处理、技能加载', async (t) => {
  const engine = await bootstrap([['size_test', '测算', (i) => size(p, i)]])
  t.after(() => engine.close())
  const list = await engine.ctx.skills.list()
  for (const name of [
    'compute-sizing',
    'fair-compare',
    'field-document',
    'sales-review',
    'spec-research',
    'tech-brief',
    'bid-review',
    'poc-design',
    'executive-deck',
    'business-ppt',
    'meeting-to-action',
    'cost-review',
    'review-redline',
  ]) {
    assert.ok(list.some((i) => i.name === name))
    assert.ok((await engine.ctx.skills.get(name)).content.length > 100)
  }
  const result = await engine.call('size_test', base)
  assert.equal(result.nodes, 2)
  await assert.rejects(engine.call('size_test', { ...base, disks: 99 }), /校验/)
})
test('Word 导出为可解包文档', async () => {
  const bytes = await word('配置单', size(p, base).body)
  assert.equal(bytes.subarray(0, 2).toString(), 'PK')
  assert.ok(bytes.includes(Buffer.from('word/document.xml')))
})

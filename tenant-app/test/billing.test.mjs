import test from 'node:test'
import assert from 'node:assert/strict'
import {
  PRICING_VERSION,
  addUsageToBilling,
  billingForUsage,
  billingFromTokens,
  isPeakTime,
  priceFor,
} from '../lib/billing.mjs'

const at = (text) => new Date(text)

test('官方计价 · 高峰/空闲、缓存命中与输出计费', () => {
  const lunch = at('2026-12-25T13:00:00+08:00')
  const morning = at('2026-12-25T10:00:00+08:00')
  assert.equal(isPeakTime(morning), true)
  assert.equal(isPeakTime(lunch), false)
  assert.equal(isPeakTime(at('2026-12-26T10:00:00+08:00')), false, '周末空闲')
  assert.equal(isPeakTime(at('2026-10-01T10:00:00+08:00')), false, '法定节假日空闲')

  const p = priceFor('deepseek-flash', morning)
  assert.equal(p.period, 'peak')
  assert.deepEqual([p.cacheHit, p.cacheMiss, p.output], [0.04, 2, 8])
  const off = priceFor('deepseek-flash', lunch)
  assert.deepEqual([off.cacheHit, off.cacheMiss, off.output], [0.02, 1, 4])

  // flash 高峰：40 万缓存命中 + 60 万未命中 + 10 万输出
  const flash = billingForUsage(
    'deepseek-flash',
    { input: 1_000_000, cached: 400_000, output: 100_000, reasoning: 60_000 },
    morning,
  )
  assert.equal(flash.cacheHitTokens, 400_000)
  assert.equal(flash.cacheMissTokens, 600_000)
  assert.equal(flash.outputTokens, 100_000)
  assert.equal(flash.reasoningTokens, 60_000, '推理是输出子集，不单独计费')
  assert.equal(flash.totalTokens, 1_100_000)
  assert.ok(Math.abs(flash.costCNY - 2.016) < 1e-9)

  const offcost = billingForUsage(
    'deepseek-flash',
    { input: 1_000_000, cached: 400_000, output: 100_000 },
    lunch,
  )
  assert.ok(Math.abs(offcost.costCNY - 1.008) < 1e-9)

  const pro = billingForUsage(
    'deepseek-v4-pro',
    { input: 1_000_000, cached: 0, output: 0 },
    morning,
  )
  assert.equal(pro.costCNY, 9)

  const alias = priceFor('deepseek-v4-flash', morning)
  assert.equal(alias.model, 'deepseek-flash')
  const unknown = billingForUsage('custom-model', { input: 1000, output: 10 }, morning)
  assert.equal(unknown.priced, false)
  assert.equal(unknown.costCNY, null)
  assert.equal(unknown.totalTokens, 1010)
})

test('账单累计 · 请求/压缩/时段分别记账', () => {
  let bill = null
  bill = addUsageToBilling(
    'deepseek-flash',
    bill,
    { inputTokens: 1000, cacheReadTokens: 500, outputTokens: 200, reasoningTokens: 100 },
    at('2026-12-25T10:00:00+08:00'),
  )
  bill = addUsageToBilling(
    'deepseek-flash',
    bill,
    { inputTokens: 2000, cacheReadTokens: 1500, outputTokens: 300 },
    at('2026-12-25T13:00:00+08:00'),
    { compaction: true },
  )
  assert.equal(bill.requests, 2)
  assert.equal(bill.compactionRequests, 1)
  assert.equal(bill.peakRequests, 1)
  assert.equal(bill.offpeakRequests, 1)
  assert.equal(bill.totalTokens, 3500)
  assert.equal(bill.cacheHitTokens, 2000)
  assert.equal(bill.cacheMissTokens, 1000)
  assert.equal(bill.reasoningTokens, 100)
  assert.ok(bill.costCNY > 0)
  assert.ok(bill.compactionCostCNY >= 0)
  assert.equal(bill.pricingVersion, PRICING_VERSION)

  const legacy = billingFromTokens(
    'deepseek-flash',
    { input: 1000, output: 100, cached: 400, calls: 3 },
    at('2026-12-25T10:00:00+08:00'),
  )
  assert.equal(legacy.requests, 3)
  assert.equal(legacy.totalTokens, 1100)
  assert.ok(legacy.costCNY > 0)
})

import test from 'node:test'
import assert from 'node:assert/strict'
import {
  DEFAULT_MODEL,
  OFFICIAL_MODELS,
  THINKING_LEVELS,
  compactProfiles,
  normalizeProfile,
  normalizeProfiles,
  officialModelList,
  profileFor,
  stateProfiles,
} from '../lib/models.mjs'
import { SalesAdapter, thinkingParams } from '../lib/stream.mjs'

test('默认模型配置使用 DeepSeek 最新官方参数', () => {
  assert.equal(DEFAULT_MODEL, 'deepseek-flash')
  for (const [id, label] of [
    ['deepseek-flash', 'DeepSeek-V4.1-Flash-1214'],
    ['deepseek-v4-pro', 'DeepSeek-V4-Pro-0813'],
  ]) {
    const p = OFFICIAL_MODELS[id]
    assert.equal(p.label, label)
    assert.equal(p.contextWindow, 1000000)
    assert.equal(p.maxOutput, 393216)
    assert.deepEqual(p.levels, THINKING_LEVELS)
    assert.deepEqual(p.params.off, { thinking: { type: 'disabled' } })
    assert.deepEqual(p.params.low, { thinking: { type: 'enabled' }, reasoning_effort: 'low' })
    assert.deepEqual(p.params.standard, {})
    assert.deepEqual(p.params.high, { thinking: { type: 'enabled' }, reasoning_effort: 'high' })
    assert.deepEqual(p.params.max, { thinking: { type: 'enabled' }, reasoning_effort: 'max' })
  }
  const custom = profileFor(normalizeProfiles({}), 'my-model')
  assert.equal(custom.label, 'my-model')
  assert.equal(custom.contextWindow, 1000000)
  assert.equal(custom.maxOutput, 393216)
  assert.equal(custom.levels.length, 5)
})

test('每模型高级配置校验、默认保留与紧凑存储', () => {
  const profiles = normalizeProfiles(
    {
      'deepseek-flash': {
        contextWindow: 128000,
        maxOutput: 16384,
        levels: ['off', 'high', 'high'],
        params: { high: { reasoning_effort: 'high' } },
      },
      'my-model': {
        contextWindow: 64000,
        maxOutput: 0,
        levels: ['off', 'low'],
        params: { off: { thinking: { type: 'disabled' } } },
      },
    },
    { strict: true },
  )
  assert.equal(profiles['deepseek-flash'].contextWindow, 128000)
  assert.equal(profiles['deepseek-flash'].maxOutput, 16384)
  assert.deepEqual(profiles['deepseek-flash'].levels, ['off', 'high'])
  assert.deepEqual(profiles['deepseek-flash'].params.low, OFFICIAL_MODELS['deepseek-flash'].params.low)
  assert.equal(profiles['deepseek-v4-pro'].maxOutput, 393216)
  assert.equal(profiles['my-model'].maxOutput, 0)
  assert.deepEqual(profiles['my-model'].levels, ['off', 'low'])

  assert.throws(
    () => normalizeProfiles({ m: { contextWindow: 100, maxOutput: 200 } }, { strict: true }),
    /最大输出不能大于上下文窗口/,
  )
  assert.throws(
    () => normalizeProfiles({ m: { levels: ['ultra'] } }, { strict: true }),
    /不支持的思考档位/,
  )
  assert.throws(
    () => normalizeProfiles({ m: { params: { max: [] } } }, { strict: true }),
    /必须为 JSON 对象/,
  )
  assert.throws(
    () => normalizeProfiles({ m: { params: { ultra: {} } } }, { strict: true }),
    /不支持的档位/,
  )
  assert.throws(
    () => normalizeProfiles({ 'bad model': {} }, { strict: true }),
    /模型名称格式不正确/,
  )
  assert.throws(
    () =>
      normalizeProfiles(
        { m: { params: { low: JSON.parse('{"__proto__":{"polluted":true}}') } } },
        { strict: true },
      ),
    /不允许的字段/,
  )
  assert.throws(
    () => normalizeProfiles({ m: { params: { low: { value: 'x'.repeat(3000) } } } }, { strict: true }),
    /内容过长/,
  )

  const stored = compactProfiles(profiles)
  assert.equal(stored['deepseek-v4-pro'], undefined)
  assert.equal(stored['deepseek-flash'].contextWindow, 128000)
  assert.ok(stored['my-model'])
  const restored = normalizeProfiles(stored, { strict: true })
  assert.deepEqual(restored['deepseek-flash'], profiles['deepseek-flash'])
  assert.deepEqual(restored['my-model'], profiles['my-model'])
  const state = stateProfiles(restored, ['other'])
  assert.ok(state['deepseek-flash'] && state['deepseek-v4-pro'] && state['other'])
  assert.deepEqual(officialModelList().map((x) => x.id), ['deepseek-flash', 'deepseek-v4-pro'])
})

test('思考档位参数按模型配置发送，未接受档位不硬发参数', () => {
  const official = new URL('https://api.deepseek.com/v1')
  const compatible = new URL('https://gateway.example.com')
  const profile = normalizeProfile(
    'deepseek-flash',
    {
      levels: ['off', 'low', 'high'],
      params: {
        low: { reasoning_effort: 'minimal' },
        high: { thinking: { type: 'enabled' }, reasoning_effort: 'high' },
      },
    },
    { strict: true },
  )
  assert.deepEqual(thinkingParams(official, 'low', '', profile), { reasoning_effort: 'minimal' })
  assert.deepEqual(thinkingParams(official, 'high', '', profile), {
    thinking: { type: 'enabled' },
    reasoning_effort: 'high',
  })
  assert.deepEqual(thinkingParams(official, 'off', '', profile), { thinking: { type: 'disabled' } })
  assert.deepEqual(thinkingParams(official, 'max', '', profile), {})
  assert.deepEqual(thinkingParams(official, 'standard', '', profile), {})
  assert.deepEqual(thinkingParams(compatible, 'high', '', profile), {})
  assert.deepEqual(thinkingParams(compatible, 'high', 'deepseek', profile), {
    thinking: { type: 'enabled' },
    reasoning_effort: 'high',
  })
  const noLevels = normalizeProfile('custom', { levels: [], params: {} })
  assert.deepEqual(thinkingParams(official, 'high', '', noLevels), {})
})

test('DSH 适配器暴露上下文窗口与默认最大输出，零值表示不声明', () => {
  const adapter = new SalesAdapter(
    new Map(),
    () => normalizeProfile('deepseek-flash', { contextWindow: 128000, maxOutput: 4096 }),
  )
  assert.deepEqual(adapter.resolveModel('sales', 'deepseek-flash'), {
    provider: 'sales',
    id: 'deepseek-flash',
    name: 'DeepSeek-V4.1-Flash-1214',
    context: { contextWindow: 128000 },
    defaultMaxTokens: 4096,
  })
  const none = new SalesAdapter(new Map(), () => normalizeProfile('custom', { contextWindow: 0, maxOutput: 0 }))
  const info = none.resolveModel('sales', 'custom')
  assert.equal(info.context, undefined)
  assert.equal(info.defaultMaxTokens, undefined)
})

export const DEFAULT_MODEL = 'deepseek-flash'
export const THINKING_LEVELS = ['off', 'low', 'standard', 'high', 'max']
export const THINKING_LABELS = {
  off: '关闭',
  low: '低',
  standard: '标准',
  high: '高',
  max: '极致',
}

// DeepSeek 官方最新配置（2026-12）：上下文 1M、最大输出 384K（393216 tokens）。
// 思考档位按官方 Chat Completions 协议映射；标准档保持空对象，使用接口默认值。
const officialBase = () => ({
  contextWindow: 1000000,
  maxOutput: 393216,
  levels: [...THINKING_LEVELS],
  params: {
    off: { thinking: { type: 'disabled' } },
    low: { thinking: { type: 'enabled' }, reasoning_effort: 'low' },
    standard: {},
    high: { thinking: { type: 'enabled' }, reasoning_effort: 'high' },
    max: { thinking: { type: 'enabled' }, reasoning_effort: 'max' },
  },
})

export const OFFICIAL_MODELS = {
  'deepseek-flash': { label: 'DeepSeek-V4.1-Flash-1214', ...officialBase() },
  'deepseek-v4-pro': { label: 'DeepSeek-V4-Pro-0813', ...officialBase() },
}

const clone = (v) => JSON.parse(JSON.stringify(v))
const isPlain = (v) => v !== null && typeof v === 'object' && !Array.isArray(v)
const fail = (msg) => {
  throw Error('校验：' + msg)
}
const validModel = (m) => typeof m === 'string' && /^[a-zA-Z0-9_\.\/:@-]{1,100}$/.test(m)
const maxParamsDepth = 5

function cleanParam(value, label, depth = 0) {
  if (value === null || typeof value === 'string') {
    if (typeof value === 'string' && value.length > 2000) fail(label + '内容过长')
    return value
  }
  if (typeof value === 'number') {
    if (!Number.isFinite(value)) fail(label + '包含无效数字')
    return value
  }
  if (typeof value === 'boolean') return value
  if (Array.isArray(value)) {
    if (depth > maxParamsDepth || value.length > 50) fail(label + '结构过复杂')
    return value.map((x) => cleanParam(x, label, depth + 1))
  }
  if (isPlain(value)) {
    const entries = Object.entries(value)
    if (depth > maxParamsDepth || entries.length > 40) fail(label + '结构过复杂')
    const out = {}
    for (const [k, v] of entries) {
      if (['__proto__', 'constructor', 'prototype'].includes(k)) fail(label + '包含不允许的字段')
      if (k.length > 80) fail(label + '字段名过长')
      out[k] = cleanParam(v, label, depth + 1)
    }
    return out
  }
  fail(label + '只能包含 JSON 值')
}

function cleanParams(value, label) {
  if (!isPlain(value)) fail(label + '必须为 JSON 对象')
  const out = cleanParam(value, label)
  if (JSON.stringify(out).length > 4000) fail(label + '内容过长')
  return out
}

export function normalizeProfile(model, input, { strict = false } = {}) {
  const preset = OFFICIAL_MODELS[model]
  const base = preset ? clone(preset) : { label: model, ...officialBase() }
  if (input === undefined || input === null) return base
  if (!isPlain(input)) {
    if (strict) fail('模型配置格式不正确')
    return base
  }
  const numberField = (name, label, max, fallback) => {
    const raw = input[name]
    if (raw === undefined || raw === null || raw === '') return fallback
    const n = typeof raw === 'string' ? Number(raw.trim()) : raw
    if (!Number.isInteger(n) || n < 0 || n > max) {
      if (strict) fail(label + '应为 0 到 ' + max + ' 的整数')
      return fallback
    }
    return n
  }
  const contextWindow = numberField('contextWindow', '上下文窗口', 10000000, base.contextWindow)
  let maxOutput = numberField('maxOutput', '最大输出', 1000000, base.maxOutput)
  if (contextWindow > 0 && maxOutput > contextWindow) {
    if (strict) fail('最大输出不能大于上下文窗口')
    maxOutput = Math.min(maxOutput, contextWindow)
  }
  let levels = [...base.levels]
  if (input.levels !== undefined) {
    if (!Array.isArray(input.levels)) {
      if (strict) fail('思考档位格式不正确')
    } else {
      if (strict && input.levels.some((x) => !THINKING_LEVELS.includes(x)))
        fail('包含不支持的思考档位')
      levels = THINKING_LEVELS.filter((x) => input.levels.includes(x))
    }
  }
  const params = clone(base.params)
  if (input.params !== undefined) {
    if (!isPlain(input.params)) {
      if (strict) fail('思考档位参数必须为 JSON 对象')
    } else {
      for (const [k, v] of Object.entries(input.params)) {
        if (!THINKING_LEVELS.includes(k)) {
          if (strict) fail('思考档位参数包含不支持的档位：' + k)
          continue
        }
        try {
          params[k] = cleanParams(v, (THINKING_LABELS[k] || k) + '档位参数')
        } catch (e) {
          if (strict) throw e
        }
      }
    }
  }
  return { label: preset?.label || model, contextWindow, maxOutput, levels, params }
}

export function officialProfiles() {
  return Object.fromEntries(
    Object.entries(OFFICIAL_MODELS).map(([model, profile]) => [model, clone(profile)]),
  )
}

export function normalizeProfiles(input, options = {}) {
  const { strict = false } = options
  if (!isPlain(input)) {
    if (strict) fail('模型高级配置格式不正确')
    input = {}
  }
  const entries = Object.entries(input)
  if (entries.length > 24) {
    if (strict) fail('模型配置数量过多')
    entries.length = 24
  }
  const out = officialProfiles()
  for (const [model, value] of entries) {
    if (!validModel(model)) {
      if (strict) fail('模型名称格式不正确')
      continue
    }
    try {
      out[model] = normalizeProfile(model, value, { strict })
    } catch (e) {
      if (strict) throw e
    }
  }
  return out
}

export function profileFor(profiles, model) {
  const id = typeof model === 'string' && model.trim() ? model.trim() : DEFAULT_MODEL
  const found = isPlain(profiles) ? profiles[id] : null
  return found ? clone(found) : clone(OFFICIAL_MODELS[id] || { label: id, ...officialBase() })
}

export function compactProfiles(profiles) {
  const out = {}
  if (!isPlain(profiles)) return out
  for (const model of Object.keys(profiles)) {
    if (!validModel(model)) continue
    const clean = normalizeProfile(model, profiles[model])
    const base = OFFICIAL_MODELS[model] ? clone(OFFICIAL_MODELS[model]) : { label: model, ...officialBase() }
    if (JSON.stringify(clean) !== JSON.stringify(base)) out[model] = clean
  }
  return out
}

export function stateProfiles(profiles, models = []) {
  const out = {}
  for (const model of Object.keys(profiles || {})) out[model] = profileFor(profiles, model)
  for (const model of [DEFAULT_MODEL, ...models]) {
    if (validModel(model) && !out[model]) out[model] = profileFor(profiles, model)
  }
  return out
}

export function officialModelList() {
  return Object.entries(OFFICIAL_MODELS).map(([id, p]) => ({
    id,
    label: p.label,
    contextWindow: p.contextWindow,
    maxOutput: p.maxOutput,
    levels: [...p.levels],
  }))
}

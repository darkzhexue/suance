// DeepSeek official list-price billing in CNY (per 1M tokens).
// Price snapshot from api-docs.deepseek.com/zh-cn/quick_start/pricing (2026-12-25).
export const PRICING_VERSION = 'deepseek-cn-2026-12'
export const PRICING_CURRENCY = 'CNY'

const PRICES = {
  'deepseek-flash': {
    offpeak: { cacheHit: 0.02, cacheMiss: 1, output: 4 },
    peak: { cacheHit: 0.04, cacheMiss: 2, output: 8 },
  },
  'deepseek-v4-pro': {
    offpeak: { cacheHit: 0.15, cacheMiss: 4.5, output: 13.5 },
    peak: { cacheHit: 0.3, cacheMiss: 9, output: 27 },
  },
}
const ALIASES = {
  'deepseek-v4-flash': 'deepseek-flash',
  'deepseek-v4-flash-vision-exp': 'deepseek-flash',
}

// China statutory holidays in 2026 (off-peak all day per DeepSeek pricing).
const HOLIDAYS = new Set([
  '2026-01-01', '2026-01-02', '2026-01-03',
  '2026-02-15', '2026-02-16', '2026-02-17', '2026-02-18',
  '2026-02-19', '2026-02-20', '2026-02-21', '2026-02-22', '2026-02-23',
  '2026-04-04', '2026-04-05', '2026-04-06',
  '2026-05-01', '2026-05-02', '2026-05-03', '2026-05-04', '2026-05-05',
  '2026-06-19', '2026-06-20', '2026-06-21',
  '2026-09-25', '2026-09-26', '2026-09-27',
  '2026-10-01', '2026-10-02', '2026-10-03', '2026-10-04',
  '2026-10-05', '2026-10-06', '2026-10-07',
])

const shanghaiParts = (date) => {
  const parts = new Intl.DateTimeFormat('en-US', {
    timeZone: 'Asia/Shanghai',
    weekday: 'short',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    hourCycle: 'h23',
  }).formatToParts(date)
  const map = {}
  for (const p of parts) if (p.type !== 'literal') map[p.type] = p.value
  return map
}

/** DeepSeek peak: Mon-Fri (China time, excluding statutory holidays) 09:00-12:00 and 14:00-18:00. */
export function isPeakTime(date = new Date()) {
  const p = shanghaiParts(date)
  const dayKey = `${p.year}-${p.month}-${p.day}`
  if (HOLIDAYS.has(dayKey)) return false
  const weekday = { Mon: 1, Tue: 2, Wed: 3, Thu: 4, Fri: 5, Sat: 6, Sun: 7 }[p.weekday]
  if (!weekday || weekday > 5) return false
  const minutes = Number(p.hour) * 60 + Number(p.minute)
  return (minutes >= 9 * 60 && minutes < 12 * 60) || (minutes >= 14 * 60 && minutes < 18 * 60)
}

export function priceFor(model, date = new Date()) {
  const raw = String(model || '').trim()
  const id = ALIASES[raw] || raw
  const table = PRICES[id]
  if (!table) return null
  const peak = isPeakTime(date)
  const rates = table[peak ? 'peak' : 'offpeak']
  return {
    model: id,
    requestedModel: raw,
    pricingVersion: PRICING_VERSION,
    currency: PRICING_CURRENCY,
    unit: '1M',
    period: peak ? 'peak' : 'offpeak',
    cacheHit: rates.cacheHit,
    cacheMiss: rates.cacheMiss,
    output: rates.output,
  }
}

export function billingForUsage(model, tokens = {}, date = new Date()) {
  const inputTokens = Math.max(0, Number(tokens.input ?? tokens.inputTokens) || 0)
  const outputTokens = Math.max(0, Number(tokens.output ?? tokens.outputTokens) || 0)
  const cacheHitTokens = Math.min(inputTokens, Math.max(0, Number(tokens.cached ?? tokens.cacheReadTokens) || 0))
  const cacheMissTokens = Math.max(0, inputTokens - cacheHitTokens)
  const reasoningTokens = Math.min(outputTokens, Math.max(0, Number(tokens.reasoning ?? tokens.reasoningTokens) || 0))
  const price = priceFor(model, date)
  const base = {
    model: price?.model || String(model || ''),
    pricingVersion: PRICING_VERSION,
    currency: PRICING_CURRENCY,
    priced: Boolean(price),
    period: price?.period || '',
    inputTokens,
    outputTokens,
    cacheHitTokens,
    cacheMissTokens,
    reasoningTokens,
    totalTokens: inputTokens + outputTokens,
    requests: 0,
    compactionRequests: 0,
    compactionCostCNY: 0,
  }
  if (!price) return { ...base, costCNY: null }
  const cost = (cacheHitTokens * price.cacheHit + cacheMissTokens * price.cacheMiss + outputTokens * price.output) / 1e6
  return {
    ...base,
    costCNY: Number(cost.toFixed(6)),
    cacheHitPrice: price.cacheHit,
    cacheMissPrice: price.cacheMiss,
    outputPrice: price.output,
  }
}

/** Accumulate one provider usage response into a per-message bill (peak/off-peak at request time). */
export function addUsageToBilling(model, previous, usage = {}, date = new Date(), { compaction = false } = {}) {
  const piece = billingForUsage(model, usage, date)
  const prev = previous && typeof previous === 'object' ? previous : null
  const next = prev
    ? { ...prev }
    : {
        model: piece.model,
        pricingVersion: PRICING_VERSION,
        currency: PRICING_CURRENCY,
        priced: piece.priced,
        inputTokens: 0,
        outputTokens: 0,
        cacheHitTokens: 0,
        cacheMissTokens: 0,
        reasoningTokens: 0,
        totalTokens: 0,
        costCNY: piece.priced ? 0 : null,
        cacheHitPrice: piece.cacheHitPrice,
        cacheMissPrice: piece.cacheMissPrice,
        outputPrice: piece.outputPrice,
        requests: 0,
        compactionRequests: 0,
        compactionCostCNY: 0,
        peakRequests: 0,
        offpeakRequests: 0,
      }
  next.model = piece.model || next.model
  next.pricingVersion = PRICING_VERSION
  next.currency = PRICING_CURRENCY
  next.priced = Boolean(next.priced && piece.priced)
  for (const key of ['inputTokens', 'outputTokens', 'cacheHitTokens', 'cacheMissTokens', 'reasoningTokens', 'totalTokens'])
    next[key] = (Number(next[key]) || 0) + piece[key]
  if (next.priced) {
    const cost = Number(piece.costCNY) || 0
    next.costCNY = Number(((Number(next.costCNY) || 0) + cost).toFixed(6))
    if (piece.period === 'peak') next.peakRequests = (next.peakRequests || 0) + 1
    else next.offpeakRequests = (next.offpeakRequests || 0) + 1
    if (piece.cacheHitPrice !== undefined) {
      next.cacheHitPrice = piece.cacheHitPrice
      next.cacheMissPrice = piece.cacheMissPrice
      next.outputPrice = piece.outputPrice
    }
    if (compaction) next.compactionCostCNY = Number(((next.compactionCostCNY || 0) + cost).toFixed(6))
  }
  next.requests = (next.requests || 0) + 1
  if (compaction) next.compactionRequests = (next.compactionRequests || 0) + 1
  return next
}

/** Best-effort bill for legacy messages that only have aggregate token counts. */
export function billingFromTokens(model, tokens = {}, at = new Date()) {
  const date = at instanceof Date ? at : new Date(at)
  const validDate = Number.isNaN(date.getTime()) ? new Date() : date
  const bill = billingForUsage(model, tokens, validDate)
  const requests = Math.max(0, Number(tokens.calls) || 0)
  return {
    ...bill,
    requests,
    compactionRequests: Math.max(0, Number(tokens.compactionCalls) || 0),
    peakRequests: bill.priced ? (bill.period === 'peak' ? Math.max(1, requests) : 0) : 0,
    offpeakRequests: bill.priced ? (bill.period === 'offpeak' ? Math.max(1, requests) : 0) : 0,
  }
}

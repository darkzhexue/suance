// Safety valve against runaway search loops. This is not a visible per-call
// quota: it only locks the search tools after many search rounds/calls so the
// model must synthesize an answer from evidence it already collected.
export const SEARCH_TOOLS = ['web_search', 'open_source']
export const SEARCH_LIMIT_MESSAGE =
  '本轮检索已达到安全上限，请立即停止检索，直接使用已有资料完成回答，并说明未核实部分。'

export function createSearchGuard({ maxCalls = 30, maxRounds = 8 } = {}) {
  const callLimit = Math.max(1, Math.floor(Number(maxCalls)) || 30)
  const roundLimit = Math.max(1, Math.floor(Number(maxRounds)) || 8)
  let calls = 0
  const rounds = new Set()
  let locked = false

  return {
    check({ round = 0, duplicate = false } = {}) {
      if (duplicate) return { allowed: true, duplicate: true }
      const step = Number(round) || 0
      const newRound = !rounds.has(step)
      if (locked || calls + 1 > callLimit || (newRound && rounds.size + 1 > roundLimit)) {
        locked = true
        return { allowed: false, duplicate: false, message: SEARCH_LIMIT_MESSAGE }
      }
      calls += 1
      if (newRound) rounds.add(step)
      return { allowed: true, duplicate: false }
    },
    hint() {
      if (locked) return ''
      const leftCalls = callLimit - calls
      const leftRounds = roundLimit - rounds.size
      if (leftCalls <= 4 || leftRounds <= 1) {
        return '本轮检索已接近安全上限，请立即整理已有证据并完成回答；除非核心证据缺失，不要再继续检索。'
      }
      return ''
    },
    get locked() {
      return locked
    },
    state() {
      return { calls, rounds: rounds.size, locked }
    },
  }
}

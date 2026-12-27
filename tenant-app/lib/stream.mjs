import { LlmAdapter } from '@deepseek-ai/dsh-llm'
import { randomUUID } from 'node:crypto'
import { profileFor } from './models.mjs'

export function messagesOf(messages, { carryReasoning = false } = {}) {
  const wire = []
  for (const m of messages) {
    const text = m.content
      .filter((x) => x.type === 'text')
      .map((x) => x.text)
      .join('\n\n')
    const role = m.role === 'developer' ? 'system' : m.role
    const row = { role, content: text }
    if (role === 'assistant') {
      const calls = m.content.filter((x) => x.type === 'tool-call')
      if (calls.length)
        row.tool_calls = calls.map((c) => ({
          type: 'function',
          id: c.id,
          function: { name: c.name, arguments: c.arguments },
        }))
      const reasoning = m.content
        .filter((x) => x.type === 'reasoning')
        .map((x) => x.text)
        .join('')
      if (carryReasoning || (reasoning && calls.length)) row.reasoning_content = reasoning
    }
    if (role === 'tool') row.tool_call_id = m.toolCallId
    if (text || role === 'tool' || row.tool_calls) wire.push(row)
  }
  return wire
}
export function thinkingParams(
  base,
  level,
  gateway = process.env.DEEPSEEK_GATEWAY_THINKING,
  profile,
) {
  if (base.origin !== 'https://api.deepseek.com' && gateway !== 'deepseek') return {}
  if (profile) {
    const levels = Array.isArray(profile.levels) ? profile.levels : []
    if (!levels.includes(level)) return {}
    const params = profile.params?.[level]
    return params && typeof params === 'object' && !Array.isArray(params)
      ? JSON.parse(JSON.stringify(params))
      : {}
  }
  if (level === 'off') return { thinking: { type: 'disabled' } }
  if (['low', 'high', 'max'].includes(level))
    return { thinking: { type: 'enabled' }, reasoning_effort: level }
  return {}
}
async function* packets(response) {
  if ((response.headers.get('content-type') || '').includes('application/json')) {
    yield await response.json()
    return
  }
  const decoder = new TextDecoder()
  let buffer = ''
  for await (const bytes of response.body) {
    buffer += decoder.decode(bytes, { stream: true })
    const lines = buffer.split(/\r?\n/)
    buffer = lines.pop()
    for (const line of lines) {
      if (!line.startsWith('data:')) continue
      const s = line.slice(5).trim()
      if (s === '[DONE]') return
      if (s) yield JSON.parse(s)
    }
  }
  if (buffer.startsWith('data:') && !buffer.includes('[DONE]')) yield JSON.parse(buffer.slice(5))
}
export class SalesAdapter extends LlmAdapter {
  constructor(jobs, profile) {
    super()
    this.jobs = jobs
    this.profile = typeof profile === 'function' ? profile : (model) => profileFor(null, model)
  }
  resolveModel(provider, model) {
    const p = this.profile(model)
    const info = { provider, id: model, name: p.label || model }
    if (Number.isInteger(p.contextWindow) && p.contextWindow > 0)
      info.context = { contextWindow: p.contextWindow }
    if (Number.isInteger(p.maxOutput) && p.maxOutput > 0) info.defaultMaxTokens = p.maxOutput
    return info
  }
  async *stream(o) {
    const j = this.jobs.get(o.sessionId)
    if (!j) throw Error('会话已关闭')
    const compaction = o.purpose === 'compaction'
    try {
      yield* this.run(o, j)
    } catch (e) {
      if (!j.cancelled && !compaction) j.fail(j.failure || '模型连接中断，请检查网络或重试。')
      throw e
    }
  }
  async *run(o, j) {
    const compaction = o.purpose === 'compaction'
    if (!compaction) {
      j.calls += 1
      if (j.mode !== 'ultra' && j.calls > Number(process.env.AGENT_STEP_LIMIT || 20)) {
        j.failure = '本轮已完成多次工具调用，进度已保存。发送“继续”可接着做。'
        throw Error(j.failure)
      }
    }
    const base = new URL(process.env.DEEPSEEK_BASE_URL || 'https://api.deepseek.com')
    if (base.protocol !== 'https:' && !['127.0.0.1', 'localhost'].includes(base.hostname))
      throw Error('HTTPS required')
    const profile = this.profile(j.model)
    const body = {
      ...thinkingParams(base, compaction ? 'off' : j.thinking, process.env.DEEPSEEK_GATEWAY_THINKING, profile),
      model: j.model,
      stream: true,
      stream_options: { include_usage: true },
    }
    const maxTokens =
      Number.isInteger(o.maxTokens) && o.maxTokens > 0 ? o.maxTokens : profile.maxOutput
    if (Number.isInteger(maxTokens) && maxTokens > 0) body.max_tokens = maxTokens
    if (o.tools?.length) {
      body.tools = o.tools
        .filter((t) => j.allowed.has(t.name) && !(typeof j.toolBlocked === 'function' && j.toolBlocked(t.name)))
        .map((t) => ({
          type: 'function',
          function: { name: t.name, description: t.description, parameters: t.parameters },
        }))
      if (!body.tools.length) delete body.tools
    }
    body.messages = messagesOf(o.messages, {
      carryReasoning: !!body.tools &&
        (base.origin === 'https://api.deepseek.com' || process.env.DEEPSEEK_GATEWAY_THINKING === 'deepseek'),
    })
    if (!compaction && j.calls === 1) j.status('正在阅读上下文')
    const requestedAt = new Date()
    const controller = new AbortController()
    const timeout = () => controller.abort()
    let keep = setTimeout(timeout, 120000)
    try {
      const response = await fetch(base.href.replace(/\/$/, '') + '/chat/completions', {
        method: 'POST',
        redirect: 'error',
        headers: {
          Authorization: 'Bearer ' + process.env.DEEPSEEK_API_KEY,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify(body),
        signal: AbortSignal.any([controller.signal, o.signal || j.abort.signal, j.abort.signal]),
      })
      if (!response.ok) {
        const message = await response.text()
        const failure =
          {
            401: '模型服务拒绝了密钥，请在系统设置里更新。',
            402: '模型账户余额不足。',
            429: '模型服务正忙，请稍后重试。',
          }[response.status] ||
          (/context.length|context.window/i.test(message)
            ? '对话超出模型上下文，请用“新建分支”保留近期内容。'
            : '模型请求失败（HTTP ' + response.status + '），请检查模型 ID 与接口设置。')
        if (!compaction) j.failure = failure
        throw Error(failure)
      }
      let finish = null,
        idx = 0,
        open = null,
        usage,
        seen = false,
        thinking = false
      const calls = new Map()
      for await (const p of packets(response)) {
        keep.refresh()
        if (p.error) throw Error('stream error')
        const c = p.choices?.[0],
          d = c?.delta || c?.message || {}
        if (c?.finish_reason) finish = c.finish_reason
        if (p.usage) usage = p.usage
        for (const [type, txt] of [
          ['reasoning', d.reasoning_content],
          ['text', d.content],
        ]) {
          if (!txt || typeof txt !== 'string') continue
          if (type === 'reasoning' && !compaction) {
            if (!thinking) {
              j.status('正在分析需求')
              thinking = true
            }
            j.reasoning?.(txt, j.calls)
          }
          if (open && open.type !== type) {
            yield { type: 'block-end', index: idx++, block: open }
            open = null
          }
          if (!open) {
            open = { type, text: '' }
            yield { type: 'block-start', index: idx, blockType: type }
          }
          open.text += txt
          if (type === 'text') {
            if (!compaction) j.text(txt)
            seen = true
          }
          yield { type: type + '-delta', index: idx, text: txt }
        }
        for (const [i, a] of (d.tool_calls || []).entries()) {
          const key = a.index ?? i,
            part = calls.get(key) || { type: 'tool-call', name: '', arguments: '', id: '' }
          if (a.id) part.id = a.id
          if (a.function?.name) part.name += a.function.name
          part.arguments += a.function?.arguments || ''
          calls.set(key, part)
        }
      }
      if (open) yield { type: 'block-end', index: idx++, block: open }
      if (thinking && !compaction) j.reasoningDone?.(j.calls)
      if (!finish || (!seen && !calls.size)) {
        const failure = '未收到完整回答。已保留可见内容，可以重试或接着问。'
        if (!compaction) j.failure = failure
        throw Error(failure)
      }
      for (const c of calls.values()) {
        c.id ||= randomUUID()
        c.arguments ||= '{}'
        yield { type: 'block-start', index: idx, blockType: 'tool-call' }
        yield {
          type: 'tool-call-delta',
          index: idx,
          id: c.id,
          name: c.name,
          argumentsDelta: c.arguments,
        }
        yield { type: 'block-end', index: idx++, block: c }
      }
      if (usage) {
        const promptTokens = Math.max(0, Number(usage.prompt_tokens) || 0)
        const cacheReadTokens = Math.min(
          promptTokens,
          Math.max(0, Number(usage.prompt_cache_hit_tokens) || 0),
        )
        const outputTokens = Math.max(0, Number(usage.completion_tokens) || 0)
        // DSH TokenUsage 口径互斥：inputTokens 只算未命中缓存，cached 单独计入。
        const u = {
          inputTokens: Math.max(0, promptTokens - cacheReadTokens),
          outputTokens,
          cacheReadTokens,
          reasoningTokens: usage.completion_tokens_details?.reasoning_tokens || 0,
          totalTokens: promptTokens + outputTokens,
        }
        j.usage(u, { compaction, at: requestedAt })
        yield { type: 'usage', usage: u }
      }
      if (finish === 'length' && !compaction) j.truncated = true
      yield {
        type: 'finish',
        reason: { kind: finish === 'length' ? 'max-tokens' : calls.size ? 'tool-calls' : 'stop' },
      }
    } finally {
      clearTimeout(keep)
    }
  }
}

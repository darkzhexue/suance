import { identify, searchProducts } from '../public/product-model.js'
import { randomUUID } from 'node:crypto'
import { join } from 'node:path'
import { rm, mkdir, writeFile, rename } from 'node:fs/promises'
import { readFileSync, statSync } from 'node:fs'
import { zstdDecompressSync } from 'node:zlib'
import { EventEmitter } from 'node:events'
import { check, str, validateDeal, stages, day } from './logic.mjs'
import { webUrl } from './public-network.mjs'
import { nativePlugin, instruction } from '../plugins/studio.mjs'
import { attachment } from './attachments.mjs'
import { renderFile, storyboard } from './publish.mjs'
import { SHARED_READONLY, isSharedId } from './shared.mjs'
import { createSearchGuard, SEARCH_TOOLS } from './search-guard.mjs'
import { addUsageToBilling, billingFromTokens } from './billing.mjs'
import { createMemory } from './memory.mjs'

const busy = new Map(),
  notifications = new EventEmitter()
const presets = { pptx: '汇报演示', docx: 'Word 方案', xlsx: 'Excel 清单', md: 'Markdown' }
const uuid = (x) => typeof x === 'string' && /^[a-f0-9-]{36}$/.test(x)
const at = () => new Date().toISOString()
const compact = (t) => ({
  id: t.id,
  title: t.title,
  deal: t.deal,
  updated: t.updated,
  pinned: t.pinned,
  active: busy.has(t.id),
  archived: t.archived,
  count: t.messages.length,
})
const message = (text) => ({
  id: randomUUID(),
  role: 'user',
  source: { kind: 'user' },
  content: [{ type: 'text', text }],
})
const truncated = (x, n) => String(x || '').slice(0, n)
const sourceIdOf = (value) => {
  const id = typeof value === 'string' ? value.trim() : ''
  if (id.startsWith('shared:src:')) return id.slice('shared:src:'.length)
  return id
}
const markdownField = (value, max = 200000) => {
  if (value === undefined || value === null) return ''
  check(typeof value === 'string', '资料正文格式不正确')
  check(value.length <= max, '资料正文最多 ' + max + ' 字')
  return value
}

/**
 * Track the last successful normal-request prompt size separately from
 * compaction summary requests. Summary usage must not become the baseline for
 * measuring how much context a compaction actually freed.
 */
export function createCompactionLedger(initialNormalInput = 0) {
  let lastNormalInput = Math.max(0, Number(initialNormalInput) || 0)
  const pending = new Map()
  const totalInputOf = (usage = {}) =>
    Math.max(0, Number(usage.inputTokens) || 0) +
    Math.max(0, Number(usage.cacheReadTokens) || 0) +
    Math.max(0, Number(usage.cacheWriteTokens) || 0)
  const pendingOf = (id) => {
    const key = String(id ?? '')
    let state = pending.get(key)
    if (!state) {
      state = { baselineInput: lastNormalInput, hasShadowed: false, shadowedTokens: 0 }
      pending.set(key, state)
    }
    return state
  }
  return {
    get lastNormalInput() {
      return lastNormalInput
    },
    recordUsage(usage, { compaction = false } = {}) {
      const totalInput = totalInputOf(usage)
      if (!compaction) lastNormalInput = totalInput
      return totalInput
    },
    startCompaction(id) {
      pending.set(String(id ?? ''), {
        baselineInput: lastNormalInput,
        hasShadowed: false,
        shadowedTokens: 0,
      })
    },
    noteCompactionSummary(id, shadowedTokenCount) {
      const state = pendingOf(id)
      if (shadowedTokenCount === undefined || shadowedTokenCount === null || shadowedTokenCount === '') return
      const n = Number(shadowedTokenCount)
      if (!Number.isFinite(n) || n < 0) return
      state.hasShadowed = true
      state.shadowedTokens = n
    },
    endCompaction(id, { entryId, at: timestamp } = {}) {
      const key = String(id ?? '')
      const state = pending.get(key) || {
        baselineInput: lastNormalInput,
        hasShadowed: false,
        shadowedTokens: 0,
      }
      pending.delete(key)
      const baselineInput = Number.isFinite(Number(state.baselineInput))
        ? Number(state.baselineInput)
        : 0
      return {
        id: entryId || id || randomUUID(),
        at: timestamp || at(),
        savedTokens: state.hasShadowed ? state.shadowedTokens : 0,
        baselineInput,
        threshold: '60%',
        hasShadowed: state.hasShadowed,
        ...(state.hasShadowed ? {} : { pendingMeasure: true }),
      }
    },
    cancelCompaction(id) {
      pending.delete(String(id ?? ''))
    },
    applyPostCompactionUsage(compactions, usageOrInput) {
      const totalInput =
        typeof usageOrInput === 'number' ? usageOrInput : totalInputOf(usageOrInput)
      if (!(Number.isFinite(totalInput) && totalInput > 0)) return false
      const list = Array.isArray(compactions) ? compactions : []
      const entry = list.at(-1)
      if (!entry || entry.measureApplied) return false
      const baseline = Number(entry.baselineInput)
      if (!(Number.isFinite(baseline) && baseline > 0)) return false
      const measured = Math.max(0, baseline - totalInput)
      entry.measuredSavedTokens = measured
      entry.measureApplied = true
      if (!entry.hasShadowed) {
        entry.savedTokens = measured
        delete entry.pendingMeasure
      }
      return true
    },
  }
}

export function studio({ data, all, one, save, db, catalog, modelProfile, shared, isSkillDisabled, memory }) {
  const skillRoot = join(data, 'skills')
  const rt = nativePlugin(busy, modelProfile)
  const path = join(data, 'sessions')
  const pluginDir = join(data, 'plugins')
  const mem = memory || createMemory({ dataDir: data })
  const runtime = { path, plugin: rt.plugin, skillDirs: [skillRoot], pluginDir }
  const reasoningCache = new Map()
  function sessionReasonings(id) {
    const file = join(path, '_no-cwd', id, 'session.v4.jsonl.zstd')
    let st
    try {
      st = statSync(file)
      if (!st.size) return null
    } catch {
      return null
    }
    const cached = reasoningCache.get(id)
    if (cached && cached.mtimeMs === st.mtimeMs && cached.size === st.size) return cached
    try {
      const text = zstdDecompressSync(readFileSync(file)).toString('utf8')
      const turns = new Map()
      let turnsStarted = 0
      for (const line of text.split('\n')) {
        if (!line.trim()) continue
        let ev
        try {
          ev = JSON.parse(line)
        } catch {
          continue
        }
        if (ev.type === 'turn/start') turnsStarted++
        if (ev.type !== 'assistant/message') continue
        const data = ev.data || {},
          turn = Number(data.turn)
        if (!Number.isInteger(turn) || turn < 1 || !Array.isArray(data.message?.content)) continue
        const reason = data.message.content
          .filter((x) => x?.type === 'reasoning' && typeof x.text === 'string')
          .map((x) => x.text)
          .join('\n\n')
          .trim()
        if (!reason) continue
        const list = turns.get(turn) || []
        list.push({ step: Number(data.step) || list.length + 1, text: reason })
        turns.set(turn, list)
      }
      const info = { mtimeMs: st.mtimeMs, size: st.size, turns, turnsStarted }
      reasoningCache.set(id, info)
      return info
    } catch {
      return null
    }
  }
  function hydrateReasonings(t) {
    if (!t || !Array.isArray(t.messages) || !uuid(t.id)) return t
    if (!t.messages.some((m) => m.role === 'assistant' && !m.reasonings?.length)) return t
    const users = t.messages.filter((m) => m.role === 'user').length
    const info = sessionReasonings(t.id)
    if (!info || !info.turns.size || info.turnsStarted !== users) return t
    let turn = 0
    for (const m of t.messages) {
      if (m.role === 'user') {
        turn++
        continue
      }
      if (m.role !== 'assistant' || m.reasonings?.length) continue
      const list = info.turns.get(turn)
      if (!list?.length) continue
      m.reasonings = list.map((r, i) => ({
        id: 'h' + turn + '-' + r.step + '-' + i,
        step: r.step,
        text: r.text,
        done: true,
        reconstructed: true,
        created: m.created || at(),
      }))
    }
    return t
  }
  const refKey = (r) => [r?.kind, r?.id, r?.action].join(':')
  const cleanRef = (r) => {
    if (!r || !r.id) return null
    const out = {
      kind: String(r.kind || 'runtime'),
      id: String(r.id),
      title: String(r.title || '').slice(0, 200),
      action: String(r.action || 'recalled'),
    }
    if (r.importance) out.importance = String(r.importance)
    if (r.spaceId) out.spaceId = String(r.spaceId)
    return out
  }
  const dedupeRefs = (list) => {
    const out = []
    const seen = new Set()
    for (const item of Array.isArray(list) ? list : []) {
      const clean = cleanRef(item)
      if (!clean || seen.has(refKey(clean))) continue
      seen.add(refKey(clean))
      out.push(clean)
    }
    return out
  }
  const prune = () => {
    const cutoff = new Date(Date.now() - 86400000).toISOString()
    for (const s of ['real', 'demo']) {
      const linked = new Set(all(s, 'conversations').flatMap((t) => t.files))
      for (const r of db
        .prepare(
          "SELECT id FROM items WHERE space=? AND kind='attachments' AND json_extract(body,'$.updated') < ?",
        )
        .all(s, cutoff))
        if (!linked.has(r.id)) erase(s, 'attachments', r.id)
    }
  }
  const erase = (s, k, id) =>
    db.prepare('DELETE FROM items WHERE space=? AND kind=? AND id=?').run(s, k, id)
  function docSave(s, d) {
    check(!isSharedId(d?.id), SHARED_READONLY)
    const last = d.id && one(s, 'docs', d.id)
    check(!d.id || (last && last.version === d.version), '画布有新版本。请刷新后再编辑，旧版本已保留。')
    const next = {
      title: str(d.title, 160, true),
      body: str(d.body, 250000, true),
      type: str(d.type || '工作稿', 40),
      deal: str(d.deal || '', 80),
      format: Object.hasOwn(presets, d.format) ? d.format : last?.format || 'docx',
    }
    db.exec('BEGIN IMMEDIATE')
    try {
      if (last) save(s, 'revisions', { doc: last.id, snapshot: last })
      const row = save(s, 'docs', next, last?.id)
      db.exec('COMMIT')
      return row
    } catch (e) {
      db.exec('ROLLBACK')
      throw e
    }
  }
  const hydrateBilling = (t) => {
    for (const m of t?.messages || []) {
      if (m?.role !== 'assistant' || !m.tokens || m.billing) continue
      m.billing = billingFromTokens(
        m.model,
        { ...m.tokens, calls: m.calls ?? m.tokens.calls },
        m.finished || m.created || new Date(),
      )
    }
    return t
  }
  const load = (s, id) => {
    check(uuid(id), '无效的会话')
    const t = one(s, 'conversations', id)
    check(t, '找不到这段对话')
    if (t.running && !busy.has(id)) {
      t.running = false
      t.messages.at(-1).error = '上次运行已中断，可以接着问。'
      return hydrateBilling(hydrateReasonings(save(s, 'conversations', t, id)))
    }
    return hydrateBilling(hydrateReasonings(t))
  }
  const current = (s, id) => (busy.get(id)?.space === s ? busy.get(id).t : load(s, id))
  const formatOf = (q) =>
    /pptx?|幻灯片|演示文稿|演示稿|胶片|slide\s*deck|slides?\b/i.test(q)
      ? 'pptx'
      : /xlsx|excel|工作簿/i.test(q)
        ? 'xlsx'
        : /docx|word/i.test(q)
          ? 'docx'
          : ''
  const fetchFile = (s, id) => {
    const f = one(s, 'attachments', id)
    check(f, '附件不存在')
    return f
  }
  async function start(h, s, b) {
    check(!isSharedId(b.doc), SHARED_READONLY)
    const q = str(b.text, 60000, true)
    check(
      process.env.DEEPSEEK_MODEL && process.env.DEEPSEEK_API_KEY,
      '请先在系统设置中配置模型和 Key。当前可用离线业务工具。',
    )
    check(busy.size < 4, '当前正在处理多项任务，请稍后再试')
    let t = b.id
      ? load(s, b.id)
      : {
          id: randomUUID(),
          title: q.replace(/\s+/g, ' ').slice(0, 34),
          messages: [],
          files: [],
          pinned: false,
          archived: false,
        }
    check(!busy.has(t.id), '对话还在执行中，可以追加指令或停止')
    if (b.branch) {
      const i = t.messages.findIndex((m) => m.id === b.branch && m.role === 'user')
      check(i >= 0, '没有找到原始问题')
      t = {
        ...t,
        id: randomUUID(),
        title: '分支 · ' + q.slice(0, 28),
        messages: t.messages.slice(0, i),
        resumable: false,
        doc: '',
        pinned: false,
        files: [],
      }
      t.files = [...new Set(t.messages.flatMap((m) => m.files?.map((x) => x.id) || []))]
    }
    check(Array.isArray(b.files || []) && (b.files || []).length <= 8, '一次最多添加 8 份附件')
    const files = [...new Set(b.files || [])].map((id) => fetchFile(s, id))
    check(files.length <= 8, '一次最多添加 8 份附件')
    t.files = [...new Set([...t.files, ...files.map((f) => f.id)])]
    const dealId = b.deal ?? t.deal ?? '',
      docId = b.doc ?? t.doc ?? ''
    check(!isSharedId(docId), SHARED_READONLY)
    const deal = dealId ? one(s, 'deals', dealId) : null
    let doc = docId ? one(s, 'docs', docId) : null
    check(!dealId || deal, '商机不存在')
    check(!docId || doc, '工作稿不存在')
    if (b.branch && doc) doc = { ...doc, id: undefined, version: undefined }
    if (t.resumable && t.deal !== dealId && t.deal)
      check(false, '为防止不同客户的上下文混用，请新建对话关联其他商机。')
    t.deal = dealId
    t.doc = b.branch ? '' : docId
    const mode = ['fast', 'plan', 'deep', 'agent', 'ultra'].includes(b.mode) ? b.mode : 'agent'
    const thinking = ['off', 'low', 'standard', 'high', 'max'].includes(b.thinking)
      ? b.thinking
      : mode === 'ultra'
        ? 'max'
        : mode === 'deep'
          ? 'high'
          : 'standard'
    const web = b.web !== false
    const format =
      mode === 'plan'
        ? ''
        : Object.hasOwn(presets, b.format)
          ? b.format
          : /做|写|起草|导出|生成|制作|形成|交付|整理成/.test(q)
            ? formatOf(q)
            : ''
    const user = {
      id: randomUUID(),
      role: 'user',
      text: q,
      files: files.map(({ id, name }) => ({ id, name })),
      mode,
      thinking,
      created: at(),
      skill: b.skill || '',
      web,
      format,
    }
    const memCtx = (() => {
      try {
        return mem.buildContext({ query: q })
      } catch (e) {
        if (process.env.STUDIO_TEST) console.error(e.message)
        return { prompt: '', refs: [] }
      }
    })()
    const bot = {
      id: randomUUID(),
      role: 'assistant',
      model: process.env.DEEPSEEK_MODEL,
      text: '',
      steps: [],
      reasonings: [],
      refs: [],
      memoryRefs: dedupeRefs(memCtx.refs),
      docs: [],
      created: at(),
      status: '正在准备',
      tokens: { input: 0, output: 0, cached: 0, reasoning: 0 },
      billing: null,
      compactions: [],
    }
    const previousNormalInput =
      Number(
        [...t.messages]
          .reverse()
          .find((m) => m?.role === 'assistant' && Number(m?.tokens?.lastInput) > 0)?.tokens
          ?.lastInput,
      ) || 0
    const compactionLedger = createCompactionLedger(previousNormalInput)
    const fallback =
      !t.resumable && t.messages.length
        ? t.messages
            .map((m) => (m.role === 'user' ? '用户' : '助手') + '：' + m.text)
            .join('\n')
            .slice(-40000)
        : ''
    t.messages.push(user, bot)
    t.running = true
    // Allow every tool registered in the harness (studio tools, business tools and
    // installed DSH plugins), minus the modes that explicitly turn a tool off.
    const registeredTools = () => {
      try {
        return [...h.ctx.tools.names().restrictable]
      } catch {
        return [...rt.names]
      }
    }
    const allowed = new Set(
      registeredTools().filter(
        (n) =>
          (!['write_artifact', 'patch_artifact', 'propose_action', 'write_skill', 'write_plugin', 'install_plugin', 'uninstall_plugin', 'delete_source'].includes(n) || mode !== 'plan') &&
          (!['web_search', 'open_source'].includes(n) || web) &&
          (!['deal_brief', 'propose_action'].includes(n) || deal),
      ),
    )
    let lastFlush = 0
    const seen = new Set()
    let searchBlocked = false
    const unlimited = mode === 'ultra'
    const searchGuard = createSearchGuard({
      maxCalls: unlimited ? Number.MAX_SAFE_INTEGER : Number(process.env.SEARCH_MAX_CALLS) || 30,
      maxRounds: unlimited ? Number.MAX_SAFE_INTEGER : Number(process.env.SEARCH_MAX_ROUNDS) || 8,
    })
    const stepLimit = Number(process.env.AGENT_STEP_LIMIT || 20)
    const persist = () => {
      Object.assign(t, save(s, 'conversations', t, t.id))
      lastFlush = Date.now()
    }
    function emit(type, v) {
      notifications.emit(t.id, { type, v })
      if (Date.now() - lastFlush > 1800) persist()
    }
    const show = () => {
      const { text: _text, reasonings: _reasonings, ...meta } = bot
      emit('meta', meta)
    }
    const recordMemoryRef = (ref) => {
      const clean = cleanRef(ref)
      if (!clean) return
      const list = (bot.memoryRefs ??= [])
      if (list.some((x) => refKey(x) === refKey(clean))) return
      list.push(clean)
      show()
    }
    const j = {
      t,
      space: s,
      model: bot.model,
      calls: 0,
      mode,
      thinking,
      web,
      format,
      allowed,
      deal,
      doc,
      files,
      ctx: h.ctx,
      products: catalog(s),
      question: q,
      memoryPrompt: memCtx.prompt || '',
      abort: new AbortController(),
      isSkillDisabled: typeof isSkillDisabled === 'function' ? isSkillDisabled : () => false,
      async research(kind, input, run) {
        const key = kind + ':' + (kind === 'search' ? input.trim().replace(/\s+/g, ' ').toLowerCase() : input)
        if (seen.has(key))
          return {
            skipped: true,
            message: '本轮已请求过同一来源或检索词，请直接使用已有结果。',
          }
        check(
          !(searchBlocked && kind === 'search'),
          '本轮搜索服务返回限流或鉴权错误，已停止继续搜索。请直接用已查到的资料回答，不要再次调用 web_search。',
        )
        const gate = searchGuard.check({ round: this.calls })
        check(gate.allowed, gate.message)
        seen.add(key)
        try { return await run() }
        catch (e) {
          if (kind === 'search' && /HTTP (401|403|429)\b/.test(e.message)) searchBlocked = true
          throw e
        }
      },
      searchHint() {
        return searchGuard.hint()
      },
      toolBlocked(name) {
        if (!SEARCH_TOOLS.includes(name)) return false
        if (this.mode === 'ultra') return false
        if (searchGuard.locked) return true
        return Number.isFinite(stepLimit) && stepLimit > 1 && this.calls >= stepLimit - 1
      },
      extension(draft) {
        (bot.extensions ??= [])
        check(bot.extensions.length < 6, '每轮最多生成 6 份扩展草稿')
        const item = { ...draft, id: randomUUID() }
        bot.extensions.push(item)
        show()
        return { id: item.id, name: item.name, status: '待用户审阅' }
      },
      async installPlugin(name, code) {
        check(h.plugins, '当前运行环境未启用插件宿主')
        const out = await h.plugins.install(name, code)
        const draft = (bot.extensions || []).find((d) => d.kind === 'plugin' && d.name === name)
        if (draft) draft.installed = name
        for (const t of out.tools || []) allowed.add(t)
        show()
        return out
      },
      listPlugins() {
        return h.plugins ? h.plugins.list() : []
      },
      async uninstallPlugin(name) {
        check(h.plugins, '当前运行环境未启用插件宿主')
        const out = await h.plugins.remove(name)
        for (const t of out.tools || []) allowed.delete(t)
        return out
      },
      pluginDraft(name) {
        const draft = [...(bot.extensions || [])]
          .reverse()
          .find((d) => d.kind === 'plugin' && d.name === name)
        check(draft, '没有找到同名插件草稿，请传入 code 或先调用 write_plugin')
        return draft.body
      },
      saveMemory(note) {
        const clean = str(note, 3000, true).replace(/\s*\n\s*/g, ' ').trim()
        if (!mem.hasRuntimeText(clean))
          mem.addRuntime({ text: clean, source: 'memory_tool', importance: 'medium', enabled: true })
        return { ok: true, entries: mem.runtimeCount() }
      },
      readMemory() {
        if (!mem.getSettings().runtime_enabled) return { text: '', entries: 0, disabled: true }
        return { text: mem.runtimeText(), entries: mem.runtimeCount() }
      },
      forgetMemory(match) {
        return mem.forgetRuntime(match)
      },
      memorySearch(x) {
        return mem.search({ query: x?.query, scope: x?.scope || 'all' })
      },
      memoryRead(x) {
        const out = mem.read(x?.kind, x?.id)
        recordMemoryRef({
          kind: out.kind,
          id: out.id,
          title:
            out.kind === 'runtime' ? String(out.text || '').replace(/\s+/g, ' ').trim().slice(0, 60) : out.title,
          action: 'read',
          importance: out.importance,
          ...(out.kind === 'space_entry' && out.space_id ? { spaceId: out.space_id } : {}),
        })
        return out
      },
      memorySave(x) {
        const saved = mem.saveTarget({
          target: x?.target,
          text: x?.text,
          title: x?.title,
          importance: x?.importance === undefined || x?.importance === null ? 'medium' : x.importance,
          enabled: true,
          spaceId: x?.spaceId,
          tags: x?.tags,
          source: 'memory_tool',
        })
        recordMemoryRef({
          kind: saved.kind,
          id: saved.id,
          title: saved.title,
          action: 'written',
          importance: saved.importance,
          ...(saved.spaceId ? { spaceId: saved.spaceId } : {}),
        })
        return { ok: true, ...saved }
      },
      async saveSource(x) {
        const url = webUrl(x?.url).href
        const title = str(x?.title, 180, true)
        const excerpt = str(x?.excerpt, 10000, true)
        const edition = str(x?.edition || '', 100)
        const product = str(x?.product || '', 80)
        check(product === '' || this.products.some((p) => p.id === product), '关联产品不存在')
        const hasContent = x?.content !== undefined && x?.content !== null
        const content = hasContent ? markdownField(x.content) : undefined
        if (shared?.collaborative && typeof shared.writeSource === 'function') {
          const actor = process.env.TENANT_USER || 'local'
          const date = day()
          const payload = { title, url, excerpt, edition, product, date }
          // Omit content when the caller did not supply it so an existing full body is preserved.
          if (content !== undefined) payload.content = content
          let saved
          try {
            saved = await shared.writeSource(actor, payload)
          } catch (e) {
            if (e && e.status === 409) check(false, '资料已被其他租户修改，请刷新后重试')
            if (e && e.status === 400) check(false, String(e.message || '资料内容无效').slice(0, 200))
            check(false, '共享资料库暂时不可用，请稍后重试')
          }
          await shared.refresh().catch(() => {})
          const version = Number(saved?.version) || 1
          const contentChars = Number(saved?.content_chars ?? content?.length ?? 0)
          return {
            ok: true,
            id: saved?.id || '',
            title: saved?.title ?? title,
            url: saved?.url ?? url,
            edition: saved?.edition ?? edition,
            date: saved?.date ?? date,
            product: saved?.product ?? product,
            updated: version > 1,
            has_content: saved?.has_content === true || contentChars > 0,
            content_chars: contentChars,
            message: version > 1 ? '已更新共享资料库中的同一来源' : '已保存到共享资料库',
          }
        }
        const existing = all(s, 'sources').find(
          (v) => v && !isSharedId(v.id) && v.url === url,
        )
        const storedContent = content !== undefined ? content : existing?.content || ''
        const saved = save(
          s,
          'sources',
          {
            title,
            url,
            excerpt,
            hash: '',
            date: day(),
            edition,
            product,
            origin: 'chat',
            content: storedContent,
          },
          existing?.id,
        )
        return {
          ok: true,
          id: saved.id,
          title: saved.title,
          url: saved.url,
          edition: saved.edition,
          date: saved.date,
          product: saved.product,
          updated: Boolean(existing),
          has_content: storedContent.length > 0,
          content_chars: storedContent.length,
          message: existing ? '已更新资料库中的同一来源' : '已收录到资料库',
        }
      },
      async librarySearch(query) {
        const q = str(typeof query === 'string' ? query : '', 130, true)
        const needle = q.toLowerCase()
        const matches = (item) =>
          [item?.title, item?.excerpt, item?.content]
            .map((v) => (typeof v === 'string' ? v.toLowerCase() : ''))
            .some((v) => v.includes(needle))
        const remoteRows = []
        if (shared?.collaborative && typeof shared.searchSources === 'function') {
          try {
            const list = await shared.searchSources(q, { limit: 8 })
            for (const item of list || []) {
              if (!item || item.hidden) continue
              const id = String(item.id ?? '')
              if (!id) continue
              remoteRows.push({
                id,
                title: String(item.title || ''),
                edition: String(item.edition || ''),
                date: String(item.date || ''),
                url: String(item.url || ''),
                excerpt: String(item.excerpt || '').slice(0, 1800),
                has_content: item.has_content === true,
                content_chars: Number(item.content_chars ?? 0),
              })
            }
          } catch {
            // Shared search unavailable: fall back to cached/local matches.
          }
        }
        const feedRows = []
        for (const item of shared?.current?.().sources || []) {
          if (!item || item.hidden || !matches(item)) continue
          feedRows.push({
            id: String(item.sharedId ?? item.id ?? ''),
            title: String(item.title || ''),
            edition: String(item.edition || ''),
            date: String(item.date || ''),
            url: String(item.url || ''),
            excerpt: String(item.excerpt || '').slice(0, 1800),
            has_content: item.has_content === true,
            content_chars: Number(item.content_chars ?? 0),
          })
        }
        const localRows = []
        for (const item of all(s, 'sources')) {
          if (!item || isSharedId(item.id) || !matches(item)) continue
          const content = typeof item.content === 'string' ? item.content : ''
          localRows.push({
            id: item.id,
            title: String(item.title || ''),
            edition: String(item.edition || ''),
            date: String(item.date || ''),
            url: String(item.url || ''),
            excerpt: String(item.excerpt || '').slice(0, 1800),
            has_content: content.length > 0,
            content_chars: content.length,
          })
        }
        const out = []
        const seenIds = new Set()
        const seenUrls = new Set()
        const add = (row) => {
          if (!row || !row.id) return
          if (seenIds.has(row.id) || (row.url && seenUrls.has(row.url))) return
          seenIds.add(row.id)
          if (row.url) seenUrls.add(row.url)
          out.push(row)
        }
        for (const row of remoteRows) add(row)
        for (const row of feedRows) add(row)
        for (const row of localRows) add(row)
        return out.slice(0, 5)
      },
      async libraryRead(id) {
        const key = str(typeof id === 'string' ? id : '', 200, true)
        const sharedKey = key.startsWith('shared:')
        const local = sharedKey ? null : one(s, 'sources', key)
        if (local) {
          const content = typeof local.content === 'string' ? local.content : ''
          return {
            id: local.id,
            title: local.title || '',
            url: local.url || '',
            edition: local.edition || '',
            date: local.date || '',
            excerpt: local.excerpt || '',
            content,
            has_content: content.length > 0,
            content_chars: content.length,
            version: local.version ?? 1,
            updated_by: local.updated_by || '',
            ...(content ? {} : { note: '该资料仅有短摘录' }),
          }
        }
        if (shared?.collaborative && typeof shared.readSource === 'function') {
          const rawId = sourceIdOf(key)
          check(rawId, '资料 ID 无效')
          let item
          try {
            item = await shared.readSource(rawId, { includeContent: true })
          } catch (e) {
            if (e && e.status === 404) check(false, '资料不存在或已被删除')
            if (e && e.status === 400) check(false, String(e.message || '资料 ID 无效').slice(0, 200))
            check(false, '共享资料库暂时不可用，请稍后重试')
          }
          const content = typeof item?.content === 'string' ? item.content : ''
          return {
            id: String(item?.id ?? rawId),
            title: item?.title || '',
            url: item?.url || '',
            edition: item?.edition || '',
            date: item?.date || '',
            excerpt: item?.excerpt || '',
            content,
            has_content: item?.has_content === true || content.length > 0,
            content_chars: content.length || Number(item?.content_chars || 0),
            version: item?.version ?? 1,
            updated_by: item?.updated_by || '',
            ...(content ? {} : { note: '该资料仅有短摘录' }),
          }
        }
        if (sharedKey) check(false, '共享资料库未启用，无法读取该资料')
        check(false, '资料不存在')
      },
      async deleteSource(x) {
        const rawId = str(typeof x?.id === 'string' ? x.id : '', 200)
        const rawUrl = x?.url ? webUrl(x.url).href : ''
        check(Boolean(rawId || rawUrl), '请提供资料 ID 或原文链接')
        const hasVersion = x?.version !== undefined && x?.version !== null && x?.version !== ''
        const baseVersion = hasVersion ? x.version : undefined
        const sharedMode = Boolean(shared?.collaborative && typeof shared.deleteSource === 'function')
        const deleteLocal = (local) => {
          if (baseVersion !== undefined) {
            check(
              Number.isFinite(Number(baseVersion)) && Number(baseVersion) === Number(local.version),
              '版本冲突：资料已被其他租户修改，请刷新后重试',
            )
          }
          erase(s, 'sources', local.id)
          return { ok: true, id: local.id, deleted: true, scope: 'local', title: local.title || '', message: '已删除资料库中的该条目' }
        }
        const deleteShared = async (id) => {
          if (!sharedMode) check(false, '共享资料库未启用，无法删除共享资料')
          const actor = process.env.TENANT_USER || 'local'
          try {
            await shared.deleteSource(actor, sourceIdOf(id), baseVersion)
          } catch (e) {
            if (e && e.status === 409) check(false, '版本冲突：资料已被其他租户修改，请刷新后重试')
            if (e && e.status === 404) check(false, '资料不存在或已被删除')
            if (e && e.status === 400) check(false, String(e.message || '资料 ID 无效').slice(0, 200))
            check(false, '共享资料库暂时不可用，请稍后重试')
          }
          await shared.refresh().catch(() => {})
          return { ok: true, id: sourceIdOf(id), deleted: true, scope: 'shared', message: '已从共享资料库删除，其他租户资料库中不再显示' }
        }
        if (rawId) {
          if (rawId.startsWith('shared:src:')) return deleteShared(rawId)
          if (rawId.startsWith('shared:')) check(false, '资料 ID 无效')
          const local = one(s, 'sources', rawId)
          if (local && !isSharedId(local.id)) return deleteLocal(local)
          if (sharedMode) return deleteShared(rawId)
          check(false, '找不到对应资料，请先用 library_search 确认资料 ID')
        }
        const localHit = all(s, 'sources').find(
          (item) => item && !isSharedId(item.id) && item.url === rawUrl,
        )
        if (localHit) return deleteLocal(localHit)
        if (!sharedMode) check(false, '找不到对应资料，请先用 library_search 确认资料 ID')
        let sharedHit = (shared.current?.().sources || []).find(
          (item) => item && !item.hidden && item.url === rawUrl,
        )
        if (!sharedHit && typeof shared.searchSources === 'function') {
          try {
            const list = await shared.searchSources(rawUrl, { limit: 8 })
            sharedHit = (list || []).find((item) => item && item.url === rawUrl && !item.hidden)
          } catch {}
        }
        if (!sharedHit) check(false, '找不到对应资料，请先用 library_search 确认资料 ID')
        return deleteShared(sharedHit.sharedId ?? sharedHit.id)
      },
      get sources() {
        return [...(shared?.current?.().sources || []), ...all(s, 'sources')]
      },
      product(id) {
        const p = identify(this.products, id)
        if (!p) {
          const hits = searchProducts(this.products, id)
          check(
            false,
            hits.length
              ? '型号不唯一，请指定 ' +
                  hits
                    .slice(0, 8)
                    .map((x) => x.name + ' (' + x.id + ')')
                    .join(' / ')
              : '找不到机型，请使用 search_catalog 查询',
          )
        }
        return p
      },
      status(v) {
        bot.status = v
        show()
      },
      text(v) {
        bot.text += v
        bot.status = '正在生成'
        emit('text', v)
      },
      reasoning(v, step) {
        const list = (bot.reasonings ??= [])
        let last = list.at(-1)
        if (!last || last.step !== step || last.done) {
          last = { id: randomUUID(), step: Number(step) || 0, text: '', done: false, created: at() }
          list.push(last)
        }
        last.text += v
        emit('reasoning', { id: last.id, step: last.step, text: v })
      },
      reasoningDone(step) {
        let changed = false
        for (const r of bot.reasonings || []) {
          if (r.step === step && !r.done) {
            r.done = true
            changed = true
          }
        }
        if (changed) emit('reasoningDone', { step })
      },
      fail(v) {
        bot.error = v
      },
      plan(steps) {
        bot.plan = steps
        show()
      },
      usage(u, meta = {}) {
        bot.calls = j.calls
        const compactionRequest = Boolean(meta.compaction)
        const cached = Math.max(0, Number(u.cacheReadTokens) || 0)
        const totalInput = compactionLedger.recordUsage(u, { compaction: compactionRequest })
        if (!compactionRequest) {
          compactionLedger.applyPostCompactionUsage(bot.compactions, totalInput)
          bot.tokens.lastInput = totalInput
        }
        bot.tokens.input += totalInput
        bot.tokens.output += u.outputTokens
        bot.tokens.cached += cached
        bot.tokens.reasoning = (bot.tokens.reasoning || 0) + (u.reasoningTokens || 0)
        bot.billing = addUsageToBilling(
          bot.model,
          bot.billing,
          {
            input: totalInput,
            output: u.outputTokens,
            cached,
            reasoning: u.reasoningTokens || 0,
          },
          meta.at instanceof Date ? meta.at : new Date(),
          { compaction: compactionRequest },
        )
        show()
      },
      start(name, title, x) {
        const step = {
          name,
          title,
          detail: truncated(
            x.query ||
              x.title ||
              x.domain ||
              x.url ||
              this.products.find((p) => p.id === x.id)?.name ||
              '',
            180,
          ),
          start: Date.now(),
        }
        bot.steps.push(step)
        this.status(title)
        return step
      },
      end(step, ok, value) {
        step.ms = Date.now() - step.start
        step.ok = ok && !value?.skipped
        step.preview = truncated(
          typeof value === 'string' ? value : JSON.stringify(value, null, 2),
          2800,
        )
        if (step.name === 'web_search' && Array.isArray(value)) step.results = value
        this.status('正在整理结果')
      },
      cite(v) {
        if (v?.url?.startsWith('https://') && !bot.refs.some((x) => x.url === v.url)) {
          bot.refs.push({ title: v.title, url: v.url, date: v.date })
          show()
        }
      },
      readFile({ id, start = 1, query }) {
        check(t.files.includes(id), '只允许读取当前对话的附件')
        const f = fetchFile(s, id)
        const parts = f.chunks
          .map((x, i) => ({ ...x, part: i + 1 }))
          .filter(
            (x) => x.part >= start && (!query || x.text.toLowerCase().includes(query.toLowerCase())),
          )
        return { name: f.name, total: f.chunks.length, matches: parts.length, parts: parts.slice(0, 4) }
      },
      propose(x) {
        check(this.deal, '请先关联商机')
        const proposal = {
          owner: x.owner || deal.owner,
          stage: x.stage ?? deal.stage,
          due: x.due,
          next: x.next,
          log: x.log || '',
          done: false,
        }
        validateDeal({ ...deal, ...proposal }, deal)
        bot.proposal = { deal: deal.id, version: deal.version, ...proposal }
        show()
        return '已提交用户确认，未修改数据'
      },
      readDoc({ offset = 0 }) {
        check(this.doc, '当前未打开文档')
        const d = this.doc
        return {
          title: d.title,
          format: d.format,
          version: d.version,
          length: d.body.length,
          body: d.body.slice(offset, offset + 18000),
        }
      },
      write(x) {
        const orig = x.createNew ? null : this.doc
        const f = Object.hasOwn(presets, x.format) ? x.format : format || orig?.format || 'docx'
        const d = docSave(s, {
          id: orig?.id,
          version: orig?.version,
          title: x.title,
          body: x.body,
          format: f,
          type: presets[f],
          deal: t.deal || orig?.deal || '',
        })
        this.doc = d
        t.doc = d.id
        const ref = { id: d.id, title: d.title, version: d.version, format: f }
        bot.docs.push(ref)
        show()
        return ref
      },
      patch({ before, after }) {
        const d = this.doc
        check(d && before && d.body.split(before).length === 2, '旧文本必须精确且唯一，请读取原文')
        return this.write({ ...d, body: d.body.replace(before, () => after) })
      },
      steer(text) {
        check(this.agent && !this.cancelled, '正在准备会话，请稍后再追加')
        const content = str(text, 12000, true)
        this.agent.steer(message(content))
        ;(bot.steering ??= []).push(content)
        show()
      },
      cancel() {
        this.cancelled = true
        this.abort.abort()
        this.agent?.cancel({ kind: 'user' })
        this.status('正在停止')
      },
    }
    busy.set(t.id, j)
    persist()
    async function drive() {
      let handle
      let offCompaction = null
      try {
        if (typeof h.ctx.on === 'function') {
          offCompaction = h.ctx.on('session/event', (session, event) => {
            if (!session || session.id !== t.id || !event) return
            if (event.type === 'compaction/start') {
              compactionLedger.startCompaction(event.data?.compactionId)
              j.status('正在压缩上下文…')
            } else if (event.type === 'compaction/summary') {
              compactionLedger.noteCompactionSummary(
                event.data?.compactionId,
                event.data?.shadowedTokenCount,
              )
            } else if (event.type === 'compaction/end') {
              const id = event.data?.compactionId
              if (event.data?.error) {
                compactionLedger.cancelCompaction(id)
                j.status('上下文压缩未完成，继续任务')
                return
              }
              const entry = compactionLedger.endCompaction(id, {
                entryId: id || randomUUID(),
                at: at(),
              })
              ;(bot.compactions ??= []).push(entry)
              j.status('上下文已自动压缩')
              show()
            }
          })
        }
        const policy = await instruction(j, user.skill)
        const setup = (ctx, agent) => {
          ctx.systemPrompt.section({
            name: 'current-request',
            order: 40,
            text: policy,
            interpolate: false,
          })
          if (t.resumable && agent.model.current()?.model !== j.model)
            agent.model.select({ provider: 'sales', model: j.model })
        }
        const opts = {
          setup,
          agentOptions: { provider: 'sales', model: j.model },
          signal: j.abort.signal,
        }
        handle = await (t.resumable
          ? h.ctx.agents.resume({ ...opts, resumeSessionId: t.id })
          : h.ctx.agents.create({ ...opts, sessionId: t.id }))
        t.resumable = true
        j.agent = handle.agent
        j.abort.signal.throwIfAborted()
        j.agent.followup(message((fallback ? '上文节选\n' + fallback + '\n\n' : '') + q))
        await j.agent.whenIdle()
        if (j.truncated) bot.error = '服务商返回长度上限，输入“继续”可接着完成。'
        if (
          !j.cancelled &&
          !bot.error &&
          format &&
          bot.text.trim().length > 160 &&
          !bot.docs.length &&
          /(^|\n)(## |\|.+\|)/.test(bot.text)
        )
          j.write({ title: t.title, body: bot.text, format, createNew: true })
        if (!bot.text && !bot.docs.length && !bot.extensions?.length && !j.cancelled && !bot.error)
          bot.error = '本次没有收到有效回答。请检查模型后重试。'
      } catch (e) {
        if (process.env.STUDIO_TEST) console.error(e.message)
        if (!j.cancelled && !bot.error)
          bot.error = e.message.startsWith('校验：')
            ? e.message
            : '会话执行中断。可重试或从这条消息创建分支。'
      } finally {
        try { offCompaction?.() } catch {}
        if (handle) await handle.dispose().catch(() => {})
        bot.stopped = !!j.cancelled
        bot.status = ''
        bot.finished = at()
        bot.calls = j.calls
        for (const r of bot.reasonings || []) r.done = true
        t.running = false
        busy.delete(t.id)
        persist()
        emit('done', t)
      }
    }
    setImmediate(() => drive().catch(() => busy.delete(t.id)))
    return { id: t.id }
  }
  function mount(app, h, limiter) {
    prune()
    const timer = setInterval(prune, 86400000)
    timer.unref()
    const route = '/api/studio'
    app.get(route + '/list', (req, res) =>
      res.json(
        all(req.space, 'conversations')
          .map(compact)
          .sort((a, b) => Number(b.pinned) - Number(a.pinned) || b.updated.localeCompare(a.updated)),
      ),
    )
    app.get(route + '/thread/:id', (req, res) => res.json(current(req.space, req.params.id)))
    app.post(route + '/run', limiter, async (req, res) => res.json(await start(h, req.space, req.body)))
    app.get(route + '/watch/:id', (req, res) => {
      const t = current(req.space, req.params.id)
      res.set({
        'Content-Type': 'text/event-stream; charset=utf-8',
        'Cache-Control': 'no-cache, no-transform',
        'X-Accel-Buffering': 'no',
      })
      res.flushHeaders()
      const send = (x) => {
        res.write('data: ' + JSON.stringify(x) + '\n\n')
        if (x.type === 'done') res.end()
      }
      if (!t.running) return send({ type: 'done', v: t })
      notifications.on(t.id, send)
      const ping = setInterval(() => res.write(': alive\n\n'), 12000)
      res.on('close', () => {
        clearInterval(ping)
        notifications.off(t.id, send)
      })
      send({ type: 'state', v: t })
    })
    app.post(route + '/command', async (req, res) => {
      const { id, action, value } = req.body,
        s = req.space,
        t = current(s, id),
        j = busy.get(id)
      if (j) {
        if (action === 'stop') j.cancel()
        else if (action === 'steer') j.steer(value)
        else check(false, '请等待当前任务完成')
        return res.json({ ok: true })
      }
      if (action === 'rename') t.title = str(value, 100, true)
      else if (action === 'pin') t.pinned = !t.pinned
      else if (action === 'archive') t.archived = !t.archived
      else if (action === 'delete') {
        check(uuid(id), '会话标识错误')
        await rm(join(path, '_no-cwd', id), { recursive: true, force: true })
        erase(s, 'conversations', id)
        const inUse = new Set(all(s, 'conversations').flatMap((x) => x.files))
        for (const f of t.files) if (!inUse.has(f)) erase(s, 'attachments', f)
        return res.json({ ok: true })
      } else if (action === 'installSkill') {
        check(s === 'real', '请切换到个人空间保存技能')
        const draft = t.messages.flatMap((m) => m.extensions || []).find((x) => x.id === value)
        check(draft?.kind === 'skill' && !draft.installed, '技能草稿不存在或已保存')
        const name = draft.name.startsWith('custom-') ? draft.name : 'custom-' + draft.name
        check(/^custom-[a-z0-9]+(?:-[a-z0-9]+)*$/.test(name), '技能名不正确')
        const dir = join(skillRoot, name)
        await mkdir(dir, { recursive: true, mode: 0o700 })
        const temp = join(dir, '.draft-' + randomUUID())
        await writeFile(temp, `---\nname: ${name}\ndescription: ${JSON.stringify(draft.description)}\n---\n\n${draft.body}\n`,
          { flag: 'wx', encoding: 'utf8', mode: 0o600 })
        await rename(temp, join(dir, 'SKILL.md'))
        draft.installed = name
        h.ctx.skills.invalidateCache?.()
      } else if (action === 'installPlugin') {
        check(s === 'real', '请切换到个人空间安装插件')
        const draft = t.messages.flatMap((m) => m.extensions || []).find((x) => x.id === value)
        check(draft?.kind === 'plugin' && !draft.installed, '插件草稿不存在或已安装')
        await h.plugins.install(draft.name, draft.body)
        draft.installed = draft.name
      } else if (action === 'apply') {
        const p = t.messages.find((m) => m.id === value)?.proposal
        check(p && !p.applied, '提议已处理')
        const old = one(s, 'deals', p.deal)
        check(old && old.version === p.version, '商机已变化，请先复核最新状态')
        save(s, 'deals', validateDeal({ ...old, ...p }, old), old.id)
        p.applied = true
      } else check(false, '当前没有可执行任务')
      res.json(save(s, 'conversations', t, id))
    })
    app.post(route + '/doc', (req, res) => {
      const { id, doc } = req.body
      check(!isSharedId(doc), SHARED_READONLY)
      const s = req.space,
        t = load(s, id)
      check(!busy.has(t.id), '先等待对话结束')
      check(!doc || one(s, 'docs', doc), '文件不存在')
      t.doc = doc || ''
      save(s, 'conversations', t, id)
      res.json({ ok: true })
    })
    app.post(route + '/file', limiter, async (req, res) => {
      const name = str(req.body.name, 200, true),
        bytes = Buffer.from(req.body.base64 || '', 'base64')
      const f = await attachment(name, bytes)
      const { id } = save(req.space, 'attachments', f)
      res.json({ name, id, count: f.count, limited: f.limited })
    })
    app.get(route + '/versions/:id', (req, res) => {
      check(!isSharedId(req.params.id), SHARED_READONLY)
      const old = one(req.space, 'docs', req.params.id)
      check(old, '文件已移除')
      res.json([
        old,
        ...all(req.space, 'revisions')
          .filter((x) => x.doc === old.id)
          .map((x) => x.snapshot),
      ])
    })
    app.post(route + '/slides', (req, res) => res.json(storyboard(str(req.body.body, 250000, true))))
    app.post(route + '/search', (req, res) => {
      const term = str(req.body.term, 100, true).toLowerCase()
      const list = all(req.space, 'conversations').filter(
        (t) =>
          t.title.toLowerCase().includes(term) ||
          t.messages.some((m) => m.text.toLowerCase().includes(term)),
      )
      res.json(list.slice(0, 80).map(compact))
    })
    app.post(route + '/export', async (req, res) => {
      const { format } = req.body
      check(Object.hasOwn(presets, format), '文件格式不支持')
      const file = await renderFile({
        title: str(req.body.title, 160, true),
        body: str(req.body.body, 250000, true),
        format,
        theme: req.body.theme,
      })
      res.type('application/octet-stream').send(file)
    })
  }
  function attachMemoryWrite(space, threadId, messageId, ref) {
    const clean = cleanRef(ref)
    if (!clean || typeof threadId !== 'string' || typeof messageId !== 'string') return false
    const live = busy.get(threadId)
    const t = live && live.space === space ? live.t : one(space, 'conversations', threadId)
    if (!t || !Array.isArray(t.messages)) return false
    const message = t.messages.find((x) => x && x.id === messageId)
    if (!message) return false
    const list = (message.memoryRefs ??= [])
    if (list.some((x) => refKey(x) === refKey(clean))) return false
    list.push(clean)
    const saved = save(space, 'conversations', t, t.id)
    notifications.emit(t.id, { type: 'state', v: saved })
    return true
  }
  return {
    runtime,
    mount,
    docSave,
    tools: rt.names,
    attachMemoryWrite,
    isBusy: () => busy.size > 0,
    stop() {
      for (const j of busy.values()) j.cancel()
    },
  }
}

import { studio } from './lib/conversations.mjs'
import { canSize } from './public/product-model.js'
import { computeTools } from './plugins/compute.mjs'
import express from 'express'
import helmet from 'helmet'
import { rateLimit } from 'express-rate-limit'
import { DatabaseSync } from 'node:sqlite'
import { mkdirSync, existsSync, readFileSync, writeFileSync, renameSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { join, resolve } from 'node:path'
import { randomUUID, randomBytes, timingSafeEqual } from 'node:crypto'
import { configureLogin } from './lib/auth.mjs'
import { createSharedFeed, SHARED_READONLY, isSharedId } from './lib/shared.mjs'
import { createMemory } from './lib/memory.mjs'
import { bootstrap } from './harness.mjs'
import { day, demos, stages, products, check, str, validateProduct, validateDeal } from './lib/logic.mjs'
import { domains, publicUrl, parsePublic, archiveWeb, archiveToMarkdown } from './lib/research.mjs'
import { webUrl } from './lib/public-network.mjs'
import { dshMarketMeta, dshMarketSearch, dshMarketPlugin } from './lib/dsh-market.mjs'
import {
  DEFAULT_MODEL,
  compactProfiles,
  normalizeProfiles,
  officialModelList,
  profileFor,
  stateProfiles,
} from './lib/models.mjs'

const root = fileURLToPath(new URL('.', import.meta.url))
const appVersion = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8')).version
const data = resolve(process.env.DATA_DIR || join(root, 'data'))
const prod = process.env.NODE_ENV === 'production'
const gatewaySecret = process.env.GATEWAY_AUTH_SECRET || ''
const gatewayMode = Boolean(gatewaySecret)
const tenantUser = process.env.TENANT_USER || ''
const host = process.env.HOST || '127.0.0.1'
const { enabled: loginRequired, verify } = gatewayMode
  ? { enabled: false, verify: async () => false }
  : await configureLogin(process.env)
const port = Number(process.env.PORT || 3867)
const preview = !prod && !loginRequired && !gatewayMode
const shared = createSharedFeed({
  libraryUrl: process.env.SHARED_LIBRARY_URL || '',
  docsUrl: process.env.SHARED_DOCS_URL || '',
  productsUrl: process.env.SHARED_PRODUCTS_URL || '',
  serviceToken: process.env.SHARED_SERVICE_TOKEN || '',
})
if (shared.enabled) {
  shared.refresh().catch(() => {})
  setInterval(() => shared.refresh().catch(() => {}), 15000).unref()
}
mkdirSync(data, { recursive: true, mode: 0o700 })
const db = new DatabaseSync(join(data, 'hub.db'))
db.exec('PRAGMA journal_mode=WAL; PRAGMA busy_timeout=3000')
const version = db.prepare('PRAGMA user_version').get().user_version
if (version > 1) throw Error('请使用与数据库匹配的新版本')
if (!version)
  db.exec(
    'BEGIN; CREATE TABLE items(space TEXT,kind TEXT,id TEXT,body TEXT,PRIMARY KEY(space,kind,id)); PRAGMA user_version=1; COMMIT;',
  )
const memory = createMemory({ dataDir: data })
const all = (space, kind) =>
  db
    .prepare('SELECT body FROM items WHERE space=? AND kind=? ORDER BY rowid DESC')
    .all(space, kind)
    .map((x) => JSON.parse(x.body))
const one = (space, kind, id) =>
  JSON.parse(
    db.prepare('SELECT body FROM items WHERE space=? AND kind=? AND id=?').get(space, kind, id)?.body ||
      'null',
  )
function save(space, kind, obj, id = randomUUID()) {
  const row = {
    ...obj,
    id,
    version: (one(space, kind, id)?.version || 0) + 1,
    updated: new Date().toISOString(),
  }
  db.prepare(
    'INSERT INTO items VALUES(?,?,?,?) ON CONFLICT(space,kind,id) DO UPDATE SET body=excluded.body',
  ).run(space, kind, id, JSON.stringify(row))
  return row
}
const contentField = (value, max = 200000) => {
  if (value === undefined || value === null) return undefined
  check(typeof value === 'string', '资料正文格式不正确')
  check(value.length <= max, '资料正文最多 ' + max + ' 字')
  return value
}
/** Local source metadata for list/search responses (never echoes the full Markdown body). */
const localSourceMeta = (source) => {
  if (!source || typeof source !== 'object') return source
  const content = typeof source.content === 'string' ? source.content : ''
  const { content: _content, ...rest } = source
  return { ...rest, has_content: content.length > 0, content_chars: content.length }
}
if (preview && !one('demo', 'meta', 'start')) {
  db.exec('BEGIN')
  for (const d of demos().reverse()) save('demo', 'deals', d, d.id)
  save('demo', 'meta', {}, 'start')
  db.exec('COMMIT')
}
function catalog(space) {
  const sharedProducts = shared.current().products
  if (Array.isArray(sharedProducts) && sharedProducts.length) {
    return sharedProducts.filter((p) => p && !p.hidden)
  }
  const overrides = all(space, 'products')
  return [
    ...products.map((p) => {
      const saved = overrides.find((x) => x.id === p.id)
      if (!saved) return { ...p, version: 0 }
      if (saved.profile) return saved
      // Keep pre-upgrade customer values; do not infer new numeric options from the old rows.
      return {
        profile: 'rack',
        kind: '服务器',
        status: 'manual',
        scope: '单台',
        refs: p.refs,
        resources: p.resources,
        shelf: p.shelf,
        aliases: p.aliases,
        ...saved,
      }
    }),
    ...overrides
      .filter((x) => !products.some((y) => y.id === x.id))
      .map((x) => ({ kind: '服务器', profile: 'rack', status: 'manual', scope: '单台', ...x })),
  ].filter((p) => !p.hidden)
}
const configFile = join(data, 'provider.json')
const providerBase = process.env.DEEPSEEK_BASE_URL || 'https://api.deepseek.com'
const defaultModel = DEFAULT_MODEL
const configKeys = ['DEEPSEEK_MODEL', 'DEEPSEEK_API_KEY', 'DEEPSEEK_SEARCH_API_KEY', 'BRAVE_SEARCH_API_KEY']
const defaults = Object.fromEntries(configKeys.map((k) => [k, process.env[k] || '']))
let envProfileOverrides = {}
try {
  if (process.env.DEEPSEEK_MODEL_PROFILES) {
    const parsed = JSON.parse(process.env.DEEPSEEK_MODEL_PROFILES)
    if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) envProfileOverrides = parsed
  }
} catch {}
let profileOverrides = { ...envProfileOverrides }
let configured = {}
if ((loginRequired || gatewayMode) && existsSync(configFile)) {
  const record = JSON.parse(readFileSync(configFile, 'utf8'))
  if (record.base === providerBase) {
    for (const key of configKeys) if (typeof record[key] === 'string') configured[key] = record[key]
    Object.assign(process.env, configured)
    if (record.MODEL_PROFILES && typeof record.MODEL_PROFILES === 'object' && !Array.isArray(record.MODEL_PROFILES))
      profileOverrides = { ...profileOverrides, ...record.MODEL_PROFILES }
  }
}
let modelProfiles = normalizeProfiles(profileOverrides)
const definitions = computeTools({ catalog, one })
const skillSettingsFile = join(data, 'skills-disabled.json')
const loadDisabledSkills = () => {
  try {
    const raw = JSON.parse(readFileSync(skillSettingsFile, 'utf8'))
    const list = Array.isArray(raw) ? raw : Array.isArray(raw?.disabled) ? raw.disabled : []
    return new Set(list.filter((x) => typeof x === 'string').map((x) => x.toLowerCase()))
  } catch {
    return new Set()
  }
}
const disabledSkills = loadDisabledSkills()
const saveDisabledSkills = () => {
  const tmp = skillSettingsFile + '.' + randomUUID()
  writeFileSync(tmp, JSON.stringify({ disabled: [...disabledSkills].sort() }), {
    flag: 'wx',
    mode: 0o600,
  })
  renameSync(tmp, skillSettingsFile)
}
const isSkillDisabled = (name) => disabledSkills.has(String(name || '').toLowerCase())
const chat = studio({
  data,
  all,
  one,
  save,
  db,
  catalog,
  modelProfile: (model) => profileFor(modelProfiles, model),
  shared,
  isSkillDisabled,
  memory,
})
const h = await bootstrap(definitions, chat.runtime)
const skillList = async () =>
  Promise.all(
    (await h.ctx.skills.list()).map(async (s) => {
      const t = await h.ctx.skills.get(s.name)
      return {
        name: s.name,
        description: s.description,
        content: t.content,
        title: t.metadata?.title || s.name,
        version: t.metadata?.version || '本地',
        enabled: !isSkillDisabled(s.name),
      }
    }),
  )
const app = express()
const gateway = (req, res, next) => {
  if (!gatewayMode) return next()
  const supplied = Buffer.from(req.get('x-suance-gateway') || '')
  const expected = Buffer.from(gatewaySecret)
  if (supplied.length !== expected.length || !timingSafeEqual(supplied, expected))
    return res.status(401).json({ error: '请先登录' })
  req.gatewayUser = req.get('x-suance-user') || tenantUser
  next()
}
app.disable('x-powered-by')
if (prod) app.set('trust proxy', 'loopback')
app.use(
  helmet({
    strictTransportSecurity: false,
    contentSecurityPolicy: {
      directives: {
        'default-src': ["'self'"],
        'script-src': ["'self'"],
        'style-src': ["'self'", "'unsafe-inline'"],
        'img-src': ["'self'", 'data:'],
        'frame-ancestors': ["'none'"],
        'upgrade-insecure-requests': null,
      },
    },
  }),
)
app.use((req, res, next) => {
  if (!gatewayMode && !loginRequired && !['localhost', '127.0.0.1', '[::1]'].includes(req.hostname))
    return res.sendStatus(403)
  if (req.method === 'POST') {
    const origin = req.headers.origin
    if (
      !(req.is('application/json') || (req.path === '/api/pdf' && req.is('application/pdf'))) ||
      req.get('X-Compute') !== '1' ||
      (origin && new URL(origin).host !== req.headers.host)
    )
      return res.sendStatus(403)
  }
  next()
})
app.use(
  '/api/studio/file',
  gateway,
  (req, res, next) => {
    if (loginRequired && !(sessions.get(token(req)) > Date.now())) return res.sendStatus(401)
    next()
  },
  express.json({ limit: '17mb' }),
)
app.use(express.json({ limit: '1200kb' }))
app.get('/healthz', (req, res) => res.json({ ok: true }))
app.get('/icons.svg', (req, res) => res.sendFile(join(root, 'node_modules/lucide-static/sprite.svg')))
app.get('/marked.js', (req, res) => res.sendFile(join(root, 'node_modules/marked/lib/marked.esm.js')))
app.get('/purify.js', (req, res) =>
  res.sendFile(join(root, 'node_modules/dompurify/dist/purify.es.mjs')),
)
app.use(express.static(join(root, 'public'), { etag: true, maxAge: 0 }))
const sessions = new Map(),
  token = (req) => req.headers.cookie?.match(/(?:^|; *)schub=([0-9a-f]{64})/)?.[1]
const secure = process.env.COOKIE_SECURE === '1'
const cookie = { httpOnly: true, sameSite: 'strict', secure, path: process.env.COOKIE_PATH || '/' }
app.use('/api', (req, res, next) => {
  res.set('Cache-Control', 'no-store')
  next()
})
app.post(
  '/api/login',
  gateway,
  rateLimit({ windowMs: 600000, limit: 10, skipSuccessfulRequests: true }),
  async (req, res) => {
    if (gatewayMode) return res.json({ ok: true, gateway: true })
    if (!(await verify(req.body?.password))) return res.status(403).json({ error: '访问密码不正确' })
    const key = randomBytes(32).toString('hex')
    for (const [k, v] of sessions) if (v < Date.now()) sessions.delete(k)
    sessions.set(key, Date.now() + 8 * 3600000)
    res.cookie('schub', key, { ...cookie, maxAge: 8 * 3600000 }).json({ ok: true })
  },
)
app.use('/api', gateway, (req, res, next) => {
  if (!gatewayMode && loginRequired && !(sessions.get(token(req)) > Date.now()))
    return res.status(401).json({ error: '请先登录' })
  req.space = preview && req.get('X-Space') === 'demo' ? 'demo' : 'real'
  next()
})
app.post('/api/logout', (req, res) => {
  if (gatewayMode) return res.json({ ok: true, logoutUrl: '/logout' })
  sessions.delete(token(req))
  res.clearCookie('schub', cookie).json({ ok: true })
})
app.post(
  '/api/provider',
  rateLimit({ windowMs: 600000, limit: 10, skipSuccessfulRequests: true }),
  async (req, res) => {
    if (!gatewayMode && !(await verify(req.body?.password)))
      return res.status(403).json({ error: '请核对网站访问密码' })
    const next = { ...configured }
    let nextProfiles = modelProfiles
    if (req.body.reset === true) {
      for (const key of configKeys) delete next[key]
      nextProfiles = normalizeProfiles(envProfileOverrides)
    } else {
      const model = str(req.body.model || '', 100) || defaultModel,
        key = str(req.body.key || '', 800),
        searchKey = str(req.body.searchKey || '', 800),
        search = str(req.body.search || '', 800),
        hasProfiles = req.body.profiles !== undefined,
        reuseSearchKey = req.body.reuseSearchKey === true
      check(model || key || searchKey || search || hasProfiles || reuseSearchKey, '请填写要更新的配置')
      if (model) {
        check(/^[a-zA-Z0-9_\.\/:@-]+$/.test(model), '模型名称格式不正确')
        next.DEEPSEEK_MODEL = model
      }
      if (key) {
        check(!/\s/.test(key), 'Key 不能包含空白')
        next.DEEPSEEK_API_KEY = key
      }
      if (reuseSearchKey) delete next.DEEPSEEK_SEARCH_API_KEY
      if (searchKey) {
        check(!/\s/.test(searchKey), 'DeepSeek 搜索 Key 不能包含空白')
        next.DEEPSEEK_SEARCH_API_KEY = searchKey
      }
      if (search) {
        check(!/\s/.test(search), '搜索 Key 不能包含空白')
        next.BRAVE_SEARCH_API_KEY = search
      }
      check(
        !(key || model) ||
          ((next.DEEPSEEK_MODEL || defaults.DEEPSEEK_MODEL) &&
            (next.DEEPSEEK_API_KEY || defaults.DEEPSEEK_API_KEY)),
        '请同时填写模型名称和 API Key',
      )
      if (hasProfiles) {
        let raw = req.body.profiles
        if (typeof raw === 'string') {
          try {
            raw = JSON.parse(raw)
          } catch {
            check(false, '模型高级配置格式不正确')
          }
        }
        check(raw && typeof raw === 'object' && !Array.isArray(raw), '模型高级配置格式不正确')
        nextProfiles = normalizeProfiles(raw, { strict: true })
      }
    }
    const storedProfiles = compactProfiles(nextProfiles)
    const record = { base: providerBase, ...next }
    if (Object.keys(storedProfiles).length) record.MODEL_PROFILES = storedProfiles
    const tmp = configFile + '.' + randomUUID()
    writeFileSync(tmp, JSON.stringify(record), { flag: 'wx', mode: 0o600 })
    renameSync(tmp, configFile)
    configured = next
    modelProfiles = nextProfiles
    Object.assign(process.env, defaults, configured)
    res.json({ ok: true })
  },
)
app.get('/api/state', async (req, res) => {
  const s = req.space
  const activeModel =
    process.env.DEEPSEEK_API_KEY && process.env.DEEPSEEK_MODEL ? process.env.DEEPSEEK_MODEL : ''
  const activeProfile = profileFor(modelProfiles, activeModel || defaultModel)
  try {
    await shared.ensureFresh()
  } catch {}
  const feed = shared.current()
  const merged = (local, remote, readOnly = true) => {
    const seen = new Set(local.map((x) => x.id))
    return [
      ...local,
      ...(remote || [])
        .filter((x) => !seen.has(x.id))
        .map((x) => ({ ...x, shared: true, readOnly })),
    ]
  }
  const localSources = all(s, 'sources').map(localSourceMeta)
  const sources = shared.collaborative
    ? merged(localSources, feed.sources, false)
    : merged(localSources, feed.sources, true)
  res.json({
    today: day(),
    appVersion,
    preview,
    login: loginRequired,
    gateway: gatewayMode,
    user: req.gatewayUser || '',
    role: req.get('x-suance-role') || '',
    portalUrl: req.get('x-suance-portal-url') || '',
    logoutUrl: gatewayMode ? '/logout' : '',
    canConfigure: loginRequired || gatewayMode,
    endpoint: new URL(providerBase).origin,
    hasOverrides: Object.keys(configured).length > 0,
    space: s,
    products: catalog(s),
    stages,
    deals: all(s, 'deals'),
    sources,
    docs: merged(all(s, 'docs'), feed.docs),
    skills: await skillList(),
    domains,
    tools: definitions.map((d) => d.slice(0, 2)),
    agentTools: [...new Set([...chat.tools, ...(h.plugins ? h.plugins.list().flatMap((p) => p.tools) : [])])],
    plugins: h.plugins ? h.plugins.list() : [],
    model: activeModel,
    modelKeyConfigured: !!process.env.DEEPSEEK_API_KEY,
    defaultModel,
    modelProfile: activeProfile,
    thinkingLevels: activeProfile.levels,
    modelProfiles: stateProfiles(modelProfiles, [activeModel, defaultModel]),
    officialModels: officialModelList(),
    search: true,
    deepseekSearch: !!(process.env.DEEPSEEK_SEARCH_API_KEY || process.env.DEEPSEEK_API_KEY),
    deepseekSearchKey: !!process.env.DEEPSEEK_SEARCH_API_KEY,
    braveSearch: !!process.env.BRAVE_SEARCH_API_KEY,
    thinkingControl: new URL(providerBase).origin === 'https://api.deepseek.com' ||
      process.env.DEEPSEEK_GATEWAY_THINKING === 'deepseek',
  })
})
app.get('/api/gateway/docs', (req, res) => {
  if (!gatewayMode) return res.status(404).json({ error: '未找到' })
  if (req.gatewayUser !== tenantUser) return res.status(403).json({ error: '无权访问' })
  res.json({ docs: all(req.space, 'docs') })
})
app.get('/api/gateway/busy', (req, res) => {
  if (!gatewayMode) return res.status(404).json({ error: '未找到' })
  if (req.gatewayUser !== tenantUser) return res.status(403).json({ error: '无权访问' })
  res.json({ busy: typeof chat.isBusy === 'function' ? chat.isBusy() : false })
})
app.post('/api/shared/refresh', async (req, res) => {
  await shared.refresh()
  res.json({ ok: true, docs: shared.current().docs.length })
})
app.post('/api/skills/toggle', async (req, res) => {
  const name = String(req.body?.name || '').trim().toLowerCase()
  const enabled = req.body?.enabled === true
  const list = await h.ctx.skills.list()
  check(list.some((s) => s.name === name), '技能不存在')
  if (enabled) disabledSkills.delete(name)
  else disabledSkills.add(name)
  saveDisabledSkills()
  res.json({ ok: true, name, enabled, skills: await skillList() })
})
const sharedActor = (req) => req.gatewayUser || tenantUser || 'local'
const sharedIdOf = (value) => {
  const id = typeof value === 'string' ? value : ''
  if (id.startsWith('shared:src:')) return id.slice('shared:src:'.length)
  if (id.startsWith('shared:prod:')) return id.slice('shared:prod:'.length)
  return id
}
const sourceRawId = (value) => {
  const id = typeof value === 'string' ? value.trim() : ''
  if (id.startsWith('shared:src:')) return id.slice('shared:src:'.length)
  if (id.startsWith('shared:')) return ''
  return id
}
const sharedSourceOf = (raw, { includeContent = false } = {}) => {
  const item = raw && typeof raw === 'object' ? raw : {}
  const id = String(item.id ?? '')
  const content = typeof item.content === 'string' ? item.content : ''
  const chars = Number(item.content_chars ?? content.length ?? 0)
  const out = {
    id: 'shared:src:' + id,
    sharedId: id,
    shared: true,
    readOnly: false,
    title: String(item.title || ''),
    url: String(item.url || ''),
    edition: String(item.edition || ''),
    excerpt: String(item.excerpt || ''),
    date: String(item.date || ''),
    hash: String(item.hash || ''),
    tags: Array.isArray(item.tags) ? item.tags.map(String) : [],
    product: String(item.product || ''),
    version: item.version ?? 1,
    created_by: String(item.created_by || ''),
    updated_by: String(item.updated_by || ''),
    created_at: String(item.created_at || ''),
    updated_at: String(item.updated_at || ''),
    hidden: item.hidden === true,
    has_content: item.has_content === true || content.length > 0,
    content_chars: Number.isFinite(chars) ? chars : 0,
  }
  if (includeContent) out.content = content
  return out
}
const sharedFailure = (res, err, kind) => {
  const status = Number(err && err.status)
  const label = kind === 'sources' ? '资料' : '产品'
  if (status === 409) {
    const snapshot =
      err && err.data && typeof err.data === 'object'
        ? err.data.item && typeof err.data.item === 'object'
          ? { item: err.data.item }
          : err.data.product && typeof err.data.product === 'object'
            ? { product: err.data.product }
            : {}
        : {}
    return res.status(409).json({
      error:
        label === '资料'
          ? '版本冲突：该资料已被其他租户修改，请刷新后重试'
          : '版本冲突：该产品已被其他租户修改，请刷新后重试',
      ...snapshot,
    })
  }
  if (status === 404) return res.status(404).json({ error: label + '不存在或已被删除' })
  if (status === 400) {
    return res.status(400).json({ error: String((err && err.message) || '输入无效').slice(0, 200) })
  }
  return res.status(502).json({ error: '共享服务暂时不可用，请稍后重试' })
}
app.post('/api/save/:kind', async (req, res) => {
  const kind = req.params.kind,
    s = req.space,
    i = req.body || {}
  const sharedEditable = shared.collaborative && (kind === 'sources' || kind === 'products')
  if (!sharedEditable) check(!isSharedId(i?.id), SHARED_READONLY)
  check(['deals', 'docs', 'products', 'sources'].includes(kind), '类型不支持')
  const actor = sharedActor(req)
  if (kind === 'sources' && shared.collaborative) {
    const content = contentField(i.content)
    const payload = {
      title: str(i.title, 180, true),
      url: webUrl(i.url).href,
      excerpt: str(i.excerpt || '', 10000),
      hash: str(i.hash || '', 64),
      date: day(),
      edition: str(i.edition || '', 100),
      product: str(i.product || '', 80),
      tags: Array.isArray(i.tags) ? i.tags.slice(0, 20).map((x) => str(x, 60, true)) : [],
    }
    if (content !== undefined) payload.content = content
    if (i.id) {
      const rawId = sharedIdOf(i.id)
      payload.id = rawId
      const baseVersion = Number.isFinite(i.version) ? i.version : undefined
      if (baseVersion !== undefined) payload.baseVersion = baseVersion
      if (content === undefined) {
        // Partial edit without content: preserve the existing Markdown body (best effort).
        try {
          const existing = await shared.readSource(rawId, { includeContent: true })
          if (existing && typeof existing.content === 'string') payload.content = existing.content
        } catch {}
      }
    }
    try {
      const saved = await shared.writeSource(actor, payload)
      await shared.refresh().catch(() => {})
      return res.json({ ...saved, shared: true, readOnly: false })
    } catch (e) {
      return sharedFailure(res, e, 'sources')
    }
  }
  if (kind === 'products' && shared.collaborative) {
    const old = i.id ? catalog(s).find((p) => p.id === i.id) || null : null
    const o = validateProduct(i, old)
    check(
      canSize(o) || catalog(s).some((x) => canSize(x) && x.id !== i.id),
      '请至少保留一个可测算的产品',
    )
    const id = old?.id || randomUUID()
    const baseVersion = old?.version ?? (Number.isFinite(i.version) ? i.version : undefined)
    try {
      const saved = await shared.writeProduct(actor, { ...o, id }, baseVersion)
      await shared.refresh().catch(() => {})
      return res.json(saved)
    } catch (e) {
      return sharedFailure(res, e, 'products')
    }
  }
  const old = i.id
    ? kind === 'products'
      ? catalog(s).find((p) => p.id === i.id)
      : one(s, kind, i.id)
    : null
  check(!i.id || (old && i.version === old.version), '记录已变更，请刷新后重新打开')
  let o
  if (kind === 'deals') o = validateDeal(i, old)
  if (kind === 'products') {
    o = validateProduct(i, old)
    check(
      canSize(o) || catalog(s).some((x) => canSize(x) && x.id !== i.id),
      '请至少保留一个可测算的产品',
    )
  }
  if (kind === 'docs') return res.json(chat.docSave(s, i))
  if (kind === 'sources') {
    const content = contentField(i.content)
    o = {
      title: str(i.title, 180, true),
      url: webUrl(i.url).href,
      excerpt: str(i.excerpt || '', 10000),
      hash: str(i.hash || '', 64),
      date: day(),
      edition: str(i.edition || '', 100),
      product: str(i.product || '', 80),
      tags: Array.isArray(i.tags) ? i.tags.slice(0, 20).map((x) => str(x, 60, true)) : [],
      origin: ['chat', 'manual', 'capture'].includes(i.origin) ? i.origin : '',
      content: content !== undefined ? content : old?.content || '',
    }
  }
  const saved = save(s, kind, o, old?.id)
  res.json(kind === 'sources' ? localSourceMeta(saved) : saved)
})
app.post('/api/remove/:kind', async (req, res) => {
  const { id, version } = req.body || {},
    s = req.space,
    k = req.params.kind
  const sharedEditable = shared.collaborative && (k === 'sources' || k === 'products')
  if (!sharedEditable) check(!isSharedId(id), SHARED_READONLY)
  check(['sources', 'docs', 'products', 'deals'].includes(k), '类型不支持')
  const actor = sharedActor(req)
  if (k === 'products' && shared.collaborative) {
    check(typeof id === 'string' && id.trim(), '产品 ID 无效')
    try {
      await shared.deleteProduct(actor, id, version)
      await shared.refresh().catch(() => {})
      return res.json({ ok: true })
    } catch (e) {
      return sharedFailure(res, e, 'products')
    }
  }
  if (k === 'sources' && shared.collaborative) {
    check(typeof id === 'string' && id.trim(), '资料 ID 无效')
    try {
      await shared.deleteSource(actor, sharedIdOf(id), version)
      await shared.refresh().catch(() => {})
      return res.json({ ok: true })
    } catch (e) {
      return sharedFailure(res, e, 'sources')
    }
  }
  const old = k === 'products' ? catalog(s).find((p) => p.id === id) : one(s, k, id)
  check(old && old.version === version, '版本冲突，请刷新重试')
  if (k === 'products') {
    check(!all(s, 'deals').some((x) => x.product === id), '有商机引用该产品，请先修改相关商机')
    check(
      catalog(s).filter((x) => canSize(x) && x.id !== id).length >= 1 && catalog(s).length > 2,
      '至少保留一款华为产品及一款对比产品',
    )
    save(s, k, { ...old, hidden: true }, id)
  } else if (k === 'docs') {
    db.prepare(
      "DELETE FROM items WHERE space=? AND ((kind='docs' AND id=?) OR (kind='revisions' AND json_extract(body,'$.doc')=?))",
    ).run(s, id, id)
  } else db.prepare('DELETE FROM items WHERE space=? AND kind=? AND id=?').run(s, k, id)
  res.json({ ok: true })
})
// ---- source full-text content / search / crawl-to-local-save ----
app.get('/api/sources/search', async (req, res) => {
  const s = req.space
  const rawQ = Array.isArray(req.query.q) ? req.query.q[0] : req.query.q
  const q = str(rawQ === undefined || rawQ === null ? '' : String(rawQ), 130).trim()
  if (!q) return res.json({ ok: true, items: [] })
  const needle = q.toLowerCase()
  const local = all(s, 'sources')
    .filter((x) => x && !isSharedId(x.id))
    .filter((x) =>
      [x.title, x.excerpt, x.content].some(
        (v) => typeof v === 'string' && v.toLowerCase().includes(needle),
      ),
    )
    .map(localSourceMeta)
  let remote = []
  if (shared.collaborative) {
    let list
    try {
      list = await shared.searchSources(q, { limit: 50 })
    } catch (e) {
      return sharedFailure(res, e, 'sources')
    }
    remote = (Array.isArray(list) ? list : [])
      .filter((x) => x && typeof x === 'object' && !x.hidden && x.id)
      .map((x) => sharedSourceOf(x))
  }
  return res.json({ ok: true, items: [...local, ...remote] })
})
app.get('/api/sources/:id/content', async (req, res) => {
  const s = req.space
  const input = str(typeof req.params.id === 'string' ? req.params.id : '', 200, true)
  const local = input.startsWith('shared:') ? null : one(s, 'sources', input)
  if (local) {
    const content = typeof local.content === 'string' ? local.content : ''
    return res.json({
      ok: true,
      source: {
        ...local,
        content,
        has_content: content.length > 0,
        content_chars: content.length,
      },
    })
  }
  if (shared.collaborative) {
    const rawId = sourceRawId(input)
    if (!rawId) return res.status(400).json({ error: '资料 ID 无效' })
    let item
    try {
      item = await shared.readSource(rawId, { includeContent: true })
    } catch (e) {
      return sharedFailure(res, e, 'sources')
    }
    const source = sharedSourceOf({ ...item, id: item?.id ?? rawId }, { includeContent: true })
    return res.json({ ok: true, source })
  }
  return res.status(404).json({ error: '资料不存在' })
})
app.post('/api/sources/:id/crawl', async (req, res) => {
  const s = req.space
  const input = str(typeof req.params.id === 'string' ? req.params.id : '', 200, true)
  const rawId = sourceRawId(input)
  let kind = ''
  let local = null
  let sharedItem = null
  if (!input.startsWith('shared:')) {
    local = one(s, 'sources', input)
    if (local) kind = 'local'
  }
  if (!kind && shared.collaborative) {
    if (!rawId) return res.status(400).json({ error: '资料 ID 无效' })
    try {
      sharedItem = await shared.readSource(rawId, { includeContent: true })
      kind = 'shared'
    } catch (e) {
      return sharedFailure(res, e, 'sources')
    }
  }
  if (!kind) return res.status(404).json({ error: '资料不存在或已被删除' })
  const source = kind === 'local' ? local : sharedItem
  let archive
  try {
    archive = await archiveWeb(
      { url: source.url, title: source.title || '', query: '' },
      AbortSignal.timeout(45000),
    )
  } catch (e) {
    const reason = String(e?.message || '').replace(/^校验：/, '').trim() || '网页未能读取'
    return res.status(400).json({ error: '抓取原文失败：' + reason.slice(0, 200) })
  }
  const content = archiveToMarkdown(archive, source)
  const excerpt = String(source.excerpt || '').trim() || content.slice(0, 300)
  if (kind === 'shared') {
    const item = sharedItem
    const payload = {
      id: item.id || rawId,
      baseVersion: item.version,
      title: item.title || archive.title || '',
      url: item.url,
      excerpt,
      edition: item.edition || '',
      date: item.date || day(),
      hash: item.hash || '',
      product: item.product || '',
      tags: Array.isArray(item.tags) ? item.tags : [],
      content,
    }
    let saved
    try {
      saved = await shared.writeSource(sharedActor(req), payload)
    } catch (e) {
      return sharedFailure(res, e, 'sources')
    }
    await shared.refresh().catch(() => {})
    return res.json({
      ok: true,
      source: sharedSourceOf({ ...item, ...saved, content }, { includeContent: true }),
      message: '已爬到本地保存完整资料',
    })
  }
  const saved = save(s, 'sources', { ...local, content, excerpt }, local.id)
  return res.json({
    ok: true,
    source: {
      ...localSourceMeta(saved),
      content,
      has_content: true,
      content_chars: content.length,
    },
    message: '已爬到本地保存完整资料',
  })
})
// ---- per-tenant memory system (runtime entries, project documents, memory spaces) ----
const memoryReply = (res, fn) => {
  try {
    res.json(fn())
  } catch (e) {
    const status = Number(e?.status)
    if (!status || status === 400) throw e
    const raw = String(e?.message || '')
    const at = raw.indexOf('校验：')
    res.status(status).json({ error: at >= 0 ? raw.slice(at + 3, 240) : raw.slice(0, 240) })
  }
}
app.get('/api/memory/state', (req, res) => memoryReply(res, () => memory.getState()))
app.post('/api/memory/settings', (req, res) =>
  memoryReply(res, () => ({ ok: true, settings: memory.updateSettings(req.body || {}) })),
)
app.post('/api/memory/runtime', (req, res) =>
  memoryReply(res, () => {
    const b = req.body || {}
    return {
      ok: true,
      item: memory.addRuntime({
        text: b.text,
        importance: b.importance,
        enabled: b.enabled,
        source: 'manual',
      }),
    }
  }),
)
app.post('/api/memory/runtime/:id', (req, res) =>
  memoryReply(res, () => ({ ok: true, item: memory.updateRuntime(req.params.id, req.body || {}) })),
)
app.delete('/api/memory/runtime/:id', (req, res) =>
  memoryReply(res, () => memory.deleteRuntime(req.params.id)),
)
app.post('/api/memory/documents', (req, res) =>
  memoryReply(res, () => {
    const b = req.body || {}
    const input = {
      title: b.title,
      body: b.body,
      summary: b.summary,
      tags: b.tags,
      importance: b.importance,
      enabled: b.enabled,
    }
    if (b.id !== undefined && b.id !== null && b.id !== '') {
      input.id = b.id
      input.baseVersion = b.baseVersion
    }
    return { ok: true, document: memory.createDocument(input) }
  }),
)
app.get('/api/memory/documents/:id', (req, res) =>
  memoryReply(res, () => memory.getDocument(req.params.id)),
)
app.delete('/api/memory/documents/:id', (req, res) =>
  memoryReply(res, () => memory.deleteDocument(req.params.id)),
)
app.post('/api/memory/documents/:id/restore', (req, res) =>
  memoryReply(res, () => ({
    ok: true,
    document: memory.restoreDocument(req.params.id, req.body?.version),
  })),
)
app.post('/api/memory/spaces', (req, res) =>
  memoryReply(res, () => {
    const b = req.body || {}
    return {
      ok: true,
      space: memory.createSpace({
        name: b.name,
        description: b.description,
        enabled: b.enabled,
      }),
    }
  }),
)
app.post('/api/memory/spaces/:id', (req, res) =>
  memoryReply(res, () => ({ ok: true, space: memory.updateSpace(req.params.id, req.body || {}) })),
)
app.delete('/api/memory/spaces/:id', (req, res) =>
  memoryReply(res, () => memory.deleteSpace(req.params.id)),
)
app.post('/api/memory/spaces/:spaceId/entries', (req, res) =>
  memoryReply(res, () => {
    const b = req.body || {}
    return {
      ok: true,
      entry: memory.createSpaceEntry(req.params.spaceId, {
        title: b.title,
        content: b.content,
        tags: b.tags,
        importance: b.importance,
        enabled: b.enabled,
      }),
    }
  }),
)
app.post('/api/memory/space-entries/:id', (req, res) =>
  memoryReply(res, () => ({ ok: true, entry: memory.updateSpaceEntry(req.params.id, req.body || {}) })),
)
app.delete('/api/memory/space-entries/:id', (req, res) =>
  memoryReply(res, () => memory.deleteSpaceEntry(req.params.id)),
)
app.post('/api/memory/save-turn', (req, res) =>
  memoryReply(res, () => {
    const b = req.body || {}
    const saved = memory.saveTarget({
      target: b.target,
      text: b.text,
      title: b.title,
      importance: b.importance === undefined || b.importance === null ? 'medium' : b.importance,
      enabled: true,
      spaceId: b.spaceId,
      tags: b.tags,
      source: 'save_turn',
    })
    if (typeof chat.attachMemoryWrite === 'function' && b.threadId && b.messageId) {
      try {
        chat.attachMemoryWrite(req.space, b.threadId, b.messageId, {
          kind: saved.kind,
          id: saved.id,
          title: saved.title,
          action: 'written',
          importance: saved.importance,
          ...(saved.spaceId ? { spaceId: saved.spaceId } : {}),
        })
      } catch {}
    }
    return {
      ok: true,
      target: saved.target,
      kind: saved.kind,
      id: saved.id,
      title: saved.title,
      message: saved.message,
      ...(saved.warning ? { warning: saved.warning } : {}),
    }
  }),
)
const expensive = rateLimit({ windowMs: 60000, limit: 25 })
chat.mount(app, h, expensive)
app.get('/api/market/meta', (req, res) => res.json(dshMarketMeta()))
app.get('/api/market/list', (req, res) => {
  res.set('Cache-Control', 'no-store')
  res.json(
    dshMarketSearch({
      q: req.query.q,
      category: req.query.category,
      sort: req.query.sort,
      page: req.query.page,
      limit: req.query.limit,
    }),
  )
})
app.get('/api/market/plugin', (req, res) => {
  const p = dshMarketPlugin(req.query.name)
  if (!p) return res.status(404).json({ error: '插件不存在' })
  res.json(p)
})
app.post('/api/plugins/install', async (req, res) => {
  check(req.space === 'real', '请切换到个人空间安装插件')
  check(h.plugins, '当前运行环境未启用插件宿主')
  const name = str(req.body?.name, 64, true).toLowerCase()
  const code = str(req.body?.code, 120000, true)
  try {
    res.json(await h.plugins.install(name, code))
  } catch (e) {
    res.status(400).json({ error: String(e.message || e).replace(/^校验：/, '').slice(0, 300) })
  }
})
app.post('/api/plugins/remove', async (req, res) => {
  check(req.space === 'real', '请切换到个人空间管理插件')
  check(h.plugins, '当前运行环境未启用插件宿主')
  const name = str(req.body?.name, 64, true).toLowerCase()
  try {
    res.json(await h.plugins.remove(name))
  } catch (e) {
    res.status(400).json({ error: String(e.message || e).replace(/^校验：/, '').slice(0, 300) })
  }
})
app.get('/api/plugins/list', (req, res) => res.json(h.plugins ? h.plugins.list() : []))
app.post(
  '/api/tool/:name',
  (req, res, next) =>
    ['read_source', 'find_sources'].includes(req.params.name) ? expensive(req, res, next) : next(),
  async (req, res) => {
    const name = req.params.name
    check(
      definitions.some((d) => d[0] === name),
      '未知工具',
    )
    const out = await h.call(name, { ...req.body, space: req.space })
    res.json(out)
  },
)
app.post(
  '/api/pdf',
  expensive,
  express.raw({ type: 'application/pdf', limit: '12mb' }),
  async (req, res) => {
    const u = publicUrl(decodeURIComponent(req.get('X-Source') || ''))
    const input = {
      query: decodeURIComponent(req.get('X-Keywords') || ''),
      filename: decodeURIComponent(req.get('X-Filename') || ''),
    }
    res.json(await parsePublic(u, input, AbortSignal.timeout(35000), req.body))
  },
)
app.post('/api/word', async (req, res) => {
  const { word } = await import('./lib/word.mjs')
  const buf = await word(str(req.body.title, 160, true), str(req.body.body, 50000, true))
  res.type('application/vnd.openxmlformats-officedocument.wordprocessingml.document').send(buf)
})
app.use((err, req, res, next) => {
  const m = String(err.message),
    p = m.indexOf('校验：')
  res
    .status(400)
    .json({ error: p >= 0 ? m.slice(p + 3, 240) : '操作未完成，请检查输入、网络或服务配置' })
})
const server = app.listen(port, host, () => console.log('Compute Hub  http://' + host + ':' + port))
process.on('SIGTERM', () => {
  chat.stop()
  server.close(async () => {
    await h.close()
    db.close()
    memory.close()
  })
})

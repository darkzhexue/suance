#!/usr/bin/env node
// Import legacy compute-studio hub.db content (space='real' docs + sources) into the
// shared library-service and docs-service over HTTP.
//
// Zero-dependency Node 26 ESM. Reads the legacy SQLite database read-only.
// Importable from tests via `import { importLegacy } from './import-legacy.mjs'`.

import { DatabaseSync } from 'node:sqlite'
import { createHash } from 'node:crypto'
import { existsSync, realpathSync } from 'node:fs'
import { resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const DEFAULT_LIBRARY_URL = 'http://127.0.0.1:4101'
const DEFAULT_DOCS_URL = 'http://127.0.0.1:4102'
const REQUEST_TIMEOUT_MS = 15000

const ID_RE = /^[A-Za-z0-9._:-]{1,100}$/
const LIMITS = {
  title: 300,
  body: 300000,
  type: 100,
  format: 40,
  deal: 200,
  edition: 200,
  url: 2000,
  excerpt: 200000,
  hash: 128,
  date: 40,
  tags: 1000,
  tag: 100,
  tagCount: 50,
}
const DOC_DEFAULTS = { type: '工作稿', format: 'docx' }

const USAGE = `Usage: node seed/import-legacy.mjs --hub <legacy hub.db> [options]

Import legacy compute-studio hub.db (space='real' docs + sources) into the shared services.

Options:
  --hub <path>          Path to legacy hub.db (required)
  --library-url <url>   library-service base URL (default ${DEFAULT_LIBRARY_URL})
  --docs-url <url>      docs-service base URL (default ${DEFAULT_DOCS_URL})
  --token <token>       Admin token (default: ADMIN_TOKEN env)
  --admin-token <token> Alias for --token
  --dry-run             Validate and report what would change; no writes are sent
  -h, --help            Show this help

Notes:
  * Only space='real' rows with kind='docs' and kind='sources' are imported.
  * kind='revisions' rows are skipped (the latest doc bodies are imported).
  * Shared ids are deterministic: legacy-<original id> (hashed if the original id is not URL-safe).
  * Re-running is idempotent: unchanged rows are skipped and writes are only sent on changes.
`

function trimSlash(value) {
  return String(value || '').replace(/\/+$/, '')
}

function legacyId(original, kind) {
  const raw = typeof original === 'string' ? original.trim() : ''
  if (raw && raw.length <= 93 && /^[A-Za-z0-9._:-]+$/.test(raw)) return `legacy-${raw}`
  const digest = createHash('sha256').update(`${kind}:${raw}`).digest('hex').slice(0, 24)
  return `legacy-${digest}`
}

function validHttpUrl(url) {
  if (!url || url.length > LIMITS.url) return false
  if (/[\s\u0000-\u001f\u007f]/.test(url)) return false
  try {
    const parsed = new URL(url)
    return (parsed.protocol === 'http:' || parsed.protocol === 'https:') && !!parsed.hostname
  } catch {
    return false
  }
}

function normalizeTags(raw) {
  const entries = Array.isArray(raw) ? raw : typeof raw === 'string' ? raw.split(/[,，]/) : []
  const tags = []
  for (const entry of entries) {
    if (typeof entry !== 'string') return { error: 'tags must be strings' }
    const tag = entry.trim()
    if (!tag) continue
    if (tag.length > LIMITS.tag) return { error: `each tag must be at most ${LIMITS.tag} characters` }
    if (!tags.includes(tag)) tags.push(tag)
    if (tags.length > LIMITS.tagCount) return { error: `at most ${LIMITS.tagCount} tags are allowed` }
  }
  if (tags.join(',').length > LIMITS.tags) {
    return { error: `tags must total at most ${LIMITS.tags} characters` }
  }
  return { tags }
}

function sameTags(a, b) {
  return Array.isArray(a) && a.length === b.length && a.every((value, index) => value === b[index])
}

function readLegacyRows(hubPath) {
  if (!existsSync(hubPath)) throw new Error(`legacy hub.db not found: ${hubPath}`)
  let db
  try {
    db = new DatabaseSync(hubPath, { readOnly: true })
  } catch (err) {
    throw new Error(`cannot open legacy hub.db: ${err?.message || err}`)
  }
  try {
    const docs = db
      .prepare("SELECT id, body FROM items WHERE space = 'real' AND kind = 'docs' ORDER BY rowid ASC")
      .all()
    const sources = db
      .prepare("SELECT id, body FROM items WHERE space = 'real' AND kind = 'sources' ORDER BY rowid ASC")
      .all()
    const revisions = db
      .prepare("SELECT COUNT(*) AS n FROM items WHERE space = 'real' AND kind = 'revisions'")
      .get().n
    return { docs, sources, revisions: Number(revisions) || 0 }
  } catch (err) {
    throw new Error(`cannot read legacy items table: ${err?.message || err}`)
  } finally {
    try {
      db.close()
    } catch {}
  }
}

async function requestJson(fetchImpl, url, { method = 'GET', token, body } = {}) {
  const headers = { Accept: 'application/json' }
  if (token) headers.Authorization = `Bearer ${token}`
  const init = { method, headers, signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS) }
  if (body !== undefined) {
    headers['Content-Type'] = 'application/json'
    init.body = JSON.stringify(body)
  }
  let res
  try {
    res = await fetchImpl(url, init)
  } catch (err) {
    let origin = ''
    try {
      origin = new URL(url).origin
    } catch {}
    throw new Error(`request to ${origin || 'service'} failed: ${err?.message || err}`)
  }
  let data = null
  let text = ''
  try {
    text = await res.text()
  } catch {}
  if (text) {
    try {
      data = JSON.parse(text)
    } catch {
      data = null
    }
  }
  return { status: res.status, ok: res.ok, data }
}

function describeHttp(res) {
  const reason = res.data && typeof res.data.error === 'string' ? res.data.error : ''
  return `HTTP ${res.status}${reason ? `: ${reason.slice(0, 200)}` : ''}`
}

async function importDocs(ctx, rows, stats, failures) {
  for (const row of rows) {
    const rowId = typeof row?.id === 'string' ? row.id : ''
    const fail = (reason) => {
      stats.failed++
      failures.push(`docs ${rowId || '(no id)'}: ${reason}`)
    }
    let parsed
    try {
      parsed = JSON.parse(row?.body)
    } catch {
      fail('invalid JSON body')
      continue
    }
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
      fail('body is not a JSON object')
      continue
    }

    const originalId =
      typeof parsed.id === 'string' && parsed.id.trim() ? parsed.id.trim() : rowId.trim()
    const id = legacyId(originalId, 'doc')
    const title = typeof parsed.title === 'string' ? parsed.title.trim() : ''
    const body = typeof parsed.body === 'string' ? parsed.body : ''
    const type = (typeof parsed.type === 'string' ? parsed.type.trim() : '') || DOC_DEFAULTS.type
    const format = (typeof parsed.format === 'string' ? parsed.format.trim() : '') || DOC_DEFAULTS.format
    const deal = typeof parsed.deal === 'string' ? parsed.deal.trim() : ''

    if (!title) {
      fail('missing title')
      continue
    }
    if (title.length > LIMITS.title) {
      fail(`title exceeds ${LIMITS.title} characters`)
      continue
    }
    if (!body.trim()) {
      fail('missing body')
      continue
    }
    if (body.length > LIMITS.body) {
      fail(`body exceeds ${LIMITS.body} characters`)
      continue
    }
    if (type.length > LIMITS.type) {
      fail(`type exceeds ${LIMITS.type} characters`)
      continue
    }
    if (format.length > LIMITS.format) {
      fail(`format exceeds ${LIMITS.format} characters`)
      continue
    }
    if (deal.length > LIMITS.deal) {
      fail(`deal exceeds ${LIMITS.deal} characters`)
      continue
    }

    const payload = { id, title, type, format, deal, body }
    try {
      const check = await requestJson(
        ctx.fetchImpl,
        `${ctx.docsUrl}/admin/docs/${encodeURIComponent(id)}/versions`,
        { token: ctx.adminToken },
      )
      let existing = null
      if (check.status === 200) {
        const versions = Array.isArray(check.data?.versions) ? check.data.versions : []
        existing =
          versions.find((entry) => entry && entry.version === check.data?.current_version) ||
          versions[0] ||
          null
      } else if (check.status !== 404) {
        fail(`existing check failed (${describeHttp(check)})`)
        continue
      }

      const same =
        existing &&
        existing.title === title &&
        existing.type === type &&
        existing.format === format &&
        existing.deal === deal &&
        existing.body === body
      if (same) {
        stats.skipped++
        continue
      }
      if (ctx.dryRun) {
        stats.imported++
        continue
      }

      const res = await requestJson(ctx.fetchImpl, `${ctx.docsUrl}/admin/docs`, {
        method: 'POST',
        token: ctx.adminToken,
        body: payload,
      })
      if (!res.ok) {
        fail(`publish failed (${describeHttp(res)})`)
        continue
      }
      stats.imported++
    } catch (err) {
      fail(err?.message || 'request failed')
    }
  }
}

async function importSources(ctx, rows, stats, failures) {
  for (const row of rows) {
    const rowId = typeof row?.id === 'string' ? row.id : ''
    const fail = (reason) => {
      stats.failed++
      failures.push(`sources ${rowId || '(no id)'}: ${reason}`)
    }
    let parsed
    try {
      parsed = JSON.parse(row?.body)
    } catch {
      fail('invalid JSON body')
      continue
    }
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
      fail('body is not a JSON object')
      continue
    }

    const originalId =
      typeof parsed.id === 'string' && parsed.id.trim() ? parsed.id.trim() : rowId.trim()
    const id = legacyId(originalId, 'source')
    const title = typeof parsed.title === 'string' ? parsed.title.trim() : ''
    const url = typeof parsed.url === 'string' ? parsed.url.trim() : ''
    const excerptRaw = typeof parsed.excerpt === 'string' ? parsed.excerpt : ''
    // The shared service requires non-empty excerpt text; old rows without one fall back to the title.
    const excerpt = excerptRaw.trim() ? excerptRaw : title
    const edition = typeof parsed.edition === 'string' ? parsed.edition.trim() : ''
    const date = typeof parsed.date === 'string' ? parsed.date.trim() : ''
    const hash = typeof parsed.hash === 'string' ? parsed.hash.trim() : ''
    const product = typeof parsed.product === 'string' ? parsed.product.trim() : ''

    if (!title) {
      fail('missing title')
      continue
    }
    if (title.length > LIMITS.title) {
      fail(`title exceeds ${LIMITS.title} characters`)
      continue
    }
    if (!url) {
      fail('missing url')
      continue
    }
    if (!validHttpUrl(url)) {
      fail('url must be a valid http(s) URL')
      continue
    }
    if (!excerpt.trim()) {
      fail('missing excerpt')
      continue
    }
    if (excerpt.length > LIMITS.excerpt) {
      fail(`excerpt exceeds ${LIMITS.excerpt} characters`)
      continue
    }
    if (edition.length > LIMITS.edition) {
      fail(`edition exceeds ${LIMITS.edition} characters`)
      continue
    }
    if (date.length > LIMITS.date) {
      fail(`date exceeds ${LIMITS.date} characters`)
      continue
    }
    if (hash.length > LIMITS.hash) {
      fail(`hash exceeds ${LIMITS.hash} characters`)
      continue
    }

    let rawTags = []
    if (Array.isArray(parsed.tags)) rawTags = parsed.tags
    else if (typeof parsed.tags === 'string') rawTags = parsed.tags
    else if (product) rawTags = [product]
    const tagResult = normalizeTags(rawTags)
    if (tagResult.error) {
      fail(tagResult.error)
      continue
    }
    const tags = tagResult.tags

    const payload = { id, title, edition, url, excerpt, date, hash, tags }
    try {
      const check = await requestJson(
        ctx.fetchImpl,
        `${ctx.libraryUrl}/admin/items/${encodeURIComponent(id)}`,
        { token: ctx.adminToken },
      )
      let existing = null
      if (check.status === 200) existing = check.data
      else if (check.status !== 404) {
        fail(`existing check failed (${describeHttp(check)})`)
        continue
      }

      const same =
        existing &&
        existing.title === title &&
        existing.edition === edition &&
        existing.url === url &&
        existing.excerpt === excerpt &&
        existing.date === date &&
        existing.hash === hash &&
        sameTags(existing.tags, tags)
      if (same) {
        stats.skipped++
        continue
      }
      if (ctx.dryRun) {
        stats.imported++
        continue
      }

      const res = await requestJson(ctx.fetchImpl, `${ctx.libraryUrl}/admin/items`, {
        method: 'POST',
        token: ctx.adminToken,
        body: payload,
      })
      if (!res.ok) {
        fail(`publish failed (${describeHttp(res)})`)
        continue
      }
      stats.imported++
    } catch (err) {
      fail(err?.message || 'request failed')
    }
  }
}

export async function importLegacy(options = {}) {
  if (!options.hub) throw new Error('legacy hub.db path is required (--hub)')
  const hubPath = resolve(String(options.hub))
  const libraryUrl = trimSlash(options.libraryUrl || DEFAULT_LIBRARY_URL)
  const docsUrl = trimSlash(options.docsUrl || DEFAULT_DOCS_URL)
  const adminToken = options.adminToken ?? process.env.ADMIN_TOKEN ?? ''
  const fetchImpl = options.fetchImpl || globalThis.fetch
  const dryRun = !!options.dryRun

  if (!adminToken) throw new Error('admin token is required (--token/--admin-token or ADMIN_TOKEN)')
  if (typeof fetchImpl !== 'function') throw new Error('fetch is not available in this Node runtime')

  const legacy = readLegacyRows(hubPath)
  const summary = {
    dryRun,
    docs: { imported: 0, skipped: 0, failed: 0 },
    sources: { imported: 0, skipped: 0, failed: 0 },
    revisionsSkipped: legacy.revisions,
    failures: [],
  }
  const ctx = { fetchImpl, libraryUrl, docsUrl, adminToken, dryRun }
  await importDocs(ctx, legacy.docs, summary.docs, summary.failures)
  await importSources(ctx, legacy.sources, summary.sources, summary.failures)
  return summary
}

export function parseArgs(argv = [], env = process.env) {
  const args = {
    hub: '',
    libraryUrl: DEFAULT_LIBRARY_URL,
    docsUrl: DEFAULT_DOCS_URL,
    adminToken: env.ADMIN_TOKEN || '',
    dryRun: false,
    help: false,
  }
  const valueFlags = {
    '--hub': 'hub',
    '--library-url': 'libraryUrl',
    '--docs-url': 'docsUrl',
    '--admin-token': 'adminToken',
    '--token': 'adminToken',
  }
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i]
    if (arg === '--help' || arg === '-h') {
      args.help = true
      continue
    }
    if (arg === '--dry-run') {
      args.dryRun = true
      continue
    }
    if (!arg.startsWith('--')) throw new Error(`unexpected argument: ${arg}`)
    const eq = arg.indexOf('=')
    const name = eq >= 0 ? arg.slice(0, eq) : arg
    if (!Object.hasOwn(valueFlags, name)) throw new Error(`unknown argument: ${arg}`)
    let value
    if (eq >= 0) value = arg.slice(eq + 1)
    else {
      if (i + 1 >= argv.length) throw new Error(`missing value for ${name}`)
      value = argv[++i]
    }
    args[valueFlags[name]] = value
  }
  return args
}

function printUsage(stream) {
  stream.write(USAGE)
}

export async function main(argv = process.argv.slice(2), env = process.env) {
  let args
  try {
    args = parseArgs(argv, env)
  } catch (err) {
    console.error(`error: ${err?.message || err}`)
    printUsage(process.stderr)
    return 2
  }
  if (args.help) {
    printUsage(process.stdout)
    return 0
  }
  if (!args.hub) {
    console.error('error: --hub <path-to-legacy-hub.db> is required')
    printUsage(process.stderr)
    return 2
  }
  if (!args.adminToken) {
    console.error('error: admin token is required (--token/--admin-token or ADMIN_TOKEN)')
    return 2
  }

  let summary
  try {
    summary = await importLegacy(args)
  } catch (err) {
    console.error(`error: ${err?.message || err}`)
    return 1
  }

  const verb = summary.dryRun ? 'would import' : 'imported'
  console.log(`[seed] ${summary.dryRun ? 'dry-run ' : ''}hub=${resolve(args.hub)}`)
  console.log(
    `[seed] docs: ${verb} ${summary.docs.imported}, skipped ${summary.docs.skipped}, failed ${summary.docs.failed}`,
  )
  console.log(
    `[seed] sources: ${verb} ${summary.sources.imported}, skipped ${summary.sources.skipped}, failed ${summary.sources.failed}`,
  )
  console.log(`[seed] legacy revisions skipped: ${summary.revisionsSkipped}`)
  for (const failure of summary.failures) console.error(`[seed] FAILED ${failure}`)
  return summary.docs.failed + summary.sources.failed > 0 ? 1 : 0
}

function isMain() {
  if (!process.argv[1]) return false
  try {
    return realpathSync(resolve(process.argv[1])) === realpathSync(fileURLToPath(import.meta.url))
  } catch {
    return false
  }
}

if (isMain()) {
  main()
    .then((code) => {
      process.exitCode = code
    })
    .catch((err) => {
      console.error(`error: ${err?.message || err}`)
      process.exitCode = 1
    })
}

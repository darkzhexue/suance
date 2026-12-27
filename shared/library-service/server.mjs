#!/usr/bin/env node
// Shared research library service for the multi-tenant 算策 (compute-studio) deployment.
// Zero-dependency Node 26 ESM: node:http + node:sqlite + node:crypto + node:fs + node:path + node:url.
//
// Each process owns one private SQLite database (DATA_DIR/library.db). Tenant apps talk to it
// over the Docker network; they must NOT share a writable SQLite file with the tenant itself.
//
// Schema v2 adds multi-tenant collaborative writes:
// - sources (items) are jointly editable by all tenants with optimistic version checks and a
//   soft-delete `hidden` flag (admin DELETE remains a hard delete).
// - products / product_versions store shared product catalog objects with full audit history.
//
// Schema v3 adds the full Markdown document body (`content_md`, up to 200000 chars) to both
// items and item_versions. List/read APIs expose only metadata (`has_content`, `content_chars`)
// unless `includeContent=1` is requested, keeping feed payloads small.

import { createServer } from 'node:http'
import { DatabaseSync } from 'node:sqlite'
import { randomUUID, timingSafeEqual } from 'node:crypto'
import { mkdirSync, realpathSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const SERVICE = 'library-service'
const DEFAULT_HOST = '0.0.0.0'
const DEFAULT_PORT = 4101
const DEFAULT_DATA_DIR = '/data'
const DEFAULT_BODY_LIMIT = 2 * 1024 * 1024 // 2 MiB request body cap (Markdown content + excerpt)
const IMPORT_BODY_LIMIT = 8 * 1024 * 1024 // imports may carry many products/sources
const DEFAULT_LIMIT = 200
const MAX_LIMIT = 500
const SCHEMA_VERSION = 3

const ID_RE = /^[A-Za-z0-9._:-]{1,100}$/
const LIMITS = {
  title: 300,
  edition: 200,
  url: 2000,
  excerpt: 200000,
  content: 200000,
  hash: 128,
  date: 40,
  tags: 1000,
  tag: 100,
  tagCount: 50,
  product: 200,
  name: 300,
  productJson: 300 * 1024,
  actor: 100,
}

const SCHEMA_SQL = `
CREATE TABLE IF NOT EXISTS items (
  id TEXT PRIMARY KEY,
  title TEXT NOT NULL,
  edition TEXT NOT NULL DEFAULT '',
  url TEXT NOT NULL,
  excerpt TEXT NOT NULL,
  date TEXT NOT NULL DEFAULT '',
  hash TEXT NOT NULL DEFAULT '',
  tags TEXT NOT NULL DEFAULT '[]',
  version INTEGER NOT NULL DEFAULT 1,
  published INTEGER NOT NULL DEFAULT 1,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  updated_by TEXT NOT NULL DEFAULT '',
  created_by TEXT NOT NULL DEFAULT '',
  hidden INTEGER NOT NULL DEFAULT 0,
  product TEXT NOT NULL DEFAULT '',
  content_md TEXT NOT NULL DEFAULT ''
);
CREATE TABLE IF NOT EXISTS item_versions (
  item_id TEXT NOT NULL,
  version INTEGER NOT NULL,
  title TEXT NOT NULL,
  edition TEXT NOT NULL DEFAULT '',
  url TEXT NOT NULL,
  excerpt TEXT NOT NULL,
  date TEXT NOT NULL DEFAULT '',
  hash TEXT NOT NULL DEFAULT '',
  tags TEXT NOT NULL DEFAULT '[]',
  published INTEGER NOT NULL DEFAULT 1,
  actor TEXT NOT NULL DEFAULT 'admin',
  created_at TEXT NOT NULL,
  product TEXT NOT NULL DEFAULT '',
  content_md TEXT NOT NULL DEFAULT '',
  PRIMARY KEY (item_id, version),
  FOREIGN KEY (item_id) REFERENCES items(id) ON DELETE CASCADE
);
CREATE INDEX IF NOT EXISTS idx_items_updated ON items(updated_at DESC);
CREATE INDEX IF NOT EXISTS idx_item_versions_item ON item_versions(item_id);
CREATE TABLE IF NOT EXISTS products (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  body TEXT NOT NULL,
  version INTEGER NOT NULL DEFAULT 1,
  hidden INTEGER NOT NULL DEFAULT 0,
  created_by TEXT NOT NULL DEFAULT '',
  updated_by TEXT NOT NULL DEFAULT '',
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS product_versions (
  product_id TEXT NOT NULL,
  version INTEGER NOT NULL,
  name TEXT NOT NULL,
  body TEXT NOT NULL,
  hidden INTEGER NOT NULL DEFAULT 0,
  actor TEXT NOT NULL DEFAULT '',
  created_at TEXT NOT NULL,
  PRIMARY KEY (product_id, version),
  FOREIGN KEY (product_id) REFERENCES products(id) ON DELETE CASCADE
);
CREATE INDEX IF NOT EXISTS idx_products_updated ON products(updated_at DESC);
CREATE INDEX IF NOT EXISTS idx_product_versions_product ON product_versions(product_id);
`

class HttpError extends Error {
  constructor(status, message, headers = {}, extra = null) {
    super(message)
    this.status = status
    this.headers = headers
    this.extra = extra
  }
}

const methodNotAllowed = (methods) =>
  new HttpError(405, 'method not allowed', { Allow: methods.join(', ') })

const nowIso = () => new Date().toISOString()

function safeEqual(a, b) {
  if (typeof a !== 'string' || typeof b !== 'string' || !a || !b) return false
  const left = Buffer.from(a, 'utf8')
  const right = Buffer.from(b, 'utf8')
  return left.length === right.length && timingSafeEqual(left, right)
}

function writeJson(res, status, payload, headers = {}) {
  if (res.writableEnded || res.destroyed) return
  const body = JSON.stringify(payload)
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Content-Length': Buffer.byteLength(body),
    'Cache-Control': 'no-store',
    'X-Content-Type-Options': 'nosniff',
    ...headers,
  })
  res.end(body)
}

function sendError(req, res, err, logger) {
  if (res.writableEnded || res.destroyed) return
  if (err instanceof HttpError) {
    const headers = { ...(err.headers || {}) }
    if (err.status === 413) headers.Connection = 'close'
    writeJson(res, err.status, { ...(err.extra || {}), error: err.message }, headers)
    return
  }
  try {
    logger.error(`[${SERVICE}] ${err?.message || err}`)
  } catch {}
  writeJson(res, 500, { error: 'internal error' })
}

function readJsonBody(req, limit) {
  return new Promise((resolvePromise, reject) => {
    let settled = false
    const fail = (err) => {
      if (settled) return
      settled = true
      req.resume()
      reject(err)
    }
    const declared = Number(req.headers['content-length'])
    if (Number.isFinite(declared) && declared > limit) {
      fail(new HttpError(413, 'request body too large'))
      return
    }
    const chunks = []
    let size = 0
    req.on('data', (chunk) => {
      if (settled) return
      size += chunk.length
      if (size > limit) {
        chunks.length = 0
        fail(new HttpError(413, 'request body too large'))
        return
      }
      chunks.push(chunk)
    })
    req.on('end', () => {
      if (settled) return
      settled = true
      let parsed
      try {
        parsed = JSON.parse(Buffer.concat(chunks).toString('utf8'))
      } catch {
        reject(new HttpError(400, 'invalid JSON'))
        return
      }
      if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
        reject(new HttpError(400, 'JSON body must be an object'))
        return
      }
      resolvePromise(parsed)
    })
    req.on('error', () => fail(new HttpError(400, 'request aborted')))
    req.on('aborted', () => fail(new HttpError(400, 'request aborted')))
  })
}

/** Like readJsonBody but an empty body is treated as {}. */
function readOptionalJsonBody(req, limit) {
  return new Promise((resolvePromise, reject) => {
    let settled = false
    const fail = (err) => {
      if (settled) return
      settled = true
      req.resume()
      reject(err)
    }
    const declared = Number(req.headers['content-length'])
    if (Number.isFinite(declared) && declared > limit) {
      fail(new HttpError(413, 'request body too large'))
      return
    }
    const chunks = []
    let size = 0
    req.on('data', (chunk) => {
      if (settled) return
      size += chunk.length
      if (size > limit) {
        chunks.length = 0
        fail(new HttpError(413, 'request body too large'))
        return
      }
      chunks.push(chunk)
    })
    req.on('end', () => {
      if (settled) return
      settled = true
      if (!chunks.length) {
        resolvePromise({})
        return
      }
      let parsed
      try {
        parsed = JSON.parse(Buffer.concat(chunks).toString('utf8'))
      } catch {
        reject(new HttpError(400, 'invalid JSON'))
        return
      }
      if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
        reject(new HttpError(400, 'JSON body must be an object'))
        return
      }
      resolvePromise(parsed)
    })
    req.on('error', () => fail(new HttpError(400, 'request aborted')))
    req.on('aborted', () => fail(new HttpError(400, 'request aborted')))
  })
}

function extractAdminToken(req) {
  const auth = req.headers.authorization
  if (typeof auth === 'string') {
    const match = /^Bearer\s+(.+)$/i.exec(auth.trim())
    if (match) return match[1].trim()
  }
  const header = req.headers['x-admin-token']
  return typeof header === 'string' ? header.trim() : ''
}

function requireAdmin(req, adminToken) {
  if (!adminToken) throw new HttpError(403, 'admin disabled')
  const supplied = extractAdminToken(req)
  if (!supplied || !safeEqual(supplied, adminToken)) throw new HttpError(401, 'unauthorized')
}

function requireReader(req, serviceToken) {
  if (!serviceToken) return
  const supplied = req.headers['x-suance-service']
  if (typeof supplied !== 'string' || !safeEqual(supplied.trim(), serviceToken)) {
    throw new HttpError(401, 'unauthorized')
  }
}

/** Service token (when configured) or an admin token may write collaborative data. */
function requireReaderOrAdmin(req, serviceToken, adminToken) {
  if (adminToken && safeEqual(extractAdminToken(req), adminToken)) return
  requireReader(req, serviceToken)
}

function actorFrom(req, body = {}, fallback = 'unknown') {
  let raw = req.headers['x-suance-user']
  if (typeof raw !== 'string' || !raw.trim()) {
    raw = body && typeof body.actor === 'string' ? body.actor : ''
  }
  const actor = String(raw || '')
    .replace(/[\u0000-\u001f\u007f]/g, '')
    .trim()
    .slice(0, LIMITS.actor)
  return actor || fallback
}

function stringField(body, key, { required = false, max, trim = true, fallback = '' } = {}) {
  const value = body[key]
  if (value === undefined || value === null) {
    if (required) throw new HttpError(400, `${key} is required`)
    return fallback
  }
  if (typeof value !== 'string') throw new HttpError(400, `${key} must be a string`)
  if (max !== undefined && value.length > max) {
    throw new HttpError(400, `${key} exceeds ${max} characters`)
  }
  const out = trim ? value.trim() : value
  if (required && !out.trim()) throw new HttpError(400, `${key} is required`)
  return out
}

function parseId(value) {
  if (value === undefined || value === null || value === '') return null
  if (typeof value !== 'string' || !ID_RE.test(value)) {
    throw new HttpError(400, 'id must match [A-Za-z0-9._:-]{1,100}')
  }
  return value
}

function parseBaseVersion(body) {
  const raw = body?.baseVersion
  if (raw === undefined || raw === null || raw === '') return null
  const n =
    typeof raw === 'number'
      ? raw
      : typeof raw === 'string' && /^\d+$/.test(raw.trim())
        ? Number(raw.trim())
        : NaN
  if (!Number.isSafeInteger(n) || n < 0) {
    throw new HttpError(400, 'baseVersion must be a non-negative integer')
  }
  return n
}

/** Optional optimistic-lock version for DELETE; malformed values become a 409 mismatch. */
function parseDeleteBaseVersion(body) {
  const raw = body?.baseVersion
  if (raw === undefined || raw === null || raw === '') return null
  if (typeof raw === 'number' && Number.isSafeInteger(raw) && raw >= 0) return raw
  if (typeof raw === 'string' && /^\d+$/.test(raw.trim())) {
    const n = Number(raw.trim())
    if (Number.isSafeInteger(n) && n >= 0) return n
  }
  return NaN
}

function parseUrl(value) {
  if (typeof value !== 'string') throw new HttpError(400, 'url is required')
  const url = value.trim()
  if (!url) throw new HttpError(400, 'url is required')
  if (url.length > LIMITS.url) throw new HttpError(400, `url exceeds ${LIMITS.url} characters`)
  if (/[\s\u0000-\u001f\u007f]/.test(url)) {
    throw new HttpError(400, 'url must not contain whitespace or control characters')
  }
  let parsed
  try {
    parsed = new URL(url)
  } catch {
    throw new HttpError(400, 'url must be a valid http(s) URL')
  }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    throw new HttpError(400, 'url must use http or https')
  }
  if (!parsed.hostname) throw new HttpError(400, 'url must include a hostname')
  return url
}

function parseTags(value) {
  if (value === undefined || value === null) return []
  let raw
  if (Array.isArray(value)) raw = value
  else if (typeof value === 'string') raw = value.split(/[,，]/)
  else throw new HttpError(400, 'tags must be an array of strings or a comma-separated string')
  const out = []
  for (const entry of raw) {
    if (typeof entry !== 'string') throw new HttpError(400, 'tags must be strings')
    const tag = entry.trim()
    if (!tag) continue
    if (tag.length > LIMITS.tag) {
      throw new HttpError(400, `each tag must be at most ${LIMITS.tag} characters`)
    }
    if (!out.includes(tag)) out.push(tag)
    if (out.length > LIMITS.tagCount) {
      throw new HttpError(400, `at most ${LIMITS.tagCount} tags are allowed`)
    }
  }
  if (out.join(',').length > LIMITS.tags) {
    throw new HttpError(400, `tags must total at most ${LIMITS.tags} characters`)
  }
  return out
}

function parseContent(value) {
  if (value === undefined) return undefined
  if (value === null) return ''
  if (typeof value !== 'string') throw new HttpError(400, 'content must be a string')
  if (value.length > LIMITS.content) {
    throw new HttpError(400, `content exceeds ${LIMITS.content} characters`)
  }
  // Preserve Markdown whitespace (newlines, indentation) exactly as supplied.
  return value
}

function parseItemInput(body) {
  const id = parseId(body.id)
  const title = stringField(body, 'title', { required: true, max: LIMITS.title })
  const edition = stringField(body, 'edition', { max: LIMITS.edition })
  const url = parseUrl(body.url)
  const excerpt = stringField(body, 'excerpt', { required: true, max: LIMITS.excerpt, trim: false })
  const date = stringField(body, 'date', { max: LIMITS.date })
  const hash = stringField(body, 'hash', { max: LIMITS.hash })
  const tags = parseTags(body.tags)
  const product = stringField(body, 'product', { max: LIMITS.product })
  const content = parseContent(body.content)
  return { id, title, edition, url, excerpt, date, hash, tags, product, content }
}

function parseJsonArray(raw) {
  try {
    const value = JSON.parse(raw || '[]')
    return Array.isArray(value) ? value : []
  } catch {
    return []
  }
}

function toItem(row, { includeContent = false } = {}) {
  const contentMd = typeof row.content_md === 'string' ? row.content_md : ''
  return {
    id: row.id,
    title: row.title,
    edition: row.edition,
    url: row.url,
    excerpt: row.excerpt,
    date: row.date,
    hash: row.hash,
    tags: parseJsonArray(row.tags),
    version: row.version,
    published: !!row.published,
    created_at: row.created_at,
    updated_at: row.updated_at,
    updated_by: row.updated_by || '',
    created_by: row.created_by || '',
    product: row.product || '',
    hidden: !!row.hidden,
    has_content: contentMd.length > 0,
    content_chars: contentMd.length,
    ...(includeContent ? { content: contentMd } : {}),
  }
}

function parseProductBody(raw) {
  try {
    const value = JSON.parse(raw || '{}')
    if (!value || typeof value !== 'object' || Array.isArray(value)) return {}
    delete value.body
    return value
  } catch {
    return {}
  }
}

function toProduct(row) {
  const body = parseProductBody(row.body)
  return {
    ...body,
    id: row.id,
    name: row.name,
    version: row.version,
    hidden: !!row.hidden,
    created_by: row.created_by || '',
    updated_by: row.updated_by || '',
    created_at: row.created_at,
    updated_at: row.updated_at,
  }
}

function parseProductInput(body) {
  let raw = body
  let productForm = false
  if (body.product !== undefined) {
    if (!body.product || typeof body.product !== 'object' || Array.isArray(body.product)) {
      throw new HttpError(400, 'product must be an object')
    }
    raw = body.product
    productForm = true
  }
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    throw new HttpError(400, 'product must be an object')
  }
  let baseVersion = parseBaseVersion(body)
  if (baseVersion === null && productForm) baseVersion = parseBaseVersion(raw)
  let id = parseId(raw.id)
  if (!id && productForm) id = parseId(body.id)
  if (!id) id = `p-${randomUUID()}`
  const name = stringField(raw, 'name', { required: true, max: LIMITS.name })
  let hidden
  if (typeof body.hidden === 'boolean') hidden = body.hidden
  else if (typeof raw.hidden === 'boolean') hidden = raw.hidden
  const product = { ...raw }
  for (const key of [
    'baseVersion',
    'actor',
    'body',
    'version',
    'hidden',
    'created_by',
    'updated_by',
    'created_at',
    'updated_at',
    'id',
    'name',
  ]) {
    delete product[key]
  }
  product.id = id
  product.name = name
  const bodyJson = JSON.stringify(product)
  if (Buffer.byteLength(bodyJson, 'utf8') > LIMITS.productJson) {
    throw new HttpError(400, 'product JSON exceeds 300KB')
  }
  return { id, name, hidden, body: product, bodyJson, baseVersion }
}

function intParam(raw, name, def, min, max) {
  if (raw === null || raw === '') return def
  if (!/^\d{1,15}$/.test(raw)) throw new HttpError(400, `${name} must be a non-negative integer`)
  const value = Number(raw)
  if (!Number.isSafeInteger(value) || value < min) {
    throw new HttpError(400, `${name} must be an integer >= ${min}`)
  }
  return max !== undefined ? Math.min(value, max) : value
}

function domainMatches(url, domain) {
  const wanted = domain.replace(/^\.+|\.+$/g, '')
  if (!wanted) return false
  try {
    const parsed = new URL(url)
    const host = (wanted.includes(':') ? parsed.host : parsed.hostname).toLowerCase()
    return host === wanted || host.endsWith(`.${wanted}`)
  } catch {
    return false
  }
}

function flagParam(searchParams, name) {
  const raw = (searchParams.get(name) ?? '').trim().toLowerCase()
  return raw === '1' || raw === 'true' || raw === 'yes'
}

export function createService(options = {}) {
  const env = options.env || process.env
  const dataDir = resolve(options.dataDir ?? env.DATA_DIR ?? DEFAULT_DATA_DIR)
  const adminToken = options.adminToken ?? env.ADMIN_TOKEN ?? ''
  const serviceToken = options.serviceToken ?? env.SERVICE_TOKEN ?? ''
  const bodyLimit = Number(options.bodyLimit ?? env.BODY_LIMIT ?? DEFAULT_BODY_LIMIT)
  const defaultHost = options.host ?? env.HOST ?? DEFAULT_HOST
  const defaultPort = Number(options.port ?? env.PORT ?? DEFAULT_PORT)
  const logger = options.logger ?? console

  if (!Number.isFinite(bodyLimit) || bodyLimit < 1024) {
    throw new Error('BODY_LIMIT must be a number >= 1024')
  }
  if (!Number.isInteger(defaultPort) || defaultPort < 0 || defaultPort > 65535) {
    throw new Error('PORT must be an integer between 0 and 65535')
  }

  mkdirSync(dataDir, { recursive: true, mode: 0o700 })
  const dbPath = join(dataDir, 'library.db')
  const db = new DatabaseSync(dbPath)
  try {
    db.exec('PRAGMA journal_mode=WAL; PRAGMA busy_timeout=5000; PRAGMA synchronous=NORMAL; PRAGMA foreign_keys=ON;')
    const version = db.prepare('PRAGMA user_version').get().user_version
    if (version > SCHEMA_VERSION) {
      throw new Error(`library.db schema version ${version} is newer than this service supports`)
    }
    db.exec(SCHEMA_SQL)
    // Upgrade v1 databases in place (ADD COLUMN is safe and keeps existing rows).
    if (version < 2) {
      const itemCols = new Set(db.prepare('PRAGMA table_info(items)').all().map((row) => row.name))
      for (const [col, ddl] of [
        ['updated_by', "TEXT NOT NULL DEFAULT ''"],
        ['created_by', "TEXT NOT NULL DEFAULT ''"],
        ['hidden', 'INTEGER NOT NULL DEFAULT 0'],
        ['product', "TEXT NOT NULL DEFAULT ''"],
      ]) {
        if (!itemCols.has(col)) db.exec(`ALTER TABLE items ADD COLUMN ${col} ${ddl}`)
      }
      const versionCols = new Set(db.prepare('PRAGMA table_info(item_versions)').all().map((row) => row.name))
      if (!versionCols.has('product')) {
        db.exec("ALTER TABLE item_versions ADD COLUMN product TEXT NOT NULL DEFAULT ''")
      }
    }
    // Upgrade v1/v2 databases: add the Markdown document body columns (existing rows default '').
    if (version < 3) {
      const itemCols3 = new Set(db.prepare('PRAGMA table_info(items)').all().map((row) => row.name))
      if (!itemCols3.has('content_md')) {
        db.exec("ALTER TABLE items ADD COLUMN content_md TEXT NOT NULL DEFAULT ''")
      }
      const versionCols3 = new Set(
        db.prepare('PRAGMA table_info(item_versions)').all().map((row) => row.name),
      )
      if (!versionCols3.has('content_md')) {
        db.exec("ALTER TABLE item_versions ADD COLUMN content_md TEXT NOT NULL DEFAULT ''")
      }
    }
    if (version < SCHEMA_VERSION) db.exec(`PRAGMA user_version = ${SCHEMA_VERSION}`)
    db.function('suance_fold', { deterministic: true }, (value) => String(value ?? '').toLowerCase())
    db.function('suance_tags_text', { deterministic: true }, (raw) => parseJsonArray(raw).join(' '))
  } catch (err) {
    try {
      db.close()
    } catch {}
    throw err
  }

  const selectItem = db.prepare('SELECT * FROM items WHERE id = ?')
  const selectItemByUrl = db.prepare('SELECT * FROM items WHERE url = ? ORDER BY rowid ASC LIMIT 1')
  const countItems = db.prepare('SELECT COUNT(*) AS n FROM items')
  const listAllItems = db.prepare('SELECT * FROM items ORDER BY updated_at DESC, id ASC')
  const searchItems = db.prepare(
    `SELECT * FROM items
     WHERE instr(suance_fold(title || char(10) || excerpt || char(10) || url || char(10) || suance_tags_text(tags) || char(10) || content_md), ?) > 0
     ORDER BY updated_at DESC, id ASC`,
  )
  const insertItem = db.prepare(
    `INSERT INTO items (id, title, edition, url, excerpt, date, hash, tags, version, published, created_at, updated_at, updated_by, created_by, hidden, product, content_md)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 1, ?, ?, ?, ?, ?, ?, ?)`,
  )
  const updateItem = db.prepare(
    `UPDATE items
     SET title = ?, edition = ?, url = ?, excerpt = ?, date = ?, hash = ?, tags = ?, version = ?, published = 1,
         hidden = ?, updated_by = ?, product = ?, content_md = ?, updated_at = ?
     WHERE id = ?`,
  )
  const softDeleteItemStmt = db.prepare(
    `UPDATE items SET hidden = 1, version = ?, updated_by = ?, updated_at = ? WHERE id = ?`,
  )
  const insertVersion = db.prepare(
    `INSERT INTO item_versions (item_id, version, title, edition, url, excerpt, date, hash, tags, published, actor, created_at, product, content_md)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 1, ?, ?, ?, ?)`,
  )
  const deleteItemStmt = db.prepare('DELETE FROM items WHERE id = ?')
  const listVersions = db.prepare(
    `SELECT version, title, edition, url, excerpt, date, hash, tags, published, actor, created_at, product, content_md
     FROM item_versions WHERE item_id = ? ORDER BY version DESC`,
  )

  const selectProduct = db.prepare('SELECT * FROM products WHERE id = ?')
  const countProducts = db.prepare('SELECT COUNT(*) AS n FROM products')
  const listAllProducts = db.prepare('SELECT * FROM products ORDER BY rowid ASC')
  const insertProduct = db.prepare(
    `INSERT INTO products (id, name, body, version, hidden, created_by, updated_by, created_at, updated_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
  )
  const updateProduct = db.prepare(
    `UPDATE products SET name = ?, body = ?, version = ?, hidden = ?, updated_by = ?, updated_at = ? WHERE id = ?`,
  )
  const deleteProductStmt = db.prepare('DELETE FROM products WHERE id = ?')
  const insertProductVersion = db.prepare(
    `INSERT INTO product_versions (product_id, version, name, body, hidden, actor, created_at)
     VALUES (?, ?, ?, ?, ?, ?, ?)`,
  )
  const listProductVersions = db.prepare(
    `SELECT version, name, body, hidden, actor, created_at
     FROM product_versions WHERE product_id = ? ORDER BY version DESC`,
  )

  function requireItem(id, opts = {}) {
    const row = selectItem.get(id)
    if (!row) throw new HttpError(404, 'item not found')
    return toItem(row, opts)
  }

  function requireProduct(id) {
    const row = selectProduct.get(id)
    if (!row) throw new HttpError(404, 'product not found')
    return toProduct(row)
  }

  // ---- items (shared sources) ----

  function applyItemSave(input, { actor, baseVersion = null, lookupUrl = false, unhide = false, now }) {
    let existing = input.id ? selectItem.get(input.id) : null
    if (!existing && !input.id && lookupUrl) existing = selectItemByUrl.get(input.url) || null
    if (existing && baseVersion !== null && baseVersion !== undefined && baseVersion !== existing.version) {
      throw new HttpError(409, 'version conflict', {}, { item: toItem(existing) })
    }
    const id = existing ? existing.id : input.id || randomUUID()
    const version = existing ? existing.version + 1 : 1
    const tagsJson = JSON.stringify(input.tags)
    const product = input.product || ''
    const hidden = existing ? (unhide ? 0 : existing.hidden ? 1 : 0) : 0
    // Omitting `content` on update preserves the stored Markdown; explicit '' clears it.
    const contentMd =
      input.content === undefined
        ? typeof existing?.content_md === 'string'
          ? existing.content_md
          : ''
        : input.content
    if (existing) {
      updateItem.run(
        input.title,
        input.edition,
        input.url,
        input.excerpt,
        input.date,
        input.hash,
        tagsJson,
        version,
        hidden,
        actor,
        product,
        contentMd,
        now,
        existing.id,
      )
    } else {
      insertItem.run(
        id,
        input.title,
        input.edition,
        input.url,
        input.excerpt,
        input.date,
        input.hash,
        tagsJson,
        version,
        now,
        now,
        actor,
        actor,
        hidden,
        product,
        contentMd,
      )
    }
    insertVersion.run(
      id,
      version,
      input.title,
      input.edition,
      input.url,
      input.excerpt,
      input.date,
      input.hash,
      tagsJson,
      actor,
      now,
      product,
      contentMd,
    )
    return selectItem.get(id)
  }

  function upsertItem(input, opts = {}) {
    const actor = opts.actor || 'admin'
    const now = nowIso()
    db.exec('BEGIN IMMEDIATE')
    try {
      const row = applyItemSave(input, { ...opts, actor, now })
      db.exec('COMMIT')
      return toItem(row)
    } catch (err) {
      try {
        db.exec('ROLLBACK')
      } catch {}
      throw err
    }
  }

  function handleSoftDeleteItem(id, actor, res, baseVersion = null) {
    const now = nowIso()
    db.exec('BEGIN IMMEDIATE')
    try {
      const row = selectItem.get(id)
      if (!row) throw new HttpError(404, 'item not found')
      if (baseVersion !== null && baseVersion !== row.version) {
        throw new HttpError(409, 'version conflict', {}, { item: toItem(row) })
      }
      const version = row.version + 1
      softDeleteItemStmt.run(version, actor, now, id)
      insertVersion.run(
        id,
        version,
        row.title,
        row.edition,
        row.url,
        row.excerpt,
        row.date,
        row.hash,
        row.tags,
        actor,
        now,
        row.product || '',
        typeof row.content_md === 'string' ? row.content_md : '',
      )
      db.exec('COMMIT')
    } catch (err) {
      try {
        db.exec('ROLLBACK')
      } catch {}
      throw err
    }
    writeJson(res, 200, { ok: true, id })
  }

  function handleListItems(searchParams, res) {
    const query = (searchParams.get('query') ?? '').trim().toLowerCase()
    const domain = (searchParams.get('domain') ?? '').trim().toLowerCase()
    const includeHidden = flagParam(searchParams, 'includeHidden')
    const includeContent = flagParam(searchParams, 'includeContent')
    const limit = intParam(searchParams.get('limit'), 'limit', DEFAULT_LIMIT, 0, MAX_LIMIT)
    const offset = intParam(searchParams.get('offset'), 'offset', 0, 0)
    let rows = query ? searchItems.all(query) : listAllItems.all()
    if (!includeHidden) rows = rows.filter((row) => !row.hidden)
    if (domain) rows = rows.filter((row) => domainMatches(row.url, domain))
    const total = rows.length
    const items = rows
      .slice(offset, offset + limit)
      .map((row) => toItem(row, { includeContent }))
    writeJson(res, 200, { items, total })
  }

  function handleDeleteItem(id, res) {
    const info = deleteItemStmt.run(id)
    if (!info.changes) throw new HttpError(404, 'item not found')
    writeJson(res, 200, { ok: true, id })
  }

  function handleItemVersions(id, searchParams, res) {
    if (!selectItem.get(id)) throw new HttpError(404, 'item not found')
    const includeContent = flagParam(searchParams, 'includeContent')
    const versions = listVersions.all(id).map((row) => {
      const contentMd = typeof row.content_md === 'string' ? row.content_md : ''
      return {
        version: row.version,
        title: row.title,
        edition: row.edition,
        url: row.url,
        excerpt: row.excerpt,
        date: row.date,
        hash: row.hash,
        tags: parseJsonArray(row.tags),
        product: row.product || '',
        published: !!row.published,
        actor: row.actor,
        created_at: row.created_at,
        has_content: contentMd.length > 0,
        content_chars: contentMd.length,
        ...(includeContent ? { content: contentMd } : {}),
      }
    })
    writeJson(res, 200, { id, versions })
  }

  async function handleImportItems(req, res) {
    requireAdmin(req, adminToken)
    const body = await readJsonBody(req, Math.max(bodyLimit, IMPORT_BODY_LIMIT))
    if (!Array.isArray(body.items)) throw new HttpError(400, 'items must be an array')
    const actor = actorFrom(req, body, 'import')
    const overwrite = body.overwrite === true
    const parsed = body.items.map((raw, i) => {
      if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
        throw new HttpError(400, `items[${i}] must be an object`)
      }
      const input = parseItemInput(raw)
      if (!input.id) throw new HttpError(400, `items[${i}].id is required`)
      return input
    })
    let inserted = 0
    let updated = 0
    let skipped = 0
    const now = nowIso()
    db.exec('BEGIN IMMEDIATE')
    try {
      for (const input of parsed) {
        const existing = selectItem.get(input.id)
        if (existing && !overwrite) {
          skipped += 1
          continue
        }
        applyItemSave(input, { actor, now })
        if (existing) updated += 1
        else inserted += 1
      }
      db.exec('COMMIT')
    } catch (err) {
      try {
        db.exec('ROLLBACK')
      } catch {}
      throw err
    }
    writeJson(res, 200, { ok: true, inserted, updated, skipped })
  }

  // ---- products ----

  function applyProductSave(input, { actor, baseVersion = null, now }) {
    const existing = selectProduct.get(input.id)
    if (existing && baseVersion !== null && baseVersion !== undefined && baseVersion !== existing.version) {
      throw new HttpError(409, 'version conflict', {}, { item: toProduct(existing) })
    }
    const version = existing ? existing.version + 1 : 1
    let hiddenFlag
    if (input.hidden !== undefined) hiddenFlag = input.hidden ? 1 : 0
    else hiddenFlag = existing ? (existing.hidden ? 1 : 0) : 0
    if (existing) {
      updateProduct.run(input.name, input.bodyJson, version, hiddenFlag, actor, now, input.id)
    } else {
      insertProduct.run(input.id, input.name, input.bodyJson, version, hiddenFlag, actor, actor, now, now)
    }
    insertProductVersion.run(input.id, version, input.name, input.bodyJson, hiddenFlag, actor, now)
    return selectProduct.get(input.id)
  }

  function saveProduct(input, { actor, baseVersion = null } = {}) {
    const now = nowIso()
    db.exec('BEGIN IMMEDIATE')
    try {
      const row = applyProductSave(input, { actor, baseVersion, now })
      db.exec('COMMIT')
      return toProduct(row)
    } catch (err) {
      try {
        db.exec('ROLLBACK')
      } catch {}
      throw err
    }
  }

  function handleSetProductHidden(id, hidden, actor, res, baseVersion = null) {
    const now = nowIso()
    let row
    db.exec('BEGIN IMMEDIATE')
    try {
      const existing = selectProduct.get(id)
      if (!existing) throw new HttpError(404, 'product not found')
      if (baseVersion !== null && baseVersion !== existing.version) {
        throw new HttpError(409, 'version conflict', {}, { item: toProduct(existing) })
      }
      const version = existing.version + 1
      const hiddenFlag = hidden ? 1 : 0
      updateProduct.run(existing.name, existing.body, version, hiddenFlag, actor, now, id)
      insertProductVersion.run(id, version, existing.name, existing.body, hiddenFlag, actor, now)
      db.exec('COMMIT')
      row = selectProduct.get(id)
    } catch (err) {
      try {
        db.exec('ROLLBACK')
      } catch {}
      throw err
    }
    if (hidden) writeJson(res, 200, { ok: true, id })
    else writeJson(res, 200, toProduct(row))
  }

  function handleListProducts(searchParams, res) {
    const query = (searchParams.get('query') ?? '').trim().toLowerCase()
    const includeHidden = flagParam(searchParams, 'includeHidden')
    let rows = listAllProducts.all()
    if (!includeHidden) rows = rows.filter((row) => !row.hidden)
    if (query) {
      rows = rows.filter((row) =>
        `${row.id}\n${row.name}\n${row.body}`.toLowerCase().includes(query),
      )
    }
    writeJson(res, 200, { items: rows.map(toProduct), total: rows.length })
  }

  function handleProductVersions(id, res) {
    if (!selectProduct.get(id)) throw new HttpError(404, 'product not found')
    const versions = listProductVersions.all(id).map((row) => ({
      version: row.version,
      name: row.name,
      hidden: !!row.hidden,
      actor: row.actor,
      created_at: row.created_at,
      product: parseProductBody(row.body),
    }))
    writeJson(res, 200, { versions })
  }

  function handleHardDeleteProduct(id, res) {
    const info = deleteProductStmt.run(id)
    if (!info.changes) throw new HttpError(404, 'product not found')
    writeJson(res, 200, { ok: true, id })
  }

  async function handleImportProducts(req, res) {
    requireAdmin(req, adminToken)
    const body = await readJsonBody(req, Math.max(bodyLimit, IMPORT_BODY_LIMIT))
    if (!Array.isArray(body.items)) throw new HttpError(400, 'items must be an array')
    const actor = actorFrom(req, body, 'import')
    const overwrite = body.overwrite === true
    const parsed = body.items.map((raw, i) => {
      if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
        throw new HttpError(400, `items[${i}] must be an object`)
      }
      if (raw.id === undefined || raw.id === null || raw.id === '') {
        throw new HttpError(400, `items[${i}].id is required`)
      }
      return parseProductInput(raw)
    })
    let inserted = 0
    let updated = 0
    let skipped = 0
    const now = nowIso()
    db.exec('BEGIN IMMEDIATE')
    try {
      for (const input of parsed) {
        const existing = selectProduct.get(input.id)
        if (existing && !overwrite) {
          skipped += 1
          continue
        }
        applyProductSave(input, { actor, baseVersion: null, now })
        if (existing) updated += 1
        else inserted += 1
      }
      db.exec('COMMIT')
    } catch (err) {
      try {
        db.exec('ROLLBACK')
      } catch {}
      throw err
    }
    writeJson(res, 200, { ok: true, inserted, updated, skipped })
  }

  async function route(req, res) {
    const method = req.method || 'GET'
    let url
    try {
      url = new URL(req.url || '/', 'http://localhost')
    } catch {
      throw new HttpError(400, 'invalid URL')
    }
    const segments = url.pathname
      .split('/')
      .filter(Boolean)
      .map((part) => {
        try {
          return decodeURIComponent(part)
        } catch {
          throw new HttpError(400, 'invalid path encoding')
        }
      })

    if (segments.length === 1 && segments[0] === 'healthz') {
      if (method !== 'GET') throw methodNotAllowed(['GET'])
      const { n } = countItems.get()
      const { n: productCount } = countProducts.get()
      writeJson(res, 200, { ok: true, service: SERVICE, items: n, products: productCount })
      return
    }

    // ---- /v1/items (shared sources) ----

    if (segments.length === 2 && segments[0] === 'v1' && segments[1] === 'items') {
      if (method === 'GET') {
        requireReader(req, serviceToken)
        handleListItems(url.searchParams, res)
        return
      }
      if (method === 'POST') {
        requireReader(req, serviceToken)
        const body = await readJsonBody(req, bodyLimit)
        const input = parseItemInput(body)
        const baseVersion = parseBaseVersion(body)
        const actor = actorFrom(req, body)
        const item = upsertItem(input, {
          actor,
          baseVersion,
          lookupUrl: !input.id,
          unhide: true,
        })
        writeJson(res, 200, item)
        return
      }
      throw methodNotAllowed(['GET', 'POST'])
    }

    if (segments.length === 3 && segments[0] === 'v1' && segments[1] === 'items') {
      if (method === 'GET') {
        requireReader(req, serviceToken)
        writeJson(
          res,
          200,
          requireItem(segments[2], { includeContent: flagParam(url.searchParams, 'includeContent') }),
        )
        return
      }
      if (method === 'DELETE') {
        requireReader(req, serviceToken)
        const body = await readOptionalJsonBody(req, bodyLimit)
        const actor = actorFrom(req, body)
        const baseVersion = parseDeleteBaseVersion(body)
        handleSoftDeleteItem(segments[2], actor, res, baseVersion)
        return
      }
      throw methodNotAllowed(['GET', 'DELETE'])
    }

    // ---- /v1/products (shared product catalog) ----

    if (segments.length === 2 && segments[0] === 'v1' && segments[1] === 'products') {
      if (method === 'GET') {
        requireReader(req, serviceToken)
        handleListProducts(url.searchParams, res)
        return
      }
      if (method === 'POST') {
        requireReaderOrAdmin(req, serviceToken, adminToken)
        const body = await readJsonBody(req, Math.max(bodyLimit, LIMITS.productJson + 4096))
        const input = parseProductInput(body)
        const actor = actorFrom(req, body)
        const product = saveProduct(input, { actor, baseVersion: input.baseVersion })
        writeJson(res, 200, product)
        return
      }
      throw methodNotAllowed(['GET', 'POST'])
    }

    if (segments.length === 3 && segments[0] === 'v1' && segments[1] === 'products') {
      if (method === 'GET') {
        requireReader(req, serviceToken)
        writeJson(res, 200, requireProduct(segments[2]))
        return
      }
      if (method === 'DELETE') {
        requireReaderOrAdmin(req, serviceToken, adminToken)
        const body = await readOptionalJsonBody(req, bodyLimit)
        const actor = actorFrom(req, body)
        const baseVersion = parseDeleteBaseVersion(body)
        handleSetProductHidden(segments[2], true, actor, res, baseVersion)
        return
      }
      throw methodNotAllowed(['GET', 'DELETE'])
    }

    if (
      segments.length === 4 &&
      segments[0] === 'v1' &&
      segments[1] === 'products' &&
      segments[3] === 'versions'
    ) {
      if (method !== 'GET') throw methodNotAllowed(['GET'])
      requireReader(req, serviceToken)
      handleProductVersions(segments[2], res)
      return
    }

    if (
      segments.length === 4 &&
      segments[0] === 'v1' &&
      segments[1] === 'products' &&
      segments[3] === 'restore'
    ) {
      if (method !== 'POST') throw methodNotAllowed(['POST'])
      requireReaderOrAdmin(req, serviceToken, adminToken)
      const body = await readOptionalJsonBody(req, bodyLimit)
      const actor = actorFrom(req, body)
      handleSetProductHidden(segments[2], false, actor, res)
      return
    }

    // ---- /admin/items ----

    if (segments.length === 3 && segments[0] === 'admin' && segments[1] === 'items' && segments[2] === 'import') {
      if (method !== 'POST') throw methodNotAllowed(['POST'])
      await handleImportItems(req, res)
      return
    }

    if (segments.length === 2 && segments[0] === 'admin' && segments[1] === 'items') {
      if (method !== 'POST') throw methodNotAllowed(['POST'])
      requireAdmin(req, adminToken)
      const body = await readJsonBody(req, bodyLimit)
      const item = upsertItem(parseItemInput(body), { actor: 'admin' })
      writeJson(res, 200, item)
      return
    }

    if (segments.length === 3 && segments[0] === 'admin' && segments[1] === 'items') {
      if (method === 'GET') {
        requireAdmin(req, adminToken)
        writeJson(
          res,
          200,
          requireItem(segments[2], { includeContent: flagParam(url.searchParams, 'includeContent') }),
        )
        return
      }
      if (method !== 'DELETE') throw methodNotAllowed(['GET', 'DELETE'])
      requireAdmin(req, adminToken)
      handleDeleteItem(segments[2], res)
      return
    }

    if (
      segments.length === 4 &&
      segments[0] === 'admin' &&
      segments[1] === 'items' &&
      segments[3] === 'versions'
    ) {
      if (method !== 'GET') throw methodNotAllowed(['GET'])
      requireAdmin(req, adminToken)
      handleItemVersions(segments[2], url.searchParams, res)
      return
    }

    // ---- /admin/products ----

    if (
      segments.length === 3 &&
      segments[0] === 'admin' &&
      segments[1] === 'products' &&
      segments[2] === 'import'
    ) {
      if (method !== 'POST') throw methodNotAllowed(['POST'])
      await handleImportProducts(req, res)
      return
    }

    if (segments.length === 3 && segments[0] === 'admin' && segments[1] === 'products') {
      if (method !== 'DELETE') throw methodNotAllowed(['DELETE'])
      requireAdmin(req, adminToken)
      handleHardDeleteProduct(segments[2], res)
      return
    }

    throw new HttpError(404, 'not found')
  }

  const server = createServer((req, res) => {
    route(req, res).catch((err) => sendError(req, res, err, logger))
  })
  server.on('clientError', (err, socket) => {
    if (socket.writable && !socket.destroyed) {
      const body = JSON.stringify({ error: 'bad request' })
      socket.end(
        `HTTP/1.1 400 Bad Request\r\nContent-Type: application/json; charset=utf-8\r\nContent-Length: ${Buffer.byteLength(body)}\r\nConnection: close\r\n\r\n${body}`,
      )
    } else {
      socket.destroy()
    }
  })

  let boundUrl = null
  let closed = false

  function listen(listenPort = defaultPort, listenHost = defaultHost) {
    return new Promise((resolvePromise, reject) => {
      const onError = (err) => {
        server.off('listening', onListening)
        reject(err)
      }
      const onListening = () => {
        server.off('error', onError)
        const address = server.address()
        const actualPort = address && typeof address === 'object' ? address.port : listenPort
        const hostPart =
          listenHost === '0.0.0.0' || listenHost === '::'
            ? '127.0.0.1'
            : listenHost.includes(':')
              ? `[${listenHost}]`
              : listenHost
        boundUrl = `http://${hostPart}:${actualPort}`
        resolvePromise({ host: listenHost, port: actualPort, url: boundUrl })
      }
      server.once('error', onError)
      server.once('listening', onListening)
      server.listen(listenPort, listenHost)
    })
  }

  function close() {
    if (closed) return Promise.resolve()
    closed = true
    return new Promise((resolvePromise) => {
      const timer = setTimeout(() => {
        try {
          server.closeAllConnections()
        } catch {}
      }, 2000)
      timer.unref?.()
      server.close(() => {
        clearTimeout(timer)
        try {
          db.close()
        } catch {}
        resolvePromise()
      })
      try {
        server.closeIdleConnections()
      } catch {}
    })
  }

  return {
    server,
    db,
    dataDir,
    dbPath,
    listen,
    close,
    get url() {
      return boundUrl
    },
  }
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
  let service
  try {
    service = createService()
  } catch (err) {
    console.error(`[${SERVICE}] failed to start: ${err?.message || err}`)
    process.exit(1)
  }
  let stopping = false
  const stop = async () => {
    if (stopping) return
    stopping = true
    try {
      await service.close()
    } catch (err) {
      console.error(`[${SERVICE}] close failed: ${err?.message || err}`)
    }
    process.exit(0)
  }
  process.on('SIGTERM', stop)
  process.on('SIGINT', stop)
  service
    .listen()
    .then(({ host, port }) => {
      console.log(`[${SERVICE}] listening on ${host}:${port} (data: ${service.dataDir})`)
    })
    .catch((err) => {
      console.error(`[${SERVICE}] failed to listen: ${err?.message || err}`)
      process.exit(1)
    })
}

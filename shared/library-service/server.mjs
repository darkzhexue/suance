#!/usr/bin/env node
// Shared research library service for the multi-tenant 算策 (compute-studio) deployment.
// Zero-dependency Node 26 ESM: node:http + node:sqlite + node:crypto + node:fs + node:path + node:url.
//
// Each process owns one private SQLite database (DATA_DIR/library.db). Tenant apps talk to it
// over the Docker network; they must NOT share a writable SQLite file with the tenant itself.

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
const DEFAULT_BODY_LIMIT = 1024 * 1024 // 1 MiB request body cap
const DEFAULT_LIMIT = 200
const MAX_LIMIT = 500

const ID_RE = /^[A-Za-z0-9._:-]{1,100}$/
const LIMITS = {
  title: 300,
  edition: 200,
  url: 2000,
  excerpt: 200000,
  hash: 128,
  date: 40,
  tags: 1000,
  tag: 100,
  tagCount: 50,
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
  updated_at TEXT NOT NULL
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
  PRIMARY KEY (item_id, version),
  FOREIGN KEY (item_id) REFERENCES items(id) ON DELETE CASCADE
);
CREATE INDEX IF NOT EXISTS idx_items_updated ON items(updated_at DESC);
CREATE INDEX IF NOT EXISTS idx_item_versions_item ON item_versions(item_id);
`

class HttpError extends Error {
  constructor(status, message, headers = {}) {
    super(message)
    this.status = status
    this.headers = headers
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
    writeJson(res, err.status, { error: err.message }, headers)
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

function parseItemInput(body) {
  const id = parseId(body.id)
  const title = stringField(body, 'title', { required: true, max: LIMITS.title })
  const edition = stringField(body, 'edition', { max: LIMITS.edition })
  const url = parseUrl(body.url)
  const excerpt = stringField(body, 'excerpt', { required: true, max: LIMITS.excerpt, trim: false })
  const date = stringField(body, 'date', { max: LIMITS.date })
  const hash = stringField(body, 'hash', { max: LIMITS.hash })
  const tags = parseTags(body.tags)
  return { id, title, edition, url, excerpt, date, hash, tags }
}

function parseJsonArray(raw) {
  try {
    const value = JSON.parse(raw || '[]')
    return Array.isArray(value) ? value : []
  } catch {
    return []
  }
}

function toItem(row) {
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
  }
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
    if (version > 1) {
      throw new Error(`library.db schema version ${version} is newer than this service supports`)
    }
    db.exec(SCHEMA_SQL)
    if (version < 1) db.exec('PRAGMA user_version = 1')
    db.function('suance_fold', { deterministic: true }, (value) => String(value ?? '').toLowerCase())
    db.function('suance_tags_text', { deterministic: true }, (raw) => parseJsonArray(raw).join(' '))
  } catch (err) {
    try {
      db.close()
    } catch {}
    throw err
  }

  const selectItem = db.prepare('SELECT * FROM items WHERE id = ?')
  const countItems = db.prepare('SELECT COUNT(*) AS n FROM items')
  const listAllItems = db.prepare('SELECT * FROM items ORDER BY updated_at DESC, id ASC')
  const searchItems = db.prepare(
    `SELECT * FROM items
     WHERE instr(suance_fold(title || char(10) || excerpt || char(10) || url || char(10) || suance_tags_text(tags)), ?) > 0
     ORDER BY updated_at DESC, id ASC`,
  )
  const insertItem = db.prepare(
    `INSERT INTO items (id, title, edition, url, excerpt, date, hash, tags, version, published, created_at, updated_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 1, ?, ?)`,
  )
  const updateItem = db.prepare(
    `UPDATE items
     SET title = ?, edition = ?, url = ?, excerpt = ?, date = ?, hash = ?, tags = ?, version = ?, published = 1, updated_at = ?
     WHERE id = ?`,
  )
  const insertVersion = db.prepare(
    `INSERT INTO item_versions (item_id, version, title, edition, url, excerpt, date, hash, tags, published, actor, created_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 1, ?, ?)`,
  )
  const deleteItemStmt = db.prepare('DELETE FROM items WHERE id = ?')
  const listVersions = db.prepare(
    `SELECT version, title, edition, url, excerpt, date, hash, tags, published, actor, created_at
     FROM item_versions WHERE item_id = ? ORDER BY version DESC`,
  )

  function requireItem(id) {
    const row = selectItem.get(id)
    if (!row) throw new HttpError(404, 'item not found')
    return toItem(row)
  }

  function upsertItem(input) {
    const now = nowIso()
    const id = input.id || randomUUID()
    const tagsJson = JSON.stringify(input.tags)
    db.exec('BEGIN IMMEDIATE')
    try {
      const existing = selectItem.get(id)
      const version = existing ? existing.version + 1 : 1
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
          now,
          id,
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
        'admin',
        now,
      )
      db.exec('COMMIT')
    } catch (err) {
      try {
        db.exec('ROLLBACK')
      } catch {}
      throw err
    }
    const row = selectItem.get(id)
    return toItem(row)
  }

  function handleListItems(searchParams, res) {
    const query = (searchParams.get('query') ?? '').trim().toLowerCase()
    const domain = (searchParams.get('domain') ?? '').trim().toLowerCase()
    const limit = intParam(searchParams.get('limit'), 'limit', DEFAULT_LIMIT, 0, MAX_LIMIT)
    const offset = intParam(searchParams.get('offset'), 'offset', 0, 0)
    let rows = query ? searchItems.all(query) : listAllItems.all()
    if (domain) rows = rows.filter((row) => domainMatches(row.url, domain))
    const total = rows.length
    const items = rows.slice(offset, offset + limit).map(toItem)
    writeJson(res, 200, { items, total })
  }

  function handleDeleteItem(id, res) {
    const info = deleteItemStmt.run(id)
    if (!info.changes) throw new HttpError(404, 'item not found')
    writeJson(res, 200, { ok: true, id })
  }

  function handleItemVersions(id, res) {
    if (!selectItem.get(id)) throw new HttpError(404, 'item not found')
    const versions = listVersions.all(id).map((row) => ({
      version: row.version,
      title: row.title,
      edition: row.edition,
      url: row.url,
      excerpt: row.excerpt,
      date: row.date,
      hash: row.hash,
      tags: parseJsonArray(row.tags),
      published: !!row.published,
      actor: row.actor,
      created_at: row.created_at,
    }))
    writeJson(res, 200, { id, versions })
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
      writeJson(res, 200, { ok: true, service: SERVICE, items: n })
      return
    }

    if (segments.length === 2 && segments[0] === 'v1' && segments[1] === 'items') {
      if (method !== 'GET') throw methodNotAllowed(['GET'])
      requireReader(req, serviceToken)
      handleListItems(url.searchParams, res)
      return
    }

    if (segments.length === 3 && segments[0] === 'v1' && segments[1] === 'items') {
      if (method !== 'GET') throw methodNotAllowed(['GET'])
      requireReader(req, serviceToken)
      writeJson(res, 200, requireItem(segments[2]))
      return
    }

    if (segments.length === 2 && segments[0] === 'admin' && segments[1] === 'items') {
      if (method !== 'POST') throw methodNotAllowed(['POST'])
      requireAdmin(req, adminToken)
      const body = await readJsonBody(req, bodyLimit)
      const item = upsertItem(parseItemInput(body))
      writeJson(res, 200, item)
      return
    }

    if (segments.length === 3 && segments[0] === 'admin' && segments[1] === 'items') {
      if (method === 'GET') {
        requireAdmin(req, adminToken)
        writeJson(res, 200, requireItem(segments[2]))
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
      handleItemVersions(segments[2], res)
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

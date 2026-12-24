#!/usr/bin/env node
// Shared published document library service for the multi-tenant 算策 (compute-studio) deployment.
// Zero-dependency Node 26 ESM: node:http + node:sqlite + node:crypto + node:fs + node:path + node:url.
//
// Each process owns one private SQLite database (DATA_DIR/docs.db) with `docs` + `doc_versions`.
// All versions are transactional; identical re-publishes are no-ops so seeding can be re-run safely.

import { createServer } from 'node:http'
import { DatabaseSync } from 'node:sqlite'
import { randomUUID, timingSafeEqual } from 'node:crypto'
import { mkdirSync, realpathSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const SERVICE = 'docs-service'
const DEFAULT_HOST = '0.0.0.0'
const DEFAULT_PORT = 4102
const DEFAULT_DATA_DIR = '/data'
const DEFAULT_BODY_LIMIT = 1024 * 1024 // 1 MiB request body cap
const DEFAULT_LIMIT = 200
const MAX_LIMIT = 500

const DEFAULTS = { type: '工作稿', format: 'docx', deal: '' }
const ID_RE = /^[A-Za-z0-9._:-]{1,100}$/
const LIMITS = { title: 300, body: 300000, type: 100, format: 40, deal: 200 }

const SCHEMA_SQL = `
CREATE TABLE IF NOT EXISTS docs (
  id TEXT PRIMARY KEY,
  title TEXT NOT NULL,
  type TEXT NOT NULL DEFAULT '工作稿',
  format TEXT NOT NULL DEFAULT 'docx',
  deal TEXT NOT NULL DEFAULT '',
  current_version INTEGER NOT NULL DEFAULT 1,
  read_only INTEGER NOT NULL DEFAULT 1,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS doc_versions (
  doc_id TEXT NOT NULL,
  version INTEGER NOT NULL,
  title TEXT NOT NULL,
  type TEXT NOT NULL DEFAULT '工作稿',
  format TEXT NOT NULL DEFAULT 'docx',
  deal TEXT NOT NULL DEFAULT '',
  body TEXT NOT NULL,
  created_at TEXT NOT NULL,
  PRIMARY KEY (doc_id, version),
  FOREIGN KEY (doc_id) REFERENCES docs(id) ON DELETE CASCADE
);
CREATE INDEX IF NOT EXISTS idx_docs_updated ON docs(updated_at DESC);
CREATE INDEX IF NOT EXISTS idx_doc_versions_doc ON doc_versions(doc_id);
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

function parseId(value) {
  if (value === undefined || value === null || value === '') return null
  if (typeof value !== 'string' || !ID_RE.test(value)) {
    throw new HttpError(400, 'id must match [A-Za-z0-9._:-]{1,100}')
  }
  return value
}

function optionalText(body, key, max) {
  const value = body[key]
  if (value === undefined || value === null) return undefined
  if (typeof value !== 'string') throw new HttpError(400, `${key} must be a string`)
  const out = value.trim()
  if (out.length > max) throw new HttpError(400, `${key} exceeds ${max} characters`)
  return out
}

function parseDocInput(body) {
  const id = parseId(body.id)
  if (typeof body.title !== 'string') throw new HttpError(400, 'title is required')
  const title = body.title.trim()
  if (!title) throw new HttpError(400, 'title is required')
  if (title.length > LIMITS.title) throw new HttpError(400, `title exceeds ${LIMITS.title} characters`)
  if (typeof body.body !== 'string') throw new HttpError(400, 'body is required')
  if (!body.body.trim()) throw new HttpError(400, 'body is required')
  if (body.body.length > LIMITS.body) {
    throw new HttpError(400, `body exceeds ${LIMITS.body} characters`)
  }
  const type = optionalText(body, 'type', LIMITS.type)
  const format = optionalText(body, 'format', LIMITS.format)
  const deal = optionalText(body, 'deal', LIMITS.deal)
  return {
    id,
    title,
    body: body.body,
    type: type || undefined,
    format: format || undefined,
    deal,
  }
}

function toDoc(row, body, includeBody) {
  const doc = {
    id: row.id,
    title: row.title,
    type: row.type,
    format: row.format,
    deal: row.deal,
    version: row.current_version,
    updated: row.updated_at,
    created: row.created_at,
    shared: true,
    readOnly: true,
  }
  if (includeBody) doc.body = body
  return doc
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

function boolParam(raw, name, def) {
  if (raw === null || raw === '') return def
  const value = raw.trim().toLowerCase()
  if (['1', 'true', 'yes', 'on'].includes(value)) return true
  if (['0', 'false', 'no', 'off'].includes(value)) return false
  throw new HttpError(400, `${name} must be 0 or 1`)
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
  const dbPath = join(dataDir, 'docs.db')
  const db = new DatabaseSync(dbPath)
  try {
    db.exec('PRAGMA journal_mode=WAL; PRAGMA busy_timeout=5000; PRAGMA synchronous=NORMAL; PRAGMA foreign_keys=ON;')
    const version = db.prepare('PRAGMA user_version').get().user_version
    if (version > 1) {
      throw new Error(`docs.db schema version ${version} is newer than this service supports`)
    }
    db.exec(SCHEMA_SQL)
    if (version < 1) db.exec('PRAGMA user_version = 1')
  } catch (err) {
    try {
      db.close()
    } catch {}
    throw err
  }

  const selectDocFull = db.prepare(
    `SELECT d.id, d.title, d.type, d.format, d.deal, d.current_version, d.read_only, d.created_at, d.updated_at, v.body
     FROM docs d
     JOIN doc_versions v ON v.doc_id = d.id AND v.version = d.current_version
     WHERE d.id = ?`,
  )
  const selectDocMeta = db.prepare(
    'SELECT id, current_version FROM docs WHERE id = ?',
  )
  const countDocs = db.prepare('SELECT COUNT(*) AS n FROM docs')
  const listDocsMeta = db.prepare(
    `SELECT id, title, type, format, deal, current_version, created_at, updated_at
     FROM docs ORDER BY updated_at DESC, id ASC LIMIT ? OFFSET ?`,
  )
  const listDocsFull = db.prepare(
    `SELECT d.id, d.title, d.type, d.format, d.deal, d.current_version, d.created_at, d.updated_at, v.body
     FROM docs d
     JOIN doc_versions v ON v.doc_id = d.id AND v.version = d.current_version
     ORDER BY d.updated_at DESC, d.id ASC LIMIT ? OFFSET ?`,
  )
  const insertDoc = db.prepare(
    `INSERT INTO docs (id, title, type, format, deal, current_version, read_only, created_at, updated_at)
     VALUES (?, ?, ?, ?, ?, 1, 1, ?, ?)`,
  )
  const updateDoc = db.prepare(
    `UPDATE docs SET title = ?, type = ?, format = ?, deal = ?, current_version = ?, updated_at = ? WHERE id = ?`,
  )
  const insertDocVersion = db.prepare(
    `INSERT INTO doc_versions (doc_id, version, title, type, format, deal, body, created_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
  )
  const listDocVersions = db.prepare(
    'SELECT version, title, type, format, deal, body, created_at FROM doc_versions WHERE doc_id = ? ORDER BY version DESC',
  )
  const deleteDocStmt = db.prepare('DELETE FROM docs WHERE id = ?')

  function requireDoc(id) {
    const row = selectDocFull.get(id)
    if (!row) throw new HttpError(404, 'doc not found')
    return toDoc(row, row.body, true)
  }

  function publishDoc(input) {
    const id = input.id || randomUUID()
    const now = nowIso()
    db.exec('BEGIN IMMEDIATE')
    try {
      const current = selectDocFull.get(id)
      if (!current) {
        const type = input.type || DEFAULTS.type
        const format = input.format || DEFAULTS.format
        const deal = input.deal ?? DEFAULTS.deal
        insertDoc.run(id, input.title, type, format, deal, now, now)
        insertDocVersion.run(id, 1, input.title, type, format, deal, input.body, now)
        db.exec('COMMIT')
        return toDoc(
          {
            id,
            title: input.title,
            type,
            format,
            deal,
            current_version: 1,
            created_at: now,
            updated_at: now,
          },
          input.body,
          true,
        )
      }
      const type = input.type || current.type
      const format = input.format || current.format
      const deal = input.deal ?? current.deal
      const unchanged =
        current.title === input.title &&
        current.type === type &&
        current.format === format &&
        current.deal === deal &&
        current.body === input.body
      if (unchanged) {
        db.exec('COMMIT')
        return toDoc(current, current.body, true)
      }
      const version = current.current_version + 1
      updateDoc.run(input.title, type, format, deal, version, now, id)
      insertDocVersion.run(id, version, input.title, type, format, deal, input.body, now)
      db.exec('COMMIT')
      return toDoc(
        {
          ...current,
          title: input.title,
          type,
          format,
          deal,
          current_version: version,
          updated_at: now,
        },
        input.body,
        true,
      )
    } catch (err) {
      try {
        db.exec('ROLLBACK')
      } catch {}
      throw err
    }
  }

  function deleteDoc(id) {
    db.exec('BEGIN IMMEDIATE')
    let changes = 0
    try {
      changes = deleteDocStmt.run(id).changes
      if (changes) db.exec('COMMIT')
      else db.exec('ROLLBACK')
    } catch (err) {
      try {
        db.exec('ROLLBACK')
      } catch {}
      throw err
    }
    if (!changes) throw new HttpError(404, 'doc not found')
    return { ok: true, id }
  }

  function handleListDocs(searchParams, res) {
    const includeBody = boolParam(searchParams.get('includeBody'), 'includeBody', true)
    const limit = intParam(searchParams.get('limit'), 'limit', DEFAULT_LIMIT, 0, MAX_LIMIT)
    const offset = intParam(searchParams.get('offset'), 'offset', 0, 0)
    const total = countDocs.get().n
    const rows = includeBody ? listDocsFull.all(limit, offset) : listDocsMeta.all(limit, offset)
    const items = rows.map((row) => toDoc(row, row.body, includeBody))
    writeJson(res, 200, { items, total })
  }

  function handleDocVersions(id, res) {
    const meta = selectDocMeta.get(id)
    if (!meta) throw new HttpError(404, 'doc not found')
    const versions = listDocVersions.all(id)
    writeJson(res, 200, {
      id,
      current_version: meta.current_version,
      total: versions.length,
      versions,
    })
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
      const { n } = countDocs.get()
      writeJson(res, 200, { ok: true, service: SERVICE, docs: n })
      return
    }

    if (segments.length === 2 && segments[0] === 'v1' && segments[1] === 'docs') {
      if (method !== 'GET') throw methodNotAllowed(['GET'])
      requireReader(req, serviceToken)
      handleListDocs(url.searchParams, res)
      return
    }

    if (segments.length === 3 && segments[0] === 'v1' && segments[1] === 'docs') {
      if (method !== 'GET') throw methodNotAllowed(['GET'])
      requireReader(req, serviceToken)
      writeJson(res, 200, requireDoc(segments[2]))
      return
    }

    if (segments.length === 2 && segments[0] === 'admin' && segments[1] === 'docs') {
      if (method !== 'POST') throw methodNotAllowed(['POST'])
      requireAdmin(req, adminToken)
      const body = await readJsonBody(req, bodyLimit)
      writeJson(res, 200, publishDoc(parseDocInput(body)))
      return
    }

    if (segments.length === 3 && segments[0] === 'admin' && segments[1] === 'docs') {
      if (method !== 'DELETE') throw methodNotAllowed(['DELETE'])
      requireAdmin(req, adminToken)
      writeJson(res, 200, deleteDoc(segments[2]))
      return
    }

    if (
      segments.length === 4 &&
      segments[0] === 'admin' &&
      segments[1] === 'docs' &&
      segments[3] === 'versions'
    ) {
      if (method !== 'GET') throw methodNotAllowed(['GET'])
      requireAdmin(req, adminToken)
      handleDocVersions(segments[2], res)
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

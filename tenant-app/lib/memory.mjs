// Lightweight per-tenant memory system backed by a local node:sqlite database.
// Modules: runtime entries, project documents (with revisions), memory spaces + entries.
// No external providers, embeddings or background jobs: keyword scoring only.
import { DatabaseSync } from 'node:sqlite'
import { randomUUID } from 'node:crypto'
import { existsSync, readFileSync, writeFileSync, renameSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { check, str } from './logic.mjs'

const IMPORTANCES = ['high', 'medium', 'low']
const IMPORTANCE_RANK = { high: 0, medium: 1, low: 2 }
const IMPORTANCE_WEIGHT = { high: 3, medium: 2, low: 1 }
const IMPORTANCE_LABEL = { high: '高', medium: '中', low: '低' }
const SETTING_DEFS = {
  runtime_enabled: { type: 'bool', value: true },
  documents_enabled: { type: 'bool', value: true },
  spaces_enabled: { type: 'bool', value: true },
  auto_recall_enabled: { type: 'bool', value: true },
  runtime_budget_chars: { type: 'int', value: 4000, min: 0, max: 200000 },
  recall_budget_chars: { type: 'int', value: 2000, min: 0, max: 200000 },
  recall_max_items: { type: 'int', value: 4, min: 0, max: 100 },
}
const TARGET_MESSAGES = {
  runtime: '已存入运行时记忆',
  document: '已存入项目档案',
  space: '已存入记忆空间',
}
const at = () => new Date().toISOString()
const fail = (status, message) => {
  const e = Error(message.startsWith('校验：') ? message : '校验：' + message)
  e.status = status
  throw e
}
const parseTags = (raw) => {
  try {
    const list = JSON.parse(raw || '[]')
    return Array.isArray(list) ? list.filter((x) => typeof x === 'string') : []
  } catch {
    return []
  }
}
const boolOf = (value, label) => {
  check(typeof value === 'boolean', label + ' 必须是布尔值')
  return value
}
const importanceOf = (value, fallback = 'medium') => {
  if (value === undefined || value === null || value === '') return fallback
  check(IMPORTANCES.includes(value), '重要度只能是 high、medium 或 low')
  return value
}
const enabledOf = (value, fallback = true) => {
  if (value === undefined || value === null) return fallback
  return boolOf(value, 'enabled')
}
const tagsOf = (value) => {
  let list
  if (value === undefined || value === null) list = []
  else if (Array.isArray(value)) list = value
  else if (typeof value === 'string') list = value.split(/[,，;；\n]/)
  else check(false, '标签格式不正确')
  const out = []
  for (const raw of list) {
    if (raw === undefined || raw === null) continue
    check(typeof raw === 'string' || typeof raw === 'number', '标签格式不正确')
    const tag = String(raw).trim()
    if (!tag) continue
    check(tag.length <= 60, '单个标签最多 60 字')
    out.push(tag)
  }
  check(out.length <= 20, '标签最多 20 个')
  return [...new Set(out)]
}
const optionalText = (value, max, fallback = '') => {
  if (value === undefined) return fallback
  if (value === null) return ''
  return str(value, max)
}
const oneLine = (value) => String(value || '').replace(/\s+/g, ' ').trim()
const titleFromText = (value) => oneLine(value).slice(0, 30)

export function createMemory({ dataDir }) {
  const dir = String(dataDir || '.')
  const memoryFile = join(dir, 'memory.md')
  const migratedFile = memoryFile + '.migrated'
  const db = new DatabaseSync(join(dir, 'memory.db'))
  db.exec('PRAGMA journal_mode=WAL; PRAGMA busy_timeout=3000; PRAGMA foreign_keys=ON;')
  db.exec(`
    CREATE TABLE IF NOT EXISTS runtime_entries(
      id TEXT PRIMARY KEY,
      text TEXT NOT NULL,
      importance TEXT NOT NULL DEFAULT 'medium' CHECK(importance IN ('high','medium','low')),
      enabled INTEGER NOT NULL DEFAULT 1,
      source TEXT NOT NULL DEFAULT 'manual',
      created_at TEXT,
      updated_at TEXT
    );
    CREATE TABLE IF NOT EXISTS documents(
      id TEXT PRIMARY KEY,
      title TEXT NOT NULL,
      summary TEXT NOT NULL DEFAULT '',
      tags TEXT NOT NULL DEFAULT '[]',
      body TEXT NOT NULL,
      importance TEXT NOT NULL DEFAULT 'medium' CHECK(importance IN ('high','medium','low')),
      enabled INTEGER NOT NULL DEFAULT 1,
      version INTEGER NOT NULL DEFAULT 1,
      created_at TEXT,
      updated_at TEXT
    );
    CREATE TABLE IF NOT EXISTS document_revisions(
      doc_id TEXT NOT NULL,
      version INTEGER NOT NULL,
      title TEXT,
      summary TEXT,
      tags TEXT,
      body TEXT,
      created_at TEXT,
      PRIMARY KEY(doc_id, version),
      FOREIGN KEY(doc_id) REFERENCES documents(id) ON DELETE CASCADE
    );
    CREATE TABLE IF NOT EXISTS spaces(
      id TEXT PRIMARY KEY,
      name TEXT NOT NULL,
      description TEXT NOT NULL DEFAULT '',
      enabled INTEGER NOT NULL DEFAULT 1,
      created_at TEXT,
      updated_at TEXT
    );
    CREATE TABLE IF NOT EXISTS space_entries(
      id TEXT PRIMARY KEY,
      space_id TEXT NOT NULL,
      title TEXT NOT NULL,
      content TEXT NOT NULL,
      tags TEXT NOT NULL DEFAULT '[]',
      importance TEXT NOT NULL DEFAULT 'medium' CHECK(importance IN ('high','medium','low')),
      enabled INTEGER NOT NULL DEFAULT 1,
      created_at TEXT,
      updated_at TEXT,
      FOREIGN KEY(space_id) REFERENCES spaces(id) ON DELETE CASCADE
    );
    CREATE INDEX IF NOT EXISTS idx_space_entries_space ON space_entries(space_id);
    CREATE TABLE IF NOT EXISTS settings(
      key TEXT PRIMARY KEY,
      value TEXT
    );
  `)
  const seedSetting = db.prepare('INSERT OR IGNORE INTO settings(key,value) VALUES(?,?)')
  for (const [key, def] of Object.entries(SETTING_DEFS))
    seedSetting.run(key, def.type === 'bool' ? (def.value ? '1' : '0') : String(def.value))

  function tx(fn) {
    db.exec('BEGIN IMMEDIATE')
    try {
      const out = fn()
      db.exec('COMMIT')
      return out
    } catch (e) {
      try {
        db.exec('ROLLBACK')
      } catch {}
      throw e
    }
  }

  // ---- row mapping ----
  const runtimeOf = (row) =>
    row && {
      id: row.id,
      text: row.text,
      importance: row.importance,
      enabled: !!row.enabled,
      source: row.source,
      created_at: row.created_at,
      updated_at: row.updated_at,
    }
  const docOf = (row) =>
    row && {
      id: row.id,
      title: row.title,
      summary: row.summary,
      tags: parseTags(row.tags),
      body: row.body,
      importance: row.importance,
      enabled: !!row.enabled,
      version: row.version,
      created_at: row.created_at,
      updated_at: row.updated_at,
    }
  const docMetaOf = (row) => {
    const doc = docOf(row)
    if (!doc) return doc
    const { body: _body, ...meta } = doc
    return meta
  }
  const entryOf = (row) =>
    row && {
      id: row.id,
      space_id: row.space_id,
      title: row.title,
      content: row.content,
      tags: parseTags(row.tags),
      importance: row.importance,
      enabled: !!row.enabled,
      created_at: row.created_at,
      updated_at: row.updated_at,
    }
  const spaceOf = (row, entries = []) =>
    row && {
      id: row.id,
      name: row.name,
      description: row.description,
      enabled: !!row.enabled,
      created_at: row.created_at,
      updated_at: row.updated_at,
      entries,
    }

  // ---- legacy memory.md migration ----
  function migrateLegacy() {
    if (!existsSync(memoryFile)) return
    const count = Number(db.prepare('SELECT COUNT(*) AS n FROM runtime_entries').get()?.n) || 0
    if (count > 0) return
    let raw = ''
    try {
      raw = readFileSync(memoryFile, 'utf8')
    } catch {
      return
    }
    const lines = raw
      .split(/\r?\n/)
      .map((line) => line.trim())
      .filter(Boolean)
    tx(() => {
      const insert = db.prepare(
        'INSERT INTO runtime_entries(id,text,importance,enabled,source,created_at,updated_at) VALUES(?,?,?,?,?,?,?)',
      )
      for (const line of lines) {
        const text = line
          .replace(/^-\s*\[\d{4}-\d{2}-\d{2}\]\s*/, '')
          .trim()
          .slice(0, 3000)
        if (!text) continue
        const now = at()
        insert.run(randomUUID(), text, 'medium', 1, 'legacy', now, now)
      }
    })
    try {
      if (existsSync(migratedFile)) rmSync(migratedFile, { force: true })
      renameSync(memoryFile, migratedFile)
    } catch {}
  }

  // ---- generated memory.md projection (backward compatibility) ----
  function projectionLines() {
    const rows = db
      .prepare(
        'SELECT id,text,created_at,updated_at FROM runtime_entries WHERE enabled=1 ORDER BY created_at ASC, rowid ASC',
      )
      .all()
    return rows.slice(-200).map((row) => {
      const date = String(row.created_at || row.updated_at || '').slice(0, 10) || '1970-01-01'
      return '- [' + date + '] ' + oneLine(row.text)
    })
  }
  function writeProjection() {
    try {
      const lines = projectionLines()
      const text = lines.length ? lines.join('\n') + '\n' : ''
      const tmp = memoryFile + '.' + randomUUID()
      writeFileSync(tmp, text, { flag: 'wx', mode: 0o600 })
      renameSync(tmp, memoryFile)
    } catch {}
  }

  // ---- settings ----
  function getSettings() {
    const rows = db.prepare('SELECT key,value FROM settings').all()
    const map = Object.fromEntries(rows.map((row) => [row.key, row.value]))
    const out = {}
    for (const [key, def] of Object.entries(SETTING_DEFS)) {
      const raw = map[key]
      if (def.type === 'bool') out[key] = raw === undefined ? def.value : raw === '1' || raw === 'true'
      else out[key] = raw === undefined ? def.value : Number(raw) || 0
    }
    return out
  }
  function updateSettings(patch) {
    check(patch && typeof patch === 'object' && !Array.isArray(patch), '设置格式不正确')
    const writes = []
    for (const [key, def] of Object.entries(SETTING_DEFS)) {
      if (!Object.hasOwn(patch, key) || patch[key] === undefined) continue
      const value = patch[key]
      if (def.type === 'bool') {
        let next
        if (typeof value === 'boolean') next = value
        else if (value === 0 || value === 1) next = value === 1
        else if (value === '0' || value === '1') next = value === '1'
        else check(false, '设置项 ' + key + ' 必须是布尔值')
        writes.push([key, next ? '1' : '0'])
      } else {
        const n = typeof value === 'number' ? value : Number(value)
        check(
          Number.isInteger(n) && n >= def.min && n <= def.max,
          '设置项 ' + key + ' 需要是 ' + def.min + ' 到 ' + def.max + ' 的整数',
        )
        writes.push([key, String(n)])
      }
    }
    if (writes.length) {
      const stmt = db.prepare(
        'INSERT INTO settings(key,value) VALUES(?,?) ON CONFLICT(key) DO UPDATE SET value=excluded.value',
      )
      tx(() => {
        for (const [key, value] of writes) stmt.run(key, value)
      })
    }
    return getSettings()
  }

  // ---- runtime entries ----
  const getRuntimeRow = (id) =>
    db.prepare('SELECT * FROM runtime_entries WHERE id=?').get(String(id ?? ''))
  function addRuntime(input = {}) {
    check(input && typeof input === 'object' && !Array.isArray(input), '参数格式不正确')
    const text = str(input.text, 3000, true)
    const importance = importanceOf(input.importance)
    const enabled = enabledOf(input.enabled)
    const source =
      input.source === undefined || input.source === null || input.source === ''
        ? 'manual'
        : str(input.source, 40) || 'manual'
    const id = randomUUID()
    const now = at()
    db.prepare(
      'INSERT INTO runtime_entries(id,text,importance,enabled,source,created_at,updated_at) VALUES(?,?,?,?,?,?,?)',
    ).run(id, text, importance, enabled ? 1 : 0, source, now, now)
    writeProjection()
    return runtimeOf(getRuntimeRow(id))
  }
  function updateRuntime(id, patch = {}) {
    const old = getRuntimeRow(id)
    if (!old) fail(404, '记忆条目不存在')
    check(patch && typeof patch === 'object' && !Array.isArray(patch), '参数格式不正确')
    const text =
      Object.hasOwn(patch, 'text') && patch.text !== undefined
        ? str(patch.text, 3000, true)
        : old.text
    const importance =
      Object.hasOwn(patch, 'importance') && patch.importance !== undefined
        ? importanceOf(patch.importance)
        : old.importance
    const enabled =
      Object.hasOwn(patch, 'enabled') && patch.enabled !== undefined
        ? enabledOf(patch.enabled)
        : !!old.enabled
    db.prepare(
      'UPDATE runtime_entries SET text=?, importance=?, enabled=?, updated_at=? WHERE id=?',
    ).run(text, importance, enabled ? 1 : 0, at(), old.id)
    writeProjection()
    return runtimeOf(getRuntimeRow(old.id))
  }
  function deleteRuntime(id) {
    const old = getRuntimeRow(id)
    if (!old) fail(404, '记忆条目不存在')
    db.prepare('DELETE FROM runtime_entries WHERE id=?').run(old.id)
    writeProjection()
    return { ok: true }
  }
  const runtimeCount = () => Number(db.prepare('SELECT COUNT(*) AS n FROM runtime_entries').get()?.n) || 0
  const runtimeText = () => (getSettings().runtime_enabled ? projectionLines().join('\n') : '')
  function hasRuntimeText(text) {
    const clean = oneLine(text).toLowerCase()
    if (!clean) return false
    return db
      .prepare('SELECT text FROM runtime_entries')
      .all()
      .some((row) => oneLine(row.text).toLowerCase() === clean)
  }
  function forgetRuntime(match) {
    const key = str(match, 400, true).trim().toLowerCase()
    const rows = db.prepare('SELECT id,text FROM runtime_entries').all()
    const ids = rows.filter((row) => String(row.text || '').toLowerCase().includes(key)).map((row) => row.id)
    if (ids.length) {
      tx(() => {
        const stmt = db.prepare('DELETE FROM runtime_entries WHERE id=?')
        for (const id of ids) stmt.run(id)
      })
      writeProjection()
    }
    return { removed: ids.length, entries: runtimeCount() }
  }

  // ---- project documents ----
  const getDocRow = (id) => db.prepare('SELECT * FROM documents WHERE id=?').get(String(id ?? ''))
  function validateDocFields(input, old) {
    const has = (key) => Object.hasOwn(input, key) && input[key] !== undefined
    const title = has('title') || !old ? str(input.title, 200, true) : old.title
    const summary = has('summary')
      ? input.summary === null
        ? ''
        : str(input.summary, 1000)
      : old
        ? old.summary
        : ''
    const tags = has('tags') ? tagsOf(input.tags) : old ? parseTags(old.tags) : []
    const body = has('body') || !old ? str(input.body, 200000, true) : old.body
    const importance = has('importance') ? importanceOf(input.importance) : old ? old.importance : 'medium'
    const enabled = has('enabled') ? enabledOf(input.enabled) : old ? !!old.enabled : true
    return { title, summary, tags, body, importance, enabled }
  }
  function trimRevisions(docId) {
    const rows = db
      .prepare('SELECT version FROM document_revisions WHERE doc_id=? ORDER BY version DESC')
      .all(docId)
    const del = db.prepare('DELETE FROM document_revisions WHERE doc_id=? AND version=?')
    for (const row of rows.slice(20)) del.run(docId, row.version)
  }
  function updateDocRow(old, fields) {
    return tx(() => {
      const now = at()
      db.prepare(
        'INSERT OR REPLACE INTO document_revisions(doc_id,version,title,summary,tags,body,created_at) VALUES(?,?,?,?,?,?,?)',
      ).run(
        old.id,
        old.version,
        old.title,
        old.summary,
        old.tags,
        old.body,
        old.updated_at || old.created_at || now,
      )
      db.prepare(
        'UPDATE documents SET title=?, summary=?, tags=?, body=?, importance=?, enabled=?, version=?, updated_at=? WHERE id=?',
      ).run(
        fields.title,
        fields.summary,
        JSON.stringify(fields.tags),
        fields.body,
        fields.importance,
        fields.enabled ? 1 : 0,
        old.version + 1,
        now,
        old.id,
      )
      trimRevisions(old.id)
      return docOf(getDocRow(old.id))
    })
  }
  function createDocument(input = {}) {
    check(input && typeof input === 'object' && !Array.isArray(input), '参数格式不正确')
    let old = null
    let requestedId = ''
    if (input.id !== undefined && input.id !== null && input.id !== '') {
      check(typeof input.id === 'string' && /^[A-Za-z0-9_-]{1,80}$/.test(input.id), '档案 ID 格式不正确')
      requestedId = input.id
      old = getDocRow(requestedId)
    }
    if (old) {
      const base =
        input.baseVersion === undefined || input.baseVersion === null || input.baseVersion === ''
          ? NaN
          : Number(input.baseVersion)
      if (!Number.isFinite(base) || Math.trunc(base) !== old.version)
        fail(409, '版本冲突，请刷新后重试')
      return updateDocRow(old, validateDocFields(input, old))
    }
    const fields = validateDocFields(input, null)
    const id = requestedId || randomUUID()
    const now = at()
    db.prepare(
      'INSERT INTO documents(id,title,summary,tags,body,importance,enabled,version,created_at,updated_at) VALUES(?,?,?,?,?,?,?,?,?,?)',
    ).run(
      id,
      fields.title,
      fields.summary,
      JSON.stringify(fields.tags),
      fields.body,
      fields.importance,
      fields.enabled ? 1 : 0,
      1,
      now,
      now,
    )
    return docOf(getDocRow(id))
  }
  function updateDocument(id, patch = {}, baseVersion) {
    const old = getDocRow(id)
    if (!old) fail(404, '项目档案不存在')
    if (baseVersion !== undefined && baseVersion !== null && baseVersion !== '') {
      const base = Number(baseVersion)
      if (!Number.isFinite(base) || Math.trunc(base) !== old.version)
        fail(409, '版本冲突，请刷新后重试')
    }
    check(patch && typeof patch === 'object' && !Array.isArray(patch), '参数格式不正确')
    return updateDocRow(old, validateDocFields(patch, old))
  }
  function getDocument(id) {
    const row = getDocRow(id)
    if (!row) fail(404, '项目档案不存在')
    const revisions = db
      .prepare('SELECT version,title,created_at FROM document_revisions WHERE doc_id=? ORDER BY version DESC')
      .all(row.id)
      .map((r) => ({ version: r.version, title: r.title, created_at: r.created_at }))
    return { document: docOf(row), revisions }
  }
  function deleteDocument(id) {
    const row = getDocRow(id)
    if (!row) fail(404, '项目档案不存在')
    tx(() => {
      db.prepare('DELETE FROM document_revisions WHERE doc_id=?').run(row.id)
      db.prepare('DELETE FROM documents WHERE id=?').run(row.id)
    })
    return { ok: true }
  }
  function restoreDocument(id, version) {
    const old = getDocRow(id)
    if (!old) fail(404, '项目档案不存在')
    const v = Number(version)
    check(Number.isInteger(v), '版本号无效')
    const rev = db
      .prepare('SELECT * FROM document_revisions WHERE doc_id=? AND version=?')
      .get(old.id, v)
    if (!rev) fail(404, '找不到该历史版本')
    return tx(() => {
      const now = at()
      db.prepare(
        'INSERT OR REPLACE INTO document_revisions(doc_id,version,title,summary,tags,body,created_at) VALUES(?,?,?,?,?,?,?)',
      ).run(
        old.id,
        old.version,
        old.title,
        old.summary,
        old.tags,
        old.body,
        old.updated_at || old.created_at || now,
      )
      db.prepare(
        'UPDATE documents SET title=?, summary=?, tags=?, body=?, version=?, updated_at=? WHERE id=?',
      ).run(rev.title, rev.summary, rev.tags, rev.body, old.version + 1, now, old.id)
      trimRevisions(old.id)
      return docOf(getDocRow(old.id))
    })
  }
  function listDocuments() {
    return db
      .prepare('SELECT * FROM documents ORDER BY updated_at DESC, rowid DESC')
      .all()
      .map(docMetaOf)
  }

  // ---- memory spaces + entries ----
  const getSpaceRow = (id) => db.prepare('SELECT * FROM spaces WHERE id=?').get(String(id ?? ''))
  const getEntryRow = (id) => db.prepare('SELECT * FROM space_entries WHERE id=?').get(String(id ?? ''))
  const spaceEntries = (spaceId) =>
    db
      .prepare('SELECT * FROM space_entries WHERE space_id=? ORDER BY updated_at DESC, rowid DESC')
      .all(spaceId)
      .map(entryOf)
  const spaceFull = (row) => (row ? spaceOf(row, spaceEntries(row.id)) : null)
  function createSpace(input = {}) {
    check(input && typeof input === 'object' && !Array.isArray(input), '参数格式不正确')
    const name = str(input.name, 100, true)
    const description =
      input.description === undefined || input.description === null ? '' : str(input.description, 1000)
    const enabled = enabledOf(input.enabled)
    const id = randomUUID()
    const now = at()
    db.prepare(
      'INSERT INTO spaces(id,name,description,enabled,created_at,updated_at) VALUES(?,?,?,?,?,?)',
    ).run(id, name, description, enabled ? 1 : 0, now, now)
    return spaceFull(getSpaceRow(id))
  }
  function updateSpace(id, patch = {}) {
    const old = getSpaceRow(id)
    if (!old) fail(404, '记忆空间不存在')
    check(patch && typeof patch === 'object' && !Array.isArray(patch), '参数格式不正确')
    const has = (key) => Object.hasOwn(patch, key) && patch[key] !== undefined
    const name = has('name') ? str(patch.name, 100, true) : old.name
    const description = has('description')
      ? patch.description === null
        ? ''
        : str(patch.description, 1000)
      : old.description
    const enabled = has('enabled') ? enabledOf(patch.enabled) : !!old.enabled
    db.prepare(
      'UPDATE spaces SET name=?, description=?, enabled=?, updated_at=? WHERE id=?',
    ).run(name, description, enabled ? 1 : 0, at(), old.id)
    return spaceFull(getSpaceRow(old.id))
  }
  function deleteSpace(id) {
    const old = getSpaceRow(id)
    if (!old) fail(404, '记忆空间不存在')
    tx(() => {
      db.prepare('DELETE FROM space_entries WHERE space_id=?').run(old.id)
      db.prepare('DELETE FROM spaces WHERE id=?').run(old.id)
    })
    return { ok: true }
  }
  function createSpaceEntry(spaceId, input = {}) {
    const space = getSpaceRow(spaceId)
    if (!space) fail(404, '记忆空间不存在')
    check(input && typeof input === 'object' && !Array.isArray(input), '参数格式不正确')
    const title = str(input.title, 200, true)
    const content = str(input.content, 20000, true)
    const tags = input.tags === undefined || input.tags === null ? [] : tagsOf(input.tags)
    const importance = importanceOf(input.importance)
    const enabled = enabledOf(input.enabled)
    const id = randomUUID()
    const now = at()
    db.prepare(
      'INSERT INTO space_entries(id,space_id,title,content,tags,importance,enabled,created_at,updated_at) VALUES(?,?,?,?,?,?,?,?,?)',
    ).run(id, space.id, title, content, JSON.stringify(tags), importance, enabled ? 1 : 0, now, now)
    return entryOf(getEntryRow(id))
  }
  function updateSpaceEntry(id, patch = {}) {
    const old = getEntryRow(id)
    if (!old) fail(404, '空间条目不存在')
    check(patch && typeof patch === 'object' && !Array.isArray(patch), '参数格式不正确')
    const has = (key) => Object.hasOwn(patch, key) && patch[key] !== undefined
    const title = has('title') ? str(patch.title, 200, true) : old.title
    const content = has('content') ? str(patch.content, 20000, true) : old.content
    const tags = has('tags') ? tagsOf(patch.tags) : parseTags(old.tags)
    const importance = has('importance') ? importanceOf(patch.importance) : old.importance
    const enabled = has('enabled') ? enabledOf(patch.enabled) : !!old.enabled
    db.prepare(
      'UPDATE space_entries SET title=?, content=?, tags=?, importance=?, enabled=?, updated_at=? WHERE id=?',
    ).run(title, content, JSON.stringify(tags), importance, enabled ? 1 : 0, at(), old.id)
    return entryOf(getEntryRow(old.id))
  }
  function deleteSpaceEntry(id) {
    const old = getEntryRow(id)
    if (!old) fail(404, '空间条目不存在')
    db.prepare('DELETE FROM space_entries WHERE id=?').run(old.id)
    return { ok: true }
  }

  // ---- state ----
  function getState() {
    const runtime = db
      .prepare('SELECT * FROM runtime_entries ORDER BY updated_at DESC, rowid DESC')
      .all()
      .map(runtimeOf)
    const documents = db
      .prepare('SELECT * FROM documents ORDER BY updated_at DESC, rowid DESC')
      .all()
      .map(docMetaOf)
    const spaces = db
      .prepare('SELECT * FROM spaces ORDER BY created_at ASC, rowid ASC')
      .all()
      .map(spaceFull)
    return { settings: getSettings(), runtime, documents, spaces }
  }

  // ---- keyword search (no embeddings / LLM) ----
  const norm = (value) => String(value || '').toLowerCase()
  const queryTerms = (q) =>
    norm(q)
      .split(/[\s,，。.;；、:：!！?？()（）[\]【】"'“”]+/)
      .filter(Boolean)
  function cjkBigrams(q) {
    const out = []
    const runs = String(q).match(/[\u3400-\u9fff]+/g) || []
    for (const run of runs) for (let i = 0; i < run.length - 1; i++) out.push(run.slice(i, i + 2))
    return [...new Set(out)]
  }
  function matchScore(query, title, body, tags = []) {
    const q = norm(query).trim()
    if (!q) return 0
    const t = norm(title)
    const b = norm(body)
    const tg = norm(tags.join(' '))
    let score = 0
    if (t.includes(q)) score += 16
    else if (b.includes(q)) score += 10
    else if (tg.includes(q)) score += 8
    const terms = queryTerms(q)
    for (const term of terms) {
      if (term === q) continue
      if (t.includes(term)) score += 6
      else if (b.includes(term)) score += 4
      else if (tg.includes(term)) score += 3
    }
    if (!score && terms.length <= 1) {
      const bigrams = cjkBigrams(q)
      if (bigrams.length > 1) {
        let hits = 0
        for (const bg of bigrams) if (t.includes(bg) || b.includes(bg) || tg.includes(bg)) hits++
        if (hits >= Math.max(2, Math.ceil(bigrams.length * 0.5))) score += hits * 2
      }
    }
    return score
  }
  function snippetOf(text, query, max = 200) {
    const raw = oneLine(text)
    if (raw.length <= max) return raw
    const lower = raw.toLowerCase()
    const q = norm(query).trim()
    let idx = q ? lower.indexOf(q) : -1
    if (idx < 0 && q)
      for (const term of queryTerms(q)) {
        const i = lower.indexOf(term)
        if (i >= 0) {
          idx = i
          break
        }
      }
    if (idx < 0) return raw.slice(0, max)
    const start = Math.max(0, idx - Math.floor(max / 3))
    return (
      (start > 0 ? '…' : '') +
      raw.slice(start, start + max) +
      (start + max < raw.length ? '…' : '')
    )
  }
  function docSnippet(doc, query) {
    const q = norm(query).trim()
    if (doc.summary) {
      if (!q) return snippetOf(doc.summary, query)
      const terms = queryTerms(q)
      const inSummary = norm(doc.summary).includes(q) || terms.some((t) => norm(doc.summary).includes(t))
      const inBody = norm(doc.body).includes(q) || terms.some((t) => norm(doc.body).includes(t))
      if (inSummary || !inBody) return snippetOf(doc.summary, query)
    }
    return snippetOf(doc.body, query)
  }
  function search({ query, scope = 'all' } = {}) {
    const rawQuery = query === undefined || query === null ? '' : String(query)
    const q = str(rawQuery, 400, true)
    const sc = String(scope === undefined || scope === null || scope === '' ? 'all' : scope)
      .trim()
      .toLowerCase()
    const kindScopes = {
      all: 'all',
      runtime: 'runtime',
      documents: 'documents',
      document: 'documents',
      docs: 'documents',
      spaces: 'spaces',
      space: 'spaces',
      space_entry: 'spaces',
      space_entries: 'spaces',
    }
    check(Object.hasOwn(kindScopes, sc), '检索范围只能是 all、runtime、documents 或 spaces')
    const scopeKey = kindScopes[sc]
    const settings = getSettings()
    const wantRuntime = (scopeKey === 'all' || scopeKey === 'runtime') && settings.runtime_enabled
    const wantDocs = (scopeKey === 'all' || scopeKey === 'documents') && settings.documents_enabled
    const wantSpaces = (scopeKey === 'all' || scopeKey === 'spaces') && settings.spaces_enabled
    const hits = []
    if (wantRuntime) {
      for (const row of db.prepare('SELECT * FROM runtime_entries WHERE enabled=1').all()) {
        const e = runtimeOf(row)
        const m = matchScore(q, '', e.text, [])
        if (!m) continue
        hits.push({
          score: m + (IMPORTANCE_WEIGHT[e.importance] || 0),
          kind: 'runtime',
          id: e.id,
          title: oneLine(e.text).slice(0, 60),
          snippet: snippetOf(e.text, q),
          importance: e.importance,
          updated_at: e.updated_at || '',
        })
      }
    }
    if (wantDocs) {
      for (const row of db.prepare('SELECT * FROM documents WHERE enabled=1').all()) {
        const d = docOf(row)
        const m = matchScore(q, d.title, d.summary + '\n' + d.body, d.tags)
        if (!m) continue
        hits.push({
          score: m + (IMPORTANCE_WEIGHT[d.importance] || 0),
          kind: 'document',
          id: d.id,
          title: d.title,
          snippet: docSnippet(d, q),
          importance: d.importance,
          updated_at: d.updated_at || '',
        })
      }
    }
    if (wantSpaces) {
      const rows = db
        .prepare(
          'SELECT e.* FROM space_entries e JOIN spaces s ON s.id=e.space_id WHERE e.enabled=1 AND s.enabled=1',
        )
        .all()
      for (const row of rows) {
        const e = entryOf(row)
        const m = matchScore(q, e.title, e.content, e.tags)
        if (!m) continue
        hits.push({
          score: m + (IMPORTANCE_WEIGHT[e.importance] || 0),
          kind: 'space_entry',
          id: e.id,
          title: e.title,
          snippet: snippetOf(e.content, q),
          importance: e.importance,
          spaceId: e.space_id,
          updated_at: e.updated_at || '',
        })
      }
    }
    hits.sort(
      (a, b) =>
        b.score - a.score || String(b.updated_at || '').localeCompare(String(a.updated_at || '')),
    )
    return hits.slice(0, 20).map(({ score: _score, updated_at: _updated_at, ...rest }) => rest)
  }

  // ---- full read (respects module + entry switches) ----
  function read(kind, id) {
    const rawKind = String(kind ?? '').trim().toLowerCase()
    const k =
      rawKind === 'runtime'
        ? 'runtime'
        : ['document', 'docs', 'doc'].includes(rawKind)
          ? 'document'
          : ['space_entry', 'space-entry', 'entry'].includes(rawKind)
            ? 'space_entry'
            : ''
    check(k, '记忆类型只能是 runtime、document 或 space_entry')
    check(id !== undefined && id !== null && String(id).trim(), '缺少记忆 ID')
    const settings = getSettings()
    if (k === 'runtime') {
      check(settings.runtime_enabled, '运行时记忆总开关已关闭')
      const row = getRuntimeRow(id)
      if (!row) fail(404, '找不到对应的运行时记忆')
      check(!!row.enabled, '该运行时记忆已停用')
      return { kind: 'runtime', ...runtimeOf(row) }
    }
    if (k === 'document') {
      check(settings.documents_enabled, '项目档案总开关已关闭')
      const row = getDocRow(id)
      if (!row) fail(404, '找不到对应的项目档案')
      const d = docOf(row)
      check(d.enabled, '该档案已停用')
      return { kind: 'document', ...d }
    }
    check(settings.spaces_enabled, '记忆空间总开关已关闭')
    const row = getEntryRow(id)
    if (!row) fail(404, '找不到对应的记忆空间条目')
    const e = entryOf(row)
    check(e.enabled, '该空间条目已停用')
    const space = getSpaceRow(row.space_id)
    if (!space) fail(404, '找不到对应的记忆空间条目')
    check(!!space.enabled, '所属记忆空间已停用')
    return { kind: 'space_entry', ...e, spaceName: space.name }
  }

  // ---- per-turn context (runtime injection + auto recall) ----
  function buildContext({ query } = {}) {
    const settings = getSettings()
    const sections = []
    const refs = []
    if (settings.runtime_enabled) {
      const rows = db
        .prepare('SELECT * FROM runtime_entries WHERE enabled=1')
        .all()
        .map(runtimeOf)
      rows.sort(
        (a, b) =>
          (IMPORTANCE_RANK[a.importance] ?? 1) - (IMPORTANCE_RANK[b.importance] ?? 1) ||
          String(b.updated_at || '').localeCompare(String(a.updated_at || '')) ||
          String(b.created_at || '').localeCompare(String(a.created_at || '')),
      )
      const budget = Math.max(0, Number(settings.runtime_budget_chars) || 0)
      const lines = []
      let used = 0
      for (const e of rows) {
        const text = oneLine(e.text)
        if (!text) continue
        const cost = text.length + 8
        if (used + cost > budget) break
        lines.push('- [' + (IMPORTANCE_LABEL[e.importance] || '中') + '] ' + text)
        used += cost
        refs.push({
          kind: 'runtime',
          id: e.id,
          title: text.slice(0, 60),
          action: 'injected',
          importance: e.importance,
        })
      }
      if (lines.length)
        sections.push(
          '## 运行时记忆（长期有效；与当前用户要求冲突时以当前要求为准）\n' + lines.join('\n'),
        )
    }
    const q = typeof query === 'string' ? query.trim() : ''
    if (settings.auto_recall_enabled && q) {
      const maxItems = Math.max(0, Number(settings.recall_max_items) || 0)
      const budget = Math.max(0, Number(settings.recall_budget_chars) || 0)
      if (maxItems > 0 && budget > 0) {
        const hits = search({ query: q, scope: 'all' })
          .filter((hit) => hit.kind === 'document' || hit.kind === 'space_entry')
          .slice(0, maxItems)
        const lines = []
        let used = 0
        for (const hit of hits) {
          const label = hit.kind === 'document' ? '档案' : '记忆空间'
          const summary = oneLine(hit.snippet).slice(0, 200)
          const line =
            '- [' + label + ' id=' + hit.id + '] ' + hit.title + (summary ? '：' + summary : '')
          const cost = line.length + 1
          if (used + cost > budget) break
          lines.push(line)
          used += cost
          refs.push({
            kind: hit.kind,
            id: hit.id,
            title: hit.title,
            action: 'recalled',
            importance: hit.importance,
            ...(hit.spaceId ? { spaceId: hit.spaceId } : {}),
          })
        }
        if (lines.length)
          sections.push(
            '## 可能相关的项目档案 / 记忆空间（需要全文时用 memory_read）\n' + lines.join('\n'),
          )
      }
    }
    if (!sections.length) return { prompt: '', refs: [] }
    return { prompt: sections.join('\n\n'), refs }
  }

  // ---- save target (used by chat tools and save-turn endpoint) ----
  function saveTarget(input = {}) {
    check(input && typeof input === 'object' && !Array.isArray(input), '参数格式不正确')
    const target = String(input.target ?? '').trim().toLowerCase()
    check(['runtime', 'document', 'space'].includes(target), '保存位置只能是 runtime、document 或 space')
    check(typeof input.text === 'string' && input.text.trim(), '请填写要保存的内容')
    const importance = importanceOf(input.importance)
    const enabled = enabledOf(input.enabled === undefined ? true : input.enabled)
    const source =
      input.source === undefined || input.source === null || input.source === ''
        ? 'chat'
        : str(input.source, 40) || 'chat'
    const fallbackTitle = titleFromText(input.text)
    const title =
      input.title === undefined || input.title === null ? '' : String(input.title).trim()
    const settings = getSettings()
    if (target === 'runtime') {
      const item = addRuntime({ text: input.text, importance, enabled, source })
      const warning = settings.runtime_enabled
        ? ''
        : '运行时记忆总开关已关闭，内容已保存但暂不注入'
      return {
        target,
        kind: 'runtime',
        id: item.id,
        title: titleFromText(item.text),
        importance: item.importance,
        enabled: item.enabled,
        message: TARGET_MESSAGES.runtime,
        ...(warning ? { warning } : {}),
      }
    }
    if (target === 'document') {
      const doc = createDocument({
        title: title || fallbackTitle,
        body: input.text,
        summary: '',
        tags: input.tags,
        importance,
        enabled,
      })
      const warning = settings.documents_enabled
        ? ''
        : '项目档案总开关已关闭，内容已保存但暂不参与检索'
      return {
        target,
        kind: 'document',
        id: doc.id,
        title: doc.title,
        importance: doc.importance,
        enabled: doc.enabled,
        version: doc.version,
        message: TARGET_MESSAGES.document,
        ...(warning ? { warning } : {}),
      }
    }
    const spaceId = typeof input.spaceId === 'string' ? input.spaceId.trim() : ''
    check(spaceId, '存入记忆空间需要指定 spaceId')
    const space = getSpaceRow(spaceId)
    if (!space) fail(404, '记忆空间不存在')
    const entry = createSpaceEntry(spaceId, {
      title: title || fallbackTitle,
      content: input.text,
      tags: input.tags,
      importance,
      enabled,
    })
    const warning = !settings.spaces_enabled
      ? '记忆空间总开关已关闭，内容已保存但暂不参与检索'
      : !space.enabled
        ? '该记忆空间已停用，内容已保存但暂不参与检索'
        : ''
    return {
      target,
      kind: 'space_entry',
      id: entry.id,
      title: entry.title,
      importance: entry.importance,
      enabled: entry.enabled,
      spaceId,
      message: TARGET_MESSAGES.space,
      ...(warning ? { warning } : {}),
    }
  }

  migrateLegacy()

  return {
    getState,
    getSettings,
    updateSettings,
    addRuntime,
    updateRuntime,
    deleteRuntime,
    runtimeCount,
    runtimeText,
    hasRuntimeText,
    forgetRuntime,
    createDocument,
    getDocument,
    updateDocument,
    deleteDocument,
    restoreDocument,
    listDocuments,
    createSpace,
    updateSpace,
    deleteSpace,
    createSpaceEntry,
    updateSpaceEntry,
    deleteSpaceEntry,
    search,
    read,
    buildContext,
    saveTarget,
    projectMemoryFile: writeProjection,
    memoryFile,
    close: () => {
      try {
        db.close()
      } catch {}
    },
  }
}

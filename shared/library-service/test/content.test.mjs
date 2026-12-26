import { test, before, after, beforeEach } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { createService } from '../server.mjs'

const ADMIN = 'admin-token-for-content-tests'
const SERVICE = 'service-token-for-content-tests'

const tempDirs = []
function makeTempDir() {
  const dir = mkdtempSync(join(tmpdir(), 'library-content-test-'))
  tempDirs.push(dir)
  return dir
}

async function start(opts = {}) {
  const dataDir = opts.dataDir ?? makeTempDir()
  const service = createService({
    dataDir,
    adminToken: ADMIN,
    serviceToken: SERVICE,
    logger: { error() {} },
    ...opts,
  })
  const bound = await service.listen(0, '127.0.0.1')
  return { service, url: bound.url, dataDir }
}

let svc
let base

before(async () => {
  const started = await start()
  svc = started.service
  base = started.url
})

after(async () => {
  await svc?.close()
  for (const dir of tempDirs) rmSync(dir, { recursive: true, force: true })
})

beforeEach(() => {
  svc.db.exec('DELETE FROM items; DELETE FROM products;')
})

function call(path, { method = 'GET', token, serviceToken, actor, body, rawBody, headers = {} } = {}) {
  const h = { ...headers }
  if (token) h.Authorization = `Bearer ${token}`
  if (serviceToken) h['X-Suance-Service'] = serviceToken
  if (actor) h['X-Suance-User'] = actor
  let payload
  if (rawBody !== undefined) payload = rawBody
  else if (body !== undefined) {
    payload = JSON.stringify(body)
    h['Content-Type'] = 'application/json'
  }
  return fetch(base + path, { method, headers: h, body: payload })
}

const servicePost = (path, body, actor) =>
  call(path, { method: 'POST', serviceToken: SERVICE, actor, body })

const source = (overrides = {}) => ({
  title: '带正文的资料',
  edition: '2026 版',
  url: 'https://example.com/md-source',
  excerpt: '短摘要',
  date: '2026-12-20',
  hash: 'h1',
  tags: ['算力'],
  product: 'ascend950dt',
  ...overrides,
})

const MD = [
  '# 带正文的资料',
  '',
  '> 来源：https://example.com/md-source',
  '> 抓取/归档时间：2026-12-20',
  '',
  '## 关键数据表',
  '',
  '| 项目 | 数值 |',
  '|---|---|',
  '| 价格 | 12 元 |',
  '',
  '- 原文摘录：“保留 Markdown 空白与缩进”',
  '  - 缩进行',
  '',
  '待核：口径说明。',
  '',
].join('\n')

test('content_md: create, metadata-only list/read, includeContent, preserve on omit, clear on empty string', async () => {
  const created = await servicePost(
    '/v1/items',
    source({ id: 'md-1', content: MD }),
    'alice',
  )
  assert.equal(created.status, 200)
  const item = await created.json()
  assert.equal(item.version, 1)
  assert.equal(item.has_content, true)
  assert.equal(item.content_chars, MD.length)
  assert.equal('content' in item, false, 'write response stays metadata-only')

  // Single read: metadata by default, full content only with includeContent=1.
  const meta = await (await call('/v1/items/md-1', { serviceToken: SERVICE })).json()
  assert.equal(meta.has_content, true)
  assert.equal(meta.content_chars, MD.length)
  assert.equal('content' in meta, false)
  const full = await (
    await call('/v1/items/md-1?includeContent=1', { serviceToken: SERVICE })
  ).json()
  assert.equal(full.content, MD, 'Markdown whitespace/newlines preserved exactly')
  assert.equal(full.has_content, true)
  assert.equal(full.content_chars, MD.length)

  // List excludes content by default, includes metadata.
  const list = await (await call('/v1/items', { serviceToken: SERVICE })).json()
  assert.equal(list.total, 1)
  assert.equal(list.items[0].has_content, true)
  assert.equal(list.items[0].content_chars, MD.length)
  assert.equal('content' in list.items[0], false)
  const listFull = await (
    await call('/v1/items?includeContent=1', { serviceToken: SERVICE })
  ).json()
  assert.equal(listFull.items[0].content, MD)

  // Admin read follows the same flag.
  const adminMeta = await (await call('/admin/items/md-1', { token: ADMIN })).json()
  assert.equal('content' in adminMeta, false)
  const adminFull = await (
    await call('/admin/items/md-1?includeContent=1', { token: ADMIN })
  ).json()
  assert.equal(adminFull.content, MD)

  // Update without `content` preserves the stored Markdown.
  const updated = await (
    await servicePost(
      '/v1/items',
      source({ id: 'md-1', title: '改标题不丢正文', baseVersion: 1 }),
      'bob',
    )
  ).json()
  assert.equal(updated.version, 2)
  assert.equal(updated.title, '改标题不丢正文')
  assert.equal(updated.has_content, true)
  assert.equal(updated.content_chars, MD.length)
  assert.equal(
    (await (await call('/v1/items/md-1?includeContent=1', { serviceToken: SERVICE })).json())
      .content,
    MD,
  )

  // URL lookup (no id) with omitted content also preserves it.
  const byUrl = await (
    await servicePost(
      '/v1/items',
      source({ url: 'https://example.com/md-source', title: '按 URL 更新', excerpt: '新摘要' }),
      'carol',
    )
  ).json()
  assert.equal(byUrl.id, 'md-1')
  assert.equal(byUrl.version, 3)
  assert.equal(byUrl.has_content, true)
  assert.equal(
    (await (await call('/v1/items/md-1?includeContent=1', { serviceToken: SERVICE })).json())
      .content,
    MD,
  )

  // Explicit content replaces the stored Markdown.
  const replaced = await (
    await servicePost(
      '/v1/items',
      source({ id: 'md-1', content: '# 第二版\n\n新的正文。', baseVersion: 3 }),
      'dave',
    )
  ).json()
  assert.equal(replaced.version, 4)
  assert.equal(replaced.content_chars, '# 第二版\n\n新的正文。'.length)
  assert.equal(
    (await (await call('/v1/items/md-1?includeContent=1', { serviceToken: SERVICE })).json())
      .content,
    '# 第二版\n\n新的正文。',
  )

  // Explicit empty string clears content.
  const cleared = await (
    await servicePost('/v1/items', source({ id: 'md-1', content: '', baseVersion: 4 }), 'erin')
  ).json()
  assert.equal(cleared.version, 5)
  assert.equal(cleared.has_content, false)
  assert.equal(cleared.content_chars, 0)
  const clearedFull = await (
    await call('/v1/items/md-1?includeContent=1', { serviceToken: SERVICE })
  ).json()
  assert.equal(clearedFull.content, '')
  assert.equal(clearedFull.has_content, false)

  // Re-add content, then soft delete: versions snapshot content and metadata.
  await servicePost('/v1/items', source({ id: 'md-1', content: '# 第四版\n\n软删除前正文' }), 'frank')
  const del = await call('/v1/items/md-1', {
    method: 'DELETE',
    serviceToken: SERVICE,
    actor: 'grace',
  })
  assert.equal(del.status, 200)

  const versionsMeta = await (
    await call('/admin/items/md-1/versions', { token: ADMIN })
  ).json()
  assert.equal(versionsMeta.versions.length, 7)
  assert.equal('content' in versionsMeta.versions[0], false)
  assert.equal(versionsMeta.versions[0].actor, 'grace')
  assert.equal(versionsMeta.versions[0].has_content, true)
  assert.equal(versionsMeta.versions[0].content_chars, '# 第四版\n\n软删除前正文'.length)
  const v1 = versionsMeta.versions.find((v) => v.version === 1)
  assert.equal(v1.has_content, true)
  assert.equal(v1.content_chars, MD.length)
  const v5 = versionsMeta.versions.find((v) => v.version === 5)
  assert.equal(v5.has_content, false)
  assert.equal(v5.content_chars, 0)

  const versionsFull = await (
    await call('/admin/items/md-1/versions?includeContent=1', { token: ADMIN })
  ).json()
  assert.equal(versionsFull.versions[0].content, '# 第四版\n\n软删除前正文')
  assert.equal(versionsFull.versions.find((v) => v.version === 1).content, MD)
  assert.equal(versionsFull.versions.find((v) => v.version === 5).content, '')

  // Re-saving the hidden URL without content keeps the body and restores visibility.
  const restored = await (
    await servicePost('/v1/items', source({ url: 'https://example.com/md-source', title: '恢复' }), 'heidi')
  ).json()
  assert.equal(restored.id, 'md-1')
  assert.equal(restored.hidden, false)
  assert.equal(restored.version, 8)
  assert.equal(restored.has_content, true)
  assert.equal(
    (await (await call('/v1/items/md-1?includeContent=1', { serviceToken: SERVICE })).json())
      .content,
    '# 第四版\n\n软删除前正文',
  )
})

test('search matches full content only, keeps list results metadata-only', async () => {
  await servicePost(
    '/v1/items',
    source({
      id: 'content-hit',
      title: '通用标题甲',
      url: 'https://example.com/hit',
      excerpt: '通用摘要甲',
      tags: ['通用'],
      content: '# 通用正文\n\n这里有唯一内容词 ZEPHYR-TOKEN-42 以及 **Markdown 强调**。',
    }),
    'alice',
  )
  await servicePost(
    '/v1/items',
    source({
      id: 'content-miss',
      title: '通用标题乙',
      url: 'https://example.com/miss',
      excerpt: '通用摘要乙',
      tags: ['通用'],
      content: '# 另一份正文\n\n没有那个词。',
    }),
    'alice',
  )

  const search = async (q) =>
    (await call('/v1/items?query=' + encodeURIComponent(q), { serviceToken: SERVICE }).then((r) =>
      r.json(),
    ))

  const hit = await search('zephyr-token-42')
  assert.equal(hit.total, 1)
  assert.equal(hit.items[0].id, 'content-hit')
  assert.equal(hit.items[0].has_content, true)
  assert.equal(hit.items[0].content_chars > 0, true)
  assert.equal('content' in hit.items[0], false, 'search results still exclude content')

  const hitFull = await call(
    '/v1/items?query=' + encodeURIComponent('zephyr-token-42') + '&includeContent=1',
    { serviceToken: SERVICE },
  ).then((r) => r.json())
  assert.match(hitFull.items[0].content, /ZEPHYR-TOKEN-42/)

  assert.equal((await search('markdown 强调')).total, 1)
  assert.equal((await search('通用标题乙')).items[0].id, 'content-miss')
  assert.equal((await search('does-not-exist-anywhere')).total, 0)
})

test('admin import stores content, overwrite preserves on omitted content and replaces on new content', async () => {
  const first = await call('/admin/items/import', {
    method: 'POST',
    token: ADMIN,
    body: {
      items: [
        source({
          id: 'imp-md',
          url: 'https://example.com/imp-md',
          content: '# 导入正文\n\n导入唯一词 IMPORTOKEN-7',
        }),
      ],
    },
  })
  assert.equal(first.status, 200)
  assert.deepEqual(await first.json(), { ok: true, inserted: 1, updated: 0, skipped: 0 })

  const full = await (
    await call('/v1/items/imp-md?includeContent=1', { serviceToken: SERVICE })
  ).json()
  assert.equal(full.content, '# 导入正文\n\n导入唯一词 IMPORTOKEN-7')
  assert.equal(full.has_content, true)

  // Overwrite without content preserves the existing body.
  const metaOnly = await call('/admin/items/import', {
    method: 'POST',
    token: ADMIN,
    body: {
      items: [source({ id: 'imp-md', url: 'https://example.com/imp-md', title: '仅改标题' })],
      overwrite: true,
    },
  })
  assert.equal(metaOnly.status, 200)
  const preserved = await (
    await call('/v1/items/imp-md?includeContent=1', { serviceToken: SERVICE })
  ).json()
  assert.equal(preserved.title, '仅改标题')
  assert.equal(preserved.version, 2)
  assert.equal(preserved.content, '# 导入正文\n\n导入唯一词 IMPORTOKEN-7')

  // Overwrite with explicit content replaces it.
  await call('/admin/items/import', {
    method: 'POST',
    token: ADMIN,
    body: {
      items: [
        source({
          id: 'imp-md',
          url: 'https://example.com/imp-md',
          content: '# 导入替换版',
        }),
      ],
      overwrite: true,
    },
  })
  const replaced = await (
    await call('/v1/items/imp-md?includeContent=1', { serviceToken: SERVICE })
  ).json()
  assert.equal(replaced.content, '# 导入替换版')
  assert.equal(replaced.content_chars, '# 导入替换版'.length)
})

test('content validation: type, 200000-char limit and near-limit request body', async () => {
  const bad = async (body, status = 400) => {
    const res = await call('/admin/items', {
      method: 'POST',
      token: ADMIN,
      body: source({ id: 'bad-content', url: 'https://example.com/bad-content', ...body }),
    })
    assert.equal(res.status, status, JSON.stringify(body).slice(0, 120))
    const data = await res.json()
    if (status >= 400) assert.equal(typeof data.error, 'string')
    return data
  }

  const nonString = await bad({ content: 123 })
  assert.match(nonString.error, /content must be a string/)
  const tooLong = await bad({ content: 'x'.repeat(200001) })
  assert.match(tooLong.error, /content exceeds 200000/)

  const boundary = await bad({ content: 'x'.repeat(200000) }, 200)
  assert.equal(boundary.has_content, true)
  assert.equal(boundary.content_chars, 200000)

  // Multibyte Markdown near the char limit still fits the raised 2 MiB body cap.
  const big = '数'.repeat(200000)
  const res = await servicePost(
    '/v1/items',
    source({
      id: 'big-md',
      title: '大正文',
      url: 'https://example.com/big-md',
      excerpt: '摘'.repeat(20000),
      content: big,
    }),
    'alice',
  )
  assert.equal(res.status, 200)
  const saved = await res.json()
  assert.equal(saved.content_chars, 200000)
  const full = await (
    await call('/v1/items/big-md?includeContent=1', { serviceToken: SERVICE })
  ).json()
  assert.equal(full.content.length, 200000)

  // > 2 MiB is still rejected with 413.
  const tooBig = await call('/admin/items', {
    method: 'POST',
    token: ADMIN,
    rawBody: JSON.stringify({
      title: 'too big',
      url: 'https://example.com/too-big',
      excerpt: 'x',
      content: 'a'.repeat(2 * 1024 * 1024 + 1024),
    }),
    headers: { 'Content-Type': 'application/json' },
  })
  assert.equal(tooBig.status, 413)
})

test('v2 database migrates in place to v3 and gains content_md columns and metadata', async () => {
  const dir = makeTempDir()
  const db = new DatabaseSync(join(dir, 'library.db'))
  db.exec(`
    PRAGMA user_version = 2;
    CREATE TABLE items (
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
      product TEXT NOT NULL DEFAULT ''
    );
    CREATE TABLE item_versions (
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
      PRIMARY KEY (item_id, version),
      FOREIGN KEY (item_id) REFERENCES items(id) ON DELETE CASCADE
    );
    CREATE INDEX idx_items_updated ON items(updated_at DESC);
    CREATE INDEX idx_item_versions_item ON item_versions(item_id);
    INSERT INTO items (id, title, edition, url, excerpt, date, hash, tags, version, published, created_at, updated_at, updated_by, created_by, hidden, product)
      VALUES ('v2-1', '旧版条目', 'v2', 'https://example.com/v2', '旧摘要', '2025-01-01', 'h', '[]', 1, 1, '2025-01-01T00:00:00.000Z', '2025-01-01T00:00:00.000Z', 'alice', 'alice', 0, '');
    INSERT INTO item_versions (item_id, version, title, edition, url, excerpt, date, hash, tags, published, actor, created_at, product)
      VALUES ('v2-1', 1, '旧版条目', 'v2', 'https://example.com/v2', '旧摘要', '2025-01-01', 'h', '[]', 1, 'alice', '2025-01-01T00:00:00.000Z', '');
  `)
  db.close()

  const migrated = await start({ dataDir: dir })
  try {
    assert.equal(migrated.service.db.prepare('PRAGMA user_version').get().user_version, 3)
    const itemCols = migrated.service.db
      .prepare('PRAGMA table_info(items)')
      .all()
      .map((r) => r.name)
    const versionCols = migrated.service.db
      .prepare('PRAGMA table_info(item_versions)')
      .all()
      .map((r) => r.name)
    assert.ok(itemCols.includes('content_md'))
    assert.ok(versionCols.includes('content_md'))

    const legacy = await (
      await fetch(migrated.url + '/v1/items/v2-1?includeContent=1', {
        headers: { 'X-Suance-Service': SERVICE },
      })
    ).json()
    assert.equal(legacy.content, '')
    assert.equal(legacy.has_content, false)
    assert.equal(legacy.content_chars, 0)
    assert.equal(legacy.updated_by, 'alice')

    const updated = await fetch(migrated.url + '/v1/items', {
      method: 'POST',
      headers: {
        'X-Suance-Service': SERVICE,
        'X-Suance-User': 'bob',
        'Content-Type': 'application/json',
      },
      body: JSON.stringify(source({ id: 'v2-1', url: 'https://example.com/v2', content: '# 迁移后正文' })),
    })
    assert.equal(updated.status, 200)
    const saved = await updated.json()
    assert.equal(saved.version, 2)
    assert.equal(saved.has_content, true)
    assert.equal(saved.content_chars, '# 迁移后正文'.length)

    const full = await (
      await fetch(migrated.url + '/v1/items/v2-1?includeContent=1', {
        headers: { 'X-Suance-Service': SERVICE },
      })
    ).json()
    assert.equal(full.content, '# 迁移后正文')

    const versions = await (
      await fetch(migrated.url + '/admin/items/v2-1/versions?includeContent=1', {
        headers: { Authorization: 'Bearer ' + ADMIN },
      })
    ).json()
    assert.equal(versions.versions[0].version, 2)
    assert.equal(versions.versions[0].content, '# 迁移后正文')
    assert.equal(versions.versions[0].has_content, true)
    assert.equal(versions.versions[1].version, 1)
    assert.equal(versions.versions[1].content, '')
    assert.equal(versions.versions[1].has_content, false)
  } finally {
    await migrated.service.close()
  }
})

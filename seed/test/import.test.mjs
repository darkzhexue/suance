import { test } from 'node:test'
import assert from 'node:assert/strict'
import { DatabaseSync } from 'node:sqlite'
import { spawn } from 'node:child_process'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { importLegacy, parseArgs } from '../import-legacy.mjs'
import { createService as createLibrary } from '../../shared/library-service/server.mjs'
import { createService as createDocs } from '../../shared/docs-service/server.mjs'

const ADMIN = 'seed-admin-token'
const SERVICE = 'seed-service-token'
const SCRIPT = fileURLToPath(new URL('../import-legacy.mjs', import.meta.url))

const DOC_UUID = '11111111-1111-4111-8111-111111111111'
const SRC_UUID = '22222222-2222-4222-8222-222222222222'

const DOC_1 = {
  id: DOC_UUID,
  title: '共享方案 汇报',
  body: '# 汇报\n共享方案正文内容',
  type: '汇报演示',
  deal: 'deal-alpha',
  format: 'pptx',
  version: 3,
  updated: '2026-12-20T08:00:00.000Z',
}
const DOC_2 = {
  id: 'doc-two',
  title: 'Word 草稿',
  body: '第二份正文 SECRET_BODY_2',
  type: 'Word 方案',
  deal: '',
  format: 'docx',
  version: 1,
  updated: '2026-12-21T08:00:00.000Z',
}
const SRC_1 = {
  id: SRC_UUID,
  title: 'Huawei FusionServer 价格页',
  url: 'https://e.huawei.com/cn/products/servers',
  excerpt: 'FusionServer 2280 报价参考',
  hash: 'abc123',
  date: '2026-12-20',
  edition: '2026版',
  product: 'FusionServer',
  version: 1,
  updated: '2026-12-20T08:00:00.000Z',
}
const SRC_2 = {
  id: 'src-two',
  title: 'Independent server review',
  url: 'https://news.example.com/review',
  excerpt: 'Benchmark results for rack servers',
  hash: 'def456',
  date: '2026-12-21',
  edition: '',
  product: '',
  version: 1,
  updated: '2026-12-21T08:00:00.000Z',
}

const row = (space, kind, id, body) => ({
  space,
  kind,
  id,
  body: typeof body === 'string' ? body : JSON.stringify(body),
})

function baseRows() {
  return [
    row('real', 'docs', DOC_UUID, DOC_1),
    row('real', 'docs', 'doc-two', DOC_2),
    row('demo', 'docs', 'demo-doc', { id: 'demo-doc', title: '演示文档', body: 'demo body' }),
    row('real', 'revisions', 'rev-1', { doc: DOC_UUID, snapshot: { ...DOC_1, version: 2 } }),
    row('real', 'sources', SRC_UUID, SRC_1),
    row('real', 'sources', 'src-two', SRC_2),
    row('real', 'conversations', 'conv-1', { title: '对话' }),
  ]
}

function writeHub(path, rows) {
  const db = new DatabaseSync(path)
  try {
    db.exec(
      'CREATE TABLE items(space TEXT,kind TEXT,id TEXT,body TEXT,PRIMARY KEY(space,kind,id))',
    )
    const insert = db.prepare('INSERT INTO items VALUES (?, ?, ?, ?)')
    for (const entry of rows) insert.run(entry.space, entry.kind, entry.id, entry.body)
  } finally {
    db.close()
  }
}

function updateHubRow(path, entry) {
  const db = new DatabaseSync(path)
  try {
    db.prepare(
      'INSERT INTO items(space,kind,id,body) VALUES (?,?,?,?) ON CONFLICT(space,kind,id) DO UPDATE SET body = excluded.body',
    ).run(entry.space, entry.kind, entry.id, entry.body)
  } finally {
    db.close()
  }
}

async function setup(rows = baseRows()) {
  const root = mkdtempSync(join(tmpdir(), 'suance-seed-test-'))
  const hub = join(root, 'hub.db')
  writeHub(hub, rows)
  const library = createLibrary({
    dataDir: join(root, 'library-data'),
    adminToken: ADMIN,
    serviceToken: SERVICE,
    logger: { error() {} },
  })
  const docs = createDocs({
    dataDir: join(root, 'docs-data'),
    adminToken: ADMIN,
    serviceToken: SERVICE,
    logger: { error() {} },
  })
  const libBound = await library.listen(0, '127.0.0.1')
  const docsBound = await docs.listen(0, '127.0.0.1')
  const cleanup = async () => {
    await library.close()
    await docs.close()
    rmSync(root, { recursive: true, force: true })
  }
  return {
    root,
    hub,
    library,
    docs,
    libraryUrl: libBound.url,
    docsUrl: docsBound.url,
    cleanup,
  }
}

async function getJson(url, headers = {}) {
  const res = await fetch(url, { headers })
  return { status: res.status, data: await res.json() }
}

const libHeaders = { 'X-Suance-Service': SERVICE }
const adminHeaders = { Authorization: `Bearer ${ADMIN}` }

// Async spawn (not spawnSync) so the parent's in-process test servers can still respond.
function runCli(args, env = {}) {
  return new Promise((resolvePromise) => {
    const child = spawn(process.execPath, [SCRIPT, ...args], {
      env: { ...process.env, ...env },
      stdio: ['ignore', 'pipe', 'pipe'],
    })
    let stdout = ''
    let stderr = ''
    child.stdout.setEncoding('utf8')
    child.stderr.setEncoding('utf8')
    child.stdout.on('data', (chunk) => {
      stdout += chunk
    })
    child.stderr.on('data', (chunk) => {
      stderr += chunk
    })
    const timer = setTimeout(() => child.kill(), 30000)
    child.on('error', (err) => {
      clearTimeout(timer)
      resolvePromise({ status: null, signal: null, stdout, stderr: stderr + String(err?.message || err) })
    })
    child.on('close', (code, signal) => {
      clearTimeout(timer)
      resolvePromise({ status: code, signal, stdout, stderr })
    })
  })
}

test('imports legacy docs and sources, is searchable, and re-running is idempotent', async () => {
  const env = await setup()
  try {
    const opts = { hub: env.hub, libraryUrl: env.libraryUrl, docsUrl: env.docsUrl, adminToken: ADMIN }

    const dry = await importLegacy({ ...opts, dryRun: true })
    assert.equal(dry.dryRun, true)
    assert.deepEqual(dry.docs, { imported: 2, skipped: 0, failed: 0 })
    assert.deepEqual(dry.sources, { imported: 2, skipped: 0, failed: 0 })
    assert.equal(dry.revisionsSkipped, 1)
    assert.deepEqual(dry.failures, [])

    // Dry-run wrote nothing.
    assert.equal((await getJson(`${env.libraryUrl}/healthz`)).data.items, 0)
    assert.equal((await getJson(`${env.docsUrl}/healthz`)).data.docs, 0)

    const summary = await importLegacy(opts)
    assert.equal(summary.dryRun, false)
    assert.deepEqual(summary.docs, { imported: 2, skipped: 0, failed: 0 })
    assert.deepEqual(summary.sources, { imported: 2, skipped: 0, failed: 0 })
    assert.equal(summary.revisionsSkipped, 1)
    assert.deepEqual(summary.failures, [])

    assert.deepEqual((await getJson(`${env.libraryUrl}/healthz`)).data, {
      ok: true,
      service: 'library-service',
      items: 2,
    })
    assert.deepEqual((await getJson(`${env.docsUrl}/healthz`)).data, {
      ok: true,
      service: 'docs-service',
      docs: 2,
    })

    // Docs: deterministic legacy- ids, latest body, defaults, shared flags.
    const docsList = await getJson(`${env.docsUrl}/v1/docs?includeBody=1`, libHeaders)
    assert.equal(docsList.status, 200)
    assert.equal(docsList.data.total, 2)
    const docsById = Object.fromEntries(docsList.data.items.map((item) => [item.id, item]))
    const doc1 = docsById[`legacy-${DOC_UUID}`]
    assert.ok(doc1, 'legacy UUID doc imported with legacy- prefix')
    assert.equal(doc1.title, DOC_1.title)
    assert.equal(doc1.body, DOC_1.body)
    assert.equal(doc1.type, '汇报演示')
    assert.equal(doc1.format, 'pptx')
    assert.equal(doc1.deal, 'deal-alpha')
    assert.equal(doc1.version, 1)
    assert.equal(doc1.shared, true)
    assert.equal(doc1.readOnly, true)
    const doc2 = docsById['legacy-doc-two']
    assert.ok(doc2, 'non-UUID legacy id imported deterministically')
    assert.equal(doc2.title, DOC_2.title)
    assert.equal(doc2.body, DOC_2.body)
    assert.equal(doc2.type, 'Word 方案')
    assert.equal(doc2.format, 'docx')
    assert.equal(doc2.deal, '')
    assert.equal(doc2.version, 1)

    const docVersions = await getJson(
      `${env.docsUrl}/admin/docs/${encodeURIComponent(`legacy-${DOC_UUID}`)}/versions`,
      adminHeaders,
    )
    assert.equal(docVersions.status, 200)
    assert.equal(docVersions.data.total, 1)

    // Sources: mapped fields, product -> tags, searchable by title/excerpt/url/tag/domain.
    const itemsList = await getJson(`${env.libraryUrl}/v1/items`, libHeaders)
    assert.equal(itemsList.status, 200)
    assert.equal(itemsList.data.total, 2)
    const itemsById = Object.fromEntries(itemsList.data.items.map((item) => [item.id, item]))
    const src1 = itemsById[`legacy-${SRC_UUID}`]
    assert.ok(src1)
    assert.equal(src1.title, SRC_1.title)
    assert.equal(src1.url, SRC_1.url)
    assert.equal(src1.excerpt, SRC_1.excerpt)
    assert.equal(src1.edition, SRC_1.edition)
    assert.equal(src1.date, SRC_1.date)
    assert.equal(src1.hash, SRC_1.hash)
    assert.deepEqual(src1.tags, ['FusionServer'])
    assert.equal(src1.version, 1)
    assert.equal(src1.published, true)
    const src2 = itemsById['legacy-src-two']
    assert.ok(src2)
    assert.deepEqual(src2.tags, [])
    assert.equal(src2.edition, '')
    assert.equal(src2.date, '2026-12-21')

    const search = async (query) =>
      (await getJson(`${env.libraryUrl}/v1/items?${query}`, libHeaders)).data
    assert.deepEqual(
      (await search('query=fusion')).items.map((x) => x.id),
      [`legacy-${SRC_UUID}`],
    )
    assert.deepEqual(
      (await search('query=BENCHMARK')).items.map((x) => x.id),
      ['legacy-src-two'],
    )
    assert.deepEqual(
      (await search('query=' + encodeURIComponent('报价'))).items.map((x) => x.id),
      [`legacy-${SRC_UUID}`],
    )
    assert.deepEqual(
      (await search('domain=example.com')).items.map((x) => x.id),
      ['legacy-src-two'],
    )
    assert.equal((await search('query=no-such-thing')).total, 0)

    // Second run: everything identical -> skipped, no version bumps.
    const again = await importLegacy(opts)
    assert.deepEqual(again.docs, { imported: 0, skipped: 2, failed: 0 })
    assert.deepEqual(again.sources, { imported: 0, skipped: 2, failed: 0 })
    assert.equal(again.revisionsSkipped, 1)
    assert.deepEqual(again.failures, [])

    const docVersionsAgain = await getJson(
      `${env.docsUrl}/admin/docs/${encodeURIComponent(`legacy-${DOC_UUID}`)}/versions`,
      adminHeaders,
    )
    assert.equal(docVersionsAgain.data.total, 1)
    const itemAgain = await getJson(`${env.libraryUrl}/v1/items/legacy-${SRC_UUID}`, libHeaders)
    assert.equal(itemAgain.data.version, 1)
    assert.equal((await getJson(`${env.libraryUrl}/healthz`)).data.items, 2)
    assert.equal((await getJson(`${env.docsUrl}/healthz`)).data.docs, 2)
  } finally {
    await env.cleanup()
  }
})

test('changed legacy rows create new shared versions; unchanged rows are skipped', async () => {
  const env = await setup()
  try {
    const opts = { hub: env.hub, libraryUrl: env.libraryUrl, docsUrl: env.docsUrl, adminToken: ADMIN }
    await importLegacy(opts)

    const updatedDoc = { ...DOC_1, body: '# 汇报\n修订后的共享方案正文', version: 4 }
    const updatedSrc = { ...SRC_1, excerpt: '更新后的报价参考', version: 2 }
    updateHubRow(env.hub, row('real', 'docs', DOC_UUID, updatedDoc))
    updateHubRow(env.hub, row('real', 'sources', SRC_UUID, updatedSrc))

    const summary = await importLegacy(opts)
    assert.deepEqual(summary.docs, { imported: 1, skipped: 1, failed: 0 })
    assert.deepEqual(summary.sources, { imported: 1, skipped: 1, failed: 0 })

    const docId = `legacy-${DOC_UUID}`
    const versions = await getJson(
      `${env.docsUrl}/admin/docs/${encodeURIComponent(docId)}/versions`,
      adminHeaders,
    )
    assert.equal(versions.data.current_version, 2)
    assert.equal(versions.data.total, 2)
    assert.equal(versions.data.versions[0].version, 2)
    assert.equal(versions.data.versions[0].body, updatedDoc.body)
    assert.equal(versions.data.versions[1].version, 1)
    assert.equal(versions.data.versions[1].body, DOC_1.body)

    const doc = await getJson(`${env.docsUrl}/v1/docs/${encodeURIComponent(docId)}`, libHeaders)
    assert.equal(doc.data.version, 2)
    assert.equal(doc.data.body, updatedDoc.body)

    const untouched = await getJson(`${env.docsUrl}/v1/docs/legacy-doc-two`, libHeaders)
    assert.equal(untouched.data.version, 1)

    const itemId = `legacy-${SRC_UUID}`
    const item = await getJson(`${env.libraryUrl}/v1/items/${itemId}`, libHeaders)
    assert.equal(item.data.version, 2)
    assert.equal(item.data.excerpt, updatedSrc.excerpt)
    const itemVersions = await getJson(`${env.libraryUrl}/admin/items/${itemId}/versions`, adminHeaders)
    assert.equal(itemVersions.data.versions.length, 2)
    assert.equal(itemVersions.data.versions[0].version, 2)
    assert.equal(itemVersions.data.versions[1].excerpt, SRC_1.excerpt)

    assert.equal((await getJson(`${env.libraryUrl}/healthz`)).data.items, 2)
    assert.equal((await getJson(`${env.docsUrl}/healthz`)).data.docs, 2)
  } finally {
    await env.cleanup()
  }
})

test('dry-run reports pending changes without writing them', async () => {
  const env = await setup()
  try {
    const opts = { hub: env.hub, libraryUrl: env.libraryUrl, docsUrl: env.docsUrl, adminToken: ADMIN }
    await importLegacy(opts)

    updateHubRow(env.hub, row('real', 'docs', DOC_UUID, { ...DOC_1, title: '待更新标题' }))
    const dry = await importLegacy({ ...opts, dryRun: true })
    assert.deepEqual(dry.docs, { imported: 1, skipped: 1, failed: 0 })
    assert.deepEqual(dry.sources, { imported: 0, skipped: 2, failed: 0 })

    const doc = await getJson(`${env.docsUrl}/v1/docs/legacy-${DOC_UUID}`, libHeaders)
    assert.equal(doc.data.title, DOC_1.title)
    assert.equal(doc.data.version, 1)

    const real = await importLegacy(opts)
    assert.deepEqual(real.docs, { imported: 1, skipped: 1, failed: 0 })
    const after = await getJson(`${env.docsUrl}/v1/docs/legacy-${DOC_UUID}`, libHeaders)
    assert.equal(after.data.title, '待更新标题')
    assert.equal(after.data.version, 2)
  } finally {
    await env.cleanup()
  }
})

test('invalid legacy rows are counted as failed without leaking content', async () => {
  const rows = [
    ...baseRows(),
    row('real', 'docs', 'bad-doc-json', '{"title":"SECRET_LEAK_MARKER", '),
    row('real', 'docs', 'empty-body-doc', { id: 'empty-body-doc', title: '空正文', body: '   ' }),
    row('real', 'sources', 'bad-src-url', {
      id: 'bad-src-url',
      title: 'SECRET_LEAK_MARKER',
      url: 'ftp://bad.example.com/x',
      excerpt: 'SECRET_LEAK_MARKER',
    }),
    row('real', 'sources', 'no-title-src', { id: 'no-title-src', title: '', url: 'https://ok.example.com' }),
  ]
  const env = await setup(rows)
  try {
    const opts = { hub: env.hub, libraryUrl: env.libraryUrl, docsUrl: env.docsUrl, adminToken: ADMIN }
    const summary = await importLegacy(opts)
    assert.deepEqual(summary.docs, { imported: 2, skipped: 0, failed: 2 })
    assert.deepEqual(summary.sources, { imported: 2, skipped: 0, failed: 2 })
    assert.equal(summary.failures.length, 4)
    const joined = summary.failures.join('\n')
    assert.match(joined, /docs bad-doc-json: invalid JSON body/)
    assert.match(joined, /docs empty-body-doc: missing body/)
    assert.match(joined, /sources bad-src-url: url must be a valid http\(s\) URL/)
    assert.match(joined, /sources no-title-src: missing title/)
    assert.ok(!joined.includes('SECRET_LEAK_MARKER'), 'failure details must not leak content')

    // Valid rows were still imported.
    assert.equal((await getJson(`${env.libraryUrl}/healthz`)).data.items, 2)
    assert.equal((await getJson(`${env.docsUrl}/healthz`)).data.docs, 2)

    // CLI exits non-zero when any row fails and prints counts without content.
    const cli = await runCli([
      '--hub',
      env.hub,
      '--library-url',
      env.libraryUrl,
      '--docs-url',
      env.docsUrl,
      '--token',
      ADMIN,
    ])
    assert.equal(cli.status, 1, cli.stderr)
    assert.match(cli.stdout, /docs: imported 0, skipped 2, failed 2/)
    assert.match(cli.stdout, /sources: imported 0, skipped 2, failed 2/)
    assert.match(cli.stderr, /FAILED docs bad-doc-json: invalid JSON body/)
    assert.ok(!cli.stdout.includes('SECRET_LEAK_MARKER'))
    assert.ok(!cli.stderr.includes('SECRET_LEAK_MARKER'))
  } finally {
    await env.cleanup()
  }
})

test('wrong admin token fails all rows and leaves services untouched', async () => {
  const env = await setup()
  try {
    const summary = await importLegacy({
      hub: env.hub,
      libraryUrl: env.libraryUrl,
      docsUrl: env.docsUrl,
      adminToken: 'wrong-token',
    })
    assert.deepEqual(summary.docs, { imported: 0, skipped: 0, failed: 2 })
    assert.deepEqual(summary.sources, { imported: 0, skipped: 0, failed: 2 })
    assert.ok(summary.failures.every((line) => line.includes('HTTP 401')))
    assert.equal((await getJson(`${env.libraryUrl}/healthz`)).data.items, 0)
    assert.equal((await getJson(`${env.docsUrl}/healthz`)).data.docs, 0)
  } finally {
    await env.cleanup()
  }
})

test('deterministic ids for unsafe originals, empty excerpt fallback, ignored spaces/kinds', async () => {
  const rows = [
    row('real', 'docs', 'weird/id?with spaces', {
      id: 'weird/id?with spaces',
      title: '非安全 ID 文档',
      body: '正文',
    }),
    row('real', 'sources', 'src-no-excerpt', {
      id: 'src-no-excerpt',
      title: 'No excerpt source',
      url: 'https://example.org/x',
      excerpt: '',
    }),
    row('demo', 'sources', 'demo-src', {
      id: 'demo-src',
      title: 'Demo source',
      url: 'https://demo.example.com',
      excerpt: 'demo',
    }),
    row('real', 'deals', 'deal-1', { id: 'deal-1', title: '商机' }),
  ]
  const env = await setup(rows)
  try {
    const opts = { hub: env.hub, libraryUrl: env.libraryUrl, docsUrl: env.docsUrl, adminToken: ADMIN }
    const summary = await importLegacy(opts)
    assert.deepEqual(summary.docs, { imported: 1, skipped: 0, failed: 0 })
    assert.deepEqual(summary.sources, { imported: 1, skipped: 0, failed: 0 })
    assert.equal(summary.revisionsSkipped, 0)

    const docs = await getJson(`${env.docsUrl}/v1/docs`, libHeaders)
    assert.equal(docs.data.total, 1)
    const doc = docs.data.items[0]
    assert.match(doc.id, /^legacy-[0-9a-f]{24}$/)
    assert.equal(doc.title, '非安全 ID 文档')
    assert.equal(doc.type, '工作稿')
    assert.equal(doc.format, 'docx')
    assert.equal(doc.deal, '')

    const items = await getJson(`${env.libraryUrl}/v1/items`, libHeaders)
    assert.equal(items.data.total, 1)
    const item = items.data.items[0]
    assert.equal(item.id, 'legacy-src-no-excerpt')
    assert.equal(item.excerpt, 'No excerpt source')
    assert.deepEqual(item.tags, [])

    // Re-run uses the same deterministic id and skips.
    const again = await importLegacy(opts)
    assert.deepEqual(again.docs, { imported: 0, skipped: 1, failed: 0 })
    assert.deepEqual(again.sources, { imported: 0, skipped: 1, failed: 0 })
  } finally {
    await env.cleanup()
  }
})

test('CLI smoke test: dry-run, import, idempotent re-run, env token, help, usage errors', async () => {
  const env = await setup()
  try {
    const baseArgs = [
      '--hub',
      env.hub,
      '--library-url',
      env.libraryUrl,
      '--docs-url',
      env.docsUrl,
    ]

    const help = await runCli(['--help'], { ADMIN_TOKEN: '' })
    assert.equal(help.status, 0)
    assert.match(help.stdout, /Usage: node seed\/import-legacy\.mjs/)

    const missingHub = await runCli([], { ADMIN_TOKEN: '' })
    assert.equal(missingHub.status, 2)
    assert.match(missingHub.stderr, /--hub/)

    const missingToken = await runCli(baseArgs, { ADMIN_TOKEN: '' })
    assert.equal(missingToken.status, 2)
    assert.match(missingToken.stderr, /admin token/)

    const dry = await runCli([...baseArgs, '--token', ADMIN, '--dry-run'])
    assert.equal(dry.status, 0, dry.stderr)
    assert.match(dry.stdout, /dry-run/)
    assert.match(dry.stdout, /docs: would import 2, skipped 0, failed 0/)
    assert.match(dry.stdout, /sources: would import 2, skipped 0, failed 0/)
    assert.match(dry.stdout, /legacy revisions skipped: 1/)
    assert.equal((await getJson(`${env.libraryUrl}/healthz`)).data.items, 0)
    assert.equal((await getJson(`${env.docsUrl}/healthz`)).data.docs, 0)

    // Admin token from ADMIN_TOKEN env instead of --token.
    const first = await runCli(baseArgs, { ADMIN_TOKEN: ADMIN })
    assert.equal(first.status, 0, first.stderr)
    assert.match(first.stdout, /docs: imported 2, skipped 0, failed 0/)
    assert.match(first.stdout, /sources: imported 2, skipped 0, failed 0/)
    assert.equal((await getJson(`${env.libraryUrl}/healthz`)).data.items, 2)
    assert.equal((await getJson(`${env.docsUrl}/healthz`)).data.docs, 2)

    const second = await runCli([...baseArgs, '--token', ADMIN])
    assert.equal(second.status, 0, second.stderr)
    assert.match(second.stdout, /docs: imported 0, skipped 2, failed 0/)
    assert.match(second.stdout, /sources: imported 0, skipped 2, failed 0/)
    assert.equal((await getJson(`${env.libraryUrl}/healthz`)).data.items, 2)
    assert.equal((await getJson(`${env.docsUrl}/healthz`)).data.docs, 2)
  } finally {
    await env.cleanup()
  }
})

test('parseArgs handles flags, --flag=value forms, env fallback, and errors', () => {
  assert.deepEqual(
    parseArgs(
      [
        '--hub',
        'legacy.db',
        '--library-url=http://library:4101',
        '--docs-url',
        'http://docs:4102/',
        '--dry-run',
      ],
      { ADMIN_TOKEN: 'from-env' },
    ),
    {
      hub: 'legacy.db',
      libraryUrl: 'http://library:4101',
      docsUrl: 'http://docs:4102/',
      adminToken: 'from-env',
      dryRun: true,
      help: false,
    },
  )

  assert.equal(parseArgs(['--token=abc'], {}).adminToken, 'abc')
  assert.equal(parseArgs(['--admin-token=xyz'], {}).adminToken, 'xyz')
  assert.equal(parseArgs(['--hub=a.db'], {}).hub, 'a.db')
  assert.equal(parseArgs([], {}).libraryUrl, 'http://127.0.0.1:4101')
  assert.equal(parseArgs([], {}).docsUrl, 'http://127.0.0.1:4102')
  assert.equal(parseArgs(['-h'], {}).help, true)
  assert.throws(() => parseArgs(['--nope'], {}), /unknown argument/)
  assert.throws(() => parseArgs(['--hub'], {}), /missing value/)
  assert.throws(() => parseArgs(['stray'], {}), /unexpected argument/)
})

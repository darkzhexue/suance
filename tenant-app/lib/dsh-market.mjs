// DSH Market catalog integration.
// Data source: the community dsh-plugin-catalog package, the same catalog the
// dshmarket plugin ships (https://awesome-dsh-plugin.com). The catalog is read
// once from node_modules and compacted in memory so the market page can search
// and sort thousands of plugins without shipping a 22 MB JSON to the browser.
import { readFileSync } from 'node:fs'
import { createRequire } from 'node:module'

const require = createRequire(import.meta.url)

let cached = null

function build() {
  const file = require.resolve('dsh-plugin-catalog/plugins.json')
  const raw = JSON.parse(readFileSync(file, 'utf8'))
  const cats = Object.entries(raw.categories || {})
    .map(([id, text]) => ({
      id,
      zh: text?.zh || text?.en || id,
      en: text?.en || text?.zh || id,
      count: 0,
    }))
  const byId = new Map(cats.map((c) => [c.id, c]))
  const plugins = []
  for (const p of raw.plugins || []) {
    if (!p || typeof p.name !== 'string') continue
    const category = typeof p.category === 'string' && p.category ? p.category : 'tools'
    if (byId.has(category)) byId.get(category).count++
    plugins.push({
      name: p.name,
      npm: typeof p.npm === 'string' ? p.npm : '',
      owner: typeof p.owner === 'string' ? p.owner : '',
      url: typeof p.url === 'string' ? p.url : '',
      page: typeof p.page === 'string' ? p.page : '',
      category,
      zh: (p.description && p.description.zh) || '',
      en: (p.description && p.description.en) || '',
      version: typeof p.version === 'string' ? p.version : '',
      stars: Number(p.stars) || 0,
      downloads: Number(p.downloads) || 0,
      added: typeof p.added === 'string' ? p.added : '',
      install:
        typeof p.install === 'string' && p.install
          ? p.install
          : p.npm
            ? 'dsh plugin --profile web add ' + p.npm
            : '',
      tarball: typeof p.tarball === 'string' ? p.tarball : '',
      icon: typeof p.icon === 'string' ? p.icon : '',
      screenshots: Array.isArray(p.screenshots) ? p.screenshots.slice(0, 4) : [],
      capabilities: Array.isArray(p.capabilities) ? p.capabilities.slice(0, 8) : [],
      risky: Boolean(p.risky),
    })
  }
  const categories = cats.filter((c) => c.count > 0).sort((a, b) => b.count - a.count)
  const catMap = new Map(categories.map((c) => [c.id, c]))
  cached = {
    meta: {
      title: 'DSH Market',
      catalog: raw.name || 'awesome-dsh-plugin',
      site: raw.url || 'https://awesome-dsh-plugin.com',
      updated: raw.updated || '',
      count: plugins.length,
    },
    categories,
    plugins,
    catMap,
  }
  return cached
}

export function dshMarketMeta() {
  const { meta, categories } = build()
  return { meta, categories }
}

const SORTERS = {
  popular: (a, b) => b.downloads - a.downloads || b.stars - a.stars || a.name.localeCompare(b.name),
  stars: (a, b) => b.stars - a.stars || b.downloads - a.downloads || a.name.localeCompare(b.name),
  newest: (a, b) => String(b.added).localeCompare(String(a.added)) || b.downloads - a.downloads,
  name: (a, b) => a.name.localeCompare(b.name),
}

function card(p, catMap) {
  const c = catMap.get(p.category)
  return {
    name: p.name,
    npm: p.npm,
    owner: p.owner,
    category: p.category,
    categoryZh: c?.zh || p.category,
    zh: p.zh,
    en: p.en,
    version: p.version,
    stars: p.stars,
    downloads: p.downloads,
    added: p.added,
    install: p.install,
    url: p.url,
    risky: p.risky,
  }
}

export function dshMarketSearch(params = {}) {
  const { meta, categories, plugins, catMap } = build()
  const q = String(params.q || '').trim().toLowerCase().slice(0, 120)
  const category = String(params.category || '').trim()
  const sort = Object.hasOwn(SORTERS, params.sort) ? params.sort : 'popular'
  let rows = plugins
  if (category) rows = rows.filter((p) => p.category === category)
  if (q) {
    const terms = q.split(/\s+/).filter(Boolean).slice(0, 6)
    rows = rows.filter((p) => {
      const hay = (p.name + ' ' + p.npm + ' ' + p.owner + ' ' + p.zh + ' ' + p.en).toLowerCase()
      return terms.every((t) => hay.includes(t))
    })
  }
  rows = [...rows].sort(SORTERS[sort])
  const limit = Math.min(48, Math.max(1, Math.floor(Number(params.limit)) || 24))
  const pages = Math.max(1, Math.ceil(rows.length / limit))
  const page = Math.min(pages, Math.max(1, Math.floor(Number(params.page)) || 1))
  const items = rows.slice((page - 1) * limit, page * limit).map((p) => card(p, catMap))
  return { meta, categories, total: rows.length, page, pages, limit, sort, q, category, items }
}

export function dshMarketPlugin(name) {
  const { plugins, catMap } = build()
  const key = String(name || '').trim().toLowerCase()
  if (!key) return null
  const p = plugins.find((x) => x.name.toLowerCase() === key || x.npm.toLowerCase() === key)
  if (!p) return null
  return {
    ...card(p, catMap),
    page: p.page,
    tarball: p.tarball,
    screenshots: p.screenshots,
    capabilities: p.capabilities,
  }
}

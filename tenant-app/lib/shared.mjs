// Optional feed from shared library/docs/products services.
// Missing URLs disable the feed; failures leave the app running with empty lists.
// When productsUrl + libraryUrl are both configured the feed becomes collaborative:
// sources and products are editable shared data (writes go back to library-service).
export const SHARED_READONLY = '共享内容只读，请复制为自己的草稿'
export const isSharedId = (id) => String(id ?? '').startsWith('shared:')

const TTL = 10000
const TIMEOUT = 4000
const text = (x) => (x == null ? '' : typeof x === 'string' ? x : String(x))

const listOf = (payload, key) => {
  if (Array.isArray(payload)) return payload
  if (payload && typeof payload === 'object') {
    for (const field of [key, 'items', 'data', 'results']) {
      if (Array.isArray(payload[field])) return payload[field]
      if (payload[field] && typeof payload[field] === 'object') {
        if (Array.isArray(payload[field][key])) return payload[field][key]
        if (Array.isArray(payload[field].items)) return payload[field].items
      }
    }
  }
  return null
}

const sourceOf = (raw, index) => {
  const sharedId = raw?.id ?? raw?.url ?? index
  return {
    id: 'shared:src:' + sharedId,
    sharedId,
    shared: true,
    readOnly: true,
    title: text(raw?.title),
    url: text(raw?.url),
    edition: text(raw?.edition),
    excerpt: text(raw?.excerpt),
    date: text(raw?.date),
    hash: text(raw?.hash),
    tags: Array.isArray(raw?.tags)
      ? raw.tags.map(text)
      : typeof raw?.tags === 'string'
        ? raw.tags.split(',').map((x) => x.trim()).filter(Boolean)
        : [],
    has_content: raw?.has_content === true || !!raw?.content,
    content_chars: Number(raw?.content_chars ?? raw?.content?.length ?? 0),
  }
}

const docOf = (raw, index) => {
  const sharedId = raw?.id ?? index
  return {
    id: 'shared:doc:' + sharedId,
    sharedId,
    shared: true,
    readOnly: true,
    title: text(raw?.title),
    type: text(raw?.type),
    format: text(raw?.format),
    deal: text(raw?.deal),
    version: raw?.version ?? 1,
    updated: text(raw?.updated),
    created: text(raw?.created),
    body: text(raw?.body ?? raw?.content),
  }
}

const productOf = (raw) => {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null
  return {
    ...raw,
    id: text(raw.id),
    name: text(raw.name),
    version: raw.version ?? 1,
    hidden: raw.hidden === true,
    updated_by: text(raw.updated_by),
    updated_at: text(raw.updated_at),
  }
}

const endpoints = (base, kind) => {
  let path
  try {
    path = new URL(base).pathname
  } catch {
    return []
  }
  if (path && path !== '/') return [base]
  return [base, base + '/' + kind, base + '/api/' + kind]
}

/** Resolve the library items endpoint; base URLs without /v1/items get it appended. */
const itemsEndpointOf = (base) => {
  const clean = String(base || '').replace(/\/+$/, '')
  if (!clean) return ''
  try {
    const pathname = new URL(clean).pathname.replace(/\/+$/, '')
    if (pathname.endsWith('/v1/items') || pathname.endsWith('/items')) return clean
  } catch {
    return clean + '/v1/items'
  }
  return clean + '/v1/items'
}

export function createSharedFeed({
  libraryUrl = '',
  docsUrl = '',
  productsUrl = '',
  serviceToken = '',
  ttl = TTL,
  timeout = TIMEOUT,
  log = console,
} = {}) {
  const library = String(libraryUrl || '').trim().replace(/\/+$/, '')
  const docsService = String(docsUrl || '').trim().replace(/\/+$/, '')
  const productsService = String(productsUrl || '').trim().replace(/\/+$/, '')
  const token = String(serviceToken || '')
  const collaborative = Boolean(productsService && library)
  const itemsEndpoint = library ? itemsEndpointOf(library) : ''
  const enabled = Boolean(library || docsService || productsService)
  let sources = [],
    docs = [],
    products = [],
    loadedAt = 0,
    inflight = null,
    warned = false
  const warn = (errors) => {
    if (warned || !errors.length) return
    warned = true
    try {
      log.warn?.('[shared] unavailable: ' + errors.join('; '))
    } catch {}
  }

  const authHeaders = () => ({
    Accept: 'application/json',
    ...(token ? { 'X-Suance-Service': token } : {}),
  })

  async function fetchJsonList(url, kind) {
    let res
    try {
      res = await fetch(url, {
        headers: authHeaders(),
        signal: AbortSignal.timeout(timeout),
      })
    } catch (error) {
      throw error
    }
    if (!res.ok) throw Error('HTTP ' + res.status)
    let payload
    try {
      payload = await res.json()
    } catch (error) {
      throw error
    }
    const list = listOf(payload, kind)
    if (list) return list
    throw Error('unexpected response')
  }

  async function fetchList(base, kind) {
    let lastError
    for (const url of endpoints(base, kind)) {
      let res
      try {
        res = await fetch(url, {
          headers: authHeaders(),
          signal: AbortSignal.timeout(timeout),
        })
      } catch (error) {
        lastError = error
        break
      }
      if (!res.ok) {
        lastError = Error('HTTP ' + res.status)
        continue
      }
      let payload
      try {
        payload = await res.json()
      } catch (error) {
        lastError = error
        continue
      }
      const list = listOf(payload, kind)
      if (list) return list
      lastError = Error('unexpected response')
    }
    throw lastError || Error('no endpoint')
  }

  async function load() {
    const tasks = [],
      errors = []
    if (library)
      tasks.push(
        (collaborative ? fetchJsonList(itemsEndpoint, 'sources') : fetchList(library, 'sources'))
          .then((list) => {
            sources = list
              .filter((x) => x && typeof x === 'object')
              .map((raw, i) => {
                const item = sourceOf(raw, i)
                if (!collaborative) return item
                // In collaborative mode shared rows are editable; keep version metadata.
                return {
                  ...item,
                  readOnly: false,
                  version: raw.version ?? 1,
                  updated_by: text(raw.updated_by),
                  created_by: text(raw.created_by),
                  updated_at: text(raw.updated_at),
                  product: text(raw.product),
                  hidden: raw.hidden === true,
                }
              })
          })
          .catch((error) => {
            sources = []
            errors.push('library: ' + (error?.message || error))
          }),
      )
    if (docsService)
      tasks.push(
        fetchList(docsService, 'docs')
          .then((list) => {
            docs = list.filter((x) => x && typeof x === 'object').map(docOf)
          })
          .catch((error) => {
            docs = []
            errors.push('docs: ' + (error?.message || error))
          }),
      )
    if (productsService)
      tasks.push(
        fetchList(productsService, 'products')
          .then((list) => {
            products = list
              .filter((x) => x && typeof x === 'object')
              .map(productOf)
              .filter(Boolean)
          })
          .catch((error) => {
            products = []
            errors.push('products: ' + (error?.message || error))
          }),
      )
    await Promise.all(tasks)
    if (errors.length) warn(errors)
    else warned = false
  }

  const current = () =>
    productsService ? { sources, docs, products } : { sources, docs }

  function refresh() {
    if (!enabled) return Promise.resolve(current())
    if (!inflight) {
      inflight = load()
        .catch(() => {})
        .finally(() => {
          loadedAt = Date.now()
          inflight = null
        })
    }
    return inflight.then(current)
  }

  async function ensureFresh() {
    if (!enabled) return current()
    if (inflight) return inflight.then(current)
    if (!loadedAt || Date.now() - loadedAt >= ttl) return refresh()
    return current()
  }

  async function send(method, url, actor, body) {
    const headers = {
      ...authHeaders(),
      'X-Suance-User': String(actor || 'local')
        .replace(/[\u0000-\u001f\u007f]/g, '')
        .trim()
        .slice(0, 100) || 'local',
    }
    let payload
    if (body !== undefined) {
      payload = JSON.stringify(body)
      headers['Content-Type'] = 'application/json'
    }
    let res
    try {
      res = await fetch(url, {
        method,
        headers,
        body: payload,
        signal: AbortSignal.timeout(timeout),
      })
    } catch (error) {
      const err = new Error('共享资料库连接失败：' + (error?.message || error))
      err.status = 0
      throw err
    }
    let data = null
    try {
      data = await res.json()
    } catch {}
    if (!res.ok) {
      const message =
        data && typeof data === 'object' && typeof data.error === 'string'
          ? data.error
          : 'HTTP ' + res.status
      const err = new Error(message)
      err.status = res.status
      if (data && typeof data === 'object') err.data = data
      throw err
    }
    return data
  }

  async function writeSource(actor, payload) {
    if (!itemsEndpoint) throw new Error('共享资料库未配置')
    return send('POST', itemsEndpoint, actor, payload)
  }

  /** Read one shared source; includes the full Markdown `content` by default. */
  async function readSource(id, { includeContent = true } = {}) {
    if (!itemsEndpoint) throw new Error('共享资料库未配置')
    const key = String(id ?? '').trim()
    if (!key) throw new Error('资料 ID 无效')
    const url =
      itemsEndpoint + '/' + encodeURIComponent(key) + (includeContent ? '?includeContent=1' : '')
    return send('GET', url, '', undefined)
  }

  /** Full-text search over shared sources (title/excerpt/url/tags/content). Metadata only. */
  async function searchSources(query, { limit = 8 } = {}) {
    if (!itemsEndpoint) throw new Error('共享资料库未配置')
    const q = String(query ?? '').trim()
    if (!q) return []
    const params = new URLSearchParams({ query: q, limit: String(limit) })
    const data = await send('GET', itemsEndpoint + '?' + params.toString(), '', undefined)
    const list = listOf(data, 'sources') || []
    return list.filter((x) => x && typeof x === 'object')
  }

  async function deleteSource(actor, id, baseVersion) {
    if (!itemsEndpoint) throw new Error('共享资料库未配置')
    const body = baseVersion === undefined || baseVersion === null ? undefined : { baseVersion }
    return send('DELETE', itemsEndpoint + '/' + encodeURIComponent(id), actor, body)
  }

  async function writeProduct(actor, product, baseVersion) {
    if (!productsService) throw new Error('公共产品库未配置')
    const body = { ...product }
    if (baseVersion !== undefined) body.baseVersion = baseVersion
    return send('POST', productsService, actor, body)
  }

  async function deleteProduct(actor, id, baseVersion) {
    if (!productsService) throw new Error('公共产品库未配置')
    const body = baseVersion === undefined || baseVersion === null ? undefined : { baseVersion }
    return send('DELETE', productsService + '/' + encodeURIComponent(id), actor, body)
  }

  async function restoreProduct(actor, id) {
    if (!productsService) throw new Error('公共产品库未配置')
    return send('POST', productsService + '/' + encodeURIComponent(id) + '/restore', actor)
  }

  return {
    enabled,
    collaborative,
    refresh,
    ensureFresh,
    current,
    writeSource,
    readSource,
    searchSources,
    deleteSource,
    writeProduct,
    deleteProduct,
    restoreProduct,
  }
}

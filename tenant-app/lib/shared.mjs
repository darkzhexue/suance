// Read-only feed from optional shared library/docs services.
// Missing URLs disable the feed; failures leave the app running with empty lists.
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

export function createSharedFeed({
  libraryUrl = '',
  docsUrl = '',
  serviceToken = '',
  ttl = TTL,
  timeout = TIMEOUT,
  log = console,
} = {}) {
  const library = String(libraryUrl || '').trim().replace(/\/+$/, '')
  const docsService = String(docsUrl || '').trim().replace(/\/+$/, '')
  const token = String(serviceToken || '')
  const enabled = Boolean(library || docsService)
  let sources = [],
    docs = [],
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

  async function fetchList(base, kind) {
    let lastError
    for (const url of endpoints(base, kind)) {
      let res
      try {
        res = await fetch(url, {
          headers: {
            Accept: 'application/json',
            ...(token ? { 'X-Suance-Service': token } : {}),
          },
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
        fetchList(library, 'sources')
          .then((list) => {
            sources = list.filter((x) => x && typeof x === 'object').map(sourceOf)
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
    await Promise.all(tasks)
    if (errors.length) warn(errors)
    else warned = false
  }

  const current = () => ({ sources, docs })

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

  return { enabled, refresh, ensureFresh, current }
}

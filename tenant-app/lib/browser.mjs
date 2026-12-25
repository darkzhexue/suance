// Client for the optional shared browser-service.
// The service launches a fresh Chromium process per request and closes it before replying,
// so browser memory is released immediately and never shared across conversations.

export function browserBaseUrl() {
  return String(process.env.BROWSER_SERVICE_URL || process.env.SHARED_BROWSER_URL || '')
    .trim()
    .replace(/\/+$/, '')
}

export function browserConfigured() {
  return Boolean(browserBaseUrl())
}

export async function renderWithBrowser(
  url,
  { query = '', conversationId = '', signal, timeoutMs = 50000 } = {},
) {
  const base = browserBaseUrl()
  if (!base) throw Error('浏览器渲染服务未配置')
  const timeout = AbortSignal.timeout(timeoutMs)
  const combined = signal ? AbortSignal.any([signal, timeout]) : timeout
  const headers = { 'Content-Type': 'application/json', Accept: 'application/json' }
  const token = String(
    process.env.BROWSER_SERVICE_TOKEN || process.env.SHARED_SERVICE_TOKEN || '',
  ).trim()
  if (token) headers['X-Suance-Service'] = token

  let res
  try {
    res = await fetch(base + '/render', {
      method: 'POST',
      signal: combined,
      redirect: 'error',
      headers,
      body: JSON.stringify({
        url: String(url || ''),
        query: String(query || '').slice(0, 200),
        conversationId: String(conversationId || '').slice(0, 100),
      }),
    })
  } catch (error) {
    if (signal?.aborted) throw error
    if (error?.name === 'TimeoutError' || error?.name === 'AbortError')
      throw Error('浏览器渲染超时，请换来源重试')
    throw Error('浏览器渲染服务暂不可用')
  }

  let data = null
  try {
    data = await res.json()
  } catch {}
  if (!res.ok) {
    const message =
      typeof data?.error === 'string' && data.error
        ? data.error.slice(0, 200)
        : '浏览器渲染服务返回 HTTP ' + res.status
    throw Error(message)
  }
  if (!data || typeof data.text !== 'string' || !data.text.trim())
    throw Error('浏览器渲染后仍未读到足够正文')
  return {
    url: String(data.url || url || ''),
    title: String(data.title || ''),
    text: data.text,
    textLength: Number(data.textLength) || data.text.length,
    status: Number(data.status) || 0,
    renderer: String(data.renderer || 'chromium'),
    elapsedMs: Number(data.elapsedMs) || 0,
  }
}

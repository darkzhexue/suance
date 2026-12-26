import { load } from 'cheerio'
import { check, str, day, products, specs } from './logic.mjs'
import { catalogLinks, norm } from '../public/product-model.js'
import { Worker } from 'node:worker_threads'
import { createHash } from 'node:crypto'
import { webUrl, getPublicWeb } from './public-network.mjs'
import { browserConfigured, renderWithBrowser } from './browser.mjs'
export const domains = [
  'e.huawei.com',
  'www.huawei.com',
  'info.support.huawei.com',
  'public-download.obs.cn-east-2.myhuaweicloud.com',
  'support.huawei.com',
  'www.hikunpeng.com',
  'www.hiascend.com',
  'www.h3c.com',
  'docs.nvidia.com',
  'www.nvidia.com',
  'www.dell.com',
  'www.delltechnologies.com',
  'lenovopress.lenovo.com',
  'www.hpe.com',
  'www.ieisystem.com',
  'www.intel.com',
  'www.amd.com',
  'www.xfusion.com',
]
export function publicUrl(s) {
  let u
  try {
    u = new URL(s)
  } catch {}
  check(
    u?.protocol === 'https:' &&
      !u.port &&
      !u.username &&
      !u.password &&
      domains.includes(u.hostname) &&
      (u.hostname !== 'public-download.obs.cn-east-2.myhuaweicloud.com' ||
        u.pathname.startsWith('/ascend/')),
    '仅支持列表中的厂商 HTTPS 公开页面',
  )
  return u
}
async function bytes(response, max) {
  if (Number(response.headers.get('content-length') || 0) > max) {
    closeBody(response)
    check(false, '资料超过大小限制')
  }
  let count = 0
  const parts = []
  for await (const part of response.body) {
    count += part.length
    check(count <= max, '资料超过大小限制')
    parts.push(part)
  }
  return Buffer.concat(parts)
}
function closeBody(r) {
  if (typeof r.body?.destroy === 'function') r.body.destroy()
  else r.body?.cancel().catch(() => {})
}
const SEARCH_UA =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36'
const SEARCH_CACHE = new Map()
const SEARCH_TTL = 180000
const SEARCH_CACHE_MAX = 80
const searchSignal = (signal, ms = 12000) => {
  const timeout = AbortSignal.timeout(ms)
  return signal ? AbortSignal.any([signal, timeout]) : timeout
}
function cleanText(value, max = 320) {
  return String(value || '')
    .replace(/<script[\s\S]*?<\/script>/gi, ' ')
    .replace(/<style[\s\S]*?<\/style>/gi, ' ')
    .replace(/<(?:br|\/p|\/div|\/li|\/h[1-6])\b[^>]*>/gi, ' ')
    .replace(/<[^>]*>/g, '')
    .replace(/&nbsp;|&#160;/gi, ' ')
    .replace(/&quot;/gi, '"')
    .replace(/&#39;/gi, "'")
    .replace(/&lt;/gi, '<')
    .replace(/&gt;/gi, '>')
    .replace(/&amp;/gi, '&')
    .replace(/\s*(?:…|\.\.\.)?\s*(?:阅读更多|Read more)\s*$/i, '')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, max)
}
function normalizeSearchResults(items, general, domain) {
  const out = [],
    seen = new Set()
  for (const item of items || []) {
    if (!item || !item.url) continue
    try {
      const u = (general ? webUrl : publicUrl)(item.url)
      if (domain && u.hostname !== domain && !(general && u.hostname.endsWith('.' + domain))) continue
      if (seen.has(u.href)) continue
      seen.add(u.href)
      const row = { title: cleanText(item.title, 160) || u.hostname, url: u.href }
      if (general) row.snippet = cleanText(item.snippet, 320)
      out.push(row)
      if (out.length >= 12) break
    } catch {}
  }
  return out
}
function mergeSearchRows(...lists) {
  const out = [],
    seen = new Set()
  for (const list of lists)
    for (const row of list || []) {
      if (seen.has(row.url)) continue
      seen.add(row.url)
      out.push(row)
      if (out.length >= 12) return out
    }
  return out
}
function rememberSearch(key, rows) {
  const now = Date.now()
  for (const [k, v] of SEARCH_CACHE) if (v.exp <= now) SEARCH_CACHE.delete(k)
  while (SEARCH_CACHE.size >= SEARCH_CACHE_MAX) SEARCH_CACHE.delete(SEARCH_CACHE.keys().next().value)
  SEARCH_CACHE.set(key, { exp: now + SEARCH_TTL, rows: rows.map((r) => ({ ...r })) })
  return rows
}
function bingTarget(href) {
  try {
    const u = new URL(href)
    if (/(^|\.)bing\.com$/i.test(u.hostname) && u.pathname.startsWith('/ck/a')) {
      const token = u.searchParams.get('u') || ''
      if (token.startsWith('a1')) {
        const b64 = token.slice(2).replace(/-/g, '+').replace(/_/g, '/')
        const decoded = Buffer.from(b64 + '='.repeat((4 - (b64.length % 4)) % 4), 'base64').toString('utf8')
        if (/^https?:\/\//i.test(decoded)) return decoded
      }
    }
  } catch {}
  return href
}
function deepseekSearchConfig() {
  const key = String(process.env.DEEPSEEK_SEARCH_API_KEY || process.env.DEEPSEEK_API_KEY || '').trim()
  if (!key) return null
  let endpoint = String(process.env.DEEPSEEK_SEARCH_URL || '').trim()
  if (!endpoint) {
    const base = String(process.env.DEEPSEEK_BASE_URL || 'https://api.deepseek.com').trim()
    try {
      const u = new URL(base)
      u.pathname = '/v1/tools/search'
      u.search = ''
      u.hash = ''
      endpoint = u.href
    } catch {
      endpoint = 'https://api.deepseek.com/v1/tools/search'
    }
  }
  return { key, endpoint }
}
async function deepseekSearch(query, domain, general, signal) {
  const cfg = deepseekSearchConfig()
  if (!cfg) return []
  const res = await fetch(cfg.endpoint, {
    method: 'POST',
    signal: searchSignal(signal, 12000),
    redirect: 'error',
    headers: { Authorization: 'Bearer ' + cfg.key, 'Content-Type': 'application/json', Accept: 'application/json' },
    body: JSON.stringify({
      query: domain ? 'site:' + domain + ' ' + query : query,
      count: general ? 10 : 8,
    }),
  })
  if (!res.ok) {
    await res.body?.cancel()
    throw Error('检索服务返回 HTTP ' + res.status)
  }
  const data = JSON.parse(await bytes(res, 512 * 1024))
  return (Array.isArray(data?.results) ? data.results : []).slice(0, 12).map((x) => ({
    title: x.title,
    url: x.url,
    snippet: x.snippet || x.summary || '',
    date: x.date || '',
    siteName: x.site_name || '',
  }))
}
async function lookupBrave(u, signal) {
  const res = await fetch(u, {
    signal: searchSignal(signal, 9000),
    redirect: 'error',
    headers: { 'X-Subscription-Token': process.env.BRAVE_SEARCH_API_KEY, Accept: 'application/json' },
  })
  if (!res.ok) await res.body?.cancel()
  check(res.ok, '检索服务返回 HTTP ' + res.status + '，请检查搜索密钥或配额')
  return (
    JSON.parse(await bytes(res, 512 * 1024)).web?.results?.slice(0, 12).map((x) => ({
      title: x.title,
      url: x.url,
      snippet: x.description,
    })) || []
  )
}
async function fetchText(url, signal, accept, maxBytes, timeout = 12000) {
  const res = await fetch(url, {
    signal: searchSignal(signal, timeout),
    redirect: 'follow',
    headers: { 'User-Agent': SEARCH_UA, 'Accept-Language': 'zh-CN,zh;q=0.9,en;q=0.8', Accept: accept },
  })
  if (!res.ok) {
    await res.body?.cancel()
    throw Error('HTTP ' + res.status)
  }
  const text = await res.text()
  check(text.length <= maxBytes, '搜索响应过大')
  return text
}
async function bingHtmlSearch(query, domain, general, signal, host = 'cn.bing.com') {
  const u = new URL('https://' + host + '/search')
  u.searchParams.set('q', domain ? 'site:' + domain + ' ' + query : query)
  u.searchParams.set('count', '12')
  u.searchParams.set('setlang', 'zh-Hans')
  u.searchParams.set('cc', 'cn')
  const html = await fetchText(u, signal, 'text/html,application/xhtml+xml', 2 * 1024 * 1024)
  const $ = load(html)
  const items = []
  $('li.b_algo').each((_, el) => {
    if (items.length >= 12) return
    const a = $(el).find('h2 a').first()
    const href = bingTarget(a.attr('href') || '')
    const title = a.text().trim()
    const snippet = $(el)
      .find('.b_caption p, .b_snippet, .b_lineclamp2, .b_lineclamp3, .b_lineclamp4, p')
      .first()
      .text()
    if (href && title) items.push({ title, url: href, snippet })
  })
  return items
}
async function bingRssSearch(query, domain, general, signal) {
  const u = new URL('https://cn.bing.com/search')
  u.searchParams.set('format', 'rss')
  u.searchParams.set('q', domain ? 'site:' + domain + ' ' + query : query)
  u.searchParams.set('count', '12')
  const xml = await fetchText(u, signal, 'application/rss+xml,application/xml,text/xml', 1024 * 1024)
  const $ = load(xml, { xmlMode: true })
  const items = []
  $('item').each((_, el) => {
    if (items.length >= 12) return
    const title = $(el).find('title').first().text().trim()
    const link = $(el).find('link').first().text().trim()
    const snippet = $(el).find('description').first().text()
    if (title && link) items.push({ title, url: link, snippet })
  })
  return items
}
async function so360Search(query, domain, general, signal) {
  const u = new URL('https://www.so.com/s')
  u.searchParams.set('q', domain ? 'site:' + domain + ' ' + query : query)
  const html = await fetchText(u, signal, 'text/html,application/xhtml+xml', 3 * 1024 * 1024)
  const $ = load(html)
  const items = []
  $('li.res-list').each((_, el) => {
    if (items.length >= 12) return
    const a = $(el).find('h3 a').first()
    let href = a.attr('data-mdurl') || a.attr('href') || ''
    if (/^https?:\/\/(?:www\.)?so\.com\/link/i.test(href)) return
    const title = a.text().trim()
    const snippet = $(el).find('.res-desc, .res-rich, .res-list-summary, p').first().text()
    if (href && title) items.push({ title, url: href, snippet })
  })
  return items
}
export function searchRequest(input, general = false) {
  const q = str(input.query, 130, true)
  const u = new URL('https://api.search.brave.com/res/v1/web/search')
  const hostFilter = String(input.domain || '').trim().toLowerCase()
  if (general && hostFilter) check(/^[a-z0-9.-]+$/.test(hostFilter), '站点筛选请只填域名，或留空')
  const domain = general ? hostFilter ? webUrl('https://' + hostFilter).hostname : '' : hostFilter || 'e.huawei.com'
  if (!general) check(domains.includes(domain), '请选择来源站点')
  u.searchParams.set('q', domain ? 'site:' + domain + ' ' + q : q)
  u.searchParams.set('count', general ? '6' : '8')
  return { u, domain }
}
export async function lookup(input, signal, general = false) {
  const { u, domain } = searchRequest(input, general)
  const query = str(input.query, 130, true)
  const cacheKey = (general ? 'g:' : 'o:') + (domain || '') + ':' + query.replace(/\s+/g, ' ').toLowerCase()
  const cached = SEARCH_CACHE.get(cacheKey)
  if (cached && cached.exp > Date.now()) return cached.rows.map((row) => ({ ...row }))
  const errors = []
  let rows = []
  const tryProvider = async (name, run) => {
    if (signal?.aborted) throw signal.reason || Error('检索已取消')
    try {
      const list = normalizeSearchResults(await run(), general, domain)
      if (list.length) rows = mergeSearchRows(rows, list)
    } catch (e) {
      if (signal?.aborted || ['AbortError', 'TimeoutError'].includes(e?.name)) throw e
      errors.push(name + ' ' + cleanText(e.message, 100))
    }
  }
  const preferred = String(process.env.SEARCH_PROVIDER || 'auto').trim().toLowerCase()
  if (preferred !== 'bing' && preferred !== 'brave') {
    try {
      const list = normalizeSearchResults(await deepseekSearch(query, domain, general, signal), general, domain)
      if (list.length) rows = mergeSearchRows(rows, list)
    } catch (e) {
      if (signal?.aborted) throw e
      errors.push('deepseek ' + cleanText(e.message, 100))
    }
  }
  if (!rows.length && preferred !== 'bing' && preferred !== 'deepseek' && process.env.BRAVE_SEARCH_API_KEY) {
    try {
      const list = normalizeSearchResults(await lookupBrave(u, signal), general, domain)
      if (list.length) rows = mergeSearchRows(rows, list)
    } catch (e) {
      if (signal?.aborted) throw e
      errors.push('brave ' + cleanText(e.message, 100))
    }
  }
  if (!rows.length && preferred !== 'deepseek' && preferred !== 'brave' && rows.length < 5)
    await tryProvider('bing', () => bingHtmlSearch(query, domain, general, signal, 'cn.bing.com'))
  if (rows.length < 5) await tryProvider('bing-www', () => bingHtmlSearch(query, domain, general, signal, 'www.bing.com'))
  if (rows.length < 5) await tryProvider('360', () => so360Search(query, domain, general, signal))
  if (!rows.length) await tryProvider('bing-rss', () => bingRssSearch(query, domain, general, signal))
  if (!rows.length) {
    const hint = errors.length ? '（' + errors.slice(0, 2).join('；') + '）' : ''
    check(false, '联网搜索暂不可用，请稍后再试或直接提供公开链接' + hint)
  }
  return rememberSearch(cacheKey, rows.slice(0, 12))
}
export function parsePdf(data, signal) {
  signal.throwIfAborted()
  return new Promise((resolve, reject) => {
    const w = new Worker(new URL('./pdf.mjs', import.meta.url), {
      workerData: data,
      resourceLimits: { maxOldGenerationSizeMb: 180 },
      execArgv: [],
    })
    const stop = () => {
      w.terminate()
      reject(Error('校验：PDF 读取超时'))
    }
    signal.addEventListener('abort', stop, { once: true })
    w.once('message', (data) => {
      w.terminate()
      resolve(data)
    })
    w.once('error', () => reject(Error('校验：PDF 无法解析，请确认是否需要登录或解密')))
    w.once('exit', () => {
      signal.removeEventListener('abort', stop)
      reject(Error('校验：PDF 过大或未能解析'))
    })
  })
}
// Pages with multiple tabs often return the default product to non-JS clients.
function identity(u) {
  const query = new URLSearchParams()
  for (const key of ['tag', 'data', 'category', 'product'])
    for (const value of u.searchParams.getAll(key)) query.append(key, value)
  return (u.hostname + u.pathname.replace(/\/+$/, '') + '?' + query.toString()).toLowerCase()
}
export function guardedReference(u) {
  const tabbed =
    u.hostname === 'www.hiascend.com' && u.pathname.startsWith('/hardware/') && u.searchParams.has('tag')
  const catalogOnly =
    (u.hostname === 'info.support.huawei.com' && u.pathname.includes('/bookshelf')) ||
    (u.hostname === 'www.hikunpeng.com' &&
      ['/compute/module', '/compute/server-motherboard', '/cn/compute/superpod'].includes(u.pathname))
  if (!tabbed && !catalogOnly) return
  const matches = products.filter((p) =>
    [p.url, p.shelf, ...p.refs.filter(x=>x.url.includes('ai-server?tag=')).map(x=>x.url)].some((h) => h && identity(new URL(h)) === identity(u)),
  )
  check(
    matches.length === 1,
    '该网址有多个产品页签，不能自动确认型号。请点击产品专属入口或上传原厂 PDF。',
  )
  const p = matches[0]
  const label = p.status === 'index' ? '原厂目录记录 · 规格待核' : '人工核对的规格快照'
  const details = Object.entries(specs(p))
    .map(([k, v]) => k + '　' + v)
    .join('\n')
  return {
    mode: 'snapshot',
    title: p.name + ' · ' + label,
    date: p.date,
    url: p.url,
    hash: '',
    excerpt:
      '【' +
      label +
      ' · ' +
      p.date +
      '】原厂交互页面，未实时读取正文。请打开来源复核。\n' +
      details +
      '\n' +
      p.section,
    links: catalogLinks(p)
      .slice(0, 8)
      .map((x) => ({ url: x.url, title: x.name })),
  }
}
export async function extract(input, abort) {
  const u = publicUrl(input.url)
  return guardedReference(u) || parsePublic(u, input, abort)
}
function buildExcerpt(chunks, query, general = true) {
  const keys = str(query || '', 130)
    .split(general ? /[\s,，、:：;；|]+/ : /[\s,，]+/)
    .filter(Boolean)
  const scored = chunks
    .map((c) => ({
      ...c,
      score:
        keys.reduce((n, k) => n + (c.text.toLowerCase().includes(k.toLowerCase()) ? 8 : 0), 0) +
        Number(general
          ? /价格|费率|计费|生效|price|per million|effective/i.test(c.text) &&
            keys.some((k) => /价格|费率|计费|price|pricing|token/i.test(k))
          : /技术规格|规格参数|specifications/i.test(c.text)),
    }))
    .sort((a, b) => b.score - a.score)
  return scored
    .slice(0, general ? 3 : 5)
    .map((c) => '【' + c.label + '】' + c.text.slice(0, 850))
    .join('\n')
}
function renderedResult(data, input, original) {
  let finalUrl = original
  try {
    finalUrl = webUrl(data.url || original.href)
  } catch {}
  const text = String(data.text || '').trim()
  const chunks = []
  for (let i = 0; i < text.length; i += 700)
    chunks.push({ label: '渲染网页字符 ' + (i + 1), text: text.slice(i, i + 800) })
  const excerpt = buildExcerpt(chunks, input.query, true)
  check(excerpt.length > 80, '浏览器渲染后仍未读到足够正文，请换用其他来源')
  return {
    url: finalUrl.href,
    date: day(),
    title: (text && data.title ? String(data.title) : finalUrl.hostname).slice(0, 180),
    excerpt,
    mode: 'rendered-web',
    sourceType: '浏览器渲染后的公开网页正文，站点质量和口径需复核',
    links: [],
    hash: createHash('sha256').update(text).digest('hex'),
    textLength: text.length,
    renderer: 'chromium',
  }
}
const BROWSER_FALLBACK_ERROR = /未读到足够正文|来源站返回 HTTP (?:403|406|429|503)\b/
export async function extractWeb(input, abort, deps = {}) {
  const u = webUrl(input.url)
  const guarded = guardedReference(u)
  if (guarded) return guarded
  const request = deps.request || getPublicWeb
  const canRender = typeof deps.render === 'function' || browserConfigured()
  const render = deps.render || renderWithBrowser
  let staticResult = null,
    staticError = null
  try {
    staticResult = await parsePublic(u, input, abort, null, true, request)
  } catch (error) {
    if (abort?.aborted) throw error
    staticError = error
  }
  const thin =
    staticResult &&
    staticResult.kind === 'html' &&
    Number(staticResult.textLength || 0) < 600 &&
    staticResult.spaRoot === true
  const shouldTry =
    canRender &&
    (thin || (!staticResult && staticError && BROWSER_FALLBACK_ERROR.test(staticError.message)))
  if (!shouldTry) {
    if (staticResult) return staticResult
    throw staticError
  }
  try {
    const rendered = await render(u.href, {
      query: input.query,
      conversationId: deps.conversationId || '',
      signal: abort,
    })
    return renderedResult(rendered, input, u)
  } catch (error) {
    if (abort?.aborted) throw error
    if (staticResult) return staticResult
    const reason = String(error?.message || '').replace(/^校验：/, '').trim()
    const fallback = String(staticError?.message || '').replace(/^校验：/, '').trim()
    throw Error('校验：' + (reason || fallback || '网页未能读取') + '，请换用其他来源')
  }
}
// PDF chunks store overlapping windows (step 700, slice 800). Rebuild the page text
// by taking the non-overlapping prefix of each chunk, separated by page breaks.
function pdfChunksText(chunks) {
  let out = ''
  let label = ''
  for (const chunk of chunks || []) {
    const text = String(chunk?.text || '')
    if (!text) continue
    if (out && chunk.label !== label) out += '\n\n'
    label = chunk.label
    out += text.slice(0, 700)
  }
  return out.trim()
}

async function parsePublicInternal(
  u,
  input,
  abort,
  uploaded,
  general = false,
  request = getPublicWeb,
  { fullText = false } = {},
) {
  let r
  const timeoutSignal = AbortSignal.timeout(32000)
  const signal = abort ? AbortSignal.any([abort, timeoutSignal]) : timeoutSignal
  if (!uploaded) {
    for (let j = 0; j < 4; j++) {
      r = await request(u, {
        signal,
        redirect: 'manual',
        headers: {
          Accept: 'text/html,application/pdf,text/plain,text/markdown',
          'User-Agent': 'ComputeHub/1.0 (public product reference)',
        },
      })
      if (![301, 302, 303, 307, 308].includes(r.status)) break
      closeBody(r)
      const location = r.headers.get('location')
      check(location && j < 3, '跳转次数过多或缺少目标链接')
      u = (general ? webUrl : publicUrl)(new URL(location, u))
      const guarded = guardedReference(u)
      if (guarded) return { output: guarded, text: '', kind: 'snapshot', spaRoot: false, guarded: true }
    }
    if (!r.ok) closeBody(r)
    check(r.ok, '来源站返回 HTTP ' + r.status + '，可能需要登录或禁止自动读取')
  }
  const max = (general ? 5 : 12) * 1024 * 1024
  const buf = uploaded || (await bytes(r, max))
  if (uploaded) check(buf.subarray(0, 5).toString() === '%PDF-', '文件必须是可读取的 PDF')
  const textLimit = fullText ? 200000 : 140000
  let title = '',
    chunks = [],
    links = [],
    kind = 'html',
    textLength = 0,
    spaRoot = false,
    fullTextBody = ''
  if (buf.subarray(0, 5).toString() === '%PDF-') {
    chunks = await parsePdf(buf, signal)
    kind = 'pdf'
    title = input.filename || u.pathname.split('/').pop()
    fullTextBody = pdfChunksText(chunks).slice(0, textLimit)
  } else if (general && /text\/(plain|markdown)(?:\s*;|$)/i.test(r.headers.get('content-type') || '')) {
    kind = 'text'
    const t = buf.toString('utf8').replace(/\r\n/g, '\n').trim().slice(0, textLimit)
    textLength = t.length
    fullTextBody = t
    for (let i = 0; i < t.length; i += 720)
      chunks.push({ label: '文本字符 ' + (i + 1), text: t.slice(i, i + 820) })
  } else {
    check(
      /text\/(html|plain)|application\/xhtml/i.test(r.headers.get('content-type') || ''),
      '仅支持网页、文本和 PDF',
    )
    const $ = load(buf.toString('utf8'))
    spaRoot = $('#root, #app, #__next, #__nuxt, [data-reactroot]')
      .toArray()
      .some((el) => $(el).text().trim().length < 20)
    $('script,style,noscript,header,footer,nav,svg,form').remove()
    title = $('title').first().text().trim()
    if (u.hostname === 'www.hiascend.com' && u.pathname.startsWith('/hardware/')) {
      const model = products.find((p) => identity(new URL(p.url)) === identity(u))
      if (model)
        check(
          norm(title).includes(norm(model.name)),
          '官网默认机型已变化。请打开原文核实具体产品，暂不采集。',
        )
    }
    $('a[href]').each((_, a) => {
      try {
        let href = (general ? webUrl : publicUrl)(new URL($(a).attr('href'), u)).href
        let text = $(a).text().trim().replace(/\s+/g, ' ')
        if (
          /白皮书|规格|文档|white paper|\.pdf|\/documents\/|support.huawei.com/i.test(
            text + ' ' + href,
          ) &&
          !links.some((x) => x.url === href) &&
          links.length < 10
        )
          links.push({ url: href, title: text.slice(0, 90) || href })
      } catch {}
    })
    if (general) {
      $('td,th').after(' | ')
      $('p,br,tr,li,h1,h2,h3').after('\n')
    } else $('td,p,br,tr,li,h1,h2,h3').after(' ')
    check(
      !/该文件无法预览|下载白皮书\s*\*邮箱|登录后查看|请完成验证/.test($('body').text()),
      '这是下载或验证页面。请从官网取得有权使用的 PDF 后选择本地提取。',
    )
    const main = $('main, article, [role="main"]').first()
    let t = (general && main.text().trim().length > 100 ? main : $('body')).text()
    t = (general ? t.replace(/[ \t\r\f]+/g, ' ').replace(/ *\n+ */g, '\n') : t.replace(/\s+/g, ' ')).trim().slice(0, textLimit)
    kind = 'html'
    textLength = t.length
    fullTextBody = t
    for (let i = 0; i < t.length; i += 700)
      chunks.push({ label: '网页字符 ' + (i + 1), text: t.slice(i, i + 800) })
  }
  if (!textLength) textLength = chunks.reduce((n, c) => n + String(c.text || '').length, 0)
  const excerpt = buildExcerpt(chunks, input.query, general)
  check(excerpt.length > 80, '未读到足够正文，请检查登录提示、扫描版或动态页面')
  return {
    output: {
      url: u.href,
      date: day(),
      title: (title || u.hostname).slice(0, 180),
      excerpt,
      ...(general
        ? { mode: 'public-web', sourceType: '公开网页正文，站点质量和口径需复核', kind, textLength, spaRoot }
        : {}),
      links,
      hash: createHash('sha256').update(buf).digest('hex'),
    },
    text: fullTextBody,
    kind,
    spaRoot,
    guarded: false,
  }
}

export async function parsePublic(u, input, abort, uploaded, general = false, request = getPublicWeb) {
  const parsed = await parsePublicInternal(u, input, abort, uploaded, general, request)
  return parsed.output
}

// Fetch a public page/PDF and return its full extracted text (up to 200000 chars) for
// archiving into the shared library. Static parsing is tried first; dynamic or blocked
// pages fall back to the browser renderer. The returned shape is archive-specific and
// never used as an open_source tool result (which keeps the shorter excerpt output).
export async function archiveWeb(input, abort, deps = {}) {
  const u = webUrl(input?.url)
  const request = deps.request || getPublicWeb
  const canRender = typeof deps.render === 'function' || browserConfigured()
  const render = deps.render || renderWithBrowser
  let parsed = null
  let staticError = null
  try {
    parsed = await parsePublicInternal(u, input || {}, abort, null, true, request, { fullText: true })
    if (parsed.guarded) {
      staticError = Error('校验：该网址有多个产品页签，无法自动确认具体型号，请换用具体产品链接')
      parsed = null
    }
  } catch (error) {
    if (abort?.aborted) throw error
    staticError = error
  }
  let staticArchive = null
  if (parsed) {
    const text = String(parsed.text || '').slice(0, 200000).trim()
    if (text) {
      const output = parsed.output
      staticArchive = {
        url: u.href,
        finalUrl: output.url || u.href,
        title: output.title || u.hostname,
        text,
        textLength: text.length,
        mode: parsed.kind === 'pdf' ? 'pdf' : 'static',
        date: output.date || day(),
      }
    }
  }
  const thin =
    parsed &&
    parsed.kind === 'html' &&
    Number(parsed.output.textLength || 0) < 600 &&
    parsed.spaRoot === true
  const shouldTry =
    canRender &&
    (thin || (!parsed && staticError && BROWSER_FALLBACK_ERROR.test(staticError.message)))
  if (!shouldTry) {
    if (staticArchive) return staticArchive
    if (staticError) throw staticError
    throw Error('校验：未读到足够正文，请检查登录提示、扫描版或动态页面')
  }
  try {
    const rendered = await render(u.href, {
      query: input?.query || '',
      conversationId: deps.conversationId || '',
      signal: abort,
    })
    let finalUrlObj = u
    try {
      finalUrlObj = webUrl(rendered.url || u.href)
    } catch {}
    const text = String(rendered.text || '').trim().slice(0, 200000)
    check(text.length > 0, '浏览器渲染后仍未读到正文，请换用其他来源')
    return {
      url: u.href,
      finalUrl: finalUrlObj.href,
      title: (rendered.title ? String(rendered.title) : finalUrlObj.hostname || u.hostname).slice(0, 180),
      text,
      textLength: text.length,
      mode: 'rendered-web',
      date: day(),
    }
  } catch (error) {
    if (abort?.aborted) throw error
    if (staticArchive) return staticArchive
    const reason = String(error?.message || '').replace(/^校验：/, '').trim()
    const fallback = String(staticError?.message || '').replace(/^校验：/, '').trim()
    throw Error('校验：' + (reason || fallback || '网页未能读取') + '，请换用其他来源')
  }
}

/** Build the archived Markdown document stored as a shared source's `content`. */
export function archiveToMarkdown(archive, source = {}) {
  const url = String(archive?.url || source?.url || '').trim()
  let host = ''
  try {
    host = new URL(url).hostname
  } catch {}
  const title = String(source?.title || archive?.title || host || '未命名资料')
    .replace(/[\r\n]+/g, ' ')
    .trim()
    .slice(0, 180)
  const edition = String(source?.edition || '').trim() || '—'
  const header = `# ${title || '未命名资料'}\n> 来源：${url}\n> 抓取/归档时间：${day()}\n> 原来源版本：${edition}\n\n`
  const text = String(archive?.text || '').trim()
  const room = Math.max(0, 200000 - header.length)
  return header + text.slice(0, room)
}

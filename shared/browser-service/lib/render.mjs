import { createEgressGate, createPinnedProxy, publicWebUrl } from './url.mjs'

const CHROME_PATH = process.env.CHROME_PATH || '/usr/bin/google-chrome'
const UA =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36'
const CHALLENGE_RE =
  /(请完成验证|安全验证|人机验证|验证码|滑动验证|访问过于频繁|Just a moment|Verify you are human|Checking your browser|Enable JavaScript and cookies to continue|Attention Required|Access Denied|登录后查看|请先登录|Sign in to continue)/i

export class RenderError extends Error {
  constructor(message, status = 422) {
    super(message)
    this.status = status
  }
}

function textOfError(error) {
  const msg = String(error?.message || error || '')
  if (/Timeout \d+ms exceeded/i.test(msg) || error?.name === 'TimeoutError') return '页面加载超时'
  if (/net::ERR_NAME_NOT_RESOLVED|net::ERR_NAME_RESOLUTION_FAILED/i.test(msg)) return '域名无法解析'
  if (/net::ERR_TUNNEL_CONNECTION_FAILED|net::ERR_PROXY_CONNECTION_FAILED/i.test(msg)) {
    return '目标地址被安全策略拦截或连接失败'
  }
  if (/net::ERR_(?:CONNECTION|FAILED|TIMED_OUT|SSL|CERT|INTERNET|ADDRESS|BLOCKED)/i.test(msg)) return '网络连接失败'
  return ''
}

async function extractBody(page) {
  return page.evaluate(() => {
    const root = document.querySelector('main, article, [role="main"]')
    const mainText = root?.innerText?.trim() || ''
    const bodyText = document.body?.innerText || ''
    const raw = mainText.length > 120 ? mainText : bodyText
    return raw
      .replace(/\r\n/g, '\n')
      .replace(/[ \t\f\u00a0]+/g, ' ')
      .replace(/ *\n+ */g, '\n')
      .trim()
      .slice(0, 140000)
  })
}

/**
 * Launch a fresh Chromium process, render one public URL, extract its visible text,
 * then always close the browser and its loopback egress proxy so memory is released
 * immediately. All Chromium traffic is forced through a pinned CONNECT proxy that
 * validates every destination hostname and connects to the verified IPv4 directly.
 */
export async function renderPage(
  rawUrl,
  { signal, waitMs = 0, scroll = true, resolve4, connect } = {},
) {
  const started = Date.now()
  const gate = createEgressGate({ signal, resolve4 })
  const { url: safeUrl } = await gate.checkUrl(rawUrl)
  if (signal?.aborted) throw new RenderError('渲染已取消', 499)
  const { chromium } = await import('playwright-core')

  let proxy
  try {
    proxy = await createPinnedProxy({ gate, signal, connect })
  } catch {
    throw new RenderError('浏览器安全代理启动失败', 500)
  }

  let browser, context, page
  const closeOnAbort = () => {
    browser?.close().catch(() => {})
    proxy?.close().catch(() => {})
  }
  signal?.addEventListener('abort', closeOnAbort, { once: true })
  try {
    if (signal?.aborted) throw new RenderError('渲染已取消', 499)
    browser = await chromium.launch({
      headless: true,
      executablePath: CHROME_PATH,
      timeout: 12000,
      args: [
        '--no-sandbox',
        '--disable-setuid-sandbox',
        '--disable-dev-shm-usage',
        '--disable-gpu',
        '--disable-extensions',
        '--disable-background-networking',
        '--disable-component-update',
        '--disable-default-apps',
        '--disable-sync',
        '--metrics-recording-only',
        '--mute-audio',
        '--no-first-run',
        '--safebrowsing-disable-auto-update',
        '--disable-quic',
        '--dns-prefetch-disable',
        '--force-webrtc-ip-handling-policy=disable_non_proxied_udp',
        `--proxy-server=http://127.0.0.1:${proxy.port}`,
        '--proxy-bypass-list=<-loopback>',
      ],
    })
    if (signal?.aborted) throw new RenderError('渲染已取消', 499)
    context = await browser.newContext({
      viewport: { width: 1365, height: 900 },
      deviceScaleFactor: 1,
      userAgent: UA,
      locale: 'zh-CN',
      timezoneId: 'Asia/Shanghai',
      acceptDownloads: false,
      serviceWorkers: 'block',
      javaScriptEnabled: true,
    })
    await context.route('**/*', async (route) => {
      const req = route.request()
      try {
        const type = req.resourceType()
        if (['image', 'media', 'font'].includes(type)) return await route.abort()
        await gate.checkUrl(req.url())
        return await route.continue()
      } catch {
        return await route.abort().catch(() => {})
      }
    })
    // Popups/new tabs are not needed for a single public page.
    context.on('page', (extra) => {
      if (page && extra !== page) extra.close().catch(() => {})
    })
    page = await context.newPage()
    page.on('dialog', (dialog) => dialog.dismiss().catch(() => {}))

    let response
    try {
      response = await page.goto(safeUrl.href, { waitUntil: 'domcontentloaded', timeout: 18000 })
    } catch (error) {
      if (signal?.aborted) throw new RenderError('渲染已取消', 499)
      throw new RenderError(textOfError(error) || '页面打开失败', 422)
    }
    const status = response?.status() || 0
    if (status >= 400) throw new RenderError(`来源站返回 HTTP ${status}`, 422)

    try {
      await page.waitForLoadState('networkidle', { timeout: 3500 })
    } catch {
      // Long-polling pages never reach networkidle; continue with current DOM.
    }
    if (scroll) {
      for (const y of [0.45, 0.9]) {
        await page
          .evaluate((ratio) => window.scrollTo(0, document.body.scrollHeight * ratio), y)
          .catch(() => {})
        await page.waitForTimeout(350)
      }
      await page.evaluate(() => window.scrollTo(0, 0)).catch(() => {})
    }
    const extraWait = Math.min(Math.max(Number(waitMs) || 0, 0), 5000)
    if (extraWait) await page.waitForTimeout(extraWait)
    if (signal?.aborted) throw new RenderError('渲染已取消', 499)

    const finalUrl = page.url()
    const safeFinal = publicWebUrl(finalUrl)
    await gate.checkUrl(safeFinal.href)
    const title = (await page.title().catch(() => '')).trim().slice(0, 200)
    const text = await extractBody(page)
    if (text.length < 80)
      throw new RenderError('动态页面渲染后仍未读到足够正文，可能需要登录或由 Canvas/图片展示', 422)
    if (text.length < 5000 && CHALLENGE_RE.test(title + '\n' + text.slice(0, 1600)))
      throw new RenderError('页面需要登录或人机验证，自动浏览器无法读取', 422)
    return {
      ok: true,
      requestedUrl: safeUrl.href,
      url: safeFinal.href,
      title,
      text,
      textLength: text.length,
      status,
      elapsedMs: Date.now() - started,
    }
  } catch (error) {
    if (error instanceof RenderError) throw error
    if (signal?.aborted) throw new RenderError('渲染已取消', 499)
    throw new RenderError(textOfError(error) || '浏览器渲染失败', 422)
  } finally {
    signal?.removeEventListener('abort', closeOnAbort)
    await context?.close().catch(() => {})
    await browser?.close().catch(() => {})
    await proxy?.close().catch(() => {})
  }
}

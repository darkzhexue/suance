#!/usr/bin/env node
// Ephemeral headless-Chrome renderer for multi-tenant 算策.
// Each POST /render launches its own Chromium process and closes it before returning,
// so browser memory is released immediately and never shared across conversations.
import { createServer } from 'node:http'
import { realpathSync } from 'node:fs'
import { timingSafeEqual } from 'node:crypto'
import { fileURLToPath } from 'node:url'
import { resolve } from 'node:path'
import { publicWebUrl } from './lib/url.mjs'
import { renderPage } from './lib/render.mjs'

const SERVICE = 'browser-service'
const DEFAULT_HOST = '0.0.0.0'
const DEFAULT_PORT = 4103
const BODY_LIMIT = 64 * 1024

class HttpError extends Error {
  constructor(status, message) {
    super(message)
    this.status = status
  }
}

function safeEqual(a, b) {
  if (typeof a !== 'string' || typeof b !== 'string' || !a || !b) return false
  const left = Buffer.from(a, 'utf8')
  const right = Buffer.from(b, 'utf8')
  return left.length === right.length && timingSafeEqual(left, right)
}

function writeJson(res, status, payload) {
  if (res.writableEnded || res.destroyed) return
  const body = JSON.stringify(payload)
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Content-Length': Buffer.byteLength(body),
    'Cache-Control': 'no-store',
    'X-Content-Type-Options': 'nosniff',
  })
  res.end(body)
}

function readBody(req) {
  return new Promise((resolvePromise, reject) => {
    let size = 0
    const parts = []
    req.on('data', (part) => {
      size += part.length
      if (size > BODY_LIMIT) {
        reject(new HttpError(413, '请求体过大'))
        req.destroy()
        return
      }
      parts.push(part)
    })
    req.on('end', () => {
      try {
        const raw = Buffer.concat(parts).toString('utf8')
        const parsed = JSON.parse(raw || '{}')
        if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed))
          return reject(new HttpError(400, 'JSON 请求体必须是对象'))
        resolvePromise(parsed)
      } catch {
        reject(new HttpError(400, 'JSON 格式不正确'))
      }
    })
    req.on('error', () => reject(new HttpError(400, '请求已中断')))
  })
}

function intValue(raw, fallback, min, max) {
  const n = Number.parseInt(String(raw ?? ''), 10)
  if (!Number.isFinite(n)) return fallback
  return Math.min(Math.max(n, min), max)
}

export function createService(options = {}) {
  const env = options.env || process.env
  const host = options.host ?? env.HOST ?? DEFAULT_HOST
  const port = Number(options.port ?? env.PORT ?? DEFAULT_PORT)
  const serviceToken = options.serviceToken ?? env.SERVICE_TOKEN ?? ''
  const concurrency = intValue(options.concurrency ?? env.BROWSER_CONCURRENCY, 1, 1, 4)
  const queueMax = intValue(options.queueMax ?? env.BROWSER_QUEUE_MAX, 20, 1, 200)
  const queueTimeoutMs = intValue(
    options.queueTimeoutMs ?? env.BROWSER_QUEUE_TIMEOUT_MS,
    15000,
    500,
    120000,
  )
  const totalTimeoutMs = intValue(
    options.totalTimeoutMs ?? env.BROWSER_TOTAL_TIMEOUT_MS,
    30000,
    1000,
    120000,
  )
  const render = options.render || renderPage
  const logger = options.logger ?? console
  const chromePath = env.CHROME_PATH || '/usr/bin/google-chrome'

  let active = 0
  let closed = false
  const queue = []

  function acquire(signal) {
    return new Promise((resolvePromise, reject) => {
      if (signal.aborted) return reject(new HttpError(499, '渲染已取消'))
      if (active < concurrency) {
        active += 1
        return resolvePromise()
      }
      if (queue.length >= queueMax) return reject(new HttpError(503, '浏览器繁忙，请稍后重试'))
      const waiter = {
        resolve: null,
        timer: null,
        onAbort: null,
      }
      const cleanup = () => {
        clearTimeout(waiter.timer)
        signal.removeEventListener('abort', waiter.onAbort)
        const index = queue.indexOf(waiter)
        if (index >= 0) queue.splice(index, 1)
      }
      waiter.onAbort = () => {
        cleanup()
        reject(new HttpError(499, '渲染已取消'))
      }
      waiter.timer = setTimeout(() => {
        cleanup()
        reject(new HttpError(503, '浏览器繁忙，请稍后重试'))
      }, queueTimeoutMs)
      waiter.resolve = () => {
        clearTimeout(waiter.timer)
        signal.removeEventListener('abort', waiter.onAbort)
        active += 1
        resolvePromise()
      }
      signal.addEventListener('abort', waiter.onAbort, { once: true })
      queue.push(waiter)
    })
  }

  function release() {
    active = Math.max(0, active - 1)
    while (queue.length && active < concurrency) {
      const next = queue.shift()
      if (next) next.resolve()
    }
  }

  function requireService(req) {
    if (!serviceToken) return
    const supplied = req.headers['x-suance-service']
    if (typeof supplied !== 'string' || !safeEqual(supplied.trim(), serviceToken))
      throw new HttpError(401, 'unauthorized')
  }

  async function handleRender(req, res) {
    requireService(req)
    const body = await readBody(req)
    let target
    try {
      target = publicWebUrl(body.url)
    } catch (error) {
      throw new HttpError(400, error?.message || '网址无效')
    }
    const conversationId = String(body.conversationId || '')
      .replace(/[^a-zA-Z0-9._:-]/g, '')
      .slice(0, 100)
    const waitMs = intValue(body.waitMs, 0, 0, 5000)
    const scroll = body.scroll !== false

    const controller = new AbortController()
    res.on('close', () => {
      if (!res.writableEnded) controller.abort()
    })
    await acquire(controller.signal)
    let timedOut = false
    const timer = setTimeout(() => {
      timedOut = true
      controller.abort()
    }, totalTimeoutMs)
    const started = Date.now()
    try {
      const result = await render(target.href, {
        signal: controller.signal,
        conversationId,
        waitMs,
        scroll,
      })
      if (res.writableEnded || res.destroyed) return
      const payload = {
        renderer: 'chromium',
        ...result,
        elapsedMs: result.elapsedMs ?? Date.now() - started,
      }
      writeJson(res, 200, payload)
      logger.log?.(
        `[${SERVICE}] conversation=${conversationId || '-'} host=${target.hostname} ms=${payload.elapsedMs} chars=${payload.textLength || 0}`,
      )
    } catch (error) {
      if (res.writableEnded || res.destroyed) return
      if (timedOut) throw new HttpError(504, '浏览器渲染超时，请换来源重试')
      if (error instanceof HttpError) throw error
      const status = Number(error?.status)
      if (status >= 400 && status < 500) throw new HttpError(status, error.message)
      throw error
    } finally {
      clearTimeout(timer)
      release()
    }
  }

  const server = createServer(async (req, res) => {
    try {
      const url = new URL(req.url || '/', 'http://localhost')
      if (req.method === 'GET' && url.pathname === '/healthz') {
        return writeJson(res, 200, {
          ok: true,
          service: SERVICE,
          active,
          queued: queue.length,
          concurrency,
        })
      }
      if (url.pathname === '/render') {
        if (req.method !== 'POST') throw new HttpError(405, 'method not allowed')
        return await handleRender(req, res)
      }
      throw new HttpError(404, 'not found')
    } catch (error) {
      if (res.writableEnded || res.destroyed) return
      if (error instanceof HttpError) {
        if (error.status !== 499) writeJson(res, error.status, { error: error.message })
        return
      }
      logger.error?.(`[${SERVICE}] error: ${error?.message || error}`)
      writeJson(res, 500, { error: '浏览器渲染失败' })
    }
  })

  let boundUrl = ''
  function listen(listenPort = port, listenHost = host) {
    return new Promise((resolvePromise, reject) => {
      server.once('error', reject)
      server.listen(listenPort, listenHost, () => {
        server.removeListener('error', reject)
        const address = server.address()
        const actualPort = typeof address === 'object' && address ? address.port : listenPort
        const shownHost = listenHost === '0.0.0.0' ? '127.0.0.1' : listenHost
        boundUrl = `http://${shownHost}:${actualPort}`
        resolvePromise({ host: listenHost, port: actualPort, url: boundUrl })
      })
    })
  }

  function close() {
    if (closed) return Promise.resolve()
    closed = true
    return new Promise((resolvePromise) => {
      for (const waiter of queue.splice(0)) {
        clearTimeout(waiter.timer)
        waiter.onAbort?.()
      }
      const timer = setTimeout(() => {
        try {
          server.closeAllConnections()
        } catch {}
      }, 2000)
      timer.unref?.()
      server.close(() => {
        clearTimeout(timer)
        resolvePromise()
      })
      try {
        server.closeIdleConnections()
      } catch {}
    })
  }

  return {
    server,
    listen,
    close,
    chromePath,
    get url() {
      return boundUrl
    },
    get active() {
      return active
    },
    get queued() {
      return queue.length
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
  } catch (error) {
    console.error(`[${SERVICE}] failed to start: ${error?.message || error}`)
    process.exit(1)
  }
  let stopping = false
  const stop = async () => {
    if (stopping) return
    stopping = true
    try {
      await service.close()
    } catch {}
    process.exit(0)
  }
  process.on('SIGTERM', stop)
  process.on('SIGINT', stop)
  service
    .listen()
    .then(({ host, port }) => {
      console.log(
        `[${SERVICE}] listening on ${host}:${port} (chrome: ${service.chromePath}, concurrency: 1 browser per request)`,
      )
    })
    .catch((error) => {
      console.error(`[${SERVICE}] failed to listen: ${error?.message || error}`)
      process.exit(1)
    })
}

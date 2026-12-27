import { Resolver } from 'node:dns/promises'
import { BlockList, isIP } from 'node:net'
import net from 'node:net'

const blocked = new BlockList()
for (const [address, bits] of [
  ['0.0.0.0', 8], ['10.0.0.0', 8], ['100.64.0.0', 10], ['127.0.0.0', 8],
  ['169.254.0.0', 16], ['172.16.0.0', 12], ['192.0.0.0', 24], ['192.0.2.0', 24],
  ['192.88.99.0', 24], ['192.168.0.0', 16], ['198.18.0.0', 15],
  ['198.51.100.0', 24], ['203.0.113.0', 24], ['224.0.0.0', 3],
]) blocked.addSubnet(address, bits)

export class UrlError extends Error {
  constructor(message) {
    super(message)
    this.status = 400
  }
}

/** Public HTTPS URL with no custom port, credentials, IP literal, or internal suffix. */
export function publicWebUrl(value) {
  let u
  try { u = new URL(value) } catch {}
  if (!(
    u?.protocol === 'https:' && !u.port && !u.username && !u.password &&
      !isIP(u.hostname.replace(/^\[|\]$/g, '')) && !u.hostname.endsWith('.') &&
      /^(?:[a-z0-9-]+\.)+[a-z][a-z0-9-]+$/i.test(u.hostname) &&
      !/\.(?:local|localhost|internal|lan|test|invalid|example|onion)$/i.test(u.hostname) &&
      u.href.length <= 3000
  )) throw new UrlError('请输入公开网站的 HTTPS 链接，不能使用内网地址或自定义端口')
  u.hash = ''
  return u
}

export function publicAddress(rows) {
  if (!(rows.length && rows.every((x) => isIP(x.address) === 4 && !blocked.check(x.address))))
    throw new UrlError('该网站没有可用的公网 IPv4 地址')
  return rows[0].address
}

/**
 * Resolve a hostname and validate that every returned address is a public IPv4.
 * Tests can inject `resolve4` to simulate DNS rebinding; production uses c-ares.
 */
export async function resolvePublicHost(hostname, { signal, timeoutMs = 4000, resolve4 } = {}) {
  signal?.throwIfAborted?.()
  if (typeof resolve4 === 'function') {
    try {
      const raw = await resolve4(hostname)
      signal?.throwIfAborted?.()
      const rows = (Array.isArray(raw) ? raw : []).map((item) =>
        typeof item === 'string' ? { address: item } : item,
      )
      return publicAddress(rows)
    } catch (error) {
      signal?.throwIfAborted?.()
      if (error instanceof UrlError) throw error
      throw new UrlError('无法解析来源站点的公网地址')
    }
  }
  const resolver = new Resolver({ timeout: timeoutMs, tries: 2 })
  const stop = () => resolver.cancel()
  signal?.addEventListener('abort', stop, { once: true })
  try {
    const rows = (await resolver.resolve4(hostname)).map((ip) => ({ address: ip }))
    return publicAddress(rows)
  } catch (error) {
    signal?.throwIfAborted?.()
    if (error instanceof UrlError) throw error
    throw new UrlError('无法解析来源站点的公网地址')
  } finally {
    signal?.removeEventListener('abort', stop)
  }
}

/** Per-request URL/DNS checker (no cross-request DNS cache). */
export function createUrlChecker({ signal, resolve4 } = {}) {
  const checkHost = (hostname) => resolvePublicHost(hostname, { signal, resolve4 })
  return {
    async main(raw) {
      const u = publicWebUrl(raw)
      await checkHost(u.hostname)
      return u
    },
    async request(raw) {
      const u = publicWebUrl(raw)
      await checkHost(u.hostname)
      return u
    },
  }
}

/**
 * One policy object shared by the main navigation, redirects, resource route
 * checks, and the egress proxy. Each decision resolves and validates afresh;
 * the proxy then connects to that exact verified IP, never to Chromium's
 * separately resolved address.
 */
export function createEgressGate({ signal, resolve4, timeoutMs = 4000 } = {}) {
  async function checkUrl(raw) {
    const url = publicWebUrl(raw)
    const address = await resolvePublicHost(url.hostname, { signal, resolve4, timeoutMs })
    return { url, address }
  }
  async function connectTarget(authority) {
    const raw = String(authority || '').trim()
    const match = /^([^:\s]+):(\d+)$/.exec(raw)
    if (!match) throw new UrlError('代理目标地址无效')
    const port = Number(match[2])
    if (port !== 443) throw new UrlError('仅允许连接 HTTPS 默认端口')
    const url = publicWebUrl('https://' + match[1] + '/')
    const address = await resolvePublicHost(url.hostname, { signal, resolve4, timeoutMs })
    return { host: url.hostname, port: 443, address }
  }
  return { checkUrl, connectTarget }
}

/**
 * Loopback HTTP CONNECT proxy used by Chromium. Chromium never connects to a
 * target hostname directly: the proxy resolves + validates each destination,
 * then opens the TCP connection to that verified IPv4. This removes the DNS
 * rebinding TOCTOU window for main requests, redirects, and resources alike.
 */
export async function createPinnedProxy({
  gate,
  signal,
  connect = (opts) => net.connect(opts),
  timeoutMs = 15000,
} = {}) {
  if (!gate) throw new Error('createPinnedProxy requires a gate')
  const sockets = new Set()
  const track = (socket) => {
    sockets.add(socket)
    const forget = () => sockets.delete(socket)
    socket.once('close', forget)
    socket.on('error', () => {})
    return socket
  }
  const reply = (socket, status, reason) => {
    try {
      socket.end(
        `HTTP/1.1 ${status} ${reason}\r\nConnection: close\r\nContent-Length: 0\r\n\r\n`,
      )
    } catch {}
  }

  function handleClient(client) {
    track(client)
    let buffer = ''
    let headerSeen = false
    const onData = (chunk) => {
      if (headerSeen) return
      buffer += chunk.toString('latin1')
      if (buffer.length > 32768) {
        headerSeen = true
        client.off('data', onData)
        reply(client, 400, 'Bad Request')
        return
      }
      const headerEnd = buffer.indexOf('\r\n\r\n')
      if (headerEnd < 0) return
      headerSeen = true
      client.off('data', onData)
      const firstLine = buffer.slice(0, headerEnd).split('\r\n')[0] || ''
      const leftover = buffer.slice(headerEnd + 4)
      const match = /^CONNECT\s+(\S+)\s+HTTP\/1\.[01]$/i.exec(firstLine)
      if (!match) {
        reply(client, 405, 'Method Not Allowed')
        return
      }
      if (signal?.aborted) {
        client.destroy()
        return
      }
      gate
        .connectTarget(match[1])
        .then((target) => {
          if (signal?.aborted || client.destroyed) {
            client.destroy()
            return
          }
          let upstream
          try {
            upstream = track(connect({ host: target.address, port: target.port }))
          } catch {
            reply(client, 502, 'Bad Gateway')
            return
          }
          let settled = false
          const fail = (status, reason) => {
            if (settled) return
            settled = true
            reply(client, status, reason)
            upstream.destroy()
          }
          upstream.once('error', () => fail(502, 'Bad Gateway'))
          upstream.setTimeout?.(timeoutMs, () => fail(504, 'Gateway Timeout'))
          upstream.once('connect', () => {
            if (settled) return
            if (signal?.aborted || client.destroyed) {
              fail(499, 'Cancelled')
              return
            }
            settled = true
            try {
              client.write('HTTP/1.1 200 Connection Established\r\nProxy-Agent: suance-browser\r\n\r\n')
            } catch {
              upstream.destroy()
              return
            }
            if (leftover) upstream.write(leftover)
            client.once('close', () => upstream.destroy())
            upstream.once('close', () => client.destroy())
            client.pipe(upstream)
            upstream.pipe(client)
          })
        })
        .catch(() => {
          if (!client.destroyed) reply(client, 403, 'Forbidden')
        })
    }
    client.on('data', onData)
  }

  const server = net.createServer(handleClient)
  await new Promise((resolvePromise, reject) => {
    const onError = (error) => {
      server.off('listening', onListening)
      reject(error)
    }
    const onListening = () => {
      server.off('error', onError)
      resolvePromise()
    }
    server.once('error', onError)
    server.once('listening', onListening)
    server.listen(0, '127.0.0.1')
  })
  const port = server.address().port

  let closing = null
  const close = () => {
    if (closing) return closing
    closing = new Promise((resolvePromise) => {
      signal?.removeEventListener('abort', onAbort)
      for (const socket of sockets) {
        try { socket.destroy() } catch {}
      }
      sockets.clear()
      try {
        server.closeAllConnections?.()
      } catch {}
      server.close(() => resolvePromise())
    })
    return closing
  }
  const onAbort = () => {
    close().catch(() => {})
  }
  signal?.addEventListener('abort', onAbort, { once: true })
  return { server, port, url: `http://127.0.0.1:${port}`, close }
}

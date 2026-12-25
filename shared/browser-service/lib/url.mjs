import { Resolver } from 'node:dns/promises'
import { BlockList, isIP } from 'node:net'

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

export async function resolvePublicHost(hostname, { signal, timeoutMs = 4000 } = {}) {
  signal?.throwIfAborted?.()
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

/** Per-render DNS/URL checker with a short-lived hostname cache. */
export function createUrlChecker({ signal } = {}) {
  const cache = new Map()
  const checkHost = (hostname) => {
    const key = hostname.toLowerCase()
    let pending = cache.get(key)
    if (!pending) {
      pending = resolvePublicHost(key, { signal })
      cache.set(key, pending)
    }
    return pending
  }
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

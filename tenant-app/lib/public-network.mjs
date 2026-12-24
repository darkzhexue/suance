import { Resolver } from 'node:dns/promises'
import { get } from 'node:https'
import { BlockList, isIP } from 'node:net'
import { check } from './logic.mjs'

const blocked = new BlockList()
for (const [address, bits] of [
  ['0.0.0.0', 8], ['10.0.0.0', 8], ['100.64.0.0', 10], ['127.0.0.0', 8],
  ['169.254.0.0', 16], ['172.16.0.0', 12], ['192.0.0.0', 24], ['192.0.2.0', 24],
  ['192.88.99.0', 24], ['192.168.0.0', 16], ['198.18.0.0', 15],
  ['198.51.100.0', 24], ['203.0.113.0', 24], ['224.0.0.0', 3],
]) blocked.addSubnet(address, bits)

export function webUrl(value) {
  let u
  try { u = new URL(value) } catch {}
  check(
    u?.protocol === 'https:' && !u.port && !u.username && !u.password &&
      !isIP(u.hostname.replace(/^\[|\]$/g, '')) && !u.hostname.endsWith('.') &&
      /^(?:[a-z0-9-]+\.)+[a-z][a-z0-9-]+$/i.test(u.hostname) &&
      !/\.(?:local|localhost|internal|lan|test|invalid|example|onion)$/i.test(u.hostname) &&
      u.href.length <= 3000,
    '请输入公开网站的 HTTPS 链接，不能使用内网地址或自定义端口',
  )
  u.hash = ''
  return u
}

export function publicAddress(rows) {
  check(rows.length && rows.every((x) => isIP(x.address) === 4 && !blocked.check(x.address)),
    '该网站没有可用的公网 IPv4 地址')
  return rows[0].address
}

export async function getPublicWeb(u, { signal, headers }) {
  signal.throwIfAborted()
  const resolver = new Resolver({ timeout: 4000, tries: 2 })
  const stop = () => resolver.cancel()
  signal.addEventListener('abort', stop, { once: true })
  let address
  try {
    address = publicAddress((await resolver.resolve4(u.hostname)).map((ip) => ({ address: ip })))
  } catch (error) {
    signal.throwIfAborted()
    if (error.message.startsWith('校验：')) throw error
    check(false, '无法解析来源站点的公网地址')
  } finally {
    signal.removeEventListener('abort', stop)
  }
  signal.throwIfAborted()
  return new Promise((resolve, reject) => {
    const req = get(u, {
      agent: false,
      headers,
      signal,
      family: 4,
      lookup: (_hostname, options, callback) =>
        options.all ? callback(null, [{ address, family: 4 }]) : callback(null, address, 4),
    }, (r) => resolve({
      status: r.statusCode,
      ok: r.statusCode >= 200 && r.statusCode < 300,
      headers: new Headers(Object.fromEntries(
        Object.entries(r.headers).filter(([, v]) => typeof v === 'string'),
      )),
      body: r,
    }))
    req.once('error', reject)
  })
}

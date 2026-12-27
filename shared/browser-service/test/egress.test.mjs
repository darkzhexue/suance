import test from 'node:test'
import assert from 'node:assert/strict'
import net from 'node:net'
import { PassThrough } from 'node:stream'
import { createEgressGate, createPinnedProxy } from '../lib/url.mjs'

function resolver(entries) {
  const calls = new Map()
  return async (host) => {
    if (!Object.hasOwn(entries, host)) throw new Error('NXDOMAIN')
    const count = calls.get(host) || 0
    calls.set(host, count + 1)
    const entry = entries[host]
    return typeof entry === 'function' ? entry(count) : entry
  }
}

function rawConnect(port, authority) {
  return new Promise((resolvePromise, reject) => {
    const socket = net.connect({ host: '127.0.0.1', port }, () => {
      socket.write(`CONNECT ${authority} HTTP/1.1\r\nHost: ${authority}\r\n\r\n`)
    })
    let data = ''
    const timer = setTimeout(() => {
      socket.destroy()
      reject(new Error('CONNECT timeout: ' + data))
    }, 2000)
    socket.setEncoding('latin1')
    socket.on('data', (chunk) => {
      data += chunk
      if (!data.includes('\r\n\r\n')) return
      clearTimeout(timer)
      const status = Number(data.split(' ')[1]) || 0
      socket.destroy()
      resolvePromise({ status, raw: data })
    })
    socket.on('error', (error) => {
      clearTimeout(timer)
      reject(error)
    })
  })
}

function fakeConnect(calls) {
  return (options) => {
    calls.push(options)
    const stream = new PassThrough()
    setImmediate(() => stream.emit('connect'))
    return stream
  }
}

test('出站代理 · DNS 首次公网、连接前切私网时阻断，不连接私网地址', async (t) => {
  const connectCalls = []
  const gate = createEgressGate({
    resolve4: resolver({
      'rebind.example.com': (count) => (count === 0 ? ['8.8.8.8'] : ['10.0.0.7']),
    }),
  })
  const proxy = await createPinnedProxy({ gate, connect: fakeConnect(connectCalls) })
  t.after(() => proxy.close())

  const checked = await gate.checkUrl('https://rebind.example.com/')
  assert.equal(checked.address, '8.8.8.8')

  // Simulates Chromium's CONNECT arriving after DNS changed to a private address.
  const blocked = await rawConnect(proxy.port, 'rebind.example.com:443')
  assert.equal(blocked.status, 403)
  assert.equal(connectCalls.length, 0, 'must not open any upstream TCP connection')
})

test('出站代理 · 公网 URL 重定向到内网地址或解析到私网的域名必须阻断', async (t) => {
  const connectCalls = []
  const gate = createEgressGate({
    resolve4: resolver({
      'public.example.com': ['93.184.216.34'],
      'internal.example.com': ['10.0.0.2'],
    }),
  })
  const proxy = await createPinnedProxy({ gate, connect: fakeConnect(connectCalls) })
  t.after(() => proxy.close())

  assert.equal((await gate.checkUrl('https://public.example.com/')).address, '93.184.216.34')

  // Redirect target is an IP literal / internal hostname → policy rejects before connection.
  await assert.rejects(() => gate.checkUrl('https://10.0.0.1/'), /公开网站|HTTPS/)
  await assert.rejects(() => gate.checkUrl('https://internal.example.com/'), /公网 IPv4/)
  const blockedHost = await rawConnect(proxy.port, 'internal.example.com:443')
  assert.equal(blockedHost.status, 403)
  const blockedPort = await rawConnect(proxy.port, 'public.example.com:8443')
  assert.equal(blockedPort.status, 403)
  assert.equal(connectCalls.length, 0)
})

test('出站代理 · 页面资源域名加载时解析到私网必须阻断，公网连接固定到已验证 IPv4', async (t) => {
  const connectCalls = []
  const gate = createEgressGate({
    resolve4: resolver({
      'page.example.com': ['93.184.216.34'],
      'cdn.example.com': ['192.168.1.20'],
    }),
  })
  const proxy = await createPinnedProxy({ gate, connect: fakeConnect(connectCalls) })
  t.after(() => proxy.close())

  const main = await rawConnect(proxy.port, 'page.example.com:443')
  assert.equal(main.status, 200)
  assert.equal(connectCalls.length, 1)
  assert.deepEqual(connectCalls[0], { host: '93.184.216.34', port: 443 })

  // Resource request to another host whose DNS answer is private is rejected.
  const resource = await rawConnect(proxy.port, 'cdn.example.com:443')
  assert.equal(resource.status, 403)
  assert.equal(connectCalls.length, 1)
  assert.ok(connectCalls.every((c) => c.host !== '192.168.1.20'))
})

test('出站代理 · 拒绝非 CONNECT 方法和非法目标格式', async (t) => {
  const connectCalls = []
  const gate = createEgressGate({ resolve4: resolver({ 'page.example.com': ['8.8.8.8'] }) })
  const proxy = await createPinnedProxy({ gate, connect: fakeConnect(connectCalls) })
  t.after(() => proxy.close())

  const nonConnect = await new Promise((resolvePromise, reject) => {
    const socket = net.connect({ host: '127.0.0.1', port: proxy.port }, () => {
      socket.write('GET https://page.example.com/ HTTP/1.1\r\nHost: page.example.com\r\n\r\n')
    })
    let data = ''
    socket.setEncoding('latin1')
    socket.on('data', (chunk) => (data += chunk))
    socket.on('end', () => resolvePromise(data))
    socket.on('error', reject)
  })
  assert.match(nonConnect, /405/)
  assert.equal(connectCalls.length, 0)
  const bad = await rawConnect(proxy.port, 'bad-target-without-port')
  assert.equal(bad.status, 403)
  assert.equal(connectCalls.length, 0)
})

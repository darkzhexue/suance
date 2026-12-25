import test from 'node:test'
import assert from 'node:assert/strict'
import { createService } from '../server.mjs'
import { publicAddress, publicWebUrl } from '../lib/url.mjs'

const delay = (ms) => new Promise((resolve) => setTimeout(resolve, ms))

async function post(base, body, token = 'test-token') {
  const res = await fetch(base + '/render', {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      ...(token ? { 'X-Suance-Service': token } : {}),
    },
    body: JSON.stringify(body),
  })
  return { status: res.status, body: await res.json() }
}

test('浏览器服务 · 每次请求单独调用渲染器，串行排队并在结束后清空活跃计数', { timeout: 15000 }, async (t) => {
  let calls = 0
  let active = 0
  let maxActive = 0
  const contexts = []
  const service = createService({
    serviceToken: 'test-token',
    concurrency: 1,
    queueTimeoutMs: 2000,
    totalTimeoutMs: 5000,
    render: async (url, options) => {
      calls += 1
      contexts.push(options.conversationId)
      active += 1
      maxActive = Math.max(maxActive, active)
      try {
        await delay(60)
        if (url.endsWith('/blocked')) {
          const error = new Error('页面需要登录或人机验证，自动浏览器无法读取')
          error.status = 422
          throw error
        }
        return {
          ok: true,
          requestedUrl: url,
          url,
          title: '渲染测试',
          text: '这里是浏览器渲染后的正文内容。'.repeat(12),
          textLength: '这里是浏览器渲染后的正文内容。'.repeat(12).length,
          status: 200,
          elapsedMs: 60,
        }
      } finally {
        active -= 1
      }
    },
  })
  const info = await service.listen(0, '127.0.0.1')
  t.after(() => service.close())

  let res = await fetch(info.url + '/healthz')
  assert.equal(res.status, 200)
  const health = await res.json()
  assert.deepEqual(
    { ok: health.ok, service: health.service, active: health.active, queued: health.queued, concurrency: health.concurrency },
    { ok: true, service: 'browser-service', active: 0, queued: 0, concurrency: 1 },
  )

  assert.equal((await post(info.url, { url: 'https://example.com/' }, '')).status, 401)
  assert.equal((await post(info.url, { url: 'https://example.com/' }, 'wrong')).status, 401)
  assert.equal((await post(info.url, { url: 'http://127.0.0.1/' })).status, 400)
  assert.equal((await post(info.url, { url: 'https://a.com:8443/' })).status, 400)
  assert.equal(calls, 0)

  res = await post(info.url, { url: 'https://example.com/page', conversationId: 'conv-a' })
  assert.equal(res.status, 200)
  assert.equal(res.body.ok, true)
  assert.equal(res.body.renderer, 'chromium')
  assert.equal(res.body.title, '渲染测试')
  assert.match(res.body.text, /浏览器渲染后的正文/)
  assert.equal(calls, 1)
  assert.deepEqual(contexts, ['conv-a'])
  assert.equal(service.active, 0)
  assert.equal(service.queued, 0)

  // Two different conversations arrive together: each gets its own renderer call,
  // but the shared service keeps at most one browser alive at a time.
  const [a, b] = await Promise.all([
    post(info.url, { url: 'https://example.com/a', conversationId: 'conv-a' }),
    post(info.url, { url: 'https://example.com/b', conversationId: 'conv-b' }),
  ])
  assert.equal(a.status, 200)
  assert.equal(b.status, 200)
  assert.equal(calls, 3)
  assert.equal(maxActive, 1)
  assert.equal(service.active, 0)
  assert.equal(service.queued, 0)

  res = await post(info.url, { url: 'https://example.com/blocked', conversationId: 'conv-c' })
  assert.equal(res.status, 422)
  assert.match(res.body.error, /人机验证/)
  assert.equal(service.active, 0)
})

test('浏览器服务 · 排队超时返回 503 且不卡住后续请求', { timeout: 10000 }, async (t) => {
  const service = createService({
    serviceToken: 'test-token',
    concurrency: 1,
    queueTimeoutMs: 500,
    totalTimeoutMs: 3000,
    render: async (url) => {
      await delay(900)
      return {
        ok: true,
        requestedUrl: url,
        url,
        title: '慢页面',
        text: '慢页面正文'.repeat(20),
        textLength: 120,
        status: 200,
      }
    },
  })
  const info = await service.listen(0, '127.0.0.1')
  t.after(() => service.close())
  const first = post(info.url, { url: 'https://example.com/slow' })
  await delay(20)
  const second = await post(info.url, { url: 'https://example.com/queued' })
  assert.equal(second.status, 503)
  assert.match(second.body.error, /繁忙/)
  assert.equal((await first).status, 200)
  assert.equal(service.active, 0)
})

test('浏览器服务 · 地址校验拒绝内网/IP/非默认端口和公开地址解析', () => {
  for (const url of [
    'http://example.com/',
    'https://127.0.0.1/',
    'https://[::1]/',
    'https://localhost/',
    'https://a.local/',
    'https://a.internal/',
    'https://a.com:8443/',
    'https://user@a.com/',
    'https://example.com:443.evil.test/',
  ]) {
    assert.throws(() => publicWebUrl(url), /公开网站|HTTPS/, url)
  }
  assert.equal(publicWebUrl('https://example.com/a#frag').href, 'https://example.com/a')
  for (const list of [
    [],
    [{ address: '10.0.0.2' }],
    [{ address: '8.8.8.8' }, { address: '169.254.169.254' }],
    [{ address: '100.100.100.200' }],
    [{ address: '2001:4860:4860::8888' }],
  ]) {
    assert.throws(() => publicAddress(list), /公网 IPv4/)
  }
  assert.equal(publicAddress([{ address: '8.8.8.8' }]), '8.8.8.8')
})

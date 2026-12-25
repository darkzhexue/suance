import test from 'node:test'
import assert from 'node:assert/strict'
import { createServer } from 'node:http'
import { once } from 'node:events'
import { browserConfigured, renderWithBrowser } from '../lib/browser.mjs'

test('浏览器渲染客户端 · 携带租户令牌与会话 ID，映射服务错误', { timeout: 10000 }, async (t) => {
  const oldUrl = process.env.BROWSER_SERVICE_URL
  const oldToken = process.env.SHARED_SERVICE_TOKEN
  t.after(() => {
    if (oldUrl === undefined) delete process.env.BROWSER_SERVICE_URL
    else process.env.BROWSER_SERVICE_URL = oldUrl
    if (oldToken === undefined) delete process.env.SHARED_SERVICE_TOKEN
    else process.env.SHARED_SERVICE_TOKEN = oldToken
  })
  const seen = []
  const srv = createServer(async (req, res) => {
    let raw = ''
    for await (const part of req) raw += part
    const body = JSON.parse(raw || '{}')
    seen.push({ url: req.url, token: req.headers['x-suance-service'], body })
    if (body.url.endsWith('/fail')) {
      res.writeHead(422, { 'Content-Type': 'application/json' })
      res.end(JSON.stringify({ error: '页面需要登录或人机验证，自动浏览器无法读取' }))
      return
    }
    res.writeHead(200, { 'Content-Type': 'application/json' })
    res.end(
      JSON.stringify({
        ok: true,
        url: body.url,
        title: '动态测试',
        text: '浏览器渲染后的公开正文。'.repeat(12),
        textLength: 144,
        status: 200,
        renderer: 'chromium',
        elapsedMs: 12,
      }),
    )
  })
  srv.listen(0, '127.0.0.1')
  await once(srv, 'listening')
  t.after(() => srv.close())
  process.env.BROWSER_SERVICE_URL = `http://127.0.0.1:${srv.address().port}/`
  process.env.SHARED_SERVICE_TOKEN = 'svc-token'
  assert.equal(browserConfigured(), true)
  const out = await renderWithBrowser('https://example.com/app', {
    query: '价格',
    conversationId: 'conv-9',
    signal: new AbortController().signal,
  })
  assert.equal(out.renderer, 'chromium')
  assert.equal(out.title, '动态测试')
  assert.match(out.text, /浏览器渲染后的公开正文/)
  assert.deepEqual(seen[0], {
    url: '/render',
    token: 'svc-token',
    body: { url: 'https://example.com/app', query: '价格', conversationId: 'conv-9' },
  })
  await assert.rejects(
    renderWithBrowser('https://example.com/fail', { signal: new AbortController().signal }),
    /人机验证/,
  )
})

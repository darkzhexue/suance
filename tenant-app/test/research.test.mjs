import test from 'node:test'
import assert from 'node:assert/strict'
import { webUrl, publicAddress } from '../lib/public-network.mjs'
import { lookup, parsePublic, searchRequest, publicUrl, extractWeb } from '../lib/research.mjs'
import { thinkingParams, messagesOf } from '../lib/stream.mjs'
import { instruction } from '../plugins/studio.mjs'
import { createSearchGuard } from '../lib/search-guard.mjs'

function setSearchEnv(t, values = {}) {
  const keys = ['DEEPSEEK_API_KEY', 'DEEPSEEK_SEARCH_API_KEY', 'DEEPSEEK_BASE_URL', 'DEEPSEEK_SEARCH_URL', 'BRAVE_SEARCH_API_KEY', 'SEARCH_PROVIDER']
  const old = Object.fromEntries(keys.map((k) => [k, process.env[k]]))
  for (const k of keys) delete process.env[k]
  Object.assign(process.env, values)
  t.after(() => {
    for (const k of keys) {
      if (old[k] === undefined) delete process.env[k]
      else process.env[k] = old[k]
    }
  })
}

test('全网查价从多个行业站点取线索，原厂采集仍独立', async (t) => {
  const urls = [
    'https://api-docs.deepseek.com/pricing/',
    'https://help.aliyun.com/model-pricing',
    'https://www.volcengine.com/pricing',
    'https://www.autodl.com/pricing',
    'https://www.huaweicloud.com/modelarts',
  ]
  t.mock.method(globalThis, 'fetch', async (url) => {
    assert.equal(url.hostname, 'api.search.brave.com')
    assert.match(url.searchParams.get('q'), /Token API 公开定价$/)
    return Response.json({ web: { results: [
      ...urls.map((url) => ({ url, title: '对照样本', description: '这是<b>检索摘要</b>' })),
      { url: 'http://127.0.0.1/status' },
    ] } })
  })
  setSearchEnv(t, { BRAVE_SEARCH_API_KEY: 'offline-fixture' })
  const query = 'Token API 公开定价', signal = new AbortController().signal
  assert.equal(searchRequest({ query }, true).u.searchParams.get('q'), query)
  assert.equal(searchRequest({ query, domain: 'aliyun.com' }, true).u.searchParams.get('q'), 'site:aliyun.com ' + query)
  const results = await lookup({ query }, signal, true)
  assert.deepEqual(results.map((v) => v.url), urls)
  assert.equal(results[0].snippet, '这是检索摘要')
  const filtered = await lookup({ query, domain: 'aliyun.com' }, signal, true)
  assert.deepEqual(filtered.map((v) => v.url), [urls[1]])
  assert.throws(() => publicUrl(urls[1]), /仅支持列表/)
})

test('无 Brave Key 时使用内置 Bing 搜索并支持域名过滤', async (t) => {
  setSearchEnv(t)
  const calls = []
  t.mock.method(globalThis, 'fetch', async (url) => {
    calls.push(url.hostname)
    return new Response(
      '<html><body><ol>' +
        '<li class="b_algo"><h2><a href="https://api-docs.deepseek.com/zh-cn/quick_start/pricing/">模型 &amp; 价格</a></h2><div class="b_caption"><p>价格以 <b>百万 tokens</b> 计。</p></div></li>' +
        '<li class="b_algo"><h2><a href="https://example.com/other">其他结果</a></h2><div class="b_caption"><p>别的摘要</p></div></li>' +
        '<li class="b_algo"><h2><a href="http://127.0.0.1/private">不安全地址</a></h2><p>忽略</p></li>' +
        '</ol></body></html>',
      { status: 200, headers: { 'content-type': 'text/html' } },
    )
  })
  const signal = new AbortController().signal
  const results = await lookup({ query: 'DeepSeek API 价格 内置搜索验证 A' }, signal, true)
  assert.equal(calls[0], 'cn.bing.com')
  assert.deepEqual(results.map((x) => x.url), [
    'https://api-docs.deepseek.com/zh-cn/quick_start/pricing/',
    'https://example.com/other',
  ])
  assert.equal(results[0].title, '模型 & 价格')
  assert.equal(results[0].snippet, '价格以 百万 tokens 计。')
  const filtered = await lookup({ query: 'DeepSeek API 价格 内置搜索验证 B', domain: 'api-docs.deepseek.com' }, signal, true)
  assert.deepEqual(filtered.map((x) => x.url), ['https://api-docs.deepseek.com/zh-cn/quick_start/pricing/'])
})

test('Bing 不可用时回退 360 搜索', async (t) => {
  setSearchEnv(t)
  const calls = []
  t.mock.method(globalThis, 'fetch', async (url) => {
    calls.push(url.hostname)
    if (url.hostname === 'www.so.com') {
      return new Response(
        '<html><body><ul><li class="res-list"><h3><a href="https://www.so.com/link?m=x" data-mdurl="https://help.aliyun.com/model-pricing">阿里云模型定价</a></h3><p class="res-desc">按百万 tokens 计费。</p></li></ul></body></html>',
        { status: 200, headers: { 'content-type': 'text/html' } },
      )
    }
    return new Response('', { status: 503 })
  })
  const results = await lookup({ query: '模型价格 回退 360 验证' }, new AbortController().signal, true)
  assert.ok(calls.includes('www.so.com'))
  assert.deepEqual(results.map((x) => x.url), ['https://help.aliyun.com/model-pricing'])
  assert.equal(results[0].snippet, '按百万 tokens 计费。')
})

test('配置 DeepSeek Key 时优先使用 DeepSeek Search API', async (t) => {
  setSearchEnv(t, { DEEPSEEK_API_KEY: 'ds-fixture' })
  const calls = []
  t.mock.method(globalThis, 'fetch', async (url, options) => {
    calls.push({ url: String(url), options })
    assert.equal(String(url), 'https://api.deepseek.com/v1/tools/search')
    assert.equal(options.method, 'POST')
    assert.equal(options.headers.Authorization, 'Bearer ds-fixture')
    const body = JSON.parse(options.body)
    assert.match(body.query, /^site:api-docs\.deepseek\.com DeepSeek 搜索验证$/)
    assert.equal(body.count, 10)
    return Response.json({
      type: 'search',
      results: [
        { title: '模型 & 价格', url: 'https://api-docs.deepseek.com/zh-cn/quick_start/pricing/', snippet: '按百万 tokens 计费', summary: '长摘要', site_name: 'DeepSeek' },
        ...['a', 'b', 'c', 'd'].map((id) => ({ title: '结果 ' + id, url: 'https://api-docs.deepseek.com/' + id, snippet: '摘要 ' + id })),
        { title: '不安全地址', url: 'http://127.0.0.1/private', snippet: '忽略' },
      ],
    })
  })
  const results = await lookup({ query: 'DeepSeek 搜索验证', domain: 'api-docs.deepseek.com' }, new AbortController().signal, true)
  assert.equal(calls.length, 1)
  assert.deepEqual(results.map((x) => x.url), [
    'https://api-docs.deepseek.com/zh-cn/quick_start/pricing/',
    'https://api-docs.deepseek.com/a',
    'https://api-docs.deepseek.com/b',
    'https://api-docs.deepseek.com/c',
    'https://api-docs.deepseek.com/d',
  ])
  assert.equal(results[0].snippet, '按百万 tokens 计费')
})

test('DeepSeek Search API 失败时回退内置搜索', async (t) => {
  setSearchEnv(t, { DEEPSEEK_API_KEY: 'ds-fixture' })
  const calls = []
  t.mock.method(globalThis, 'fetch', async (url, options) => {
    calls.push(url.hostname || String(url))
    if (String(url) === 'https://api.deepseek.com/v1/tools/search') return new Response('', { status: 402 })
    if (url.hostname === 'cn.bing.com') {
      return new Response('<html><body><ol><li class="b_algo"><h2><a href="https://help.aliyun.com/model-pricing">阿里云模型定价</a></h2><p>按百万 tokens 计费</p></li></ol></body></html>', { status: 200, headers: { 'content-type': 'text/html' } })
    }
    return new Response('', { status: 503 })
  })
  const results = await lookup({ query: '模型价格 回退 DeepSeek 验证' }, new AbortController().signal, true)
  assert.equal(calls[0], 'https://api.deepseek.com/v1/tools/search')
  assert.ok(calls.includes('cn.bing.com'))
  assert.deepEqual(results.map((x) => x.url), ['https://help.aliyun.com/model-pricing'])
})

test('跨站读取正文，拒绝非公开地址及不安全跳转，关闭过大响应', async () => {
  const signal = new AbortController().signal
  const source = webUrl('https://api-docs.deepseek.com/price')
  const requested = []
  const output = await parsePublic(source, { query: '输出' }, signal, null, true, async (u) => {
    requested.push(u.hostname)
    if (u.hostname === source.hostname) return Response.redirect('https://help.aliyun.com/detail')
    return new Response('<html><title>定价测试</title><main>' + '输入和输出分别计费，计量单位为每百万 Token。'.repeat(10) + '</main></html>', { headers: { 'Content-Type': 'text/html' } })
  })
  assert.deepEqual(requested, ['api-docs.deepseek.com', 'help.aliyun.com'])
  assert.match(output.excerpt, /每百万 Token/)
  assert.equal(output.mode, 'public-web')
  for (const url of ['http://example.com', 'https://a.local', 'https://127.0.0.1', 'https://[::1]/', 'https://a.com:8123', 'https://user@a.com'])
    assert.throws(() => webUrl(url), /公开网站/)
  for (const address of ['10.0.0.2', '192.168.1.1', '169.254.169.254', '100.100.100.200'])
    assert.throws(() => publicAddress([{ address: '8.8.8.8' }, { address }]), /公网 IPv4/)
  assert.equal(publicAddress([{ address: '8.8.8.8' }]), '8.8.8.8')
  let redirects = 0
  await assert.rejects(parsePublic(source, {}, signal, null, true, async () => {
    redirects++
    return Response.redirect('https://127.0.0.1/status')
  }), /公开网站/)
  assert.equal(redirects, 1)
  let closed = false
  await assert.rejects(parsePublic(source, {}, signal, null, true,
    async () => new Response(new ReadableStream({ cancel() { closed = true } }),
      { headers: { 'Content-Length': '10000000' } })), /超过大小限制/)
  assert.ok(closed)
})

test('DeepSeek 思考档位和工具续传使用实际协议，兼容网关默认不硬发参数', () => {
  const official = new URL('https://api.deepseek.com/v1'), compatible = new URL('https://gateway.example.com')
  for (const level of ['low', 'high', 'max'])
    assert.deepEqual(thinkingParams(official, level, ''), { thinking: { type: 'enabled' }, reasoning_effort: level })
  assert.deepEqual(thinkingParams(official, 'off', ''), { thinking: { type: 'disabled' } })
  assert.deepEqual(thinkingParams(official, 'standard', ''), {})
  assert.deepEqual(thinkingParams(compatible, 'max', ''), {})
  assert.equal(thinkingParams(compatible, 'max', 'deepseek').reasoning_effort, 'max')
  const history = [{ role: 'assistant', content: [{ type: 'reasoning', text: 'fixture' }, { type: 'text', text: '回答' }] }]
  assert.equal(messagesOf(history)[0].reasoning_content, undefined)
  assert.equal(messagesOf(history, { carryReasoning: true })[0].reasoning_content, 'fixture')
})

test('本轮提示允许按需联网检索，并要求证据足够后收敛', async () => {
  const base = {
    ctx: {},
    products: [],
    question: '',
    thinking: 'standard',
    mode: 'agent',
    web: true,
    allowed: new Set(['web_search', 'open_source']),
    deal: '',
    doc: '',
    files: [],
    format: '',
  }
  let text = await instruction(base, '')
  assert.match(text, /按需使用 web_search 和 open_source/)
  assert.match(text, /不预先限定检索次数/)
  assert.match(text, /证据足够/)
  assert.match(text, /停止检索/)
  assert.doesNotMatch(text, /最多|剩余|额度|预算|禁止超限/)
  text = await instruction({ ...base, mode: 'deep' }, '')
  assert.match(text, /按需使用 web_search 和 open_source/)
  assert.match(text, /不预先限定检索次数/)
  assert.match(text, /逐步收敛|收敛/)
  assert.doesNotMatch(text, /最多|剩余|额度|预算|禁止超限/)
  text = await instruction({ ...base, web: false }, '')
  assert.doesNotMatch(text, /不预先限定检索次数|按需使用 web_search/)
  text = await instruction({ ...base, allowed: new Set(['open_source']) }, '')
  assert.doesNotMatch(text, /按需使用 web_search|不预先限定检索次数/)
  text = await instruction({ ...base, mode: 'ultra', thinking: 'max' }, '')
  assert.match(text, /Ultra 长程模式/)
  assert.match(text, /不设上限/)
  assert.match(text, /上下文自动压缩/)
})

test('检索安全上限 · 按轮次与总调用收敛，重复请求不占额度', () => {
  const guard = createSearchGuard({ maxCalls: 5, maxRounds: 2 })
  assert.equal(guard.check({ round: 1 }).allowed, true)
  assert.equal(guard.check({ round: 1 }).allowed, true)
  assert.match(guard.hint(), /接近安全上限/)
  assert.equal(guard.check({ round: 2 }).allowed, true)
  assert.equal(guard.check({ round: 2 }).allowed, true)
  assert.equal(guard.check({ round: 2 }).allowed, true)
  assert.deepEqual(guard.state(), { calls: 5, rounds: 2, locked: false })
  const blocked = guard.check({ round: 3 })
  assert.equal(blocked.allowed, false)
  assert.match(blocked.message, /安全上限/)
  assert.equal(guard.locked, true)

  const rounds = createSearchGuard({ maxCalls: 100, maxRounds: 2 })
  assert.equal(rounds.check({ round: 1 }).allowed, true)
  assert.equal(rounds.check({ round: 1 }).allowed, true)
  assert.equal(rounds.check({ round: 2 }).allowed, true)
  assert.equal(rounds.check({ round: 3 }).allowed, false)
  assert.equal(rounds.locked, true)

  const duplicate = createSearchGuard({ maxCalls: 1, maxRounds: 1 })
  assert.equal(duplicate.check({ round: 1, duplicate: true }).allowed, true)
  assert.equal(duplicate.state().calls, 0)
  assert.equal(duplicate.check({ round: 1 }).allowed, true)
  assert.equal(duplicate.check({ round: 1 }).allowed, false)
})

test('PPT 专属提示词只注入 PPT 任务，不影响 Word', async () => {
  const base = {
    ctx: { skills: { get: async (name) => ({ name, content: 'mock skill' }) } },
    products: [],
    question: '',
    thinking: 'standard',
    mode: 'agent',
    web: true,
    allowed: new Set(['web_search', 'open_source']),
    deal: '',
    doc: '',
    files: [],
    format: '',
  }
  const ppt = await instruction({ ...base, format: 'pptx' }, 'tech-brief')
  assert.match(ppt, /本轮交付物是商务演示 PPT/)
  assert.match(ppt, /行动标题/)
  assert.match(ppt, /至少一半正文页/)
  assert.match(ppt, /禁止同一主题拆出/)
  assert.match(ppt, /讲者备注/)
  assert.match(ppt, /纯数字/)
  const docx = await instruction({ ...base, format: 'docx' }, 'field-document')
  assert.doesNotMatch(docx, /本轮交付物是商务演示 PPT/)
  assert.doesNotMatch(docx, /至少一半正文页/)
  const docMock = { format: 'docx', title: '测试', version: 1, body: '' }
  const deckMock = { format: 'pptx', title: '测试', version: 1, body: '' }
  const docWithDeckSkill = await instruction(
    { ...base, format: 'docx', doc: docMock },
    'executive-deck',
  )
  assert.doesNotMatch(docWithDeckSkill, /本轮交付物是商务演示 PPT/)
  const byQuestion = await instruction({ ...base, question: '帮我把这份分析做成胶片' }, '')
  assert.match(byQuestion, /本轮交付物是商务演示 PPT/)
  const byDoc = await instruction({ ...base, doc: deckMock }, '')
  assert.match(byDoc, /本轮交付物是商务演示 PPT/)
})

test('open_source 动态页与 403 自动回退浏览器渲染，正文充足时静态优先', async () => {
  const signal = new AbortController().signal
  let rendered = 0
  const richHtml =
    '<html><title>静态页</title><main>' +
    'DeepSeek API 价格：每百万 tokens 输入 2 元，输出 8 元，缓存命中 0.2 元。'.repeat(16) +
    '</main></html>'
  const rich = await extractWeb({ url: 'https://example.com/rich', query: 'DeepSeek 价格' }, signal, {
    request: async () => new Response(richHtml, { headers: { 'Content-Type': 'text/html' } }),
    render: async () => {
      rendered++
      throw Error('should not render')
    },
  })
  assert.equal(rich.mode, 'public-web')
  assert.equal(rendered, 0)

  // A short static page without scripts (similar to example.com) stays on the static path.
  const shortHtml =
    '<html><title>短静态页</title><body><h1>Example Domain</h1><p>' +
    'This domain is for use in illustrative examples in documents. '.repeat(3) +
    '</p></body></html>'
  const short = await extractWeb({ url: 'https://example.com/short', query: 'Example' }, signal, {
    request: async () => new Response(shortHtml, { headers: { 'Content-Type': 'text/html' } }),
    render: async () => {
      rendered++
      throw Error('short static page should not render')
    },
  })
  assert.equal(short.mode, 'public-web')
  assert.equal(short.kind, 'html')
  assert.equal(rendered, 0)

  // Thin scripted HTML passes the static byte threshold but is clearly a JS shell; render it.
  const thinShell =
    '<html><title>App Shell</title><body><div id="root">正在加载应用，请稍候。</div>' +
    '<p>' + '页面由客户端脚本动态生成，静态内容仅为占位提示。'.repeat(6) + '</p>' +
    '<script src="/app.js"></script></body></html>'
  const thinOut = await extractWeb({ url: 'https://example.com/thin', query: '价格' }, signal, {
    request: async () => new Response(thinShell, { headers: { 'Content-Type': 'text/html' } }),
    render: async (url) => {
      rendered++
      return { url, title: '薄壳渲染', text: '动态渲染后的价格正文。'.repeat(30) }
    },
  })
  assert.equal(thinOut.mode, 'rendered-web')
  assert.equal(rendered, 1)

  const shell =
    '<html><title>App</title><body><div id="root"></div><script src="/app.js"></script></body></html>'
  const renderedText = 'DeepSeek API 最新价格：每百万输入 tokens 2 元，输出 8 元。'.repeat(14)
  const out = await extractWeb({ url: 'https://example.com/app', query: 'DeepSeek 价格' }, signal, {
    request: async () => new Response(shell, { headers: { 'Content-Type': 'text/html' } }),
    render: async (url, opts) => {
      rendered++
      assert.equal(url, 'https://example.com/app')
      assert.equal(opts.conversationId, 'conv-1')
      return { url, title: '动态页', text: renderedText }
    },
    conversationId: 'conv-1',
  })
  assert.equal(rendered, 2)
  assert.equal(out.mode, 'rendered-web')
  assert.equal(out.renderer, 'chromium')
  assert.equal(out.title, '动态页')
  assert.match(out.excerpt, /每百万输入 tokens 2 元/)
  assert.equal(out.textLength, renderedText.length)

  const out403 = await extractWeb({ url: 'https://example.com/blocked', query: '价格' }, signal, {
    request: async () => new Response('', { status: 403 }),
    render: async (url) => {
      rendered++
      return { url, title: '403 页面', text: '公开报价为每百万 tokens 2 元。'.repeat(20) }
    },
  })
  assert.equal(out403.mode, 'rendered-web')
  assert.equal(rendered, 3)

  await assert.rejects(
    extractWeb({ url: 'https://example.com/app2', query: '价格' }, signal, {
      request: async () => new Response(shell, { headers: { 'Content-Type': 'text/html' } }),
      render: async () => {
        throw Error('页面需要登录或人机验证，自动浏览器无法读取')
      },
    }),
    /校验：页面需要登录或人机验证/,
  )
})

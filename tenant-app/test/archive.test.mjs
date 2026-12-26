import test from 'node:test'
import assert from 'node:assert/strict'
import { archiveWeb, archiveToMarkdown } from '../lib/research.mjs'
import { day } from '../lib/logic.mjs'

const signal = new AbortController().signal

test('archiveWeb 静态页面返回完整正文（超过摘要上限，最多 200000 字）并保留标题/finalUrl', async () => {
  const requested = []
  const longText = '第一段公开资料内容，用于验证完整正文超过旧摘录上限。'.repeat(6500)
  const html =
    '<html><title>归档测试页面</title><body><main><h1>归档标题</h1><p>' +
    longText +
    '</p></main></body></html>'
  const archive = await archiveWeb({ url: 'https://example.com/start', query: '资料' }, signal, {
    request: async (u) => {
      requested.push(u.href)
      if (u.pathname === '/start') return Response.redirect('https://example.com/final')
      return new Response(html, { headers: { 'Content-Type': 'text/html; charset=utf-8' } })
    },
  })
  assert.deepEqual(requested, ['https://example.com/start', 'https://example.com/final'])
  assert.equal(archive.url, 'https://example.com/start')
  assert.equal(archive.finalUrl, 'https://example.com/final')
  assert.equal(archive.title, '归档测试页面')
  assert.equal(archive.mode, 'static')
  assert.match(archive.date, /^\d{4}-\d{2}-\d{2}$/)
  assert.ok(archive.text.length > 140000, 'archive text is not capped at the 140000 excerpt limit')
  assert.ok(archive.text.length <= 200000)
  assert.equal(archive.textLength, archive.text.length)
  assert.match(archive.text, /第一段公开资料内容/)
  assert.match(archive.text, /旧摘录上限。$/) // full text preserved end-to-end

  // Huge pages are truncated to 200000 chars.
  const huge =
    '<html><title>超长页面</title><body><main>' +
    '归档长文本ABC'.repeat(40000) +
    '</main></body></html>'
  const capped = await archiveWeb({ url: 'https://example.com/huge' }, signal, {
    request: async () => new Response(huge, { headers: { 'Content-Type': 'text/html' } }),
  })
  assert.equal(capped.mode, 'static')
  assert.equal(capped.text.length, 200000)
  assert.equal(capped.textLength, 200000)
})

test('archiveWeb 动态壳/403 回退浏览器渲染，404 静态错误直接抛出', async () => {
  const thinShell =
    '<html><title>壳页面</title><body><div id="root">正在加载应用，请稍候。</div>' +
    '<p>' + '页面由客户端脚本动态生成，静态内容仅为占位提示。'.repeat(6) + '</p>' +
    '<script src="/app.js"></script></body></html>'
  const renderedText = '动态渲染后的完整正文数据表。'.repeat(4000)
  let rendered = 0
  const out = await archiveWeb({ url: 'https://example.com/thin' }, signal, {
    request: async () => new Response(thinShell, { headers: { 'Content-Type': 'text/html' } }),
    render: async (url) => {
      rendered++
      assert.equal(url, 'https://example.com/thin')
      return { url, title: '动态归档页', text: renderedText }
    },
  })
  assert.equal(rendered, 1)
  assert.equal(out.mode, 'rendered-web')
  assert.equal(out.title, '动态归档页')
  assert.equal(out.finalUrl, 'https://example.com/thin')
  assert.equal(out.text, renderedText)
  assert.equal(out.textLength, renderedText.length)
  assert.match(out.date, /^\d{4}-\d{2}-\d{2}$/)

  const blocked = await archiveWeb({ url: 'https://example.com/blocked' }, signal, {
    request: async () => new Response('', { status: 403 }),
    render: async (url) => ({ url, title: '403 页面', text: '公开报价为每百万 tokens 2 元。'.repeat(60) }),
  })
  assert.equal(blocked.mode, 'rendered-web')
  assert.equal(blocked.title, '403 页面')

  await assert.rejects(
    archiveWeb({ url: 'https://example.com/missing' }, signal, {
      request: async () => new Response('', { status: 404 }),
      render: async () => {
        throw Error('should not render 404')
      },
    }),
    /校验：来源站返回 HTTP 404/,
  )

  await assert.rejects(archiveWeb({ url: 'http://127.0.0.1/private' }, signal, {
    request: async () => {
      throw Error('should not fetch private url')
    },
  }), /公开网站/)
  await assert.rejects(archiveWeb({ url: 'https://a.local/x' }, signal, {
    request: async () => {
      throw Error('should not fetch local url')
    },
  }), /公开网站/)
})

test('archiveToMarkdown 生成固定来源头部、保留 Markdown 正文并截断到 200000 字', () => {
  const archive = {
    url: 'https://example.com/doc',
    title: '页面标题',
    text: '## 数据表\n\n| 项 | 值 |\n|---|---|\n| A | 1 |\n\n- 原文摘录\n  缩进行',
  }
  const source = { title: '资料标题', edition: '2026 版', url: 'https://example.com/doc' }
  const md = archiveToMarkdown(archive, source)
  assert.equal(
    md,
    '# 资料标题\n' +
      '> 来源：https://example.com/doc\n' +
      '> 抓取/归档时间：' + day() + '\n' +
      '> 原来源版本：2026 版\n\n' +
      '## 数据表\n\n| 项 | 值 |\n|---|---|\n| A | 1 |\n\n- 原文摘录\n  缩进行',
  )

  const noEdition = archiveToMarkdown(
    { url: 'https://docs.example.org/x', text: '正文' },
    { url: 'https://docs.example.org/x', excerpt: '' },
  )
  assert.match(noEdition, /^# docs\.example\.org\n/)
  assert.match(noEdition, /> 原来源版本：—\n\n正文$/)

  const huge = archiveToMarkdown(
    { url: 'https://example.com/huge', text: 'x'.repeat(250000) },
    { title: '超长', edition: 'v1' },
  )
  assert.equal(huge.length, 200000)
  assert.match(huge, /^# 超长\n> 来源：https:\/\/example\.com\/huge\n/)
  assert.ok(huge.endsWith('x'))
})

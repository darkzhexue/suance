import { check } from './logic.mjs'
import { parsePdf } from './research.mjs'
import JSZip from 'jszip'
import { load } from 'cheerio'
const clean = (t) =>
  t
    .replaceAll('\0', '')
    .replace(/\n{4,}/g, '\n\n')
    .trim()
export async function attachment(name, bytes) {
  const ext = name.split('.').at(-1).toLowerCase()
  let parts = []
  check(bytes.length <= 12 * 1024 * 1024 && bytes.length > 0, '附件应在 12 MB 以内')
  if (['txt', 'md', 'csv', 'json', 'tsv'].includes(ext)) {
    let t = bytes.toString('utf8')
    if (t.includes('�')) t = new TextDecoder('gb18030').decode(bytes)
    for (let i = 0; i < t.length && i < 600000; i += 2600)
      parts.push({ label: '字符 ' + (i + 1), text: t.slice(i, i + 2600) })
  } else if (ext === 'pdf') {
    const hits = await parsePdf(bytes, AbortSignal.timeout(45000))
    for (const p of hits) {
      const prev = parts.at(-1)
      if (prev?.label === p.label) prev.text += p.text.slice(100)
      else parts.push({ ...p })
    }
  } else {
    check(['docx', 'xlsx', 'pptx'].includes(ext), '请选择 PDF、Word、Excel、PPT、CSV、Markdown 或文本')
    const z = await JSZip.loadAsync(bytes)
    const names = Object.keys(z.files)
    check(
      names.length < 6000 &&
        names.reduce((s, n) => s + (z.files[n]._data?.uncompressedSize || 0), 0) < 72 * 1024 * 1024,
      'Office 文件解压后过大',
    )
    async function xml(path) {
      const entry = z.file(path)
      check(entry && entry._data.uncompressedSize < 10 * 1024 * 1024, '无法解析该文档，请拆分后再上传')
      const src = await entry.async('string')
      check(!/<!DOCTYPE|<!ENTITY/i.test(src), '不支持外部实体')
      return load(src, { xml: true })
    }
    if (ext === 'docx') {
      const $ = await xml('word/document.xml')
      let text = '',
        i = 1
      const flush = () => {
        parts.push({ label: 'Word 段落组 ' + i++, text })
        text = ''
      }
      $('w\\:body')
        .children()
        .each((_, e) => {
          const t = $(e)
          if (e.tagName === 'w:tbl')
            text +=
              t
                .find('w\\:tr')
                .toArray()
                .map((r) =>
                  $(r)
                    .children('w\\:tc')
                    .toArray()
                    .map((x) => $(x).text())
                    .join(' | '),
                )
                .join('\n') + '\n'
          else text += t.text() + '\n'
          if (text.length >= 2000) flush()
        })
      flush()
    } else if (ext === 'pptx') {
      for (const f of names
        .filter((n) => /^ppt\/slides\/slide\d+\.xml$/.test(n))
        .sort((a, b) => a.localeCompare(b, 'en', { numeric: true }))) {
        const $ = await xml(f)
        parts.push({
          label: '幻灯片 ' + f.match(/\d+/)[0],
          text: $('a\\:p')
            .toArray()
            .map((p) => $(p).text())
            .join('\n'),
        })
      }
    } else {
      const strings = []
      if (z.file('xl/sharedStrings.xml')) {
        const $ = await xml('xl/sharedStrings.xml')
        $('si').each((_, v) => {
          strings.push($(v).text())
        })
      }
      const book = await xml('xl/workbook.xml')
      const labels = book('sheet')
        .toArray()
        .map((x) => book(x).attr('name'))
      for (const f of names.filter((n) => /^xl\/worksheets\/sheet\d+\.xml$/.test(n))) {
        const $ = await xml(f),
          sheet = labels[Number(f.match(/\d+/)[0]) - 1] || f
        let rows = []
        $('row').each((i, r) => {
          const line = $(r)
            .find('c')
            .toArray()
            .map((x) => {
              const e = $(x),
                t = e.attr('t'),
                v = e.find('v').text()
              return (
                e.attr('r') +
                ' ' +
                (t === 's'
                  ? strings[Number(v)]
                  : t === 'inlineStr'
                    ? e.find('is').text()
                    : v || e.find('f').text())
              )
            })
            .join(' | ')
          if (line) rows.push(line)
          if (rows.length >= 20) {
            parts.push({ label: sheet + ' · 至第 ' + (i + 1) + ' 行', text: rows.join('\n') })
            rows = []
          }
        })
        if (rows.length) parts.push({ label: sheet + ' · 尾部', text: rows.join('\n') })
      }
    }
  }
  let n = 0
  const chunks = []
  for (const p of parts) {
    const t = clean(p.text)
    for (let i = 0; i < t.length && n < 600000; i += 3500) {
      const fragment = t.slice(i, i + 3500)
      chunks.push({ label: p.label, text: fragment })
      n += fragment.length
    }
  }
  check(n > 0, '没有可读取的文字，扫描件请先做 OCR')
  return { name, ext, bytes: bytes.length, count: n, limited: n >= 600000 || ext === 'pdf', chunks }
}

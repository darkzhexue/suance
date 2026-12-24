import { word } from './word.mjs'
import { day, check } from './logic.mjs'
import { marked } from 'marked'
const plain = (s) =>
  s
    .replace(/\[([^\]]+)\]\((https?:[^)]+)\)/g, '$1（$2）')
    .replace(/\*\*|\x60/g, '')
    .trim()
function sections(body) {
  const out = []
  let current = { name: '概要', items: [], notes: [] }
  const finish = () => {
    if (current.items.length || current.notes.length) out.push(current)
  }
  for (const t of marked.lexer(body)) {
    if (t.type === 'space' || t.type === 'hr') continue
    if (t.type === 'heading' && t.depth <= 2) {
      finish()
      current = { name: plain(t.text), items: [], notes: [] }
      continue
    }
    if (t.type === 'table') {
      current.items.push([t.header, ...t.rows].map((r) => r.map((c) => plain(c.text))))
      continue
    }
    const lines =
      t.type === 'list'
        ? t.items.flatMap((x) => String(x.text || '').split('\n'))
        : (t.text || t.raw).split('\n')
    for (const line of lines) {
      const s = plain(line)
      if (/^讲者备注[：:]/.test(s)) current.notes.push(s.slice(5))
      else if (s) current.items.push(s)
    }
  }
  finish()
  return out
}
export async function renderFile({ title, body, format, theme }) {
  if (format === 'md') return Buffer.from('# ' + title + '\n\n' + body)
  if (format === 'docx') return word(title, body)
  const parts = sections(body)
  check(parts.length, '正文中需要段落或表格')
  const color = theme === 'red' ? 'BB3542' : theme === 'ink' ? '2056B4' : '087869'
  return format === 'pptx' ? slides(title, parts, color) : sheet(title, parts, color)
}

const width = (s) => Array.from(s).reduce((n, c) => n + (c.charCodeAt(0) > 255 ? 1 : 0.56), 0)
function wrap(text, n) {
  const lines = []
  let line = ''
  for (const c of text) {
    if (width(line + c) > n) {
      lines.push(line)
      line = ''
    }
    line += c
  }
  if (line) lines.push(line)
  return lines
}
function paginate(parts) {
  const pages = []
  for (const part of parts) {
    let group = [],
      load = 0,
      number = 0
    const flush = (table = null) => {
      if (!group.length && !table) return
      const heading = part.name + (number ? '（续 ' + number + '）' : '')
      pages.push({ heading, lines: group, table, notes: part.notes })
      number++
      group = []
      load = 0
    }
    for (const item of part.items) {
      if (Array.isArray(item)) {
        if (load > 2) flush()
        let cols = item[0].length
        for (let left = 1; left < Math.max(2, cols); left += 4) {
          const select = (r) => [r[0], ...r.slice(left, left + 4)]
          const header = select(item[0]),
            limit = Math.floor(59 / header.length)
          let matrix = [header],
            space = Math.min(3, Math.max(...header.map((x) => Math.ceil(width(x) / limit)))) + 1
          for (const r of item.slice(1)) {
            const cells = select(r).map((x) => wrap(x, limit * 3))
            for (let k = 0; k < Math.max(1, ...cells.map((x) => x.length)); k++) {
              const row = cells.map((cell, i) => cell[k] || (!i && k ? '续' : ''))
              const cost = 1 + Math.max(...row.map((x) => Math.ceil(width(x) / limit)))
              if ((space + cost > 13 || matrix.length >= 6) && matrix.length > 1) {
                flush(matrix)
                matrix = [header]
                space = 2
              }
              matrix.push(row)
              space += cost
            }
          }
          flush(matrix)
        }
      } else {
        for (const line of wrap(item, 116)) {
          const cost = Math.ceil(width(line) / 40) + 0.8
          if (load + cost > 10.6 || group.length >= 5) flush()
          group.push(line)
          load += cost
        }
      }
    }
    flush()
  }
  return pages
}
function figure(p) {
  if (
    p.table?.[0].length === 2 &&
    p.table.length >= 3 &&
    p.table.slice(1).every((r) => r[0].length <= 16 && /^\d+(\.\d+)?$/.test(r[1])) &&
    p.table.slice(1).some((r) => +r[1] > 0) &&
    !/(编号|序号|电话|版本|代码)/.test(p.table[0][1])
  )
    return 'bars'
  if (
    !p.table &&
    p.lines.length >= 3 &&
    p.lines.length <= 5 &&
    /路径|阶段|节奏|步骤|路线|流程|实施计划|传导|时间线|里程碑|演进/.test(p.heading) &&
    p.lines.every((x) => width(x) < 54)
  )
    return 'timeline'
  return p.table
    ? 'table'
    : p.lines.length === 3 && p.lines.every((x) => width(x) < 64)
      ? 'cards'
      : p.lines.length === 1
        ? 'pull'
        : 'list'
}
export function storyboard(body) {
  return paginate(sections(body)).map((p) => ({ ...p, style: figure(p) }))
}
async function slides(title, parts, color) {
  const { default: Pptx } = await import('pptxgenjs')
  const ppt = new Pptx()
  ppt.layout = 'LAYOUT_WIDE'
  ppt.author = '算策'
  ppt.title = title
  const face = 'Microsoft YaHei',
    ink = '142D39',
    muted = '56717C',
    paper = 'F2F6F6',
    white = 'FFFFFF'
  ppt.theme = { headFontFace: face, bodyFontFace: face, lang: 'zh-CN' }
  const rect = (s, x, y, w, h, fill, line = fill) =>
    s.addShape(ppt.ShapeType.rect, {
      x,
      y,
      w,
      h,
      line: { color: line, width: 0.5 },
      fill: { color: fill },
    })
  function txt(s, text, x, y, w, h, size, opts = {}) {
    if (!String(text).trim()) return
    s.addText(String(text), {
      x,
      y,
      w,
      h,
      fontFace: face,
      fontSize: size,
      color: ink,
      margin: 0,
      align: 'left',
      valign: 'middle',
      fit: 'shrink',
      breakLine: false,
      paraSpaceAfter: 1,
      ...opts,
    })
  }
  const cover = ppt.addSlide()
  cover.background = { color: '102B32' }
  for (let i = 0; i < 9; i++)
    cover.addShape(ppt.ShapeType.hexagon, {
      x: 8.45 + i * 0.17,
      y: 1.51 + i * 0.17,
      w: 4.32 - i * 0.34,
      h: 4.46 - i * 0.34,
      rotate: 30,
      line: { color: i % 3 === 0 ? 'A2E7CE' : '488A8C', width: 1.6 },
      fill: { color: '102B32', transparency: 100 },
    })
  rect(cover, 0.83, 0.89, 0.55, 0.065, '76E2C0')
  txt(cover, '算策     /     COMPUTING', 0.83, 1.12, 6, 0.32, 13, {
    bold: true,
    color: 'B7D7D7',
    charSpacing: 2,
  })
  txt(cover, title, 0.8, 2, 7.38, 3.1, width(title) > 32 ? 27 : width(title) > 12 ? 32 : 38, {
    color: white,
    bold: true,
  })
  txt(cover, day(), 0.83, 6.45, 6, 0.32, 14, { color: 'B7D7D7' })
  const pages = paginate(parts)
  check(pages.length <= 150, '汇报内容超过 150 页，请分章节导出')
  for (const [index, p] of pages.entries()) {
    const s = ppt.addSlide()
    s.background = { color: white }
    rect(s, 0, 0, 13.333, 0.075, color)
    txt(s, title, 0.67, 0.3, 11.8, 0.25, 11, { color: muted })
    txt(s, p.heading, 0.65, 0.69, 12.05, 1.04, width(p.heading) > 27 ? 23 : 29, { bold: true })
    rect(s, 0.68, 6.85, 12, 0.014, 'D8E4E7')
    txt(s, '算策  /  ' + day(), 0.68, 6.98, 8, 0.22, 10, { color: muted })
    txt(
      s,
      String(index + 1).padStart(2, '0') + '  /  ' + String(pages.length).padStart(2, '0'),
      10.2,
      6.96,
      2.46,
      0.25,
      11,
      { align: 'right', color },
    )
    const list = p.lines
    if (figure(p) === 'bars') {
      const data = p.table.slice(1)
      if (list.length) txt(s, list.join(' '), 0.67, 1.66, 11.95, 0.52, 16, { color })
      txt(s, p.table[0][1], 0.68, 2.18, 11.95, 0.34, 13, { color: muted })
      s.addChart(
        ppt.ChartType.bar,
        [{ name: p.table[0][1], labels: data.map((r) => r[0]), values: data.map((r) => +r[1]) }],
        {
          x: 0.67,
          y: 2.64,
          w: 11.91,
          h: 3.92,
          barDir: 'bar',
          catAxisLabelFontFace: face,
          catAxisLabelFontSize: 13,
          valAxisLabelFontSize: 10,
          showValue: true,
          dataLabelPosition: 'outEnd',
          dataLabelFormatCode: '#,##0.##',
          dataLabelFormatColor: ink,
          dataLabelFormatFontSize: 14,
          chartColors: [color],
          showLegend: false,
          catAxisLineShow: false,
          valAxisLineShow: false,
          showCatName: false,
          showTitle: false,
          valGridLine: { color: 'EBF0F0', size: 1 },
          catAxisOrientation: 'maxMin',
        },
      )
    } else if (figure(p) === 'timeline') {
      const w = 11.99 / list.length
      rect(s, 0.71, 2.82, 11.9, 0.033, 'CCDEDF')
      for (const [i, l] of list.entries()) {
        const x = 0.72 + i * w
        rect(s, x, 2.58, 0.55, 0.55, color)
        txt(s, i + 1, x, 2.58, 0.55, 0.55, 16, { bold: true, color: white, align: 'center' })
        txt(s, l, x, 3.5, w - 0.27, 2.93, list.length > 3 ? 15 : 18, { valign: 'top' })
      }
    } else if (p.table) {
      if (list.length) txt(s, list.join('  '), 0.69, 1.74, 11.9, 0.52, 16, { color })
      const y = list.length ? 2.44 : 1.96
      const cells = p.table.map((row, i) =>
        row.map((t) => ({
          text: t,
          options: {
            color: i ? ink : white,
            bold: !i,
            fill: { color: i ? (i % 2 ? 'F0F5F6' : 'F8FAFB') : color },
          },
        })),
      )
      s.addTable(cells, {
        x: 0.68,
        y,
        w: 11.96,
        h: Math.min(6.53 - y, 0.71 * cells.length),
        margin: [0.07, 0.12, 0.07, 0.12],
        valign: 'middle',
        fontFace: face,
        fontSize: cells.flat().some((c) => width(c.text) > 23) ? 11.5 : 14,
        border: { type: 'solid', pt: 1, color: white },
        autoPage: false,
        align: 'left',
        paraSpaceAfter: 0,
      })
    } else if (list.length === 1) {
      rect(s, 0.7, 2.03, 0.075, 3.88, color)
      txt(s, list[0], 1.08, 2.08, 11.14, 3.8, width(list[0]) > 68 ? 22 : 29, { bold: true })
    } else if (list.length === 3 && list.every((x) => width(x) < 64)) {
      list.forEach((line, k) => {
        const x = 0.67 + k * 4.08
        rect(s, x, 2.12, 3.8, 3.94, paper)
        rect(s, x, 2.12, 3.8, 0.055, color)
        txt(s, '0' + (k + 1), x + 0.23, 2.48, 3, 0.69, 28, { bold: true, color })
        txt(s, line, x + 0.23, 3.35, 3.34, 2.34, 17, { valign: 'top' })
      })
    } else {
      const cost = list.map((x) => Math.ceil(width(x) / 40) + 0.75)
      const unit = 4.58 / cost.reduce((a, b) => a + b, 0)
      let y = 1.95
      list.forEach((line, k) => {
        const h = unit * cost[k]
        rect(s, 0.69, y, 11.92, h - 0.1, k % 2 ? 'FAFCFC' : paper)
        txt(s, '0' + (k + 1), 0.9, y, 1, h - 0.1, 16, { bold: true, color })
        txt(s, line, 1.66, y + 0.03, 10.65, h - 0.16, list.length > 3 ? 16 : 18)
        y += h
      })
    }
    if (p.notes.length) s.addNotes(p.notes.join('\n'))
  }
  return Buffer.from(await ppt.write({ outputType: 'nodebuffer', compression: true }))
}
async function sheet(title, parts, color) {
  const { default: Excel } = await import('exceljs')
  const book = new Excel.Workbook()
  book.creator = '算策'
  book.title = title
  function add(name, rows) {
    const base = name.replace(/[:\\/?*[\]']/g, '').slice(0, 25) || '明细'
    let n = 1,
      s = base
    while (book.worksheets.some((w) => w.name.toLowerCase() === s.toLowerCase())) s = base + ' ' + ++n
    const ws = book.addWorksheet(s, {
      views: [{ state: 'frozen', ySplit: 3, showGridLines: false }],
      pageSetup: { orientation: 'landscape', fitToPage: true, fitToWidth: 1, fitToHeight: 0 },
    })
    const N = Math.max(...rows.map((x) => x.length))
    check(N < 80 && rows.length < 12000, '单表过宽或过长')
    const paint = (col) => ({ type: 'pattern', pattern: 'solid', fgColor: { argb: 'FF' + col } })
    rows[0].forEach((_, k) => {
      ws.getColumn(k + 1).width = Math.min(
        54,
        Math.max(16, ...rows.slice(0, 200).map((r) => width(String(r[k] || '')) * 1.75 + 4)),
      )
    })
    for (let i = 1; i <= 2; i++) {
      if (N > 1) ws.mergeCells(i, 1, i, N)
      const c = ws.getCell(i, 1)
      c.value = i === 1 ? title : s + '    /    ' + day()
      c.fill = paint(i === 1 ? '142D39' : 'EBF3F3')
      c.font = {
        name: 'Microsoft YaHei',
        bold: i === 1,
        color: { argb: i === 1 ? 'FFFFFFFF' : 'FF355C66' },
        size: i === 1 ? 16 : 10,
      }
      c.alignment = { vertical: 'middle', indent: 1, wrapText: true }
      ws.getRow(i).height = i === 1 ? 41 : 24
    }
    const qty = rows[0].findIndex((x) => /数量|台数/.test(x)),
      price = rows[0].findIndex((x) => /单价/.test(x)),
      total = rows[0].findIndex((x) => /总价|金额|小计/.test(x))
    for (const [i, cells] of rows.entries()) {
      const row = ws.addRow(
        cells.map((x, k) =>
          i &&
          /^-?(?:0|[1-9]\d{0,10})(?:\.\d+)?$/.test(x) &&
          !/编号|料号|型号|编码|序号/.test(rows[0][k])
            ? Number(x)
            : x,
        ),
      )
      if (
        i &&
        qty >= 0 &&
        price >= 0 &&
        total >= 0 &&
        cells[total] === '' &&
        [qty, price].every((k) => typeof row.getCell(k + 1).value === 'number')
      ) {
        row.getCell(total + 1).value = {
          formula: row.getCell(qty + 1).address + '*' + row.getCell(price + 1).address,
          result: Number(cells[qty]) * Number(cells[price]),
        }
      }
      row.height = Math.min(
        350,
        Math.max(
          28,
          ...cells.map((x, k) => 18 * Math.ceil((width(x) * 2) / ws.getColumn(k + 1).width) + 10),
        ),
      )
      row.eachCell({ includeEmpty: true }, (cell) => {
        const gap =
          /待核|偏离|缺口|不满足/.test(String(cell.value)) && !/无偏离/.test(String(cell.value))
        cell.fill = paint(!i ? color : gap ? 'FFF2D8' : i % 2 ? 'F2F7F7' : 'FFFFFF')
        cell.font = {
          name: 'Microsoft YaHei',
          size: 11,
          bold: !i,
          color: { argb: !i ? 'FFFFFFFF' : gap ? 'FFA75222' : 'FF1D3744' },
        }
        cell.alignment = { vertical: 'middle', wrapText: true, indent: 1 }
      })
    }
    if (qty >= 0 && price >= 0 && total >= 0 && total !== 0 && rows.length > 1) {
      const end = rows.length + 2
      const foot = ws.getRow(end + 1)
      foot.getCell(1).value = '已填金额小计'
      const letter = ws.getColumn(total + 1).letter
      const vals = rows.slice(1).map((_, i) => ws.getCell(i + 4, total + 1).value)
      foot.getCell(total + 1).value = {
        formula: 'SUBTOTAL(109,' + letter + '4:' + letter + end + ')',
        result: vals.reduce((n, x) => n + (typeof x === 'number' ? x : x?.result || 0), 0),
      }
      foot.height = 28
      foot.eachCell({ includeEmpty: true }, (cell) => {
        cell.fill = paint('DBEBE8')
        cell.font = { name: 'Microsoft YaHei', bold: true, color: { argb: 'FF164F44' } }
      })
      ws.getColumn(total + 1).numFmt = '#,##0.00'
    }
    ws.autoFilter = { from: { row: 3, column: 1 }, to: { row: rows.length + 2, column: N } }
  }
  for (const p of parts) {
    const tables = p.items.filter(Array.isArray)
    for (const t of tables) add(p.name, t)
  }
  const notes = parts.flatMap((p) =>
    p.items.filter((x) => typeof x === 'string').map((x) => [p.name, x]),
  )
  if (notes.length) add('说明及依据', [['主题', '内容'], ...notes])
  return Buffer.from(await book.xlsx.writeBuffer())
}

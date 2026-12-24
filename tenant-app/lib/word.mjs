import {
  Document,
  Packer,
  Paragraph,
  TextRun,
  Table,
  TableRow,
  TableCell,
  WidthType,
  Footer,
  Header,
  BorderStyle,
  PageOrientation,
  TableLayoutType,
  PageNumber,
  AlignmentType,
  HeadingLevel,
  ExternalHyperlink,
} from 'docx'
import { marked } from 'marked'
import { day } from './logic.mjs'
const color = '125F53'
function text(t, bold = false) {
  return String(t)
    .split(/(https:\/\/[^\s<>\])]+)/g)
    .filter(Boolean)
    .map((s) =>
      s.startsWith('https://')
        ? new ExternalHyperlink({
            link: s,
            children: [new TextRun({ text: s, style: 'Hyperlink', size: 19 })],
          })
        : new TextRun({
            text: s.replace(/\*\*|\x60/g, ''),
            bold,
            color: bold ? color : '243854',
            size: 21,
          }),
    )
}
export async function word(title, body) {
  const tokens = marked.lexer(body)
  const landscape = tokens.some((t) => t.type === 'table' && t.header.length > 5)
  const paragraphs = [
    new Paragraph({
      children: [
        new TextRun({ text: '计算解决方案　 /　' + day(), color: '597D73', bold: true, size: 19 }),
      ],
      spacing: { after: 90 },
      keepNext: true,
    }),
    new Paragraph({
      children: [new TextRun({ text: title, bold: true, color, size: 38 })],
      spacing: { after: 180 },
    }),
    new Paragraph({
      children: [
        new TextRun({
          text: '工作底稿 · 待复核',
          color: '647A99',
          size: 18,
        }),
      ],
      spacing: { after: 240 },
    }),
  ]
  for (const t of tokens) {
    if (t.type === 'space') continue
    if (t.type === 'table') {
      const cellWidth = Math.floor((landscape ? 14400 : 9450) / t.header.length)
      const rows = [t.header, ...t.rows].map(
        (r, i) =>
          new TableRow({
            tableHeader: i === 0,
            cantSplit: true,
            children: r.map(
              (c) =>
                new TableCell({
                  width: { size: cellWidth, type: WidthType.DXA },
                  shading: {
                    fill:
                      i === 0
                        ? color
                        : /待核|缺证/.test(c.text)
                          ? 'FFF2D4'
                          : i % 2
                            ? 'F1F6F4'
                            : 'FFFFFF',
                  },
                  margins: { left: 100, right: 100, top: 80, bottom: 80 },
                  children: [
                    new Paragraph({
                      children:
                        i === 0
                          ? [new TextRun({ text: c.text, bold: true, color: 'FFFFFF', size: 20 })]
                          : text(c.text),
                    }),
                  ],
                }),
            ),
          }),
      )
      paragraphs.push(
        new Table({
          layout: TableLayoutType.FIXED,
          columnWidths: t.header.map(() => cellWidth),
          width: { size: cellWidth * t.header.length, type: WidthType.DXA },
          borders: Object.fromEntries(
            ['insideHorizontal', 'insideVertical', 'top', 'bottom', 'left', 'right'].map((k) => [
              k,
              { color: 'E0EBE8', size: 3, style: BorderStyle.SINGLE },
            ]),
          ),
          rows,
        }),
        new Paragraph(''),
      )
      continue
    }
    if (t.type === 'heading' && t.text === title) continue
    if (t.type === 'heading') {
      paragraphs.push(
        new Paragraph({
          heading: t.depth <= 2 ? HeadingLevel.HEADING_1 : HeadingLevel.HEADING_2,
          border:
            t.depth <= 2
              ? { bottom: { color: 'C1DAD0', style: BorderStyle.SINGLE, size: 6, space: 6 } }
              : undefined,
          keepNext: true,
          spacing: { before: 180, after: 110 },
          children: [new TextRun({ text: t.text, bold: true, color, size: 27 })],
        }),
      )
      continue
    }
    if (t.type === 'list') {
      t.items.forEach((it, i) =>
        paragraphs.push(
          new Paragraph({
            children: text((t.ordered ? String(i + 1) + '.  ' : '•  ') + it.text),
            indent: { left: 330, hanging: 300 },
            spacing: { after: 100, line: 330 },
          }),
        ),
      )
      continue
    }
    if (t.type === 'blockquote') {
      paragraphs.push(
        new Paragraph({
          shading: { fill: 'E9F4EF' },
          children: text(t.text, true),
          indent: { left: 200, right: 200 },
          spacing: { before: 170, after: 170 },
        }),
      )
      continue
    }
    if (t.type === 'hr') continue
    for (const line of (t.text || t.raw).trim().split('\n'))
      paragraphs.push(new Paragraph({ children: text(line), spacing: { after: 110, line: 340 } }))
  }
  const document = new Document({
    creator: '算策',
    title,
    styles: {
      default: {
        document: { run: { font: { ascii: 'Calibri', eastAsia: 'Microsoft YaHei' }, size: 21 } },
      },
    },
    sections: [
      {
        headers: {
          default: new Header({
            children: [
              new Paragraph({
                alignment: AlignmentType.RIGHT,
                children: [new TextRun({ text: title.slice(0, 46), size: 17, color: '79948D' })],
              }),
            ],
          }),
        },
        properties: {
          page: {
            size: {
              width: 11906,
              height: 16838,
              orientation: landscape ? PageOrientation.LANDSCAPE : PageOrientation.PORTRAIT,
            },
            margin: { left: 1250, right: 1250, top: 1150, bottom: 1150 },
          },
        },
        footers: {
          default: new Footer({
            children: [
              new Paragraph({
                alignment: AlignmentType.RIGHT,
                children: [
                  new TextRun({
                    children: ['第 ', PageNumber.CURRENT, ' 页'],
                    color: '8291AA',
                    size: 18,
                  }),
                ],
              }),
            ],
          }),
        },
        children: paragraphs,
      },
    ],
  })
  return Packer.toBuffer(document)
}

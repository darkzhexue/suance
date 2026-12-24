import test from 'node:test'
import assert from 'node:assert/strict'
import JSZip from 'jszip'
import { renderFile, storyboard } from '../lib/publish.mjs'
import { attachment } from '../lib/attachments.mjs'

const body =
  '## 合同清单\n\n|型号|数量|单价|金额|\n|---|---|---|---|\n|测试物料|3|12||\n|其他|2|2||\n\n## 分阶段实施\n\n- 建立基线\n- 方案验证\n- 交付验收\n\n## 节点分布\n\n|类别|台数|\n|---|---|\n|计算|8|\n|分析|5|\n\n讲者备注：以上为演练数据。'
for (const format of ['pptx', 'xlsx', 'docx', 'md']) {
  test(format + ' 生成、重新读取与结构校验', async () => {
    const bytes = await renderFile({ title: '文件演练', body, format })
    const f = await attachment('sample.' + format, bytes)
    assert.ok(f.chunks.some((c) => c.text.includes('测试物料')))
    if (format === 'pptx') {
      const zip = await JSZip.loadAsync(bytes)
      assert.ok(zip.file('ppt/charts/chart1.xml'))
      assert.match(await zip.file('ppt/notesSlides/notesSlide4.xml').async('string'), /演练数据/)
      assert.deepEqual(
        storyboard(body).map((p) => p.style),
        ['table', 'timeline', 'bars'],
      )
    }
    if (format === 'xlsx') {
      const zip = await JSZip.loadAsync(bytes)
      const s = await zip.file('xl/worksheets/sheet1.xml').async('string')
      assert.match(s, /B4\*C4/)
      assert.match(s, /SUBTOTAL\(109,D4:D5\)/)
    }
  })
}
test('PPT 讲者备注与传导链卡片结构识别', () => {
  const pages = storyboard(
    '## 执行摘要：结论\n- 要点一\n- 要点二\n- 要点三\n讲者备注：讲稿说明。\n\n## MATCH 的传导链分四步收紧\n- 盟友对齐\n- 售后受限\n- 扩产放缓\n- 替代涨价',
  )
  assert.deepEqual(
    pages.map((p) => p.style),
    ['cards', 'timeline'],
  )
  assert.deepEqual(pages[0].notes, ['讲稿说明。'])
  assert.ok(!pages[0].lines.some((x) => x.includes('讲者备注')))
})

import { check, size, compare, review, explain } from '../lib/logic.mjs'
import { lookup, extract } from '../lib/research.mjs'

export const version = '2.4.0'
export function computeTools({ catalog, one }) {
  const find = (i) => catalog(i.space).find((p) => p.id === i.id)
  return [
    ['compute_size', '核对产品版本与配置并生成初配表', (i) => size(find(i), i)],
    [
      'compare_specs',
      '生成同口径规格矩阵及验证动作',
      (i) =>
        compare(...[i.id, i.other, i.third, i.fourth].filter(Boolean).map((id) => find({ ...i, id }))),
    ],
    ['explain_tech', '生成机型技术说明', (i) => ({ body: explain(find(i)) })],
    [
      'review_deal',
      '按当前商机生成内部纪要',
      (i) => {
        const d = one(i.space, 'deals', i.id)
        check(d, '商机已移除')
        return { body: review(d) }
      },
    ],
    ['find_sources', '按站点查找原厂公开文档', lookup],
    ['read_source', '读取核准站点公开网页或 PDF 的相关段落', extract],
  ]
}

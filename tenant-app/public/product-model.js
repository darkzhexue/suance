// Shared by the catalogue, form selectors and the Harness model resolver.
export const statusText = {
  spec: '已核规格',
  index: '目录待核',
  announced: '发布信息',
  manual: '自维护',
}
export const kinds = [
  '服务器',
  '超节点',
  '加速卡',
  '处理器',
  '主板',
  '模组',
  '边缘设备',
  '开发套件',
  '集群系统',
  '异构组件',
  '整机柜',
  '配套软件',
  '其他',
]
export const canSize = (p) =>
  !!p &&
  ['鲲鹏', '昇腾'].includes(p.family) &&
  ['rack', 'pod', 'card', 'kunpeng-pod'].includes(p.profile || 'rack') &&
  !['index', 'announced'].includes(p.status)
export const norm = (s) =>
  String(s ?? '')
    .normalize('NFKC')
    .toLowerCase()
    .replace(/鲲鹏/g, 'kunpeng')
    .replace(/泰山/g, 'taishan')
    .replace(/昇腾|升腾/g, 'ascend')
    .replace(/[\s_·（）()×\-‐‑–—.,，、/／]+/gu, '')
const spellings = (p) => [p.name, ...(p.aliases || []), p.shelfName, p.id].filter(Boolean).map(norm)
const trimType = (s) =>
  s.replace(
    /(推理服务器|训练服务器|超节点服务器|服务器|加速卡|训练卡|推理卡|处理器|加速模块|主板|风冷超节点|液冷超节点|超节点|芯片|npu)$/,
    '',
  )
export const tagline = (p) =>
  [p.family, p.kind, p.status === 'spec' ? p.scope : statusText[p.status]].filter(Boolean).join(' · ')
const order = [
  'atlas950',
  'ascend950dt',
  'ascend950pr',
  'atlas950flex',
  'kp950',
  'ts950pod',
  's950x00',
  'ts9502280',
  'atlas850e',
  'atlas650e',
  'atlas150',
  'atlas350',
  'atlas850',
  'atlas650',
  'atlas800ta3',
  'atlas800ia3',
  'atlas800ia3server',
  'atlas900a3',
  'ai',
  'at',
  'tsv2',
  'ts2002480v2',
  'ts2005280v2',
  'dgx',
  'r4900',
]
export const byRecommended = (a, b) => {
  const score = (p) =>
    order.includes(p.id)
      ? order.indexOf(p.id)
      : p.status === 'manual'
        ? 29
        : p.status === 'spec'
          ? 31
          : p.status === 'announced'
            ? 32
            : 33
  return score(a) - score(b) || a.name.localeCompare(b.name, 'zh-CN', { numeric: true })
}
function score(p, query) {
  const q = norm(query)
  if (!q) return 1
  const keys = spellings(p)
  if (keys.includes(q)) return 150
  const t = trimType(q)
  if (t && t !== q && keys.includes(t)) return 145
  if (
    [norm(p.platform), norm(p.platform).replace(/^ascend/, '')].includes(q.replace(/^ascend/, '')) &&
    q !== 'ascend'
  )
    return 130
  if (['atlas850', 'atlas650', '850', '650'].includes(q) && keys.some((k) => k.endsWith(q + 'e')))
    return 0
  if (keys.some((k) => k.startsWith(q))) return 110
  if (keys.some((k) => k.includes(q))) return 95
  const index = [
    p.platform,
    p.accelerator,
    p.kind,
    p.cooling,
    p.family,
    p.cpu,
    p.form,
    p.hbm,
    p.vendor,
    p.scope,
    p.memory,
    p.compute,
    p.scene,
    p.net,
    p.expand,
    p.topology,
    p.storage,
    p.power,
    p.bandwidth,
    p.note,
  ].map(norm)
  if (index.some((k) => k.includes(q))) return 65
  const pieces = query
    .trim()
    .split(/[\s，、,/]+/)
    .map(norm)
    .filter(Boolean)
  if (pieces.length > 1 && pieces.every((x) => [...keys, ...index].some((k) => k.includes(x)))) return 45
  return 0
}
export function searchProducts(items, q = '') {
  const ranked = items.map((p) => [p, score(p, q)])
  const exact = ranked.some(([, s]) => s >= 145)
  const platform = /^(?:ascend)?950(?:dt|pr)$|^kunpeng(?:950|920)$/.test(norm(q))
  return ranked
    .filter(
      ([p, s]) =>
        s > 0 &&
        (!exact ||
          s >= 95 ||
          (platform && s === 65 && [p.cpu, p.accelerator].some((x) => norm(x).includes(norm(q))))),
    )
    .sort(([a, x], [b, y]) => y - x || byRecommended(a, b))
    .map((v) => v[0])
}
export function identify(items, q) {
  const key = norm(q)
  if (!key) return null
  const direct = items.find((p) => p.id === q)
  if (direct) return direct
  const exact = items.filter((p) => score(p, q) >= 145)
  const candidates = exact.length ? exact : searchProducts(items, q)
  if (candidates.length === 1) return candidates[0]
  return null
}
export function mentions(items, q) {
  const line = String(q)
    .split(/[,，、。；;\/…和及与或相比对比跟\n]/)
    .map((segment) => norm(segment.replace(/([0-9]e?)\s+(?=\d{3,4}e?\b)/gi, '$1|')))
    .join('|')
  return items
    .map((p) => {
      const terms = spellings(p).filter((k) => k.length >= 3 && /\d/.test(k))
      let n = 0
      for (const k of terms) {
        let start = line.indexOf(k)
        while (start !== -1) {
          const after = line.slice(start + k.length)
          if (
            /^(?:\d|e(?:$|[^a-z])|v2|(?:superpod)?flex|lite|serverlite|pro|2up)/.test(after) ||
            (/^\d/.test(k) && /[0-9]/.test(line[start - 1] || ''))
          ) {
            start = line.indexOf(k, start + 1)
            continue
          }
          n = Math.max(n, k.length)
          break
        }
      }
      return [p, n]
    })
    .filter((x) => x[1])
    .sort((a, b) => b[1] - a[1])
    .map((x) => x[0])
    .slice(0, 8)
}
export function productOptions(items) {
  const groups = [
    ...new Set(
      items
        .slice()
        .sort(byRecommended)
        .map((p) => p.family),
    ),
  ]
  return groups.flatMap((g) =>
    items
      .filter((p) => p.family === g)
      .sort(byRecommended)
      .map((p) => [p.id, p.name + ' · ' + p.kind + (p.status === 'index' ? '（待核）' : '')]),
  )
}
export function sizingLabel(p) {
  return (
    { card: '卡数测算', pod: '整套测算', 'kunpeng-pod': '组网测算', rack: '配置测算' }[p.profile] ||
    '配置测算'
  )
}
export function catalogLinks(p) {
  const docs = [
    {
      name:
        p.status === 'index' ? '原厂资源书架' : p.status === 'announced' ? '原厂产品信息' : '原厂规格',
      url: p.url,
      date: p.date,
    },
  ]
  if (p.whitepaper)
    docs.push({
      name: p.whitepaper.includes('obs.cn-east-2')
        ? '昇腾 950 NPU 架构白皮书（PDF 第 8、10–12 页）'
        : '技术白皮书',
      url: p.whitepaper,
    })
  for (const x of [...(p.refs || []), ...(p.resources || [])])
    if (x?.url && !docs.some((d) => d.url === x.url)) docs.push(x)
  return docs
}
export function headline(p) {
  if (p.status === 'index' || p.status === 'announced')
    return [p.platform, p.form || p.kind].filter(Boolean).join(' · ')
  if (p.kind === '处理器') return p.hbm || p.cpu
  if (p.kind === '加速卡' || p.kind === '模组') return p.hbm || p.memory || p.form
  if (p.accelerator) return p.accelerator
  if (p.sockets) return p.sockets + ' × ' + p.cpu
  return p.cpu || p.form || p.kind
}
export function descriptor(p) {
  if (p.status === 'index') return '已收录型号及原厂书架。具体参数待核。'
  if (p.status === 'announced') return '按发布信息展示，供货状态和具体配置待核。'
  if (p.kind === '处理器') return p.bandwidth || p.memory
  if (p.kind === '加速卡') return [p.bandwidth, p.power].filter(Boolean).join(' · ')
  if (p.kind === '主板') return p.memory
  return [p.form, p.cooling].filter(Boolean).join(' · ') || p.scene
}

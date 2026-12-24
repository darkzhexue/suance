import { readFileSync } from 'node:fs'
import { catalogLinks, kinds, statusText } from '../public/product-model.js'
import { supported, groups, specialized, extendRack } from './planning.mjs'
const read = (name) => JSON.parse(readFileSync(new URL('../catalog/' + name + '.json', import.meta.url)))
export const products = read('products'),
  stages = read('stages')
export const day = (offset = 0) =>
  new Date(Date.now() + 8 * 3600000 + offset * 86400000).toISOString().slice(0, 10)
export const demos = () =>
  [
    ['市政务云资源池扩容', '市大数据中心', 3, 860, '确认投标参数及偏离表', 0, 'tsv2', '政务'],
    ['智慧医院 AI 辅助诊断平台', '市第一人民医院', 2, 320, '沟通推理性能测试方案', 0, 'ai', '医疗'],
    ['银行核心系统国产化改造', '城商银行', 1, 1250, '梳理核心业务迁移清单', 1, 'tspro', '金融'],
    ['高校智算中心建设', '科技大学', 2, 680, '提交训练集群配置方案', 2, 'at', '教育'],
    ['能源集团数据中心升级', '能源集团', 4, 460, '核对合同交付里程碑', 4, 'ts2480', '能源'],
    ['城市交通数据分析平台', '市交通局', 0, 230, '确认项目预算及采购周期', 5, 'ts2280', '政务'],
  ].map(([title, customer, stage, amount, next, due, product, industry], i) => ({
    id: 'example' + i,
    title,
    customer,
    stage,
    amount,
    next,
    due: day(due),
    product,
    industry,
    owner: '我',
    note: '示例项目，供体验工作流程。',
    risk: '',
    history: [],
    done: false,
    close: day(14 + 7 * i),
    version: 1,
  }))
export function check(cond, msg) {
  if (!cond) throw Error('校验：' + msg)
}
export function str(s, n = 100, required = false) {
  check(
    typeof s === 'string' && s.trim().length <= n && (!required || s.trim()),
    '请填写完整内容，字段最多 ' + n + ' 字',
  )
  return s.trim()
}
const num = (n, min, max, whole = true) => {
  check(
    typeof n === 'number' &&
      Number.isFinite(n) &&
      n >= min &&
      n <= max &&
      (!whole || Number.isInteger(n)),
    '数值需要在 ' + min + ' 至 ' + max + ' 之间',
  )
  return n
}
function date(s) {
  check(
    /^\d{4}-\d{2}-\d{2}$/.test(s) &&
      !isNaN(Date.parse(s)) &&
      new Date(s).toISOString().slice(0, 10) === s,
    '日期无效',
  )
  return s
}
export function validateDeal(item, old) {
  const o = {
    stage: num(item.stage, 0, stages.length - 1),
    amount: num(item.amount, 0, 1e8, false),
    done: !!item.done,
    history: old?.history || [],
  }
  for (let k of ['title', 'customer', 'owner', 'industry', 'product', 'next', 'risk', 'note'])
    o[k] = str(
      item[k] ?? '',
      k === 'note' ? 3000 : k === 'risk' ? 500 : 120,
      ['title', 'customer', 'owner'].includes(k),
    )
  for (let k of ['due', 'close']) o[k] = item[k] ? date(item[k]) : ''
  if (!stages[o.stage].closed) check(o.next && o.due, '请填写下一步和跟进日期')
  if (
    !old ||
    old.stage !== o.stage ||
    item.log ||
    o.done !== old.done ||
    o.next !== old.next ||
    o.due !== old.due
  ) {
    const reason = !old
      ? '建立商机'
      : old.stage !== o.stage
        ? '阶段调整为' + stages[o.stage].name
        : old.done !== o.done
          ? o.done
            ? '完成待办'
            : '恢复待办'
          : '更新跟进'
    o.history = [
      {
        date: day(),
        text: [reason, str(item.log || '', 2000), o.next && o.next + ' · ' + o.due]
          .filter(Boolean)
          .join(' / '),
        owner: o.owner,
      },
      ...o.history,
    ]
  }
  return o
}
function url(s) {
  try {
    const u = new URL(str(s, 1000, true))
    if (u.protocol === 'https:' && !u.username && !u.password) return u.href
  } catch {}
  throw Error('校验：来源需要 HTTPS 网页地址')
}
export function validateProduct(i, old = null) {
  const defaultKind = old?.kind || '服务器'
  const kind = i.kind || defaultKind
  check(kinds.includes(kind), '选择产品形态')
  const profile = i.profile || (kind === '服务器' ? 'rack' : 'reference')
  check(['rack', 'reference', 'card', 'pod', 'kunpeng-pod'].includes(profile), '配置类型错误')
  check(!['kunpeng-pod', 'pod'].includes(profile) || kind === '超节点', '请核对超节点类型')
  check(profile !== 'card' || kind === '加速卡', '请核对板卡类型')
  check(profile !== 'rack' || ['服务器', '超节点'].includes(kind), '该类型不适用服务器配置')
  const o = {
    kind,
    profile,
    date: date(i.date),
    url: url(i.url),
    whitepaper: i.whitepaper ? url(i.whitepaper) : '',
    status: 'manual',
  }
  for (const f of [
    'name',
    'family',
    'vendor',
    'cpu',
    'memory',
    'net',
    'expand',
    'power',
    'scene',
    'note',
    'section',
    'scope',
    'platform',
    'accelerator',
    'bandwidth',
    'compute',
    'hbm',
    'form',
    'storage',
    'cooling',
    'temperature',
    'topology',
  ])
    o[f] = str(
      i[f] || '',
      500,
      ['name', 'vendor', 'family', 'section'].includes(f) ||
        (profile === 'rack' && ['cpu', 'memory'].includes(f)),
    )
  o.u = i.u ? num(i.u, 1, 100) : null
  o.sockets = i.sockets ? num(i.sockets, 1, 32) : null
  if (profile === 'rack') check(o.u && o.sockets, '机架配置需要高度和 CPU 数')
  o.aliases = (Array.isArray(i.aliases) ? i.aliases : []).slice(0, 24).map((x) => str(x, 105, true))
  for (let k of ['ram', 'drives']) {
    check(
      Array.isArray(i[k]) && (i[k].length > 0 || profile !== 'rack') && i[k].length < 30,
      '添加内存与盘位选项',
    )
    o[k] = i[k].map((x) => {
      check(/^.+\/[1-9]\d{0,2}$/.test(x), '选项应为 名称/上限')
      return str(x, 100)
    })
  }
  for (let k of ['cores', 'sizes']) {
    check(Array.isArray(i[k]) && i[k].length < 40, '参数组无效')
    o[k] = i[k].map((x) => num(x, 1, 65536))
  }
  if (old?.plan && old.profile === profile) {
    check(
      ['platform', 'hbm', 'accelerator', 'topology', 'power', 'sockets', 'u', 'kind'].every(
        (f) => (o[f] || '') === (old[f] || ''),
      ),
      '本条含已验证的数值规则。更改硬件基线时请选择“仅查阅”，避免旧规则参与计算。',
    )
    o.plan = old.plan
  } else if (profile === 'card') {
    o.plan = { unit: '张' }
    if (i.cardGB) o.plan.gb = num(i.cardGB, 1, 100000)
    if (i.cardW) o.plan.watts = num(i.cardW, 1, 50000)
  } else if (old && ['pod', 'kunpeng-pod'].includes(profile)) check(false, '超节点专用档位需要原厂规则')
  if (old) {
    for (const k of ['refs', 'resources', 'shelf', 'shelfName']) if (old[k]) o[k] = old[k]
  }
  return o
}
export function specs(p) {
  const fields = [
    ['产品', p.name],
    ['厂商', p.vendor],
    ['产品线', p.family],
    ['产品形态', p.kind],
    ['资料状态', statusText[p.status] || '自维护'],
    ['统计口径', p.scope],
    ['平台', p.platform],
    ['外形', p.form || (p.u ? p.u + 'U' : '')],
    ['CPU', p.cpu ? (p.sockets && p.profile !== 'kunpeng-pod' ? p.sockets + ' × ' : '') + p.cpu : ''],
    ['AI 处理器 / 加速卡', p.accelerator],
    ['片上或板载内存', p.hbm],
    ['内存带宽', p.bandwidth],
    ['理论算力', p.compute],
    ['系统内存', p.memory],
    ['本地存储', p.storage || p.drives?.map((x) => x.replace(/\/(\d+)$/, ' × $1')).join(' 或 ')],
    ['互联 / 组网', p.topology],
    ['外部网络 / 接口', p.net],
    ['扩展能力', p.expand],
    ['电源 / 功率', p.power],
    ['散热方式', p.cooling],
    ['工作温度', p.temperature],
    ['适用方向', p.scene],
    ['核验建议', p.note],
    ['核对日期', p.date],
  ]
  return Object.fromEntries(fields.filter(([, v]) => v))
}
export const source = (p) =>
  p.vendor +
  ' · ' +
  p.name +
  ' · ' +
  p.section +
  ' · 核对日期 ' +
  p.date +
  '\n' +
  catalogLinks(p)
    .slice(0, 7)
    .map((x) => '[' + x.name.replace(/[[\]]/g, '') + '](' + x.url + ')')
    .join('\n\n')
function report(p, stats) {
  const { summary, warnings, rows } = stats
  return {
    ...stats,
    body: [
      '## 容量估算',
      summary,
      '## 初配清单',
      table(rows),
      '## 选型依据与待确认项',
      ...warnings.map((w) => '- ' + w),
      '## 资料来源',
      source(p),
    ].join('\n\n'),
  }
}
export function size(p, i) {
  check(p && ['鲲鹏', '昇腾'].includes(p.family), '请选择华为产品')
  supported(p)
  if (p.profile && p.profile !== 'rack') return report(p, specialized(p, i))
  const grouped = groups(p, i)
  const requested = num(grouped || i.nodes, 1, 10000),
    reserve = num(i.reserve, 0, 1000)
  const cap = (x) => Number(x.slice(x.lastIndexOf('/') + 1))
  check(p.ram.includes(i.ram) && p.drives.includes(i.drive), '该机型不含所选内存或背板')
  const slots = num(i.slots, 1, cap(i.ram)),
    gb = num(i.gb, 1, 65536),
    disks = num(i.disks, 1, cap(i.drive)),
    tb = num(i.tb, 0.01, 1000, false)
  const limits = {
    直通: [1, 0],
    'RAID 1': [2, 1],
    'RAID 5': [3, 1],
    'RAID 6': [4, 2],
    'RAID 10': [4, 0],
  }
  check(Object.hasOwn(limits, i.raid), '请选择磁盘保护方式')
  const [min, loss] = limits[i.raid]
  check(
    disks >= min && (i.raid !== 'RAID 1' || disks === 2) && (i.raid !== 'RAID 10' || disks % 2 === 0),
    'RAID 1 限双盘，RAID 5 至少 3 盘，RAID 6 至少 4 盘，RAID 10 至少 4 盘且为偶数',
  )
  check(!p.sizes.length || p.sizes.includes(gb), '单条容量与产品资料不符')
  check(!p.cores.length || p.cores.includes(i.core), '请选择已记录的单颗核数')
  const cores = p.cores.length ? p.sockets * i.core : 0,
    usable = +(tb * (i.raid === 'RAID 10' ? disks / 2 : disks - loss)).toFixed(3)
  const requiredRam = num(i.needRam ?? 0, 0, 1e10),
    requiredDisk = num(i.needDisk ?? 0, 0, 1e10, false)
  const target = num(i.throughput ?? 0, 0, 1e12, false),
    rate = num(i.perNode ?? 0, 0, 1e12, false)
  check(!target || rate > 0, '请补充同一业务口径下的单机实测吞吐')
  const demand = [
    requested,
    Math.ceil(requiredRam / (slots * gb)),
    Math.ceil(requiredDisk / usable),
    target ? Math.ceil(target / rate) : 0,
  ]
  const nodes = Math.max(...demand),
    count = nodes + reserve
  check(nodes <= 10000, '所需业务节点超过一万台，请检查容量单位')
  const reasoning =
    '业务节点取各项最大值。手设下限 ' +
    requested +
    ' 台' +
    (requiredRam
      ? '，内存 ' + requiredRam + ' GB ÷ ' + gb * slots + ' GB 向上取整为 ' + demand[1] + ' 台'
      : '') +
    (requiredDisk
      ? '，可用容量 ' + requiredDisk + ' TB ÷ ' + usable + ' TB 向上取整为 ' + demand[2] + ' 台'
      : '') +
    (target
      ? '，目标吞吐 ' +
        target +
        ' ÷ 单机实测 ' +
        rate +
        ' 向上取整为 ' +
        demand[3] +
        ' 台。吞吐按线性扩展预估，需压测复核'
      : '') +
    '。'
  const warnings = [
    reasoning,
    p.note || '核对整机版本及部件料号。',
    '仅计算单类数据盘，另核对系统盘、热备盘、RAID 卡、线缆、供电与软件兼容性。磁盘按标称十进制 TB 估算，未扣除格式化开销。',
  ]
  if (!p.sizes.length) warnings.push('内存条容量为测算假设，请核对单条容量和通道插法。')
  if (slots % p.sockets) warnings.push('内存无法按处理器均分，请调整插法。')
  if (p.family === '昇腾') warnings.push('模型显存、卡型和集群吞吐需单独验证。')
  const rows = [
    ['物料或资源', '单台', '采购合计'],
    ['整机', p.name, count + ' 台'],
    [p.cpu, p.sockets + ' 颗', p.sockets * count + ' 颗'],
    [i.ram.split('/')[0] + ' ' + gb + ' GB', slots + ' 条', slots * count + ' 条'],
    [
      i.drive.slice(0, i.drive.lastIndexOf('/')) + ' ' + tb + ' TB',
      disks + ' 块',
      disks * count + ' 块',
    ],
    ['机架空间', p.u + 'U', count * p.u + 'U'],
  ]
  const summary =
    nodes +
    ' 台业务节点 + ' +
    reserve +
    ' 台冗余。业务节点合计' +
    (cores ? ' ' + cores * nodes + ' 核，' : '') +
    ' ' +
    gb * slots * nodes +
    ' GB 内存，' +
    i.raid +
    ' 可用容量约 ' +
    Number((usable * nodes).toFixed(3)) +
    ' TB。'
  const extra = extendRack(p, i, nodes, count, rows, warnings)
  return report(p, { summary: summary + extra, nodes, rows, warnings })
}
export const table = (rows) =>
  rows
    .map(
      (r, j) =>
        '| ' +
        r.map((x) => String(x).replaceAll('|', '／').replaceAll('\n', ' ')).join(' | ') +
        ' |' +
        (j === 0 ? '\n|' + r.map(() => ' --- |').join('') : ''),
    )
    .join('\n')
export function compare(a, b, ...others) {
  const items = [a, b, ...others]
  check(
    items.length >= 2 &&
      items.length <= 4 &&
      items.every(Boolean) &&
      new Set(items.map((p) => p.id)).size === items.length,
    '请选择 2 至 4 款不同的产品',
  )
  const snapshot = items.map(specs)
  const keys = [...new Set(snapshot.flatMap((p) => Object.keys(p)))].filter((k) => k !== '产品')
  const rows = [
    ['比较维度', ...items.map((p) => p.name)],
    ...keys.map((k) => [k, ...snapshot.map((p) => p[k] || '—')]),
  ]
  const notes = []
  if (new Set(items.map((p) => p.kind)).size > 1 || new Set(items.map((p) => p.scope)).size > 1)
    notes.push('产品形态或统计口径不同。先对齐单卡、单节点、整套系统和集群规模，再讨论性能。')
  if (items.some((p) => p.status === 'index' || p.status === 'announced'))
    notes.push('包含原厂目录或发布信息，不能据此判断在售、交期、报价或逐项满足程度。')
  const ids = new Set(items.map((p) => p.id))
  if (ids.has('atlas150') && ids.has('atlas350'))
    notes.push(
      '150 与 350 同属 950PR。单卡 HBM 分别为 84 GB 和 112 GB，相差 28 GB。按目标并发实测 KV 缓存余量。',
    )
  if (ids.has('atlas850e') && ids.has('atlas650e'))
    notes.push(
      '850E 单计算节点和 650E 单机均为 14U、8 颗 950DT。前者按超节点拓扑核验，后者可核双机 16 颗互联，不能套用对方的功耗和互联指标。',
    )
  if (items.every((p) => p.kind === '服务器' && p.u))
    notes.push(
      '同样采购 10 台的主机空间分别为 ' +
        items.map((p) => p.u * 10 + 'U').join('、') +
        '，未计网络和散热预留。',
    )
  if (items.some((p) => /950(PR|DT)/.test(p.platform)))
    notes.push(
      '950PR 侧重预填充和推荐，950DT 侧重训练和复杂推理。不要用芯片可选上限替代所选板卡或整机规格。',
    )
  if (items.some((p) => ['昇腾', 'AI 竞品'].includes(p.family)))
    notes.push('按相同模型、精度、上下文和并发验证首字时延、每秒输出及墙上功耗。')
  else notes.push('核对操作系统、数据库、中间件与授权。用相同数据集比较 TPS、P95 时延和每事务成本。')
  notes.push('“—”代表未披露或不适用。不同可选配置的上限可能互斥。')
  return {
    rows,
    notes,
    body: [
      '## 对比结论与验证建议',
      ...notes,
      '## 规格矩阵',
      table(rows),
      '## 资料来源',
      ...items.map(source),
    ].join('\n\n'),
  }
}
export function explain(p) {
  check(p, '未找到产品')
  return [
    '## 适用方向',
    p.scene || '待核实',
    p.note || '待核实',
    '## 架构与约束',
    table([['项目', '说明'], ...Object.entries(specs(p))]),
    '## 现场验证',
    p.status === 'index' || p.status === 'announced'
      ? '先按资料入口确认当前可供版本、原厂规格、适配与供货状态，未查明前不做配置承诺。'
      : ['昇腾', 'AI 竞品'].includes(p.family)
        ? '将请求拆成预处理、模型计算与跨卡通信。固定模型和输入长度，逐档升高并发并记录首字时延、输出吞吐与显存。训练场景记录单步时长、集合通信占比和检查点耗时。'
        : '按应用、内存、磁盘、网络分段观察。先固定数据集与并发，比较绑核前后 CPU 利用率和 P95 延迟，再观察随机读写的队列深度与尾延迟。',
    '## 资料来源',
    source(p),
  ].join('\n\n')
}
export function review(d) {
  return [
    '## 项目进展',
    d.customer + ' · ' + d.title,
    '当前阶段为' +
      stages[d.stage].name +
      '，预计金额 ' +
      d.amount +
      ' 万元，预计签约日 ' +
      (d.close || '待定') +
      '。',
    '## 阶段检查',
    stages[d.stage].gate,
    '## 下一步',
    d.owner + ' · ' + (d.due || '待定') + ' · ' + (d.next || '待定') + (d.done ? '（已完成）' : ''),
    '## 风险与需求',
    d.risk || '风险待复核',
    d.note || '需求待补充',
    '## 跟进记录',
    ...d.history.map((x) => '- ' + x.date + ' ' + x.owner + ' ' + x.text),
  ].join('\n\n')
}

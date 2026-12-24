import { canSize } from '../public/product-model.js'
function ensure(b, msg) {
  if (!b) throw Error('校验：' + msg)
}
function integer(x, limit = 10000, min = 1) {
  ensure(Number.isInteger(x) && x >= min && x <= limit, '请输入 ' + min + '–' + limit + ' 的整数')
  return x
}
function choice(x, values, name) {
  ensure(values.includes(x), name + '可选 ' + values.join(' / ') + '，请先确认实际款型')
  return x
}
const productUnit = (p) => (p.profile === 'card' ? '板卡' : p.profile === 'rack' ? '计算节点' : '系统')
const sum = (n, unit) => n.toLocaleString('zh-CN', { maximumFractionDigits: 4 }) + ' ' + unit
const facility =
  '功率按设备最大输入值作静态相加，未计交换设备、制冷、PUE 和冗余配电，不能视为典型能耗或整套机房配电结论。'
const capacity =
  '片上内存合计为物理标称总量，不能直接当作单实例可用显存。按模型、精度、并行切分、KV 缓存和并发做实测。'
function moduleSize(p, i) {
  const choices = p.plan?.gb
  if (Array.isArray(choices)) return choice(i.hbmGB, choices, '单卡内存 GB ')
  if (i.hbmGB !== undefined) ensure(i.hbmGB === choices, '单卡容量与当前型号不符')
  return choices
}
function power(rows, n, w, unit, notes) {
  if (!w) return
  rows.push([unit + '最大输入功率上界', sum(w / 1000, 'kW'), sum((w * n) / 1000, 'kW')])
  notes.push(facility)
}
export function supported(p) {
  ensure(canSize(p), '该产品仅供查证与对比。请先取得此款的可配置规格，不能沿用同系列其他产品的参数。')
}
export function groups(p, i) {
  const groups = p.plan?.groups
  if (!groups || !i.groupSize) return 0
  const size = choice(i.groupSize, groups, '每组 NPU 数 ')
  const groupsCount = integer(i.groups ?? 1)
  const count = (groupsCount * size) / p.plan.npu
  ensure(Number.isInteger(count) && count <= 10000, '当前组网规模与节点不匹配')
  if (i.nodes !== undefined)
    ensure(i.nodes === count, '请将业务节点数设为 ' + count + '，或选择按节点数量测算')
  return count
}
export function extendRack(p, i, n, count, rows, notes) {
  const plan = p.plan
  if (!plan?.npu) return ''
  const units = plan.npu
  const gb = moduleSize(p, i)
  if (i.groupSize) {
    ensure(
      plan.groups?.includes(i.groupSize) && n * units === i.groupSize * (i.groups ?? 1),
      '业务容量要求超过所选组网档位，请增加组数或调整配置',
    )
    rows.push(['业务组网', i.groupSize + ' 颗 NPU/组', (i.groups ?? 1) + ' 组（不含备用节点）'])
    notes.push(
      '按所选档位换算计算节点数，仅含计算设备。需另配套互联设备、网卡、光模块与线缆，确认软件及机房供配电条件。',
    )
  } else if (plan.groups) notes.push('当前为独立采购数量，未假定多机形成全互联组网。')
  rows.push(
    ['NPU 数量', units + ' 颗', count * units + ' 颗'],
    ['片上内存', units + ' × ' + gb + ' GB', sum(count * gb * units, 'GB')],
  )
  notes.push(capacity)
  if (p.id === 'atlas850e' || p.id === 'atlas650e')
    notes.push(
      '每节点 8 个 NVMe 盘位与 2 个 SATA 盘位需分别规划，当前只计所选的一组。核实 RAID 卡、系统盘和 NVMe 保护方式。',
    )
  power(rows, count, plan.watts, '设备', notes)
  return (
    '业务节点共 ' + n * units + ' 颗 NPU，片上内存合计 ' + sum(n * units * gb, 'GB') + '（不含冗余）。'
  )
}
export function specialized(p, i) {
  supported(p)
  const plan = p.plan
  const warnings = [p.note]
  const reserve = integer(i.reserve ?? 0, 1000, 0)
  const count = integer(i.nodes ?? 1)
  const rows = [
    ['项目', '每' + (p.profile === 'card' ? '张' : p.profile === 'pod' ? '套' : '节点'), '采购合计'],
  ]
  if (p.profile === 'card') {
    const cards = count + reserve,
      gb = moduleSize(p, i)
    if (i.groupSize && plan.groups) {
      choice(i.groupSize, plan.groups, '每组卡数 ')
      ensure(count % i.groupSize === 0, '业务卡数必须为每组卡数的整数倍')
      rows.push([
        '互联拓扑',
        i.groupSize > 1 ? i.groupSize + ' 卡一组' : '单卡',
        count / i.groupSize + ' 组（不含备用卡）',
      ])
    }
    rows.push([p.name, p.form, cards + ' 张'])
    if (gb) rows.push(['单卡 HBM', gb + ' GB', sum(cards * gb, 'GB')])
    if (plan.watts) rows.push(['板卡功率上界', plan.watts + ' W', sum(cards * plan.watts, 'W')])
    warnings.push(
      '卡数测算不含宿主机。校验卡型白名单、槽位空间、单卡散热及辅助供电。卡间互联带宽不能按卡数直接相乘。',
    )
    if (gb) warnings.push(capacity)
    return {
      summary:
        count +
        ' 张业务卡 + ' +
        reserve +
        ' 张备卡。' +
        (gb ? '业务卡共 ' + sum(count * gb, 'GB HBM') + '。' : '') +
        (plan.watts ? '业务卡最大功率合计 ' + sum(count * plan.watts, 'W') + '，不含主机。' : ''),
      nodes: count,
      rows,
      warnings,
    }
  }
  if (p.profile === 'pod') {
    ensure(!reserve, '整套超节点请分开测算备用设备，不能将整套直接等同备用单机')
    const npu = choice(
      i.groupSize ?? (plan.npu.length === 1 ? plan.npu[0] : null),
      plan.npu,
      '单套 NPU 档位 ',
    )
    const isFull = npu === Math.max(...plan.npu)
    rows.push(
      [p.name, '1 套', count + ' 套'],
      ['NPU', npu + ' 颗', sum(count * npu, '颗')],
      [
        '片上内存（按 ' + plan.gb + ' GB/颗估算）',
        sum(npu * plan.gb, 'GB'),
        sum(npu * count * plan.gb, 'GB'),
      ],
    )
    if (isFull) {
      const f = plan.full
      for (const [l, n, u] of [
        ['计算柜', f.computeCabinets, '柜'],
        ['互联柜', f.fabricCabinets, '柜'],
        ['处理器（上限）', f.cpu, '颗'],
      ])
        rows.push([l, n + ' ' + u, sum(n * count, u)])
    } else
      warnings.push('非最大规模不线性折算整套柜数、主机内存、系统算力或供配电数据，须取得该档位拓扑图。')
    warnings.push(capacity, '请核对机柜尺寸、承重、母线容量、制冷回路和多柜光纤路由。')
    return {
      summary:
        count +
        ' 套 × ' +
        npu +
        ' 颗 NPU，合计 ' +
        sum(count * npu, '颗 NPU') +
        '。' +
        (isFull
          ? '计算及互联柜共 ' + (plan.full.computeCabinets + plan.full.fabricCabinets) * count + ' 柜。'
          : ''),
      nodes: count,
      rows,
      warnings,
    }
  }
  ensure(p.profile === 'kunpeng-pod', '请选择可配置型号')
  const mode = choice(i.fabric, ['electric', 'optical'], '互联类型 ')
  const size = choice(i.groupSize, plan[mode], '每组节点数 ')
  const machines = count * size + reserve
  rows.push(
    ['计算节点', '2U', machines + ' 台'],
    ['鲲鹏 950', '2 颗', sum(machines * 2, '颗')],
    ['DDR5 插槽上限', '24 个', sum(24 * machines, '个')],
    ['计算设备高度', '2U', sum(2 * machines, 'U')],
  )
  warnings.push(
    '内存插槽数量不代表内存容量。合计 U 数未包括互联设备、理线及电源预留，备用节点不计入组网。',
  )
  if (mode === 'optical')
    warnings.push(
      size > 128 ? '两层光组网，确认两层光交换设备及起配比例。' : '单层光组网，需核对互联设备和端口。',
    )
  return {
    summary:
      count +
      ' 组' +
      (mode === 'electric' ? '电组网' : '光组网') +
      ' × ' +
      size +
      ' 个业务节点，另计 ' +
      reserve +
      ' 个备用节点。',
    nodes: count * size,
    rows,
    warnings,
  }
}

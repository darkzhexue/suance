import {
  canSize,
  searchProducts,
  catalogLinks,
  kinds,
  statusText,
  headline,
  descriptor,
  sizingLabel,
  productOptions,
} from './product-model.js'
const shapes = {
  加速卡: 'circuit-board',
  处理器: 'cpu',
  服务器: 'server',
  超节点: 'network',
  主板: 'circuit-board',
  模组: 'component',
  配套软件: 'blocks',
  边缘设备: 'box',
  整机柜: 'server',
  开发套件: 'box',
  集群系统: 'network',
}
const pictogram = (p) => {
  const series = p.family === '昇腾' ? 'asc' : p.family === '鲲鹏' ? 'kp' : 'rival'
  const many = (n, f) => Array.from({ length: n }, (_, i) => f(i)).join('')
  const panel = (x, y, w, h) =>
    `<rect x="${x}" y="${y}" width="${w}" height="${h}" rx="1" fill="#162f38" stroke="#62838b" stroke-width=".4"/>`
  const slot = (x, y) =>
    `<path d="M${x} ${y}h28v3.4h-28z" fill="#304955"/>${many(6, (i) => `<path d="M${x + 1 + i * 3} ${y + 1}v1.5" stroke="#95a9b4" stroke-width=".6"/>`)}<circle cx="${x + 25}" cy="${y + 1.7}" r=".8" fill="#6df6c6"/>`
  const cabinet = (x, y) =>
    `<g transform="translate(${x} ${y})"><path d="M0 5 9 0 27 3 18 8Z" fill="#83979e"/><path d="M18 8 27 3V48L18 54Z" fill="#14272c"/><g transform="skewY(9)">${panel(0, 5, 18, 46)}${many(9, (k) => `<path d="M2 ${10 + 4 * k}h14v2.1H2Z" fill="#49646b"/><circle cx="14" cy="${11 + k * 4}" r=".63" fill="#6eecc1"/>`)}<path d="M1 7h16" stroke="var(--accent)" stroke-width="1.7"/></g></g>`
  const base = `<g transform="translate(20 8)"><path d="M0 9 16 0 60 6 44 16Z" fill="#a7b6bf"/><path d="M44 16 60 6V43L44 54Z" fill="#10272d"/><g transform="skewY(9)">${panel(0, 9, 44, 38)}${many(6, (i) => slot(2, 13 + 5 * i))}${many(3, (i) => panel(32 + i * 3.4, 12, 2.6, 29))}<path d="M2 10h38" stroke="var(--accent)" stroke-width="2"/></g></g>`
  const box = `<g transform="translate(8 15)"><path d="M0 16 28 0 87 10 60 26Z" fill="#a9b7bb"/><path d="M60 26 87 10V23L60 39Z" fill="#203740"/><g transform="skewY(9)">${panel(0, 16, 60, 13)}${many(9, (i) => `<path d="M${3 + i * 6} 18v9h4.5v-9z" stroke="#617b83" fill="#2a4750" stroke-width=".7"/><circle cx="${5 + i * 6}" cy="20" r=".7" fill="#73f0bc"/>`)}</g></g>`
  const card = `<g transform="translate(10,24) skewY(-11)"><path d="M0 0 9 -5H80L72 0Z" fill="#afbfc4"/><path d="M72 0 80 -5V27L72 31Z" fill="#14232b"/>${panel(0, 0, 72, 31)}<path d="M2 2H70V29H2Z" stroke="#81989f" stroke-width="1.5" fill="#344951"/>${many(12, (i) => `<path d="M${6 + 2 * i} 5v20" stroke="#789196" stroke-width="1"/>`)}<path d="M33 4h34v23H33z" fill="#1d373e"/><path d="M38 9h16" stroke="var(--accent)" stroke-width="2"/><path d="M8 32h29m2 0h12" stroke="#d4aa5b" stroke-width="3"/></g>`
  const proc = `<g transform="translate(51 35) rotate(-15)"><rect x="-25" y="-25" width="50" height="50" rx="2" fill="#166657" stroke="#295c5c"/>${many(4, (k) => `<g transform="rotate(${90 * k})">${many(12, (i) => `<rect x="${i * 3.6 - 21}" y="-27" width="2" height="6" rx=".6" fill="#c7a666"/>`)}</g>`)}<rect x="-19" y="-19" width="38" height="38" rx="3" fill="#a6b9c1"/><rect x="-14" y="-14" width="28" height="28" rx="1" fill="#283f4a"/><path d="M-9 -6h18M-9 0H4M-9 6h13" stroke="var(--accent)" stroke-width="2"/></g>`
  const rack = (p.kind === '超节点' && !p.u) || ['整机柜', '集群系统'].includes(p.kind)
  return `<div class="hwThumb ${series}" title="产品形态示意"><svg viewBox="0 0 106 70" aria-hidden="true"><ellipse cx="51" cy="57" rx="35" ry="6" fill="#102b3f" opacity=".065"/>${rack ? cabinet(54, 6) + cabinet(35, 9) + cabinet(16, 12) : p.kind === '处理器' ? proc : p.kind === '加速卡' ? card : p.u >= 8 ? base : ['主板', '模组', '开发套件', '配套软件'].includes(p.kind) ? proc : box}</svg></div>`
}
const groups = ['全部', '昇腾', '鲲鹏', '竞品']
export function createHardware({
  get,
  esc,
  btn,
  icon,
  link,
  field,
  area,
  select,
  options,
  pop,
  close,
  say,
  actionBar,
  submit,
  goCompare,
  goChat,
  download,
}) {
  const f = { q: '', group: '全部', kind: '', status: '', tier: '', temp: '', size: false },
    reset = () =>
      Object.assign(f, { q: '', group: '全部', kind: '', status: '', tier: '', temp: '', size: false })
  const $ = (s) => document.querySelector(s),
    items = () => get().products,
    byId = (id) => items().find((p) => p.id === id)
  let limit = 18,
    compared = []
  const category = (p, g) =>
    g === '全部' || p.family === g || (g === '竞品' && p.family.includes('竞品'))
  const match = () =>
    searchProducts(items(), f.q).filter(
      (p) =>
        category(p, f.group) &&
        (!f.kind || p.kind === f.kind) &&
        (!f.temp || p.cooling?.includes(f.temp)) &&
        (!f.status || p.status === f.status) &&
        (!f.size || canSize(p)) &&
        (!f.tier || p.platform === f.tier),
    )
  const status = (p) =>
    `<span class="hwStatus st-${p.status}">${esc(statusText[p.status] || '自维护')}</span>`
  const personName = (by) =>
    typeof by === 'string' || typeof by === 'number'
      ? String(by)
      : by?.name || by?.username || by?.email || ''
  const whenText = (v) => {
    if (!v) return ''
    const d = new Date(v)
    return Number.isNaN(d.getTime())
      ? String(v)
      : d.toLocaleString('zh-CN', {
          month: 'numeric',
          day: 'numeric',
          hour: '2-digit',
          minute: '2-digit',
          hour12: false,
        })
  }
  const updateInfo = (p) => ({ by: personName(p.updated_by), at: whenText(p.updated_at) })
  const updateLine = (p) => {
    const { by, at } = updateInfo(p)
    if (by) return `最近由 ${by} 更新${at ? ' · ' + at : ''}`
    return at ? `更新于 ${at}` : ''
  }
  const compareBtn = (p) =>
    btn(
      compared.includes(p.id) ? '已选' : '对比',
      'hwSelect',
      compared.includes(p.id) ? 'check' : 'plus',
      compared.includes(p.id) ? 'chosen' : '',
      p.id,
    )
  const card = (
    p,
  ) => `<section class="hwCard"><button class="hwHit" data-action="hwOpen" data-id="${p.id}">
 <div class="hwTop"><small>${icon(shapes[p.kind] || 'box', 15)} ${esc(p.family)}　/　${esc(p.kind)}</small>${status(p)}</div>
 <div class="hwMain">${pictogram(p)}<div><h2>${esc(p.name)}</h2><p>${esc(headline(p))}</p></div></div>
 <div class="hwSub">${esc(descriptor(p) || p.scene)}</div>${updateLine(p) ? `<div class="hwByline">${icon('users-round', 12)}<span>${esc(updateLine(p))}</span></div>` : ''}</button>
 <div class="hwActions">${compareBtn(p)}${btn('资料与规格', 'hwOpen', '', 'hwInfo', p.id)}${canSize(p) ? btn(sizingLabel(p), 'configure', '', 'hwCalc', p.id) : btn('提问', 'hwAsk', 'messages-square', 'hwCalc', p.id)}</div></section>`
  function header() {
    return `<div class="heading hwHeading"><div><h1>产品库 <small>${items().length} 条</small></h1><p>公共产品库 · 所有租户共同维护。按型号、芯片或应用场景查找，图示仅表示产品形态；保存与移除时会校验版本。</p></div><div class="actions">${btn('导出筛选结果', 'hwExport', 'download')}${btn('新增产品', 'editProduct', 'plus', 'primary')}</div></div>`
  }
  function tabs() {
    return groups
      .map((g) =>
        btn(
          g + ' ' + items().filter((p) => category(p, g)).length,
          'hwGroup',
          '',
          f.group === g ? 'chosen' : '',
          g,
        ),
      )
      .join('')
  }
  const menu = (key, placeholder, data) =>
    `<select data-hw-filter="${key}" aria-label="${placeholder}">${options([['', placeholder], ...data], f[key])}</select>`
  function page() {
    compared = compared.filter((id) => byId(id))
    return (
      header() +
      `<div class="hwFilters">
   <div class="hwSearch">${icon('search', 20)}<input id="hwQ" type="search" placeholder="搜索型号或技术，例如 950DT、Atlas 150、S950X00" value="${esc(f.q)}" aria-label="搜索产品">${btn('重置', 'hwClear', 'rotate-ccw', 'bare')}</div>
   <div class="hwChips">${['950DT', '950PR', 'Atlas 950', '850E', '650E', 'Atlas 150', '鲲鹏 950'].map((x) => btn(x, 'hwQuick', '', f.q === x ? 'chosen' : '', x)).join('')}</div>
   <div class="hwBar"><div id="hwTabs">${tabs()}</div>
    ${menu(
      'kind',
      '全部形态',
      kinds.filter((k) => items().some((p) => p.kind === k)),
    )}${menu('tier', '全部平台', [
      ...new Set(
        items()
          .map((p) => p.platform)
          .filter(Boolean),
      ),
    ])}
    ${menu('temp', '散热方式', ['风冷', '液冷', '被动', '自然'])}${menu('status', '资料状态', Object.entries(statusText))}<label><input id="hwSize" type="checkbox" ${f.size ? 'checked' : ''}>可测算</label></div></div>
    <div id="hwResults">${results()}</div><div id="hwTray">${tray()}</div>`
    )
  }
  function results() {
    const list = match(),
      n = list.filter((p) => p.status === 'spec').length
    return `<div class="hwCount">找到 ${list.length} 条　·　已核规格 ${n}　·　可测算 ${list.filter(canSize).length} <span>目录和发布信息仅供定位，订货前请核对实际款型。</span></div>
   <div class="hwGrid">${list.slice(0, limit).map(card).join('')}</div>${!list.length ? `<div class="hwEmpty">${icon('search', 28)}<strong>当前筛选下没有匹配的型号</strong>${btn('清除条件', 'hwClear')}${btn('到资料库检索', 'research', 'scan-search', '', f.q)}</div>` : ''}
   ${list.length > limit ? `<div class="hwLoad">${btn('再显示 ' + Math.min(list.length - limit, 18) + ' 条（剩余 ' + (list.length - limit) + ' 条）', 'hwMore', 'chevron-down')}</div>` : ''}`
  }
  function tray() {
    return compared.length
      ? `<div class="hwPicked"><strong>对比 ${compared.length}/4</strong><div>${compared.map((id) => btn(byId(id).name, 'hwSelect', 'x', '', id)).join('')}</div>${btn('清空', 'hwReset', '', 'bare')}${btn('开始对比', 'hwCompare', 'git-compare', 'primary')}</div>`
      : ''
  }
  function update() {
    if (!$('#hwResults')) return
    $('#hwTabs').innerHTML = tabs()
    $('#hwResults').innerHTML = results()
    $('#hwTray').innerHTML = tray()
    document.querySelectorAll('[data-hw-filter]').forEach((e) => (e.value = f[e.dataset.hwFilter]))
    $('#hwSize').checked = f.size
    if ($('#hwQ').value !== f.q) $('#hwQ').value = f.q
    document
      .querySelectorAll('.hwChips button')
      .forEach((el) => el.classList.toggle('chosen', el.dataset.id === f.q))
  }
  function detail(p) {
    const rows = [
      ['产品形态', p.form || p.kind],
      ['统计口径', p.scope],
      ['平台', p.platform],
      [
        '处理器',
        p.cpu ? (p.sockets && p.profile !== 'kunpeng-pod' ? p.sockets + ' × ' : '') + p.cpu : '',
      ],
      ['AI 硬件', p.accelerator],
      ['片上 / 板载内存', p.hbm],
      ['内存带宽', p.bandwidth],
      ['理论算力', p.compute],
      ['系统内存', p.memory],
      ['本地存储', p.storage || p.drives?.map((x) => x.replace(/\/(\d+)$/, ' × $1')).join(' 或 ')],
      ['互联与组网', p.topology],
      ['网络', p.net],
      ['扩展接口', p.expand],
      ['供电与功率', p.power],
      ['散热', p.cooling],
      ['工作温度', p.temperature],
    ].filter((x) => x[1])
    const links = catalogLinks(p)
    const sharedNote = '公共产品库 · 所有租户共同维护' + (updateLine(p) ? ' · ' + updateLine(p) : '')
    pop(
      p.name,
      `<div class="hwDetail"><div class="hwIntro">${pictogram(p)}<div>${status(p)}　<small>${esc(p.family + ' / ' + p.kind + ' · ' + p.date)}</small><h3>${esc(p.scene || p.name)}</h3><p>${esc(p.note)}</p><small class="hwDetailMeta">${esc(sharedNote)}</small></div></div>
  ${actionBar(btn('维护', 'editProduct', 'square-pen', '', p.id), compareBtn(p), btn('带入对话', 'hwAsk', 'messages-square', '', p.id), canSize(p) ? btn(sizingLabel(p), 'configure', 'cpu', 'primary', p.id) : '')}
  ${p.status === 'index' || p.status === 'announced' ? '<div class="tip">本条用于定位产品和资料，缺少可选配的完整参数。请按目标型号复核用户指南、供货版本和配置工具。</div>' : ''}
  <dl>${rows.map(([k, v]) => `<div><dt>${k}</dt><dd>${esc(v)}</dd></div>`).join('')}</dl>
  <h3>原厂资料 · ${links.length}</h3><p class="hint">核对位置　${esc(p.section)}。部分支持文档需要原厂账号和相应授权。</p>
  ${links.map((x) => `<div class="hwResource">${icon('file-text', 17)}${link(x.url, x.name)}<small>${esc(x.date || '')}</small></div>`).join('')}
  ${actionBar(btn('技术详解', 'explain', 'book-open', '', p.id), btn('查找更多', 'research', 'search', '', p.name))}
  </div>`,
      true,
    )
  }

  function edit(id) {
    const p = byId(id) || {
      ram: [],
      drives: [],
      cores: [],
      sizes: [],
      date: get().today,
      section: '技术规格',
      kind: '服务器',
      profile: 'rack',
      scope: '单台',
      vendor: '华为',
    }
    const line = (l, k, a = '') => field(l, k, p[k] || '', 'text', a)
    const profiles = [
      ['reference', '只查阅与对比'],
      ['rack', '机架服务器 / 计算节点'],
      ['card', '按卡数测算'],
    ]
    if (['pod', 'kunpeng-pod'].includes(p.profile)) profiles.push([p.profile, '原厂超节点配置'])
    pop(
      id ? '维护产品' : '新增产品',
      `<form id="productForm" class="formgrid" data-id="${esc(id)}">
  <p class="hint span">公共产品库 · 所有租户共同维护。保存和移除时会校验打开时的版本；如其他租户已更新，会提示版本冲突并刷新最新数据。</p>
  ${line('完整型号', 'name', 'required')}${line('厂商', 'vendor', 'required')}${select('产品线', 'family', ['鲲鹏', '昇腾', '通用竞品', 'AI 竞品'], p.family)}${select('产品形态', 'kind', kinds, p.kind)}
  ${field('其他名称（逗号分隔）', 'aliases', (p.aliases || []).join(', '))}${line('平台，例如 950DT', 'platform')}${line('规格口径，例如单节点', 'scope')}${line('外形或封装', 'form')}
  ${select('测算方式', 'profile', profiles, p.profile, 'span')}
  <div class="span formgrid" id="hwRack">${field('高度（U）', 'u', p.u || '', 'number', 'min="1"')}${field('CPU 数量', 'sockets', p.sockets || '', 'number', 'min="1"')}${field('单颗核数（逗号分隔）', 'cores', p.cores.join(','))}${field('单条内存 GB（逗号分隔）', 'sizes', p.sizes.join(','))}${field('内存选项，如 DDR5/32,DDR4/16', 'ram', p.ram.join(','))}${field('盘位选项，如 SAS/SATA/12,NVMe/8', 'drives', p.drives.join(','))}</div>
  <div class="span formgrid" id="hwCardFields">${field('单卡 HBM 容量 GB（可选）', 'cardGB', typeof p.plan?.gb === 'number' ? p.plan.gb : '', 'number', 'min="1"')}${field('单卡最大功耗 W（可选）', 'cardW', p.plan?.watts || '', 'number', 'min="1"')}</div>
  ${p.plan ? '<p class="tip span">该型号含已验证的测算规则。要改变硬件基线，请先将测算方式切换为“只查阅与对比”。</p>' : ''}
  ${[
    ['CPU 型号', 'cpu'],
    ['NPU / 加速硬件', 'accelerator'],
    ['系统内存', 'memory'],
    ['板载或片上内存', 'hbm'],
    ['内存带宽', 'bandwidth'],
    ['算力及精度', 'compute'],
    ['互联与拓扑', 'topology'],
    ['本地存储', 'storage'],
    ['网络与接口', 'net'],
    ['扩展能力', 'expand'],
    ['散热方式', 'cooling'],
    ['电源和功耗', 'power'],
    ['工作温度', 'temperature'],
    ['适用方向', 'scene'],
  ]
    .map(([l, k]) => line(l, k))
    .join('')}
  ${field('来源页面（HTTPS）', 'url', p.url, 'url', 'required', 'span')}${field('白皮书链接（可选）', 'whitepaper', p.whitepaper, 'url', '', 'span')}${line('来源章节 / 页码', 'section', 'required')}${field('核对日期', 'date', p.date, 'date', 'required')}${area('选型与核验建议', 'note', p.note)}${actionBar(id ? btn('移除产品', 'remove', '', 'danger', 'products/' + id) : '', submit('保存产品'))}</form>`,
      true,
    )
    const form = $('#productForm')
    const show = () => {
      const type = form.elements.profile.value
      $('#hwRack').hidden = type !== 'rack'
      $('#hwCardFields').hidden = type !== 'card' || !!p.plan
      for (const k of ['ram', 'drives', 'u', 'sockets', 'cpu', 'memory'])
        form.elements[k].required = type === 'rack'
    }
    form.elements.profile.onchange = show
    form.elements.kind.onchange = () => {
      const k = form.elements.kind.value
      form.elements.profile.value = k === '服务器' ? 'rack' : k === '加速卡' ? 'card' : 'reference'
      show()
    }
    show()
  }
  function cleanForm(o) {
    for (const k of ['cores', 'sizes', 'ram', 'drives', 'aliases']) {
      o[k] = (o[k] || '')
        .split(/[,，]/)
        .map((x) => x.trim())
        .filter(Boolean)
      if (k === 'cores' || k === 'sizes') o[k] = o[k].map(Number)
    }
    if (o.profile !== 'rack' && !['kunpeng-pod'].includes(o.profile)) {
      o.ram = []
      o.drives = []
      o.cores = []
      o.sizes = []
      o.sockets = null
      o.u = null
    }
    if (o.profile !== 'card') {
      delete o.cardGB
      delete o.cardW
    }
    return o
  }
  function sizingFields(p, c) {
    const plan = p.plan || {},
      choice = (l, k, items) => select(l, k, items, c[k], 'span')
    const density = Array.isArray(plan.gb) ? choice('单卡 / 单颗 HBM（GB）', 'hbmGB', plan.gb) : ''
    if (p.profile === 'rack')
      return (
        density +
        (plan.groups
          ? choice('业务组网（每组 NPU）', 'groupSize', [
              ['', '按单节点数量'],
              ...plan.groups.map((n) => [n, n + ' 颗 · ' + n / plan.npu + ' 台一组']),
            ]) + field('互联组数', 'groups', c.groups || 1, 'number', 'min="1" max="1000"')
          : '')
      )
    const base = field(
      p.profile === 'card' ? '业务卡数（张）' : p.profile === 'pod' ? '系统数量（套）' : '部署组数',
      'nodes',
      c.nodes || 1,
      'number',
      'min="1" max="10000" required',
    )
    const spare = field(
      p.profile === 'card' ? '备用卡（张）' : '备用节点数',
      'reserve',
      c.reserve || 0,
      'number',
      'min="0" max="1000" required',
    )
    if (p.profile === 'card')
      return (
        base + spare + density + (plan.groups ? choice('单组互联卡数', 'groupSize', plan.groups) : '')
      )
    if (p.profile === 'pod') return choice('每套 NPU 数量', 'groupSize', plan.npu) + base
    const mode = c.fabric || 'electric'
    return (
      select(
        '互联方式',
        'fabric',
        [
          ['electric', '电组网'],
          ['optical', '光组网'],
        ],
        mode,
        'span',
      ) +
      choice('每组节点数量', 'groupSize', plan[mode]) +
      base +
      spare
    )
  }
  function adjustSize(p) {
    const f = $('#sizeForm')?.elements
    if (!f) return
    if (f.fabric)
      f.fabric.onchange = () => {
        f.groupSize.innerHTML = options(p.plan[f.fabric.value])
      }
    if (p.profile !== 'rack' || !p.plan?.groups) return
    const recalc = () => {
      f.nodes.readOnly = !!f.groupSize.value
      f.groups.parentElement.hidden = !f.groupSize.value
      if (f.groupSize.value)
        f.nodes.value = (Number(f.groupSize.value) / p.plan.npu) * Number(f.groups.value)
      f.groups.disabled = !f.groupSize.value
    }
    f.groupSize.onchange = recalc
    f.groups.oninput = recalc
    recalc()
  }
  function sizingHint(p) {
    const v = [
      ['规格口径', p.scope],
      ['处理器或加速器', p.accelerator || p.cpu],
      ['片上内存', p.hbm],
      ['组网', p.topology],
      ['电源与功耗', p.power],
      ['部署核验', p.note],
    ]
    return v
      .filter(([, x]) => x)
      .map(([l, x]) => `<div class="item"><small>${l}</small><p>${esc(x)}</p></div>`)
      .join('')
  }
  function command(k, id) {
    const p = byId(id)
    if (k === 'hwOpen') return detail(p)
    if (k === 'hwAsk') return goChat(p)
    if (k === 'hwSelect') {
      if (compared.includes(id)) compared = compared.filter((x) => x !== id)
      else if (compared.length < 4) compared.push(id)
      else return say('一次最多比较 4 款产品')
      if ($('#modal').open) close()
      if (!$('#hwResults')) say('已更新对比列表，请进入产品库查看')
      update()
      return
    }
    if (k === 'hwCompare') {
      if (compared.length < 2) return say('再选择至少一款产品')
      return goCompare(compared.slice())
    }
    if (k === 'hwExport') {
      const data = match().map((p) => [
        p.name,
        p.kind,
        p.family,
        statusText[p.status],
        p.scope,
        p.platform,
        p.form,
        p.cpu,
        p.sockets,
        p.accelerator,
        p.hbm,
        p.bandwidth,
        p.compute,
        p.memory,
        p.net,
        p.topology,
        p.power,
        p.cooling,
        p.scene,
        p.note,
        p.date,
        p.url,
        p.shelf,
        p.whitepaper,
      ])
      const rows = [
        [
          '名称',
          '形态',
          '产品线',
          '来源等级',
          '统计口径',
          '平台',
          '外形',
          'CPU',
          'CPU 数',
          '加速器',
          '片上或板载内存',
          '内存带宽',
          '算力（含精度）',
          '系统内存',
          '网络',
          '拓扑',
          '功耗或电源',
          '散热',
          '适用方向',
          '核验提示',
          '核对日',
          '原厂地址',
          '资源书架',
          '白皮书',
        ],
        ...data,
      ]
      return download(
        '产品库-' + get().today + '.csv',
        new Blob(
          [
            '\ufeff' +
              rows
                .map((row) =>
                  row
                    .map(
                      (x) =>
                        '"' +
                        String(x ?? '')
                          .replace(/^\s*[=+@-]/, "'$&")
                          .replaceAll('"', '""') +
                        '"',
                    )
                    .join(','),
                )
                .join('\r\n'),
          ],
          { type: 'text/csv' },
        ),
      )
    }
    if (k === 'hwReset') compared = []
    if (k === 'hwClear') reset()
    if (k === 'hwGroup') f.group = id
    if (k === 'hwQuick') {
      const prev = f.q
      reset()
      f.q = prev === id ? '' : id
    }
    if (k === 'hwMore') limit += 18
    else limit = 18
    update()
  }
  document.addEventListener('input', (e) => {
    if (e.target.id === 'hwQ') {
      f.q = e.target.value
      limit = 18
      update()
    }
  })
  document.addEventListener('change', (e) => {
    if (e.target.id === 'hwSize') f.size = e.target.checked
    else if (e.target.dataset.hwFilter) f[e.target.dataset.hwFilter] = e.target.value
    else return
    limit = 18
    update()
  })
  return {
    page,
    edit,
    detail,
    command,
    cleanForm,
    sizingFields,
    sizingHint,
    adjustSize,
    selectSaved(p) {
      reset()
      f.q = p.name
      limit = 18
    },
  }
}

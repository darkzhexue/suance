import { createHardware } from './hardware.js'
import {
  canSize,
  productOptions,
  searchProducts,
  catalogLinks,
  statusText,
  norm,
} from './product-model.js'
import { createStudio } from './studio.js'
import { createMemoryUI } from './memory.js'
import { chip } from './chip.js'
import { marked } from './marked.js'
import DOMPurify from './purify.js'
const $ = (s) => document.querySelector(s),
  root = $('#root'),
  modal = $('#modal')
let assistantTask = ''
let state,
  active = 'home',
  tab = '',
  timer,
  product = 'tsv2',
  other = 'r4900',
  draft = {},
  calc = {},
  techText = '',
  lastQuestion = '',
  query = '',
  filter = '',
  skill = 'tech-brief',
  selectedDeal = '',
  pending = false,
  providerProfiles = {},
  providerModel = ''
let sourceContentCache = new Map(),
  sourceSearchSeq = 0,
  sourceSearchTimer = null,
  sourceSearch = { query: '', loading: false, error: '', items: [] },
  sourceDetailSeq = 0,
  sourceDetailId = '',
  sourceEditReturn = ''
const esc = (x) =>
  String(x ?? '').replace(
    /[&<>"']/g,
    (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c],
  )
const md = (s) =>
  DOMPurify.sanitize(marked.parse(s), {
    ALLOWED_TAGS: [
      'p',
      'b',
      'strong',
      'em',
      'li',
      'ul',
      'ol',
      'table',
      'tr',
      'td',
      'th',
      'thead',
      'tbody',
      'blockquote',
      'br',
      'pre',
      'code',
      'h1',
      'h2',
      'h3',
      'hr',
      'h4',
      'del',
      'a',
    ],
    ALLOWED_ATTR: ['href'],
    ALLOWED_URI_REGEXP: /^https:\/\//i,
  })
const icon = (name, n = 19) =>
  `<svg aria-hidden="true" class="ic" width="${n}" height="${n}"><use href="./icons.svg#${name}"/></svg>`
const btn = (label, action, ic = '', cl = '', id = '') =>
  `<button type="button" class="${cl}" data-action="${action}" data-id="${esc(id)}">${ic ? icon(ic, 17) : ''}${esc(label)}</button>`
const link = (url, title) =>
  `<a href="${esc(url)}" rel="noopener noreferrer" target="_blank">${esc(title)} ${icon('arrow-up-right', 14)}</a>`
const hostOf = (u) => {
  try {
    return new URL(u).hostname
  } catch {
    return ''
  }
}
const stamp = (v) => (v && !isNaN(Date.parse(v)) ? new Date(v).toLocaleString('zh-CN') : '')
const find = (list, id) => state[list].find((x) => x.id === id)
const P = () => find('products', product),
  D = () => find('deals', selectedDeal)
const our = () => state.products.filter(canSize)
const amount = (n) => Number(n).toLocaleString('zh-CN', { maximumFractionDigits: 2 })
const dateText = (s) => (s ? Number(s.slice(5, 7)) + '月' + Number(s.slice(8)) + '日' : '待定')
const say = (s) => {
  clearTimeout(timer)
  $('#toast').textContent = s
  $('#toast').showPopover?.()
  $('#toast').className = 'visible'
  timer = setTimeout(() => {
    $('#toast').className = ''
    $('#toast').hidePopover?.()
  }, 3700)
}
function pop(title, content, wide = false) {
  modal.innerHTML = `<div class="dialoghead"><h2>${esc(title)}</h2>${btn('', 'dismiss', 'x', 'bare')}</div><div class="dialogbody">${content}</div>`
  modal.className = wide ? 'wide' : ''
  if (!modal.open) modal.showModal()
  modal.scrollTop = 0
}
const close = () => modal.close()
modal.addEventListener('close', () => {
  if (!modal.open) {
    sourceDetailSeq++
    sourceDetailId = ''
    sourceEditReturn = ''
    const providerForm = modal.querySelector('#providerForm')
    if (providerForm) HTMLFormElement.prototype.reset.call(providerForm)
    providerProfiles = {}
    providerModel = ''
  }
})
const field = (label, name, value = '', type = 'text', attrs = '', cls = '') =>
  `<label class="${cls}">${label}<input type="${type}" name="${name}" value="${esc(value)}" ${attrs}></label>`
const area = (label, name, value = '', rows = 3, attrs = '') =>
  `<label class="span">${label}<textarea rows="${rows}" name="${name}" ${attrs}>${esc(value)}</textarea></label>`
const options = (items, chosen) =>
  items
    .map((x) => {
      let [k, v] = Array.isArray(x) ? x : [x, x]
      return `<option value="${esc(k)}" ${String(chosen) === String(k) ? 'selected' : ''}>${esc(v)}</option>`
    })
    .join('')
const select = (label, name, items, chosen, cl = '') =>
  `<label class="${cl}">${label}<select name="${name}">${options(items, chosen)}</select></label>`
const modelOpts = (list = state.products) => productOptions(list)
const submit = (label, ic = 'check') =>
  `<button type="submit" class="primary">${icon(ic, 17)}${label}</button>`
const noData = (s) => `<div class="empty">${icon('inbox', 30)}${esc(s)}</div>`
const actions = (...items) => `<div class="actions span">${items.join('')}</div>`
function table(rows) {
  return `<div class="tablewrap"><table>${rows.map((r, i) => '<tr>' + r.map((x) => (i ? '<td>' + esc(x) + '</td>' : '<th>' + esc(x) + '</th>')).join('') + '</tr>').join('')}</table></div>`
}
function download(name, blob) {
  const a = document.createElement('a')
  a.href = URL.createObjectURL(blob)
  a.download = name.replace(/[\\/:*?"<>|]/g, '-')
  a.click()
  setTimeout(() => URL.revokeObjectURL(a.href), 3000)
}
async function api(url, body, raw = false, tries = 0, method = '') {
  const res = await fetch('./api/' + url, {
    method: method || (body ? 'POST' : 'GET'),
    headers: {
      'X-Compute': '1',
      'X-Space': localStorage.getItem('schub.space') || 'demo',
      'Content-Type': 'application/json',
    },
    body: body ? JSON.stringify(body) : undefined,
  })
  if (res.status === 401) {
    login()
    throw Error('')
  }
  if (!res.ok) {
    const data = await res.json().catch(() => ({}))
    if (res.status === 503 && data.starting && tries < 25) {
      say(data.error || '工作区正在启动，请稍后…')
      await new Promise((resolve) => setTimeout(resolve, 1000))
      return api(url, body, raw, tries + 1, method)
    }
    const error = Error(res.status === 429 ? '操作频繁，请稍后重试' : data.error || '请求失败')
    error.status = res.status
    throw error
  }
  return raw ? res.blob() : res.json()
}
const run = (name, o) => api('tool/' + name, o)
async function refresh() {
  state = await api('state')
  if (!P()) product = our()[0].id
  if (!find('products', other) || product === other)
    other = state.products.find((p) => p.id !== product).id
  if (!state.skills.some((s) => s.name === skill && s.enabled !== false))
    skill = state.skills.find((s) => s.enabled !== false)?.name || ''
}
function login() {
  studio.leave()
  close()
  state = null
  root.innerHTML = `<div class="login"><form id="login"><img src="./mark.svg" width="46"><h1>算策 · 计算行销工作台</h1>${field('访问密码', 'password', '', 'password', 'required autocomplete="current-password"')}${submit('进入工作台', 'arrow-right')}</form></div>`
}
const menu = {
  chat: ['新对话', 'square-pen'],
  plugins: ['插件管理', 'plug'],
  market: ['插件市场', 'store'],
  home: ['业务概览', 'layout-dashboard'],
  size: ['产品配置', 'cpu'],
  compare: ['竞品分析', 'git-compare'],
  tech: ['技术详解', 'book-open-text'],
  sales: ['销售跟进', 'briefcase-business'],
  products: ['产品库', 'boxes'],
  sources: ['资料库', 'library-big'],
  docs: ['文档中心', 'file-text'],
  skills: ['技能管理', 'blocks'],
  memory: ['记忆系统', 'brain'],
  settings: ['系统设置', 'settings'],
}
function navigate(to) {
  if (to === 'chat') return studio.open()
  if (to === 'plugins' || to === 'market' || to === 'memory') return studio.open({ panel: to })
  studio.leave()
  if (!menu[to]) return
  if (!['size', 'compare'].includes(to)) assistantTask = ''
  close()
  active = to
  tab = ''
  query = ''
  filter = ''
  resetSourceSearch()
  document.body.classList.remove('menuopen')
  if (active === 'size' && !our().includes(P())) product = our()[0].id
  if (active === 'compare' && product === other) other = state.products.find((x) => x.id !== product).id
  history.replaceState(null, '', '#' + active)
  draw()
  window.scrollTo(0, 0)
}
const openDeals = () => state.deals.filter((d) => !state.stages[d.stage].closed)
const todos = () =>
  openDeals()
    .filter((d) => !d.done && d.due)
    .sort((a, b) => a.due.localeCompare(b.due))
function rel(d) {
  const diff = Math.round((Date.parse(d) - Date.parse(state.today)) / 86400000)
  return diff === 0 ? '今天' : diff === 1 ? '明天' : diff < 0 ? '逾期 ' + -diff + ' 天' : dateText(d)
}
const nav = (k) => btn(menu[k][0], 'go', menu[k][1], k === active ? 'nav on' : 'nav', k)
function draw() {
  if (studio.visible()) return studio.draw()
  const urgent = todos().filter((x) => x.due <= state.today).length
  const date = new Date(state.today + 'T12:00:00')
  document.title = menu[active][0] + ' · 算策'
  root.innerHTML = `<div id="scrim" data-action="menu"></div><aside><div class="brand"><img width="39" height="39" src="./mark.svg"><div>算策<small>计算行销工作台</small><em class="ver">v${esc(state.appVersion || '3.0.0')}</em></div></div>
 <nav>${nav('chat')}<h5>DSH</h5>${['plugins', 'market'].map(nav).join('')}${nav('home')}<h5>业务空间</h5>${['size', 'compare', 'tech', 'sales'].map(nav).join('')}<h5>资源中心</h5>${['products', 'sources', 'docs', 'skills', 'memory'].map(nav).join('')}</nav>
 <div class="sidefoot">${nav('settings')}<div class="role"><b>${esc(Array.from(state.user || '行')[0].toUpperCase())}</b><div>${esc(state.user || '行销经理')}<small>政企业务 · 计算</small></div>${state.login || state.gateway ? btn('', 'logout', 'log-out', 'bare') : ''}</div></div></aside>
 <main><header><button class="bare" data-action="menu" aria-label="折叠菜单">${icon('panel-left')}</button><i></i><strong>${menu[active][0]}</strong><div class="spacer"></div>
 <button class="search" data-action="search">${icon('search', 16)} 搜索产品、商机、资料<kbd>Ctrl K</kbd></button>
 ${state.preview ? btn(state.space === 'demo' ? '示例空间' : '个人空间', 'switch', 'layers', 'space') : ''}
 <span class="date">${icon('calendar-days', 17)} ${date.toLocaleDateString('zh-CN', { month: 'long', day: 'numeric', weekday: 'short' })}</span><button class="bare bell" aria-label="查看待办" data-action="todos">${icon('bell', 20)}${urgent ? '<em></em>' : ''}</button></header>
 <div class="wrap">${{ home, size: sizePage, compare: comparePage, tech: techPage, sales: salesPage, products: productsPage, sources: sourcesPage, docs: docsPage, skills: skillsPage, settings }[active]()}</div></main>`
  if (active === 'size') hardware.adjustSize(P())
}
const page = (title, sub, act = '') =>
  `<div class="heading"><div><h1>${esc(title)}</h1><p>${esc(sub)}</p></div>${act}</div>`
const examples = ['鲲鹏服务器选型', 'Atlas 800I A2 技术详解', '对比 2280 V2 和 R4900 G6']
function home() {
  const list = openDeals(),
    tasks = todos()
  return `<section class="hero">${chip()}<div class="heroContent">
 <div class="heroTitle">${icon('sparkles', 28)}<h1>计算行销助手</h1><small><b></b> DeepSeek Harness</small></div>
 <form id="ask"><input name="q" required maxlength="1500" placeholder="输入产品配置需求、竞品型号或技术问题…" autocomplete="off"><button aria-label="提交问题">${icon('arrow-up', 22)}</button></form>
 <div class="quick"><span>试试问</span>${examples.map((t, i) => btn(t, 'example', '', '', i)).join('')}</div></div></section>
 <div class="shortcuts">${[
   ['size', '生成配置清单'],
   ['compare', '对比产品规格'],
   ['tech', '解读技术原理'],
   ['sales', '管理商机进展'],
 ]
   .map(
     ([k, v], i) =>
       `<button class="panel jump" data-action="go" data-id="${k}"><b class="badge c${i}">${icon(menu[k][1], 25)}</b><div><strong>${menu[k][0]}</strong><small>${v}</small></div>${icon('chevron-right', 17)}</button>`,
   )
   .join('')}</div>
 <div class="dash"><section class="panel overview"><div class="ph"><h2>商机概览</h2>${btn('新建商机', 'deal', 'plus', 'outline')}</div>
 <div class="metrics">${[
   ['在跟商机', list.length, '个'],
   ['预计金额', amount(list.reduce((s, d) => s + d.amount, 0)), '万元'],
   ['方案验证中', list.filter((d) => d.stage === 2).length, '个'],
 ]
   .map(([l, v, u]) => `<div>${l}<strong>${v}<small>${u}</small></strong></div>`)
   .join('')}</div>
 ${dealTable(list.slice(0, 5), true)}<button class="more" data-action="go" data-id="sales">查看全部商机 ${icon('arrow-right', 15)}</button></section>
 <section class="panel todo"><div class="ph"><h2>近期跟进 <span>${tasks.length}</span></h2>${btn('查看全部', 'todos', '', 'textbtn')}</div>${taskRows(tasks.slice(0, 5))}</section></div>`
}
function taskRows(items) {
  return (
    items
      .map(
        (t) =>
          `<div class="task"><button aria-label="完成待办" class="check" data-action="done" data-id="${t.id}"></button><button data-action="deal" data-id="${t.id}"><strong>${esc(t.next)}</strong><small>${esc(t.title)}</small></button><span class="due ${t.due <= state.today ? 'hot' : ''}">${rel(t.due)}</span></div>`,
      )
      .join('') || noData('暂无待办')
  )
}
const tag = (t, i) => `<span class="tag c${i % 5}">${esc(t)}</span>`
function dealTable(items, compact = false) {
  return items.length
    ? `<div class="tablewrap"><table class="deals"><thead><tr><th>商机名称</th><th>销售阶段</th><th class="right">金额（万元）</th>${compact ? '' : '<th>负责人</th><th>下次跟进</th><th>下一步</th>'}</tr></thead><tbody>${items.map((d) => `<tr data-action="deal" data-id="${d.id}"><td><button class="dealname"><span class="mini c${Math.max(0, ['政务', '医疗', '金融', '教育', '能源'].indexOf(d.industry))}">${icon({ 政务: 'landmark', 医疗: 'hospital', 金融: 'building-2', 教育: 'graduation-cap', 能源: 'zap' }[d.industry] || 'briefcase-business', 16)}</span>${esc(d.title)}</button></td><td>${tag(state.stages[d.stage].name, [4, 0, 2, 1, 3, 0, 2, 4][d.stage] ?? 0)}</td><td class="right">${amount(d.amount)}</td>${compact ? '' : `<td>${esc(d.owner)}</td><td>${d.done ? '已完成' : d.due ? rel(d.due) : '—'}</td><td>${esc(d.next)}</td>`}</tr>`).join('')}</tbody></table></div>`
    : noData('暂无商机，点击新建商机开始记录')
}
function salesPage() {
  const list = state.deals.filter((d) => (!filter || String(d.stage) === filter) && matches(d))
  return (
    page(
      '销售跟进',
      '按阶段管理需求、验证、招采、交付和回款。',
      actions(btn('跟进待办', 'todos', 'list-todo'), btn('新建商机', 'deal', 'plus', 'primary')),
    ) +
    `<section class="panel pad"><div class="filters">${searchBox('项目、客户、负责人')}${select('', 'stageFilter', [['', '全部阶段'], ...state.stages.map((x, i) => [i, x.name])], filter)}${btn('导出 CSV', 'salescsv', 'download')}</div><div class="tabs">${state.stages.map((s, i) => btn(s.name + '  ' + state.deals.filter((x) => x.stage === i).length, 'stage', '', filter === String(i) ? 'selected' : '', i)).join('')}</div>${filter ? '<p class="tip">' + esc(state.stages[filter].gate) + '</p>' : ''}${dealTable(list)}</section>`
  )
}
function editDeal(id) {
  selectedDeal = id
  const d = D() || { stage: 0, amount: 0, owner: '我', industry: '政务', due: state.today, history: [] }
  pop(
    id ? '商机详情' : '新建商机',
    `<form class="formgrid" id="dealForm">${field('商机名称', 'title', d.title, 'text', 'required maxlength="120"')}${field('客户单位', 'customer', d.customer, 'text', 'required')}${field('行业', 'industry', d.industry)}${select('关联产品', 'product', [['', '暂不关联'], ...modelOpts()], d.product)}
 ${select(
   '销售阶段',
   'stage',
   state.stages.map((s, i) => [i, s.name]),
   d.stage,
 )}${field('预计金额（万元）', 'amount', d.amount, 'number', 'min="0" step="0.01" required')}<div class="tip span" id="gate">${esc(state.stages[d.stage].gate)}</div>
 ${field('负责人', 'owner', d.owner, 'text', 'required')}${field('预计签约', 'close', d.close, 'date')}${field('下一步行动', 'next', d.next)}${field('跟进日期', 'due', d.due, 'date')}
 <label class="tick span"><input type="checkbox" name="done" ${d.done ? 'checked' : ''}> 本次行动已完成</label>
 ${area('需求与决策角色', 'note', d.note, 2)}${area('风险与依赖', 'risk', d.risk, 2)}${area('追加跟进记录', 'log', '', 2)}
 ${actions(id ? btn('删除', 'remove', '', 'danger', 'deals/' + id) + btn('保存并复盘', 'chatdeal', 'messages-square', '', id) + btn('保存并生成纪要', 'review', 'file-text', '', id) : '', submit('保存商机'))}
 ${d.history.length ? '<h3 class="span">跟进历史</h3>' + d.history.map((h) => `<p class="history span">${esc(h.date + ' · ' + h.owner + '　' + h.text)}</p>`).join('') : ''}</form>`,
    true,
  )
}
function searchBox(ph) {
  return `<form class="filter" id="filter">${field('', 'q', query, 'search', 'placeholder="' + ph + '"')}${btn('', 'filter', 'search', 'bare')}</form>`
}
const matches = (obj) =>
  !query || Object.values(obj).join(' ').toLowerCase().includes(query.toLowerCase())

const ref = (p) =>
  `<p class="ref">${link(p.url, p.status === 'index' ? '原厂目录' : p.status === 'announced' ? '发布信息' : '原厂规格')} ${p.whitepaper ? link(p.whitepaper, '技术白皮书') : ''} <span>${esc(p.section)} · ${esc(p.date)}</span>${btn('更多资料', 'hwOpen', 'external-link', 'textbtn', p.id)}</p>`
const item = (name, value) =>
  `<div class="item"><small>${esc(name)}</small><p>${esc(value || '待核实')}</p></div>`
const productsPage = () => hardware.page()
const editProduct = (id) => hardware.edit(id)
let compareMore = []
function enterComparison(ids) {
  product = ids[0]
  other = ids[1]
  compareMore = ids.slice(2)
  navigate('compare')
  $('#compareForm').requestSubmit()
}
function sizePage() {
  const p = P(),
    c = calc.id === product ? calc : {}
  const n = (l, k, val, min = 1) =>
    field(
      l,
      k,
      c[k] ?? val,
      'number',
      'required min="' +
        min +
        '" step="' +
        (['tb', 'needDisk', 'throughput', 'perNode'].includes(k) ? '0.01' : '1') +
        '"',
    )
  if (p.profile !== 'rack')
    return (
      page(
        '产品配置',
        '按实际硬件层级和公开档位测算，结果需按项目复核。',
        btn('查看产品库', 'go', 'boxes', '', 'products'),
      ) +
      `<div class="split"><section class="panel pad"><form id="sizeForm" class="formgrid">${select('产品型号', 'product', modelOpts(our()), product, 'span')}${hardware.sizingFields(p, c)}${actions(submit('计算配置', 'cpu'))}</form></section>
    <section class="panel pad"><div class="line"><h2>${esc(p.name)}</h2>${tag(p.kind, 0)}</div>${ref(p)}<div id="sizing">${hardware.sizingHint(p)}</div></section></div>`
    )
  const opts = (a) => a.map((v) => [v, v.replace(/\/(\d+)$/, ' · 最多 $1')])
  return (
    page(
      '产品配置',
      '按单机参数计算采购量与业务容量。初配结果需再核对选配工具。',
      btn('查看产品库', 'go', 'boxes', '', 'products'),
    ) +
    `<div class="split"><section class="panel pad"><form id="sizeForm" class="formgrid">
 ${select('产品型号', 'product', modelOpts(our()), product, 'span')}${hardware.sizingFields(p, c)}${n('业务节点下限（台）', 'nodes', p.plan ? 1 : 2)}${n('冗余节点（台）', 'reserve', p.plan ? 0 : 1, 0)}
 <div class="line span"><strong>${esc(p.cpu)} × ${p.sockets}</strong>${tag(p.u + 'U', 0)}</div>
 ${p.cores.length ? select('单颗处理器核数', 'core', p.cores, c.core || p.cores[0], 'span') : ''}
 ${select('内存主板', 'ram', opts(p.ram), c.ram, 'span')}${n('每台内存条数', 'slots', Math.min(16, +p.ram[0].split('/').pop()))}${p.sizes.length ? select('单条容量 GB', 'gb', p.sizes, c.gb || p.sizes.at(-1)) : n('单条容量 GB（假设）', 'gb', 64)}
 ${select('数据盘背板与类型', 'drive', opts(p.drives), c.drive, 'span')}${n('每台数据盘数', 'disks', Math.min(4, +p.drives[0].split('/').pop()))}${n('单盘容量 TB', 'tb', 3.84, 0.01)}${select('磁盘保护方式', 'raid', ['直通', 'RAID 1', 'RAID 5', 'RAID 6', 'RAID 10'], c.raid || '直通', 'span')}<details class="span"><summary>按业务需求反推台数（可选）</summary><p class="hint">填 0 忽略该约束。吞吐可用 TPS 或 tokens/s，须保持同一口径和时延目标。</p><div class="formgrid">${n('总内存需求 GB', 'needRam', 0, 0)}${n('总可用数据盘 TB', 'needDisk', 0, 0)}${n('目标吞吐', 'throughput', 0, 0)}${n('单机实测吞吐', 'perNode', 0, 0)}</div></details>${actions(submit('计算配置', 'cpu'))}</form></section>
 <section class="panel pad"><div class="line"><h2>配置清单</h2>${tag('初配', 3)}</div><h3>${esc(p.name)}</h3>${ref(p)}<div id="sizing">${item('配置提示', p.note)}${p.hbm ? item('片上内存', p.hbm) : ''}${p.topology ? item('互联与组网', p.topology) : ''}${item('系统内存', p.memory)}${item('网络', p.net)}${item('电源', p.power)}<p class="tip">确认左侧参数后点击“计算配置”查看单机与采购合计。</p></div></section></div>`
  )
}
function reportButtons() {
  return actions(
    btn('生成文档', 'report', 'file-output', 'primary'),
    btn('导出 CSV', 'csv', 'download'),
    btn('带入对话', 'enhance', 'sparkles'),
  )
}
function comparePage() {
  return (
    page('竞品分析', '对齐机型、业务负载与配置条件，查看规格差异及验证建议。') +
    `<section class="panel pad"><form id="compareForm" class="filters">${select('基准产品', 'baseId', modelOpts(), product)}${select('对比产品', 'other', modelOpts(), other)}${select('第三款', 'third', [['', '选填'], ...modelOpts()], compareMore[0])}${select('第四款', 'fourth', [['', '选填'], ...modelOpts()], compareMore[1])}${submit('开始对比', 'git-compare')}</form>
 <div id="comparison">${noData('选择两款机型生成对比矩阵')}</div></section>`
  )
}
const concepts = [
  [
    'NUMA 与内存亲和性',
    '多路服务器的处理器访问本地内存和跨插槽内存会走不同路径。数据库线程即使有空闲核心，也可能因为跨节点访问而等待。',
    '固定请求和线程数，记录远端访存占比。让线程和内存分配在同一 NUMA 节点，比较吞吐和 P95 时延，避免盲目绑核。',
  ],
  [
    'RoCE 与集群通信',
    'RoCE 使以太网承载远程直接内存访问。训练节点交换梯度时，拥塞、丢包和多路径分布都会影响最慢节点，从而拖长整个训练步骤。',
    '先测两节点的带宽和尾延迟，再扩大到目标规模测集合通信。结合交换机队列、ECN 和 PFC 计数核对拥塞，不能用端口速率替代业务吞吐。',
  ],
  [
    '大模型推理与 KV 缓存',
    '模型权重常驻，推理中还要保存历史令牌的键和值。长上下文与高并发会增加缓存需求。系统内存和加速器显存不能直接相加。',
    '例如 70 亿参数按 2 字节存储，仅权重约 14 GB，尚未计算激活与缓存。固定模型和量化，分档增加上下文与并发，记录首字时延、吞吐和峰值占用。',
  ],
  [
    'RAID 与可用容量',
    'RAID 1 将同一份数据写入两块盘，RAID 5 和 6 分别使用相当于一块和两块盘的校验容量。阵列冗余仍需配合独立备份。',
    '例如 6 块 3.84 TB 等容量盘做 RAID 6，理论可用 (6−2) × 3.84 = 15.36 TB。还要扣除文件系统损耗，并验证重建期间的尾时延。',
  ],
]
function techPage() {
  return (
    page('技术详解', '从客户场景理解架构，结合原厂规格设计验证步骤。') +
    `<div class="split tech"><section class="panel pad">${select('机型说明', 'techProduct', modelOpts(), product)}${ref(P())}<h3>技术专题</h3>${concepts.map(([title], i) => btn(title, 'concept', 'book-open', tab === String(i) ? 'topic selected' : 'topic', i)).join('')}${btn('查看产品说明', 'explain', 'cpu', 'topic', product)}${btn('向助手提问', 'askMore', 'sparkles', 'topic', product)}</section>
 <section class="panel pad"><h2>${esc(draft.title || P().name)}</h2><article>${md(techText)}</article>${actions(btn('生成文档', 'report', 'file-output', 'primary'), btn('查找资料', 'research', 'search', '', P().name))}</section></div>`
  )
}
async function explain(id) {
  product = id
  techText = (await run('explain_tech', { id })).body
  draft = { title: P().name + ' 技术详解', type: '技术说明', body: techText, skill: 'tech-brief' }
  navigate('tech')
}

const personName = (by) =>
  typeof by === 'string' || typeof by === 'number'
    ? String(by)
    : by?.name || by?.username || by?.email || ''
const tagsOf = (x) => {
  const raw = Array.isArray(x?.tags) ? x.tags : typeof x?.tags === 'string' ? x.tags.split(/[,，]/) : []
  return raw
    .map((t) => String(t ?? '').trim())
    .filter(Boolean)
}
const sourceUpdatedText = (d) => {
  const name = personName(d.updated_by)
  const at = stamp(d.updated_at)
  if (name && at) return `${name} 更新于 ${at}`
  if (name) return `${name} 更新`
  if (at) return `更新于 ${at}`
  return ''
}
const charsText = (n) => {
  const v = Math.max(0, Number(n) || 0)
  return v >= 10000 ? (v / 10000).toFixed(1).replace(/\.0$/, '') + ' 万字' : v.toLocaleString('zh-CN') + ' 字'
}
const sourceChars = (d) => {
  const v = Number(d?.content_chars)
  if (Number.isFinite(v) && v > 0) return v
  return typeof d?.content === 'string' ? d.content.length : 0
}
const sourceHasContent = (d) => !!(d?.has_content || sourceChars(d) > 0)
const sourceBadge = (d) => {
  if (!d?.id) return ''
  return sourceHasContent(d)
    ? `<span class="tag srcBadge srcFullBadge">完整资料 · ${esc(charsText(sourceChars(d)))}</span>`
    : '<span class="tag srcBadge srcExcerptBadge">仅摘录</span>'
}
const enrichSource = (x) => {
  const local = state?.sources?.find((s) => s.id === x.id)
  if (!local) return x
  return {
    ...local,
    ...x,
    has_content: x.has_content ?? local.has_content,
    content_chars: x.content_chars ?? local.content_chars,
  }
}
const cachedSourceContent = (id, version) => {
  const cached = sourceContentCache.get(id)
  if (!cached) return null
  if (
    version !== undefined &&
    version !== null &&
    cached.version !== undefined &&
    cached.version !== null &&
    String(cached.version) !== String(version)
  ) {
    sourceContentCache.delete(id)
    return null
  }
  return cached
}
function findSource(id) {
  if (!id) return null
  const known = state?.sources?.find((x) => x.id === id) || sourceSearch.items.find((x) => x.id === id)
  if (known) return known
  const cached = sourceContentCache.get(id)
  return cached?.id === id ? cached : null
}
async function loadSourceContent(id, version) {
  const cached = cachedSourceContent(id, version)
  if (cached) return cached
  const r = await api('sources/' + encodeURIComponent(id) + '/content')
  const raw = r?.source || r
  if (!raw || typeof raw !== 'object') throw Error('资料内容响应格式异常')
  const source = raw.id ? raw : { ...raw, id }
  sourceContentCache.set(id, source)
  return source
}
const catalogSourceRefs = () =>
  searchProducts(state.products, '').flatMap((p) =>
    catalogLinks(p).map((x) => ({
      title: p.name + ' · ' + x.name,
      url: x.url,
      date: x.date || p.date,
      product: p.id,
    })),
  )
function resetSourceSearch() {
  clearTimeout(sourceSearchTimer)
  sourceSearchTimer = null
  sourceSearchSeq++
  sourceSearch = { query: '', loading: false, error: '', items: [] }
}
function sourceListState() {
  const q = query.trim()
  if (!q) return { items: [...state.sources, ...catalogSourceRefs()], note: '', loading: false }
  if (sourceSearch.query !== q) return { items: [], note: '', loading: true }
  if (sourceSearch.error) {
    const nq = norm(q)
    return {
      items: state.sources.filter((x) => norm(x.title).includes(nq) || norm(x.excerpt).includes(nq)),
      note: `<p class="sourceSearchNote">全文检索暂不可用（${esc(sourceSearch.error)}），已回退为标题和摘要筛选。</p>`,
      loading: false,
    }
  }
  return {
    items: sourceSearch.items.map(enrichSource),
    note: sourceSearch.loading
      ? `<div class="sourceSearchState">${icon('loader-circle', 16)} 正在检索资料全文…</div>`
      : '',
    loading: !!sourceSearch.loading,
  }
}
function sourceRowHtml(d) {
  const parts = [
    d.edition || hostOf(d.url),
    d.date,
    d.shared ? '共享资料' : d.id ? '已收录' : '原厂入口',
    sourceUpdatedText(d),
    tagsOf(d).length ? tagsOf(d).map((t) => '#' + t).join(' ') : '',
  ].filter(Boolean)
  return `<div class="resource">${icon('file-text', 21)}<div class="grow">${link(d.url, d.title)}${d.shared ? ' ' + tag('共享', 2) : ''}${sourceBadge(d)}<small>${parts.map(esc).join(' · ')}</small></div>
 ${d.id ? btn('查看资料', 'sourceDetail', 'book-open', '', d.id) : ''}${d.id ? btn('编辑', 'sourceEdit', 'pencil-line', '', d.id) : ''}${d.product && !d.id ? btn('查看型号', 'hwOpen', 'book-open', '', d.product) : ''}${btn('提取', 'capture', 'scan-search', '', d.url)}</div>`
}
function sourceListHtml(st) {
  if (st.loading && !st.items.length)
    return st.note || `<div class="sourceSearchState">${icon('loader-circle', 16)} 正在检索资料全文…</div>`
  return st.note + (st.items.map(sourceRowHtml).join('') || noData('未找到资料'))
}
function renderSourceList() {
  const box = $('#sourceList')
  if (!box) return
  const st = sourceListState()
  box.innerHTML = sourceListHtml(st)
  const count = $('#sourceCount')
  if (count) count.textContent = '资料索引 · ' + (st.loading && !st.items.length ? '搜索中…' : st.items.length)
}
function scheduleSourceSearch() {
  clearTimeout(sourceSearchTimer)
  sourceSearchSeq++
  const q = query.trim()
  if (!q) {
    sourceSearch = { query: '', loading: false, error: '', items: [] }
    renderSourceList()
    return
  }
  sourceSearch = { query: q, loading: true, error: '', items: [] }
  renderSourceList()
  sourceSearchTimer = setTimeout(() => performSourceSearch(q), 250)
}
async function performSourceSearch(q) {
  const seq = ++sourceSearchSeq
  sourceSearch = { query: q, loading: true, error: '', items: [] }
  if (active === 'sources' && !studio.visible()) renderSourceList()
  try {
    const r = await api('sources/search?q=' + encodeURIComponent(q))
    if (seq !== sourceSearchSeq) return
    sourceSearch = { query: q, loading: false, error: '', items: Array.isArray(r?.items) ? r.items : [] }
  } catch (e) {
    if (seq !== sourceSearchSeq) return
    if (!e.message) return
    sourceSearch = { query: q, loading: false, error: e.message || '搜索失败', items: [] }
  }
  if (active === 'sources' && !studio.visible() && query.trim() === q) renderSourceList()
}
function refreshSourceListAfterChange() {
  if (active !== 'sources' || studio.visible()) return
  const q = query.trim()
  if (q) {
    clearTimeout(sourceSearchTimer)
    sourceSearchSeq++
    sourceSearch = { query: q, loading: true, error: '', items: [] }
  } else resetSourceSearch()
  draw()
  if (q) performSourceSearch(q)
}
function sourcesPage() {
  const st = sourceListState()
  return (
    page(
      '资料库',
      '共享资料库（所有租户共同维护）。检索厂商文档，提取公开网页与 PDF 中的规格证据；也可在对话中让算策把检索到的权威资料收录到这里。',
      btn('采集链接', 'capture', 'plus', 'primary'),
    ) +
    `<section class="panel pad"><form id="webForm" class="filters">
 ${field('关键词（仅填写公开型号或技术名）', 'query', query, 'search', 'required')}${select('原厂站点', 'domain', state.domains)}${submit('联网检索', 'search')}</form>
 <p class="hint">提交后通过内置联网搜索（Bing / 360，配置 Brave Search Key 时优先 Brave）检索指定域名；也可直接采集官网链接。</p><div id="webResult"></div></section>
 <section class="panel pad"><div class="line"><h2 id="sourceCount">资料索引 · ${st.loading && !st.items.length ? '搜索中…' : st.items.length}</h2>${searchBox('搜索资料标题、摘要和完整内容')}</div>
 <p class="hint">共享资料库（所有租户共同维护）：共享资料可编辑、更新或删除，修改后其他租户会看到最新版本；个人补录与原厂目录入口同样保留在这里。搜索框支持全文检索标题、摘要与完整资料。</p>
 <div id="sourceList">${sourceListHtml(st)}</div></section>`
  )
}
function editSource(d = {}) {
  const products = [['', '不关联'], ...modelOpts()]
  if (d.product && !products.some(([k]) => k === d.product)) products.push([d.product, d.product])
  pop(
    '编辑资料',
    `<form id="sourceEditForm" class="stack" data-id="${esc(d.id || '')}">
      ${field('标题', 'title', d.title || '', 'text', 'required maxlength="180"')}
      ${field('来源链接（HTTPS）', 'url', d.url || '', 'url', 'required placeholder="https://"')}
      ${field('版本 / 页码 / 版次（可选）', 'edition', d.edition || '', 'text', 'maxlength="100" placeholder="例如：v3.2 第 18 页"')}
      ${select('关联产品（可选）', 'product', products, d.product || '')}
      ${field('标签（可选，逗号分隔）', 'tags', tagsOf(d).join(', '), 'text', 'maxlength="300" placeholder="例如：政务云, 算力, 白皮书"')}
      ${area('短摘要（必填，用于列表与搜索片段）', 'excerpt', d.excerpt || '', 6, 'required maxlength="10000" placeholder="简要摘录关键结论，用于列表展示与搜索片段"')}
      <label class="span">完整资料（Markdown，可留空）<textarea rows="14" name="content" maxlength="200000" class="sourceContentInput" placeholder="粘贴或编写完整 Markdown 资料（支持标题、列表、表格、引用、代码块）。保存后可在详情中渲染、下载 .md，并供智能体 library_read 读取；留空表示仅保存短摘要。">${esc(d.content || '')}</textarea></label>
      <p class="hint">摘要用于列表与搜索片段；完整资料用于详情展示、下载 .md 与智能体 library_read。保存会更新所有租户共享的资料库；如其他租户已先行修改，系统会提示版本冲突并刷新最新内容。</p>
      ${actions(btn('取消', 'dismiss'), submit('保存资料', 'check'))}
    </form>`,
    true,
  )
}
function sourceDetailHtml(d, view = {}) {
  const tags = tagsOf(d)
  const updatedBy = personName(d.updated_by) || '—'
  const updatedAt = stamp(d.updated_at) || d.date || '—'
  const foot = [
    d.shared ? '共享资料 · 所有租户可编辑' : '已收录',
    d.date ? '收录于 ' + stamp(d.date) : '',
    d.hash ? 'SHA-256 ' + d.hash : '',
    d.origin === 'chat' ? '对话收录 · 可在对话中用 library_search 引用' : '',
  ]
    .filter(Boolean)
    .join(' · ')
  const status = view.status || 'ready'
  const content = typeof view.content === 'string' ? view.content : ''
  const hasFull = status === 'ready' && content.trim() !== ''
  const hasFullMeta = sourceHasContent(d)
  const statusTag =
    status === 'loading'
      ? '<span class="tag srcBadge srcExcerptBadge">读取中…</span>'
      : hasFull || (status === 'error' && hasFullMeta)
        ? `<span class="tag srcBadge srcFullBadge">完整资料 · ${esc(charsText(hasFull ? content.length : sourceChars(d)))}</span>`
        : '<span class="tag srcBadge srcExcerptBadge">仅摘录</span>'
  let fullBlock
  if (status === 'loading')
    fullBlock = `<div class="sourceFullState sourceLoading">${icon('loader-circle', 16)}正在读取完整资料…</div>`
  else if (status === 'error')
    fullBlock = `<div class="sourceFullState sourceError">${esc(view.error || '读取完整资料失败')}<div class="sourceErrorActs">${btn('重试', 'sourceDetail', 'refresh-cw', '', d.id)}${d.url ? link(d.url, '打开原文') : ''}</div></div>`
  else if (hasFull) fullBlock = `<div class="sourceFullMd">${md(content)}</div>`
  else
    fullBlock =
      '<div class="sourceFullState sourceEmptyNotice">仅收录了短摘录，尚未保存完整 Markdown 资料。可以点击“爬到本地保存”，或在对话中让算策补写完整资料。</div>'
  const crawlLabel = hasFull || hasFullMeta ? '重新爬到本地保存' : '爬到本地保存'
  const downloadBtn = hasFull
    ? btn('下载 .md', 'downloadSource', 'download', '', d.id)
    : status === 'loading' && hasFullMeta
      ? `<button type="button" disabled>${icon('download', 17)}下载 .md</button>`
      : ''
  return `<div class="sourceDetail" data-source-id="${esc(d.id || '')}">
    <dl class="sourceMeta">
      <div><dt>来源</dt><dd>${link(d.url, '打开原文')}${d.edition ? `<small>${esc(d.edition)}</small>` : ''}</dd></div>
      <div><dt>资料状态</dt><dd>${d.id ? statusTag : '—'}</dd></div>
      <div><dt>更新人</dt><dd>${esc(updatedBy)}</dd></div>
      <div><dt>更新时间</dt><dd>${esc(updatedAt)}</dd></div>
      ${tags.length ? `<div><dt>标签</dt><dd>${tags.map((t) => tag(t, 2)).join(' ')}</dd></div>` : ''}
    </dl>
    <section class="sourceBlock"><h3>短摘要</h3><pre class="sourceExcerpt">${esc(d.excerpt || '暂无摘录内容。')}</pre></section>
    <section class="sourceBlock"><h3>完整资料${hasFull ? `<small>约 ${esc(charsText(content.length))}</small>` : ''}</h3>${fullBlock}</section>
    <small class="sourceFoot">${esc(foot)}</small>
    ${actions(
      btn('编辑', 'sourceEdit', 'pencil-line', '', d.id),
      d.id ? btn(crawlLabel, 'crawlSource', 'cloud-download', 'crawlBtn', d.id) : '',
      downloadBtn,
      btn('删除', 'remove', '', 'danger', 'sources/' + d.id),
      btn('整理成文', 'fromSource', 'file-text', 'primary', d.id),
    )}
  </div>`
}
function renderSourceDetail(d, content) {
  const head = modal.querySelector('.dialoghead h2')
  if (head) head.textContent = d.title || '资料详情'
  const body = modal.querySelector('.dialogbody')
  if (body) body.innerHTML = sourceDetailHtml(d, { status: 'ready', content })
}
async function openSourceDetail(id, fallback = null) {
  const d = findSource(id) || fallback
  if (!d) return say('资料不存在或已更新')
  const seq = ++sourceDetailSeq
  sourceDetailId = id
  const cached = cachedSourceContent(id, d.version)
  if (cached) {
    return pop(
      cached.title || d.title || '资料详情',
      sourceDetailHtml({ ...d, ...cached }, { status: 'ready', content: cached.content || '' }),
      true,
    )
  }
  pop(d.title || '资料详情', sourceDetailHtml(d, { status: 'loading' }), true)
  const stillShowing = () =>
    seq === sourceDetailSeq && modal.open && sourceDetailId === id && modal.querySelector('.sourceDetail')?.dataset.sourceId === id
  try {
    const full = await loadSourceContent(id, d.version)
    if (!stillShowing()) return
    renderSourceDetail({ ...d, ...full }, full.content || '')
  } catch (e) {
    if (!stillShowing()) return
    if (!e.message) return
    const body = modal.querySelector('.dialogbody')
    if (body) body.innerHTML = sourceDetailHtml(d, { status: 'error', error: '读取完整资料失败：' + e.message })
  }
}
function capture(url = '') {
  pop(
    '采集公开资料',
    `<form id="capture" class="stack">${field('原厂网页或 PDF 地址', 'url', url, 'url', 'required placeholder="https://"')}${field('优先定位词，空格分隔', 'query', query || '技术规格 内存 处理器')}<label>本地 PDF（选填，原厂页面需登录时使用）<input type="file" name="pdf" accept=".pdf,application/pdf"></label><p class="hint">选中文件时仅上传到本站解析，仍请填写原厂出处。PDF 上限 12 MB，检索前 100 页。取前 5 段候选文字，入库前请核对版本和脚注。</p>${actions(btn('手动摘录', 'manual'), submit('提取原文', 'scan-search'))}</form><div id="captureResult"></div>`,
    true,
  )
}
let evidence
function captureResult(r) {
  evidence = r
  $('#captureResult').innerHTML =
    `<form class="stack" id="evidence">${field('标题', 'title', r.title, 'text', 'required')}${field('版本及页码', 'edition', r.mode === 'snapshot' ? '产品库快照 ' + r.date : '', 'text', 'placeholder="待原文核实"')}${select('关联机型', 'product', [['', '不关联'], ...modelOpts()], state.products.find((x) => x.url === r.url)?.id || product)}${area('原文摘录（请人工复核）', 'excerpt', r.excerpt, 8)}
 ${r.links?.length ? '<strong>页面发现的资料入口</strong>' + r.links.map((x) => link(x.url, x.title + ' · ' + new URL(x.url).pathname.slice(-36))).join('') : ''}${actions(submit('保存到资料库'))}</form>`
  $('#captureResult').scrollIntoView({ block: 'nearest' })
}
function docsPage() {
  return (
    page(
      '文档中心',
      '打开画布审阅和改稿，导出 Word、PPT、Excel、Markdown 或打印为 PDF。',
      actions(btn('按模板起草', 'templates', 'file-stack'), btn('新建文档', 'doc', 'plus', 'primary')),
    ) +
    `<section class="panel pad">${searchBox('搜索标题或内容')}${
      state.docs
        .filter(matches)
        .map(
          (d) =>
            `<div class="resource">${icon('file-text', 23)}<div class="grow"><strong>${esc(d.title)}</strong>${d.shared ? ' ' + tag('共享', 2) : ''}<small>${esc(d.type)} · ${stamp(d.updated)} · 第 ${d.version} 版 ${esc(find('deals', d.deal)?.title || '')}</small></div>${d.shared ? btn('查看', 'sharedDoc', 'book-open', '', d.id) : btn('编辑与导出', 'doc', 'square-pen', '', d.id) + (state.gateway && state.user ? btn('发布共享', 'publishDoc', 'share-2', '', d.id) : '')}</div>`,
        )
        .join('') || noData('还没有保存的文档，可从配置、对比、技术说明或商机纪要生成')
    }</section>`
  )
}
const templates = {
  客户一页纸: ['客户目标', '推荐方案与适用条件', '关键证据', '验证计划', '待客户决定'],
  技术方案: ['现网与目标', '架构与容量计算', '选型清单', '迁移与回退', '验收条件', '资料来源'],
  售前汇报提纲: ['决策问题', '现状和影响', '架构选择', '验证结果与差异', '实施和风险', '待决策事项'],
  内部会议纪要: ['日期与参与角色', '已达成共识', '待确认事项', '行动、负责人及期限', '风险与依赖'],
}
async function publishSharedDoc(d) {
  if (!state.gateway || !state.user) return say('仅多租户网关模式支持发布到共享文档库')
  const res = await fetch('./_gateway/shared/publish', {
    method: 'POST',
    credentials: 'same-origin',
    headers: { 'Content-Type': 'application/json', 'X-Compute': '1' },
    body: JSON.stringify({ docId: d.id, title: d.title, type: d.type, format: d.format, body: d.body }),
  })
  const data = await res.json().catch(() => ({}))
  if (res.status === 401) {
    login()
    throw Error('')
  }
  if (!res.ok) throw Error(data.error || '发布到共享文档库失败')
  await api('shared/refresh', {})
  await refresh()
  return data
}
function editor(d = {}) {
  return studio.open({ doc: d, deal: d.deal || '' })
}
function skillToggle(s) {
  const on = s.enabled !== false
  return `<button type="button" class="skillToggle${on ? ' on' : ''}" data-action="toggleSkill" data-id="${esc(s.name)}" role="switch" aria-checked="${on}" aria-label="${on ? '停用' : '启用'}技能 ${esc(s.title)}"><span class="knob" aria-hidden="true"></span><em>${on ? '已开启' : '已停用'}</em></button>`
}
function skillsPage() {
  const enabledCount = state.skills.filter((s) => s.enabled !== false).length
  return (
    page('技能管理', `按任务加载指令，选择技能可查看原文并试用。已开启 ${enabledCount} / ${state.skills.length} 个技能；关闭后不会出现在技能选择、自动注入和模型 read_skill 中。`) +
    `<div class="cards">${state.skills.map((s) => `<section class="panel pad skillCard${s.enabled === false ? ' off' : ''}"><div class="line"><b class="badge c0">${icon('blocks', 24)}</b>${tag('v' + s.version, 2)}<span class="grow"></span>${skillToggle(s)}</div><h2>${esc(s.title)}</h2><p>${esc(s.description)}</p><small>${esc(s.name)}</small>${actions(btn('查看指令', 'showSkill', 'book-open', '', s.name), s.enabled === false ? `<button type="button" class="primary" disabled>${icon('sparkles', 17)}已停用</button>` : btn('使用', 'useSkill', 'sparkles', 'primary', s.name))}</section>`).join('')}</div><section class="panel pad"><h2>插件与升级</h2><p>编辑项目下 .dsh/skills/技能名/SKILL.md 并递增 metadata.version，刷新网页后重新读取。新增技能会出现在助手的任务列表。</p>${table([['DSH 工具', '用途'], ...state.tools])}<h3>对话工具</h3><p>${esc(state.agentTools.join(' · '))}</p></section>`
  )
}
function settings() {
  const mp = state.modelProfile
  return (
    page('系统设置', `算策 v${esc(state.appVersion || '3.0.0')} · DeepSeek Harness 0.3.0-rc.3`) +
    `<div class="cards"><section class="panel pad"><h2>模型与检索</h2>${item('DeepSeek', state.model || '未配置 · 本地工具可用')}${mp ? item('模型参数', tokenText(mp.contextWindow) + ' 上下文 · ' + tokenText(mp.maxOutput) + ' 最大输出 · 思考档位 ' + ((mp.levels || []).map((x) => (THINKING_UI.find(([k]) => k === x) || [x, x])[1]).join('/') || '不发送参数')) : ''}${item('DeepSeek 搜索', state.deepseekSearch ? (state.deepseekSearchKey ? '已启用 · DeepSeek 原厂搜索（独立 Search Key）' : '已启用 · DeepSeek 原厂搜索（复用模型 API Key，质量高）') : '填写 DeepSeek 原厂模型 API Key 后自动启用')}${item('备用搜索', (state.braveSearch ? 'Brave Search' : '未配置 Brave') + ' · 内置 Bing / 360 兜底')}${item('服务地址', state.endpoint)}${state.login || state.gateway || state.canConfigure ? btn('配置 API 与密钥', 'provider', 'settings-2', 'primary') : '<p>在服务端 .env 配置 DEEPSEEK_MODEL 和 DEEPSEEK_API_KEY；DeepSeek 搜索复用同一 Key，也可另填 Search Key。联网搜索已内置可用。</p>'}</section>
 <section class="panel pad"><h2>工作空间</h2>${item('当前空间', state.space === 'demo' ? '示例数据 · 独立保存' : '个人空间')}${item('访问控制', state.login ? '已启用登录' : state.gateway ? '容器工作区 · 网关已认证' : '本机预览 · 仅回环地址')}${state.role === 'admin' && state.portalUrl ? '<p>' + btn('打开管理门户（审核用户）', 'portal', 'shield-check', 'primary') + '</p>' : ''}${state.preview ? btn('切换空间', 'switch', 'layers') : btn('退出登录', 'logout', 'log-out')}</section><section class="panel pad"><h2>数据与更新</h2><p>产品修改、商机与文档保存在服务器 SQLite。版本升级前备份数据库和 .env。导出包含商机、资料和当前文稿，不含聊天、密钥、附件和历史版本。请妥善保管。</p>${btn('导出当前空间 JSON', 'backup', 'download')}</section></div>
 <section class="panel pad"><h2>政企销售阶段模板</h2><p>可在 catalog/stages.json 中按团队流程调整阶段名称和检查项。此模板不代表华为内部审批制度。</p>${table([['阶段', '推进前检查'], ...state.stages.map((s) => [s.name, s.gate])])}</section>`
  )
}
function globalSearch() {
  pop(
    '全局搜索',
    `${field('', 'global', '', 'search', 'placeholder="输入型号、客户、商机或文档名…" autofocus')}<div id="hits"></div>`,
  )
  hits('')
}
function hits(text) {
  $('#hits').innerHTML =
    [
      ['products', 'hwOpen', '产品'],
      ['deals', 'deal', '商机'],
      ['docs', 'doc', '文档'],
      ['sources', 'sourceDetail', '资料'],
    ]
      .flatMap(([k, a, t]) =>
        (k === 'products'
          ? searchProducts(state.products, text)
          : state[k].filter((x) => Object.values(x).join(' ').toLowerCase().includes(text.toLowerCase()))
        )
          .slice(0, 7)
          .map((x) =>
            btn(
              t + '　' + (x.name || x.title),
              k === 'docs' && x.shared ? 'sharedDoc' : a,
              'arrow-up-right',
              'topic',
              x.id,
            ),
          ),
      )
      .join('') || noData('没有匹配结果')
}
function assist(q = '', sk = 'tech-brief', context = '') {
  return studio.open({ text: q + (context ? '\n\n参考材料\n' + context : ''), skill: sk })
}
function ask(q) {
  return studio.open({ text: q })
}
function showConcept(i) {
  const [title, desc, test] = concepts[i]
  techText =
    '## 原理与业务影响\n' +
    desc +
    '\n\n## 验证示例\n' +
    test +
    '\n\n通用原理说明，设备实现请按具体版本核对。'
  draft = { title, body: techText, type: '技术专题', skill: 'tech-brief' }
  navigate('tech')
  tab = String(i)
  draw()
}

const values = (f) => Object.fromEntries(new FormData(f))
const THINKING_UI = [
  ['off', '关闭'],
  ['low', '低'],
  ['standard', '标准'],
  ['high', '高'],
  ['max', '极致'],
]
const tokenText = (n) =>
  Number(n) >= 1000000 && Number(n) % 1000000 === 0
    ? Number(n) / 1000000 + 'M'
    : Number(n) >= 1024 && Number(n) % 1024 === 0
      ? Number(n) / 1024 + 'K'
      : String(Number(n) || 0)
const presetOf = (model) => (state.officialModels || []).find((x) => x.id === model)
const OFFICIAL_FALLBACK_PROFILE = {
  label: '',
  contextWindow: 1000000,
  maxOutput: 393216,
  levels: THINKING_UI.map((x) => x[0]),
  params: {
    off: { thinking: { type: 'disabled' } },
    low: { thinking: { type: 'enabled' }, reasoning_effort: 'low' },
    standard: {},
    high: { thinking: { type: 'enabled' }, reasoning_effort: 'high' },
    max: { thinking: { type: 'enabled' }, reasoning_effort: 'max' },
  },
}
const providerProfileOf = (model) => {
  const found = providerProfiles[model]
  if (found) return found
  const preset = presetOf(model)
  return preset ? { ...OFFICIAL_FALLBACK_PROFILE, ...preset } : OFFICIAL_FALLBACK_PROFILE
}
function providerProfileHint(model) {
  const preset = presetOf(model)
  return preset
    ? '官方预设：' + preset.label + ' · 上下文 ' + tokenText(preset.contextWindow) + ' / 最大输出 ' + tokenText(preset.maxOutput)
    : '自定义模型：默认套用 DeepSeek 最新官方参数，可按实际模型调整。'
}
function providerProfileFields(model) {
  const p = providerProfileOf(model)
  const levels = Array.isArray(p.levels) ? p.levels : THINKING_UI.map((x) => x[0])
  const params = p.params || {}
  const rows = THINKING_UI.map(
    ([key, label]) =>
      `<tr><td><label class="tick"><input type="checkbox" name="think_${key}" ${levels.includes(key) ? 'checked' : ''}> ${label}</label></td><td><input type="text" name="param_${key}" value="${esc(JSON.stringify(params[key] ?? {}))}" spellcheck="false" aria-label="${esc(label)}档位请求参数"></td></tr>`,
  ).join('')
  return `<p class="hint" id="profileHint">${esc(providerProfileHint(model))}</p><div class="formgrid">${field('上下文窗口（tokens，0 表示未知）', 'contextWindow', p.contextWindow ?? 0, 'number', 'min="0" max="10000000" step="1"')}${field('最大输出（tokens，0 表示不发送 max_tokens）', 'maxOutput', p.maxOutput ?? 0, 'number', 'min="0" max="1000000" step="1"')}</div><div class="tablewrap"><table><thead><tr><th>接受的思考档位</th><th>该档位的请求参数（JSON 对象）</th></tr></thead><tbody>${rows}</tbody></table></div>`
}
function providerProfileForm(f, model) {
  const readNumber = (name, label) => {
    const raw = String(f.elements[name]?.value ?? '').trim()
    if (!raw) return 0
    const n = Number(raw)
    if (!Number.isInteger(n) || n < 0) throw Error(label + '应为非负整数')
    return n
  }
  const params = {}
  for (const [key, label] of THINKING_UI) {
    const raw = String(f.elements['param_' + key]?.value ?? '').trim() || '{}'
    let value
    try {
      value = JSON.parse(raw)
    } catch {
      throw Error(label + '档位参数不是合法的 JSON')
    }
    if (!value || typeof value !== 'object' || Array.isArray(value))
      throw Error(label + '档位参数必须是 JSON 对象')
    params[key] = value
  }
  const contextWindow = readNumber('contextWindow', '上下文窗口'),
    maxOutput = readNumber('maxOutput', '最大输出')
  if (contextWindow > 0 && maxOutput > contextWindow) throw Error('最大输出不能大于上下文窗口')
  const base = providerProfiles[model] || {}
  return {
    label: presetOf(model)?.label || base.label || model,
    contextWindow,
    maxOutput,
    levels: THINKING_UI.filter(([key]) => f.elements['think_' + key]?.checked).map(([key]) => key),
    params,
  }
}
function applyProviderProfile(f, model) {
  const p = providerProfileOf(model) || {}
  const levels = Array.isArray(p.levels) ? p.levels : THINKING_UI.map((x) => x[0])
  const params = p.params || {}
  f.elements.contextWindow.value = p.contextWindow ?? 0
  f.elements.maxOutput.value = p.maxOutput ?? 0
  for (const [key] of THINKING_UI) {
    f.elements['think_' + key].checked = levels.includes(key)
    f.elements['param_' + key].value = JSON.stringify(params[key] ?? {})
  }
  const hint = f.querySelector('#profileHint')
  if (hint) hint.textContent = providerProfileHint(model)
}
const numbers = (o, keys) => {
  for (const k of keys.split(' ')) if (k in o) o[k] = Number(o[k])
  return o
}
function csv(title, rows) {
  download(
    title + '.csv',
    new Blob(
      [
        '\ufeff' +
          rows
            .map((r) =>
              r
                .map(
                  (x) =>
                    '"' +
                    String(x)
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
async function save(kind, old, data) {
  const updated = await api('save/' + kind, { ...old, ...data })
  await refresh()
  close()
  if (kind === 'products') {
    calc = {}
    other = state.products.find((p) => p.id !== product).id
  }
  draw()
  say('已保存')
  return updated
}
async function submitForm(f) {
  const o = values(f)
  switch (f.getAttribute('id')) {
    case 'providerForm': {
      if (o.reset && !confirm('清除网站保存的模型及检索密钥，恢复服务器环境变量？')) return
      const model = (o.model || '').trim() || providerModel || state.defaultModel || 'deepseek-flash'
      let profiles
      if (!o.reset) {
        providerModel = model
        providerProfiles[model] = providerProfileForm(f, model)
        profiles = providerProfiles
      }
      await api('provider', {
        model,
        key: o.key,
        searchKey: o.customSearchKey ? o.searchKey : '',
        reuseSearchKey: !o.reset && !o.customSearchKey,
        search: o.search,
        password: o.password,
        reset: !!o.reset,
        ...(profiles ? { profiles } : {}),
      })
      close()
      HTMLFormElement.prototype.reset.call(f)
      providerProfiles = {}
      await refresh()
      draw()
      say('已保存，下一次请求生效')
      return
    }
    case 'login':
      await api('login', o)
      return start()
    case 'ask':
      return ask(o.q)
    case 'filter': {
      query = o.q
      if (active === 'sources' && !studio.visible() && $('#sourceList')) {
        clearTimeout(sourceSearchTimer)
        sourceSearchSeq++
        const q = query.trim()
        if (!q) {
          sourceSearch = { query: '', loading: false, error: '', items: [] }
          renderSourceList()
          return
        }
        sourceSearch = { query: q, loading: true, error: '', items: [] }
        renderSourceList()
        await performSourceSearch(q)
        return
      }
      return draw()
    }
    case 'dealForm':
      return save('deals', D(), { ...numbers(o, 'stage amount'), done: !!o.done })
    case 'productForm': {
      const data = hardware.cleanForm(o)
      const r = await save(
        'products',
        find('products', f.dataset.id),
        numbers(data, 'sockets u cardGB cardW'),
      )
      if (active === 'products') {
        hardware.selectSaved(r)
        draw()
      }
      return
    }

    case 'sizeForm': {
      const params = {
        ...numbers(
          o,
          'nodes reserve slots gb disks tb core needRam needDisk throughput perNode hbmGB groupSize groups',
        ),
        id: o.product,
      }
      if (!params.groupSize) delete params.groupSize
      const r = await run('compute_size', params)
      if (!f.isConnected) return
      calc = params
      draft = { ...r, type: '产品初配', title: P().name + ' 配置清单', skill: 'compute-sizing' }
      $('#sizing').innerHTML =
        `<div class="tip">${esc(r.summary)}</div>${table(r.rows)}<h3>核验提示</h3>${r.warnings.map((w) => '<p>' + esc(w) + '</p>').join('')}${reportButtons()}`
      return
    }
    case 'compareForm': {
      o.id = o.baseId
      const r = await run('compare_specs', o)
      if (!f.isConnected) return
      product = o.id
      other = o.other
      compareMore = [o.third, o.fourth].filter(Boolean)
      const chosen = [product, other, ...compareMore].map((id) => find('products', id))
      draft = {
        ...r,
        type: '竞品分析',
        title:
          chosen
            .map((p) => p.name)
            .join(' / ')
            .slice(0, 154) + ' 对比',
        skill: 'fair-compare',
      }
      $('#comparison').innerHTML =
        reportButtons() +
        `<div class="tip">${r.notes.map(esc).join('<br>')}</div><div class="hwMatrix">${table(r.rows)}</div>${chosen.map((p) => '<h3>' + esc(p.name) + '</h3>' + ref(p)).join('')}`
      return
    }
    case 'webForm': {
      const url =
        'https://www.bing.com/search?q=' + encodeURIComponent('site:' + o.domain + ' ' + o.query)
      $('#webResult').innerHTML = '<p>' + link(url, '在浏览器中检索 · ' + o.query) + '</p>'
      if (state.search) {
        const result = await run('find_sources', o)
        if (f.isConnected)
          $('#webResult').innerHTML +=
            result
              .map(
                (r) =>
                  `<div class="resource">${link(r.url, r.title)}${btn('采集', 'capture', 'plus', '', r.url)}</div>`,
              )
              .join('') || noData('未检索到本站原文')
      }
      return
    }
    case 'capture': {
      const file = f.elements.pdf.files[0]
      delete o.pdf
      let r
      if (file) {
        if (file.size > 12 * 1024 * 1024) return say('PDF 不能超过 12 MB')
        const res = await fetch('./api/pdf', {
          method: 'POST',
          headers: {
            'Content-Type': 'application/pdf',
            'X-Compute': '1',
            'X-Source': encodeURIComponent(o.url),
            'X-Keywords': encodeURIComponent(o.query),
            'X-Filename': encodeURIComponent(file.name),
          },
          body: file,
        })
        r = await res.json().catch(() => ({}))
        if (!res.ok) throw Error(r.error || '文件解析失败，请核对格式和大小')
      } else r = await run('read_source', o)
      if (f.isConnected) captureResult(r)
      return
    }
    case 'evidence':
      return save('sources', null, { ...o, url: evidence.url, hash: evidence.hash })
    case 'sourceEditForm': {
      const old = findSource(f.dataset.id)
      if (!old) throw Error('资料不存在或已更新，请刷新后重试')
      const tags = String(o.tags || '')
        .split(/[,，]/)
        .map((t) => t.trim())
        .filter(Boolean)
      const saved = await api('save/sources', {
        id: old.id,
        version: old.version ?? 0,
        title: o.title,
        url: o.url,
        excerpt: o.excerpt || '',
        content: String(o.content ?? ''),
        edition: o.edition || '',
        product: o.product || '',
        tags,
      })
      sourceContentCache.delete(old.id)
      await refresh()
      const backToDetail = sourceEditReturn === old.id
      sourceEditReturn = ''
      refreshSourceListAfterChange()
      if (backToDetail) {
        const fallback = {
          ...old,
          ...(saved || {}),
          id: old.id,
          title: o.title,
          url: o.url,
          excerpt: o.excerpt || '',
          edition: o.edition || '',
          product: o.product || '',
          tags,
        }
        await openSourceDetail(old.id, fallback)
      } else close()
      say('资料已更新，其他租户会看到最新版本')
      return
    }
  }
}
function allTasks() {
  pop('跟进待办', taskRows(todos()) + actions(btn('新建商机', 'deal', 'plus', 'primary')))
}
async function click(a, id, el) {
  if (!a) return
  if (a.startsWith('hw')) return hardware.command(a, id)
  switch (a) {
    case 'go':
      return id === 'tech' ? explain(product) : navigate(id)
    case 'menu':
      return document.body.classList.toggle(innerWidth < 901 ? 'menuopen' : 'collapsed')
    case 'dismiss':
      return close()
    case 'switch':
      localStorage.setItem('schub.space', state.space === 'demo' ? 'real' : 'demo')
      location.reload()
      return
    case 'provider': {
      providerProfiles = JSON.parse(JSON.stringify(state.modelProfiles || {}))
      providerModel = state.model || state.defaultModel || 'deepseek-flash'
      const official = state.officialModels || []
      const customSearch = !!state.deepseekSearchKey
      const searchDefaultText = '默认复用上方模型 API Key（原厂搜索已启用）'
      return pop(
        '配置 API 与密钥',
        `<form id="providerForm" class="stack" autocomplete="off"><p>${state.gateway ? 'DeepSeek API 地址和模型已默认填好，通常只需填写 DeepSeek 原厂模型 API Key。' : 'DeepSeek API 地址和模型已默认填好，通常只需填写 DeepSeek 原厂模型 API Key 和网站访问密码。'}用 DeepSeek 原厂的 Key 就会自动启用原厂搜索服务，质量很高，无需另填搜索 Key。留空的密钥保持不变。</p><datalist id="modelPresets">${official.map((x) => `<option value="${esc(x.id)}">${esc(x.label)} · 上下文 ${esc(tokenText(x.contextWindow))} / 输出 ${esc(tokenText(x.maxOutput))}</option>`).join('')}</datalist>${field('DeepSeek API 地址（默认）', 'endpoint', state.endpoint, 'text', 'readonly')}${field('模型 ID（默认 deepseek-flash，可从下拉选择官方预设）', 'model', providerModel, 'text', 'list="modelPresets" autocomplete="off"')}${field('模型 API Key（填写 DeepSeek 原厂 API Key，自动启用原厂搜索）', 'key', '', 'password', 'placeholder="粘贴 DeepSeek 原厂 API Key" autocomplete="new-password"')}${state.gateway ? '<p class="hint">容器工作区已通过网关认证，无需填写网站访问密码。</p>' : field('确认网站访问密码', 'password', '', 'password', 'required autocomplete="off"')}${state.hasOverrides ? '<label class="tick"><input type="checkbox" name="reset"> 清除网页配置，恢复环境变量</label>' : ''}<details><summary>高级配置：模型上下文窗口、最大输出与思考档位参数</summary><p class="hint">默认使用 DeepSeek 最新官方配置（deepseek-flash / deepseek-v4-pro：上下文 1M、最大输出 384K）。每个模型 ID 单独保存，切换模型会自动载入对应配置；保存后下一次请求生效。</p>${providerProfileFields(providerModel)}<p class="hint">思考档位参数会合并进模型请求体，例如 {"thinking":{"type":"enabled"},"reasoning_effort":"low"}；取消勾选表示模型不接受该档位。最大输出会作为 max_tokens 发送，填 0 则不发送；上下文窗口 0 表示未知。思考参数仅在 DeepSeek 官方接口或开启 DEEPSEEK_GATEWAY_THINKING=deepseek 时发送。</p></details><details><summary>高级：搜索服务（默认使用 DeepSeek 原厂搜索，无需填写）</summary><p class="hint"><strong>推荐使用 DeepSeek 原厂的 Key</strong>：填写上方模型 API Key 后，系统默认自动启用 DeepSeek 原厂搜索服务，质量很高，无需再填写下面的 Search Key。只有希望搜索使用单独计费或独立配额的 Search Key 时，才勾选“使用独立 Search Key”（官方 5 元 / 1000 次成功搜索）。</p><label class="tick"><input type="checkbox" name="customSearchKey" ${customSearch ? 'checked' : ''}> 使用独立 Search Key（默认不勾选，直接复用上方模型 API Key）</label>${field('DeepSeek Search API Key（默认复用上方模型 API Key）', 'searchKey', customSearch ? '' : searchDefaultText, customSearch ? 'password' : 'text', customSearch ? 'placeholder="已保存独立 Search Key；留空保持不变" autocomplete="new-password"' : 'readonly')}${field('Brave Search API Key（可选，仅作 DeepSeek 原厂搜索失败后的备用）', 'search', '', 'password', 'placeholder="无需填写，仅原厂搜索失败时备用" autocomplete="new-password"')}</details><p class="hint">保存到本站服务专用目录，密钥不回显。保存时不调用模型，不产生模型 API 费用；DeepSeek API 地址若需自定义，请修改服务器 DEEPSEEK_BASE_URL。</p>${actions(submit('保存配置'))}</form>`,
        true,
      )
    }
    case 'portal':
      if (state.portalUrl) location.href = state.portalUrl
      return
    case 'logout':
      if (state.gateway) {
        location.href = state.logoutUrl || '/logout'
        return
      }
      await api('logout', {})
      location.reload()
      return
    case 'search':
      return globalSearch()
    case 'example':
      return ask(examples[id])
    case 'deal':
      return editDeal(id)
    case 'todos':
      return allTasks()
    case 'done': {
      const d = find('deals', id)
      const popup = modal.open
      await save('deals', d, { done: true })
      if (popup) allTasks()
      say('待办已完成，可在商机中重新开启')
      return
    }
    case 'chatdeal': {
      const o = values($('#dealForm'))
      await save('deals', D(), { ...numbers(o, 'stage amount'), done: !!o.done })
      return studio.open({
        deal: id,
        text: '请根据已保存的商机，梳理当前阶段的证据缺口、谁需要在何时做什么，拟一条下一步行动供我确认。',
        skill: 'sales-review',
      })
    }
    case 'review': {
      const f = $('#dealForm'),
        o = values(f),
        saved = await save('deals', D(), { ...numbers(o, 'stage amount'), done: !!o.done })
      const r = await run('review_deal', { id })
      return editor({ title: saved.title + ' 内部纪要', deal: id, body: r.body, type: '内部纪要' })
    }
    case 'stage':
      filter = filter === id ? '' : id
      return draw()
    case 'filter': {
      if (active === 'sources' && !studio.visible() && $('#filter')) return $('#filter').requestSubmit()
      query = values($('#filter')).q
      return draw()
    }
    case 'salescsv':
      return csv('商机表', [
        ['项目', '客户', '阶段', '预计金额（万元）', '负责人', '跟进日期', '下一步', '风险', '预计签约'],
        ...state.deals
          .filter((d) => (!filter || filter === String(d.stage)) && matches(d))
          .map((d) => [
            d.title,
            d.customer,
            state.stages[d.stage].name,
            d.amount,
            d.owner,
            d.due,
            d.next,
            d.risk,
            d.close,
          ]),
      ])
    case 'editProduct':
      return editProduct(id)
    case 'configure':
      product = id
      calc = {}
      return navigate('size')
    case 'against':
      other = id
      product =
        our().find((x) => x.family === (find('products', id).family === 'AI 竞品' ? '昇腾' : '鲲鹏'))
          ?.id || our()[0].id
      navigate('compare')
      return $('#compareForm').requestSubmit()
    case 'remove': {
      const k = id.startsWith('sources/') ? 'sources' : id.split('/')[0]
      const key = id.startsWith('sources/') ? id.slice('sources/'.length) : id.slice(k.length + 1)
      const d = k === 'sources' ? findSource(key) : find(k, key)
      if (!d) return say('记录不存在或已更新')
      if (!confirm('确认删除「' + (d.name || d.title) + '」？此操作无法撤销。')) return
      await api('remove/' + k, { id: key, version: d.version })
      if (k === 'docs' && studio.visible()) return studio.discard()
      if (k === 'sources') {
        sourceContentCache.delete(key)
        sourceEditReturn = ''
        await refresh()
        refreshSourceListAfterChange()
        close()
        say('记录已删除')
        return
      }
      await refresh()
      close()
      draw()
      say('记录已删除')
      return
    }
    case 'explain':
      return explain(id)
    case 'concept':
      return showConcept(id)
    case 'report':
      return editor(draft)
    case 'enhance':
      return assist(
        (assistantTask ? assistantTask + '\n' : '') +
          '复核' +
          draft.title +
          '，列出约束、差异影响和验证建议。',
        draft.skill,
        draft.body,
      )
    case 'askMore':
      return assist(P().name + ' 的技术要点是什么？', 'tech-brief', techText)
    case 'research':
      navigate('sources')
      $('#webForm').elements.query.value = id + ' 技术白皮书'
      return
    case 'capture':
      return capture(id)
    case 'manual': {
      const url = values($('#capture')).url
      if (!url || !$('#capture').reportValidity()) return say('请先输入资料地址')
      return captureResult({ url, title: '', excerpt: '', hash: '' })
    }
    case 'sourceDetail':
      return openSourceDetail(id)
    case 'sourceEdit': {
      const d = findSource(id)
      if (!d) return say('资料不存在或已更新')
      sourceEditReturn = modal.open && modal.querySelector('.sourceDetail')?.dataset.sourceId === id ? id : ''
      let full = cachedSourceContent(id, d.version)
      if (!full) {
        const slow = setTimeout(() => say('正在读取完整资料，请稍候…'), 500)
        try {
          full = await loadSourceContent(id, d.version)
        } catch (e) {
          if (!e.message) return
          return say('读取完整资料失败，未打开编辑：' + e.message)
        } finally {
          clearTimeout(slow)
        }
      }
      return editSource({ ...d, content: typeof full.content === 'string' ? full.content : '' })
    }
    case 'crawlSource': {
      const d = findSource(id)
      if (!d) return say('资料不存在或已更新')
      const oldHtml = el?.innerHTML || ''
      if (el) {
        el.disabled = true
        el.innerHTML = '正在爬取并保存…'
      }
      try {
        say('正在爬取并保存完整资料，耗时可能约 30 秒，请保持窗口打开…')
        const r = await api('sources/' + encodeURIComponent(id) + '/crawl', {})
        if (r?.source) sourceContentCache.set(id, r.source.id ? r.source : { ...r.source, id })
        else sourceContentCache.delete(id)
        await refresh()
        refreshSourceListAfterChange()
        const latest = findSource(id) || { ...d, ...(r?.source || {}), id }
        await openSourceDetail(id, latest)
        say(r?.message || '已爬到本地保存完整资料')
      } catch (e) {
        if (el?.isConnected) {
          el.disabled = false
          el.innerHTML = oldHtml || '爬到本地保存'
        }
        throw e
      }
      return
    }
    case 'downloadSource': {
      const d = findSource(id)
      if (!d) return say('资料不存在或已更新')
      const full = cachedSourceContent(id, d.version) || (await loadSourceContent(id, d.version))
      const content = typeof full.content === 'string' ? full.content : ''
      if (!content.trim()) return say('这份资料还没有完整内容，可先点击“爬到本地保存”')
      const title =
        String(full.title || d.title || '资料')
          .replace(/[\\/:*?"<>|\r\n]+/g, ' ')
          .trim()
          .slice(0, 80) || '资料'
      download(title + '.md', new Blob([content], { type: 'text/markdown;charset=utf-8' }))
      say('已开始下载 Markdown 文件')
      return
    }
    case 'fromSource': {
      const r = findSource(id)
      if (!r) return say('资料不存在或已更新')
      let content = ''
      let failed = ''
      if (r.id) {
        try {
          content = (await loadSourceContent(r.id, r.version)).content || ''
        } catch (e) {
          if (!e.message) return
          failed = e.message
        }
      }
      if (failed && sourceHasContent(r)) say('读取完整资料失败，已改用短摘要：' + failed)
      const header = ['## 来源', r.edition || '', r.url || '', r.date || ''].filter(Boolean).join('\n\n')
      return editor({
        title: r.title,
        type: '资料摘录',
        body: content.trim() ? content.trim() + '\n\n---\n\n' + header : [r.excerpt || '', header].join('\n\n'),
      })
    }
    case 'sharedDoc': {
      const d = find('docs', id)
      if (!d) return say('文档不存在或已更新')
      return pop(
        d.title,
        `<p>${tag('共享', 2)} <small>${esc(d.type || '共享文档')} · 第 ${d.version ?? 1} 版${d.updated ? ' · ' + esc(stamp(d.updated)) : ''}</small></p><article>${md(d.body || '')}</article>${actions(btn('复制为我的草稿', 'copySharedDoc', 'copy-plus', 'primary', id))}`,
        true,
      )
    }
    case 'copySharedDoc': {
      const d = find('docs', id)
      if (!d) return say('文档不存在或已更新')
      return editor({
        title: d.title,
        type: d.type || '工作稿',
        format: ['docx', 'pptx', 'xlsx', 'md'].includes(d.format) ? d.format : 'docx',
        body: d.body || '',
        deal: d.deal || '',
      })
    }
    case 'doc':
      return editor(find('docs', id))
    case 'publishDoc': {
      const d = find('docs', id)
      if (!d) return say('文档不存在或已更新')
      if (d.shared) return say('共享文档只读，请先复制为我的草稿')
      await publishSharedDoc(d)
      say('已发布到共享文档库，其他租户可见')
      return
    }
    case 'templates':
      return pop(
        '选择文档模板',
        Object.keys(templates)
          .map((k) => btn(k, 'template', 'file-stack', 'topic', k))
          .join(''),
      )
    case 'template':
      return editor({ title: id, type: id, body: templates[id].map((x) => '## ' + x + '\n\n').join('') })
    case 'csv':
      return csv(draft.title, draft.rows)
    case 'showSkill': {
      const s = state.skills.find((x) => x.name === id)
      return pop(
        s.title,
        '<article>' +
          md(s.content) +
          '</article>' +
          actions(btn('使用技能', 'useSkill', 'sparkles', 'primary', id)),
        true,
      )
    }
    case 'useSkill': {
      const s = state.skills.find((x) => x.name === id)
      if (s && s.enabled === false) return say('技能已停用，请先在技能管理中开启')
      return assist('', id)
    }
    case 'toggleSkill': {
      const s = state.skills.find((x) => x.name === id)
      if (!s) return say('技能不存在')
      const enable = s.enabled === false
      const r = await api('skills/toggle', { name: id, enabled: enable })
      state.skills = r.skills || state.skills
      if (!enable && skill === id) skill = state.skills.find((x) => x.enabled !== false)?.name || ''
      draw()
      say((enable ? '已开启技能：' : '已停用技能：') + s.title)
      return
    }

    case 'backup':
      return download(
        '算策-' + state.space + '-' + state.today + '.json',
        new Blob([JSON.stringify(state, null, 2)], { type: 'application/json' }),
      )
  }
}
async function handle(fn, button) {
  if (button?.disabled) return
  const old = button?.innerHTML
  let wait
  if (button) {
    button.disabled = true
    wait = setTimeout(() => {
      if (button.innerHTML === old) button.innerHTML = '处理中…'
    }, 450)
  }
  try {
    await fn()
  } catch (e) {
    if (e.status === 409 && !studio.visible()) {
      say((e.message || '版本冲突') + '，已刷新为最新数据，请重新打开后重试')
      await refresh().catch(() => {})
      close()
      draw()
      return
    }
    if (e.message) say(e.message)
  } finally {
    if (button) {
      clearTimeout(wait)
      button.disabled = false
      if (button.isConnected && button.innerHTML === '处理中…') button.innerHTML = old
    }
  }
}
document.addEventListener('submit', (e) => {
  e.preventDefault()
  handle(() => submitForm(e.target), e.submitter)
})
document.addEventListener('click', (e) => {
  const el = e.target.closest('[data-action]')
  if (!el) return
  handle(() => click(el.dataset.action, el.dataset.id || '', el), el.tagName === 'BUTTON' ? el : null)
})
document.addEventListener('change', (e) => {
  const { name, value } = e.target
  if (name === 'product' && e.target.form?.getAttribute('id') === 'sizeForm') {
    product = value
    calc = {}
    draw()
  }
  if (name === 'techProduct') handle(() => explain(value))
  if (name === 'stage') $('#gate').textContent = state.stages[value].gate
  if (['stageFilter', 'familyFilter'].includes(name)) {
    filter = value
    draw()
  }
  if (name === 'next' && e.target.form?.getAttribute('id') === 'dealForm')
    e.target.form.elements.done.checked = false
  if (e.target.form?.getAttribute('id') === 'compareForm')
    $('#comparison').innerHTML = noData('请重新对比')
  if (e.target.form?.getAttribute('id') === 'providerForm' && name === 'customSearchKey') {
    const f = e.target.form
    const input = f.elements.searchKey
    if (!input) return
    if (e.target.checked) {
      input.readOnly = false
      input.type = 'password'
      input.value = ''
      input.placeholder = '粘贴独立的 DeepSeek Search API Key'
      input.focus()
    } else {
      input.readOnly = true
      input.type = 'text'
      input.value = '默认复用上方模型 API Key（原厂搜索已启用）'
      input.placeholder = ''
    }
  }
  if (e.target.form?.getAttribute('id') === 'providerForm' && name === 'model') {
    const f = e.target.form
    const nextModel = value.trim()
    if (providerModel && providerModel !== nextModel) {
      try {
        providerProfiles[providerModel] = providerProfileForm(f, providerModel)
      } catch (err) {
        e.target.value = providerModel
        say(err.message)
        return
      }
    }
    providerModel = nextModel || state.defaultModel || 'deepseek-flash'
    applyProviderProfile(f, providerModel)
  }
})
document.addEventListener('input', (e) => {
  if (e.target.name === 'global') hits(e.target.value)
  if (
    active === 'sources' &&
    !studio.visible() &&
    e.target.name === 'q' &&
    e.target.form?.getAttribute('id') === 'filter'
  ) {
    query = e.target.value
    scheduleSourceSearch()
  }
  if (e.target.form?.getAttribute('id') === 'sizeForm' && $('#sizing table'))
    $('#sizing').innerHTML = noData('参数已修改，请重新计算')
})
document.addEventListener('keydown', (e) => {
  if (state && !studio.visible() && (e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'k') {
    e.preventDefault()
    globalSearch()
  }
})
function remindModelKey() {
  if (!state || state.modelKeyConfigured) return
  pop(
    '请配置模型 API Key',
    `<div class="keyReminder"><p>当前租户还没有配置 DeepSeek 模型 API Key，现在还不能开始对话。</p><p class="hint">填写 DeepSeek 原厂 API Key 即可开始对话，并会自动启用原厂搜索服务。配置成功后，下次启动不会再弹出这条提醒。</p><div class="pModalActs"><button type="button" class="pBtn primary" data-action="provider">${icon('key-round', 15)}去配置</button><button type="button" class="pBtn" data-action="dismiss">稍后再说</button></div></div>`,
  )
}
async function start() {
  await refresh()
  const key = location.hash.slice(1)
  const openRoute = async () => {
    if (key.startsWith('product/')) {
      const id = key.slice(8)
      navigate('products')
      const target = find('products', id)
      if (target) hardware.detail(target)
      return
    }
    if (key.startsWith('compare/')) {
      const ids = key
        .slice(8)
        .split(',')
        .filter((id) => find('products', id))
        .slice(0, 4)
      if (ids.length > 1) return enterComparison(ids)
    }
    if (key === 'tech') return explain(product)
    if (key.startsWith('c/')) return studio.open({ id: key.slice(2) })
    if (key.startsWith('d/')) return studio.open({ doc: find('docs', key.slice(2)) })
    if (key === 'plugins' || key === 'market' || key === 'memory') return studio.open({ panel: key })
    if (Object.hasOwn(menu, key)) return navigate(key)
    return studio.open()
  }
  await openRoute()
  remindModelKey()
}
const memoryUI = createMemoryUI({ api, get: () => state, icon, esc, md, say })
const studio = createStudio({
  $,
  root,
  modal,
  icon,
  esc,
  md,
  say,
  api,
  pop,
  close,
  options,
  btn,
  download,
  handle,
  memoryUI,
  get: () => state,
  refresh,
  navigate,
  login,
  explain,
  editDeal,
  editor,
  link,
})
const hardware = createHardware({
  get: () => state,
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
  actionBar: actions,
  submit,
  download,
  goCompare: enterComparison,
  goChat: (p) =>
    studio.open({
      text:
        '请用产品库核对 ' +
        p.name +
        '（' +
        p.id +
        '）的规格口径、应用边界与需要客户确认的条件。请区分公开事实、发布信息和待核项，并列出原厂资料链接。',
      skill: 'spec-research',
    }),
})
handle(start)

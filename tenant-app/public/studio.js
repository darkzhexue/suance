import { searchProducts, statusText } from './product-model.js'
const scenarios = [
  [
    '方案选型',
    'cpu',
    '政务云扩容',
    'compute-sizing',
    '给政务云做一份鲲鹏扩容方案。现有业务需要 6 TB 可用内存和 60 TB 可用存储，要求 N+1 冗余。请列出还缺哪些关键条件，选一个可行的初配并用工具复算，区分假设和确认项。',
    'docx',
  ],
  [
    '竞品对比',
    'git-compare',
    '竞品分析',
    'fair-compare',
    '从银行数据库迁移的角度，对比 TaiShan 200 2280 V2 和 H3C UniServer R4900 G6。先核对出处与代际，给出双方适用边界，整理客户可验证的 PoC 测试表。',
    'xlsx',
  ],
  [
    '标书审查',
    'scan-text',
    '逐条应标',
    'bid-review',
    '请逐页检查我上传的招标文件，先找废标项、必须条款和交付风险。逐条保留原编号、来源页码、响应依据、偏离、确认人和截止时间。没有附件时请先向我要文件。',
    'xlsx',
  ],
  [
    '商机复盘',
    'briefcase-business',
    '下一步跟进',
    'sales-review',
    '复盘我关联的商机或接下来提供的纪要，列出客户共识、判断和信息缺口。帮我起草下次拜访议程，拟一条有负责人和日期的跟进动作，等我确认。',
    '',
  ],
  [
    '技术详解',
    'book-open',
    '技术讲解',
    'tech-brief',
    '客户问大模型为什么显存够了还是跑得慢。先用 90 秒讲给客户领导听，再给技术团队一份从首字时延到多卡通信的排查和验证路径。',
    '',
  ],
]
const recipes = [
  [
    'pptx',
    '客户汇报',
    '智算中心建设建议',
    '为市级政务服务中心准备一份 8 页客户汇报 PPT。目标是评估本地化 AI 推理平台，用业务语言讲清场景、容量假设、架构、验证、实施节奏和需决策事项。请使用短结论标题、数字、表格和讲者备注，缺少的参数标待核。',
    'executive-deck',
  ],
  [
    'docx',
    '技术方案',
    '鲲鹏迁移实施方案',
    '为银行核心业务外围系统编写一份可评审的鲲鹏迁移方案。覆盖依赖清点、适配测试、双轨验证、割接条件、回退路径和验收表。区分事实与假设，列出需向客户确认的事项。',
    'field-document',
  ],
  [
    'xlsx',
    '招投标',
    '招标参数响应表',
    '按我的招标材料制作分工作表的 Excel 响应文件，分别列强制条款、逐项响应、证据缺口和澄清计划。先请我上传原文，不能猜测条款。',
    'bid-review',
  ],
  [
    'docx',
    '客户拜访',
    '会前简报与问题清单',
    '根据我提供的项目背景，生成一页会前简报。围绕决策结构、资金时间、技术阻力与伙伴分工，列出五个能推动决策的问题和会后行动表。',
    'sales-review',
  ],
  [
    'xlsx',
    '方案测算',
    '三年总拥有成本',
    '制作 3 年 TCO 对比的 Excel 工作底稿，包含硬件、许可、迁移、支持、能耗与敏感性分析。将已知报价、数量和假设分开，价格未知就留空。',
    'cost-review',
  ],
  [
    'pptx',
    '技术交流',
    '模型推理验证计划',
    '设计一场推理平台技术交流。把并发、模型精度、KV 缓存、P95、功耗与验收门槛串成 6 页验证计划，给每页讲者备注。',
    'tech-brief',
  ],
]
const formats = { docx: 'Word', pptx: 'PPT', xlsx: 'Excel', md: 'Markdown' }
const fileIcons = {
  docx: 'file-text',
  pptx: 'presentation',
  xlsx: 'file-spreadsheet',
  md: 'notebook-text',
}
const modes = {
  agent: ['智能体', '按需调用工具，执行多步任务', 'waypoints'],
  fast: ['快速回答', '优先简洁直答，必要时仍可用工具', 'zap'],
  deep: ['深入研究', '深入分析，多来源复核', 'brain'],
  plan: ['先做计划', '先拆解工作，确认后再执行', 'list-checks'],
  ultra: ['Ultra', '长程任务：不限模型步数、工具调用与联网检索次数，自动压缩上下文，适合多阶段复杂任务', 'infinity'],
}
const thinkingLevels = {
  off: ['关闭', '关闭模型思考，工具仍可按需调用', 'zap'],
  low: ['低', '分析尽量简短，开启 DeepSeek 思考', 'gauge'],
  standard: ['标准', '使用模型默认设置', 'brain'],
  high: ['高', '复杂配置、竞品和技术问题', 'brain-circuit'],
  max: ['极致', '长文档、深度研究和多步推演', 'sparkles'],
}
const memoryActionLabels = { injected: '注入', recalled: '召回', read: '读取', written: '写入' }
const memoryKindLabels = { runtime: '运行时', document: '档案', space_entry: '空间条目', space: '空间' }
const memoryActionOrder = ['injected', 'recalled', 'read', 'written']
function reasoningText(raw) {
  let text = String(raw ?? '')
  if (text[0] === '<') {
    const opening = '<signature>'
    if (opening.startsWith(text)) return ''
    if (text.startsWith(opening)) {
      const end = text.indexOf('</signature>', opening.length)
      if (end === -1) return ''
      let start = end + '</signature>'.length
      while (start < text.length) {
        if (text[start] === '\n') start++
        else if (text[start] === '\r' && text[start + 1] === '\n') start += 2
        else break
      }
      text = text.slice(start)
    }
  }
  return text.replace(/^\s*<think>\s*/i, '').replace(/\s*<\/think>\s*$/i, '')
}
function firstLine(text) {
  const n = text.indexOf('\n')
  return n === -1 ? text : text.slice(0, n)
}
function latestCompletedParagraphFirstLine(text) {
  let summary = '',
    paragraphStart = 0
  const separator = /\r?\n(?:[\t ]*\r?\n)+/g
  while (true) {
    const nextParagraph = separator.exec(text)
    const paragraphEnd =
      nextParagraph === null ? text.length : nextParagraph.index + nextParagraph[0].indexOf('\n')
    const newline = text.indexOf('\n', paragraphStart)
    if (newline !== -1 && newline <= paragraphEnd) {
      const candidate = text.slice(paragraphStart, newline).trim()
      if (candidate !== '') summary = candidate
    }
    if (nextParagraph === null) return summary
    paragraphStart = nextParagraph.index + nextParagraph[0].length
  }
}
function reasoningPreview(text, running) {
  const clean = reasoningText(text).replace(/\*\*/g, '')
  return (running ? latestCompletedParagraphFirstLine(clean) : firstLine(clean)).trim()
}
export function createStudio({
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
  get,
  refresh,
  navigate,
  login,
  explain,
  editDeal,
  editor,
  link,
}) {
  let slideMode = true,
    searchHandle
  let visible = false,
    thread = null,
    rows = [],
    files = [],
    doc = null,
    dirty = false,
    edit = false,
    selected = '',
    mode = 'agent',
    thinking = 'standard',
    web = false,
    format = '',
    skill = '',
    deal = '',
    text = '',
    watcher,
    branch = '',
    pending = 0,
    sendBusy = false,
    versions = [],
    theme = 'jade',
    historyTab = false,
    offer = 0,
    focusMode = false,
    panel = '',
    marketParams = { q: '', category: '', sort: 'popular', page: 1 },
    marketState = null,
    marketError = '',
    marketLoading = false,
    marketPicked = null,
    marketSearchTimer = null,
    lastChat = ''
  const route = (x, b, raw) => api('studio/' + x, b, raw)
  const sharedDocId = (docId) => 'share:' + (get().user || '') + ':' + docId
  const isDocShared = (d) => !!d?.id && (get().docs || []).some((x) => x.shared && x.sharedId === sharedDocId(d.id))
  async function publishSharedDoc(d) {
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
  const cmd = (k, label = '', ic = '', id = '', cl = '', tip = '') =>
    `<button type="button" class="${cl}" data-do="${k}" data-val="${esc(id)}" title="${esc(tip || label)}" aria-label="${esc(tip || label || k)}">${ic ? icon(ic, 17) : ''}${esc(label)}</button>`
  const ic = (k, name, tip, id = '') => cmd(k, '', name, id, 'iconOnly', tip)
  const logo = (n = 26) => `<img width="${n}" height="${n}" src="./mark.svg" alt="">`
  const record = (k, id) => get()[k].find((x) => x.id === id)
  const acceptedThinking = () => {
    const list = get().thinkingLevels
    return Array.isArray(list) ? list : Object.keys(thinkingLevels)
  }
  const thinkingOption = () => thinkingLevels[thinking] || thinkingLevels.standard
  const availableSkills = () => (get().skills || []).filter((s) => s.enabled !== false)
  const skillTitle = () => get().skills.find((x) => x.name === skill)?.title || '选择技能'
  const docType = (d) => d.format || (/汇报/.test(d.type) ? 'pptx' : 'docx')
  const fmt = (d) => new Date(d).toLocaleDateString('zh-CN', { month: 'numeric', day: 'numeric' })
  const blocked = () => dirty && !confirm('画布有未保存的内容，确定放弃本次编辑吗？')
  function leave() {
    watcher?.abort()
    visible = false
    document.body.classList.remove('atStudio', 'menuopen', 'tiny', 'canvasOpen', 'focusWriting')
  }
  async function open(o = {}) {
    if (visible && blocked()) return
    const marketUnavailable = o.panel === 'market'
    if (marketUnavailable) o = { ...o, panel: '' }
    const scrollTop = o.id ? $('.railBody')?.scrollTop || 0 : 0
    const threadScrollTop = o.id ? $('#threadList')?.scrollTop || 0 : 0
    close()
    leave()
    historyTab = false
    visible = true
    dirty = false
    edit = false
    focusMode = false
    panel = o.panel || ''
    selected = ''
    branch = ''
    files = []
    doc = null
    thread = null
    document.body.classList.add('atStudio')
    const [items, t] = await Promise.all([
      route('list'),
      o.id ? route('thread/' + o.id) : null,
      refresh(),
    ])
    if (!visible) return
    if (panel === 'market') await refreshMarket()
    if (panel === 'memory') {
      try {
        await memoryUI?.load(true)
      } catch {}
      memoryUI?.prepare({ tab: o.memoryTab, focus: o.memoryFocus })
    }
    if (!visible) return
    rows = items
    thread = t
    if (t?.id) lastChat = t.id
    const last = t?.messages.findLast((x) => x.role === 'user')
    mode = last?.mode || 'agent'
    thinking = last?.thinking || (mode === 'fast' ? 'off' : mode === 'deep' ? 'high' : mode === 'ultra' ? 'max' : 'standard')
    web = last?.web ?? true
    format = o.format || ''
    skill = o.skill || last?.skill || ''
    if (skill && !availableSkills().some((s) => s.name === skill)) skill = ''
    doc = o.doc || record('docs', t?.doc) || null
    if (doc) {
      doc = { ...doc, format: docType(doc), title: doc.title || '新建文档', body: doc.body || '' }
      edit = !doc.id
      dirty = !doc.id
    }
    deal = o.deal || t?.deal || doc?.deal || ''
    text = o.text || sessionStorage.getItem(draftKey()) || ''
    draw({ scrollTop, threadScrollTop })
    if (marketUnavailable) showMarketUnavailable()
    if (t?.running) watch(t.id)
  }
  const draftKey = () => 'draft.' + get().space + '.' + (thread?.id || 'new')
  function historyList(query = '', subset = null) {
    const list =
      subset ||
      rows.filter(
        (r) => !!r.archived === historyTab && r.title.toLowerCase().includes(query.toLowerCase()),
      )
    return (
      list
        .map(
          (r) =>
            `<div class="hrow ${r.id === thread?.id ? 'hotrow' : ''}">${cmd('open', r.title, r.active ? 'loader-circle' : r.pinned ? 'pin' : '', r.id, 'openThread')}${ic('threadOptions', 'ellipsis', '对话操作', r.id)}</div>`,
        )
        .join('') ||
      `<div class="noHistory">${query ? '未找到匹配的对话' : historyTab ? '没有归档对话' : '发送第一条消息后，对话会保存在这里。'}</div>`
    )
  }
  function side() {
    const nav = (k, l, i) => cmd('nav', l, i, k, 'railItem')
    const user = get().user || ''
    return `<aside class="rail"><div class="railBrand">${logo(31)}<b>算策</b><span>行销助手</span>${ic('collapse', 'panel-left', '收起侧栏')}</div>
    <div class="railBody" role="region" aria-label="工作空间与对话">
    <div class="newLine">${cmd('new', '新对话', 'square-pen', '', 'railItem newChat')}<kbd>Ctrl ⇧ O</kbd></div>
    ${cmd('search', '搜索对话', 'search', '', 'railItem')}
    <div class="railLabel">DSH</div>
    ${cmd('panel', '插件管理', 'plug', 'plugins', 'railItem' + (panel === 'plugins' ? ' on' : ''))}
    ${cmd('dshMarketNotice', '插件市场', 'store', '', 'railItem')}
    ${cmd('panel', '记忆系统', 'brain', 'memory', 'railItem' + (panel === 'memory' ? ' on' : ''))}
    ${cmd('more', '更多', 'ellipsis', '', 'railItem')}
    <div class="railLabel">工作空间</div>
    ${get().role === 'admin' && get().portalUrl ? cmd('portal', '管理门户', 'shield-check', '', 'railItem') : ''}
    ${cmd('projects', '项目空间', 'folder-kanban', '', 'railItem')}${nav('sales', '销售跟进', 'briefcase-business')}${nav('docs', '我的文档', 'files')}${nav('sources', '资料库', 'library-big')}
    ${nav('products', '产品库', 'boxes')}${cmd('toolbox', '配置与对比', 'git-compare', '', 'railItem')}<div class="railLabel line"><span>${historyTab ? '已归档' : '最近对话'}</span>${ic('archived', historyTab ? 'history' : 'archive', historyTab ? '返回最近对话' : '归档对话')}</div>
    <div id="threadList">${historyList()}</div></div>
    <div class="mine"><div class="profile">${esc(Array.from(user || '行')[0].toUpperCase())}</div><button data-do="nav" data-val="settings"><strong>${esc(user || '行销经理')}</strong><small>${user ? '政企业务 · 计算' : '华为计算 · 政企业务'}</small></button>${ic('nav', 'settings', '系统设置', 'settings')}${get().login || get().gateway ? ic('logoff', 'log-out', '退出登录') : ''}</div></aside>`
  }
  function showMarketUnavailable() {
    return pop(
      'DSH Market',
      `<div class="dshUnavailable"><div class="dshUnavailableIcon">${icon('store', 30)}</div><h3>DSH Market 现阶段暂不可用</h3><p>目前算策还不能直接安装原生 DSH 社区插件包，插件市场目录暂不开放。后续接入真实插件安装能力后会开放。</p><p class="hint">现在仍可使用“插件管理 → 安装自定义插件”，或在对话里让算策生成单文件插件。</p><div class="pModalActs"><button class="pBtn primary" data-do="dismiss">${icon('check', 15)}知道了</button></div></div>`,
    )
  }
  async function openPanel(name, opts = {}) {
    if (blocked()) return
    if (name === 'market') return showMarketUnavailable()
    if (thread?.id) lastChat = thread.id
    if (!visible) return open({ panel: name, ...opts })
    panel = name || ''
    close()
    await refresh()
    if (panel === 'market') await refreshMarket()
    if (name === 'memory') {
      try {
        await memoryUI?.load(true)
      } catch (e) {
        say(e?.message || '加载记忆失败')
      }
      memoryUI?.prepare(opts)
    }
    if (!visible) return
    draw()
  }
  async function backToChat() {
    panel = ''
    return open(lastChat ? { id: lastChat } : {})
  }
  function pluginStatusBadge(p) {
    return p.loaded
      ? `<span class="pStatus ok">${icon('circle-check', 14)}已启用</span>`
      : `<span class="pStatus err">${icon('circle-alert', 14)}${p.error ? '加载失败' : '未加载'}</span>`
  }
  const DSH_MARKET_PLACEHOLDER = {
    name: 'dsh-market',
    placeholder: true,
    loaded: false,
    tools: [],
  }
  function displayPlugins() {
    return [
      DSH_MARKET_PLACEHOLDER,
      ...(get().plugins || []).filter((p) => p.name !== 'dsh-market'),
    ]
  }
  function pluginCard(p) {
    if (p.placeholder) {
      return `<article class="pCard placeholder" role="button" tabindex="0" data-do="dshMarketNotice" aria-label="DSH Market 现阶段暂不可用">
      <div class="pCardHead"><b class="pIcon soft">${icon('store', 19)}</b><div class="pMeta"><h3>dsh-market <span class="pTag">展示</span></h3><small>DeepSeek Harness 社区插件市场 · 展示占位</small></div><span class="pStatus soon">${icon('clock', 14)}暂不可用</span></div>
      <p class="pDesc">原生 DSH 社区插件市场入口。现阶段仅作展示，点击查看说明。</p>
      <div class="pTools"><code>DSH Market</code><code>暂不可用</code></div>
      <div class="pActs"><button class="pBtn" data-do="dshMarketNotice">${icon('info', 15)}查看说明</button></div>
    </article>`
    }
    const tools = p.tools || []
    const installedAt = p.installedAt
      ? new Date(p.installedAt).toLocaleString('zh-CN', { hour12: false })
      : ''
    return `<article class="pCard${p.error ? ' bad' : ''}">
      <div class="pCardHead"><b class="pIcon">${icon('plug', 19)}</b><div class="pMeta"><h3>${esc(p.name)}</h3><small>${installedAt ? '安装于 ' + esc(installedAt) : '算策插件目录'}</small></div>${pluginStatusBadge(p)}</div>
      ${p.error ? `<p class="pError">${esc(p.error)}</p>` : ''}
      <div class="pTools">${tools.length ? tools.map((t) => `<code>${esc(t)}</code>`).join('') : '<small>未注册新工具</small>'}</div>
      <div class="pActs"><button class="pBtn" data-do="pluginRemove" data-val="${esc(p.name)}">${icon('trash-2', 15)}卸载</button></div>
    </article>`
  }
  function builtinComponents() {
    const state = get()
    return [
      { name: '算策插件 · sales-studio', desc: '对话 Agent、工具注册、技能选择、流式输出与文档交付', tag: (state.agentTools || []).length + ' 个对话工具' },
      { name: '业务插件 · compute-workbench', desc: '产品配置、竞品对比、技术说明、商机与资料工具', tag: (state.tools || []).length + ' 个业务工具' },
      { name: 'DSH 内核', desc: 'Agent Loop · 原生工具注册表 · 会话持久化 · 技能加载 · 插件宿主', tag: '0.3.0-rc.3' },
      { name: '技能库', desc: '按需加载的业务方法与研究技能', tag: (state.skills || []).filter((s) => s.enabled !== false).length + ' 个已启用 / ' + (state.skills || []).length + ' 个' },
    ]
  }
  function pluginsPanel() {
    const list = displayPlugins()
    const agentTools = get().agentTools || []
    return `<div class="pHead"><div><h1>${icon('plug', 26)}插件管理</h1><p>管理安装到算策的 DSH 插件。插件在算策服务进程内加载，与对话共享同一套工具注册表；也可以在对话里让算策自己写并安装插件。</p></div>
      <div class="pHeadActs"><button class="pBtn primary" data-do="pluginInstallOpen">${icon('plus', 16)}安装自定义插件</button><button class="pBtn" data-do="panelRefresh">${icon('refresh-cw', 15)}刷新</button></div></div>
      <section class="pSection"><div class="pSectionTitle">${icon('package', 17)}<b>已安装插件</b><span class="pCount">${list.length}</span></div>
      ${list.length
        ? `<div class="pGrid">${list.map(pluginCard).join('')}</div>`
        : `<div class="pEmpty">${icon('puzzle', 30)}<p>还没有安装算策插件。可以浏览 DSH Market 社区目录，或在这里安装自定义插件 / 让算策在对话里写一个。</p><div class="pEmptyActs"><button class="pBtn" data-do="dshMarketNotice">${icon('store', 16)}DSH Market（暂不可用）</button><button class="pBtn primary" data-do="pluginInstallOpen">${icon('plus', 16)}安装自定义插件</button><button class="pBtn" data-do="pluginCreate">${icon('sparkles', 16)}让算策写插件</button></div></div>`}
      </section>
      <section class="pSection"><div class="pSectionTitle">${icon('blocks', 17)}<b>随算策提供的 DSH 组件</b></div>
      <div class="pGrid">${builtinComponents().map((b) => `<article class="pCard builtin"><div class="pCardHead"><b class="pIcon ok">${icon('check', 17)}</b><div class="pMeta"><h3>${esc(b.name)}</h3><small>${esc(b.desc)}</small></div><span class="pStatus ok">${icon('circle-check', 14)}运行中</span></div><div class="pActs"><span class="pTag">${esc(b.tag)}</span></div></article>`).join('')}</div></section>
      <section class="pSection"><div class="pSectionTitle">${icon('terminal', 17)}<b>当前对话工具</b><span class="pCount">${agentTools.length}</span></div>
      <div class="pChips">${agentTools.map((t) => `<code>${esc(t)}</code>`).join('')}</div></section>`
  }
  const fmtNum = (n) => {
    const v = Number(n) || 0
    if (v >= 100000000) return (v / 100000000).toFixed(1).replace(/\.0$/, '') + '亿'
    if (v >= 10000) return (v / 10000).toFixed(v >= 100000 ? 0 : 1).replace(/\.0$/, '') + '万'
    return String(v)
  }
  const initialOf = (name) => {
    const s = String(name || '?').replace(/^@/, '').trim()
    return (s.slice(0, 2) || '?').toUpperCase()
  }
  async function copyText(text) {
    try {
      await navigator.clipboard.writeText(text)
      return true
    } catch {
      const ta = document.createElement('textarea')
      ta.value = text
      ta.style.position = 'fixed'
      ta.style.opacity = '0'
      document.body.appendChild(ta)
      ta.select()
      const ok = document.execCommand('copy')
      ta.remove()
      return ok
    }
  }
  async function refreshMarket(overrides = {}) {
    Object.assign(marketParams, overrides)
    marketLoading = true
    marketError = ''
    try {
      const qs = new URLSearchParams({
        q: marketParams.q || '',
        category: marketParams.category || '',
        sort: marketParams.sort || 'popular',
        page: String(marketParams.page || 1),
        limit: '24',
      })
      marketState = await api('market/list?' + qs.toString())
      marketParams.page = marketState.page
    } catch (e) {
      marketError = e.message || '无法加载 DSH Market 目录'
    } finally {
      marketLoading = false
    }
  }
  function marketResultsHTML() {
    if (marketLoading && !marketState)
      return `<div class="pEmpty">${icon('loader-circle', 28)}<p>正在读取 DSH Market 目录…</p></div>`
    if (marketError)
      return `<div class="pEmpty"><p class="pError">${esc(marketError)}</p><div class="pEmptyActs"><button class="pBtn primary" data-do="marketRetry">${icon('refresh-cw', 15)}重试</button></div></div>`
    const m = marketState
    if (!m || !m.items.length)
      return `<div class="pEmpty">${icon('search', 30)}<p>${m?.q || m?.category ? '没有匹配的插件，换个关键词或分类试试。' : '暂无插件'}</p></div>`
    const cards = m.items
      .map(
        (x) => `<article class="dshCard">
      <div class="dshCardHead"><span class="dshAvatar">${esc(initialOf(x.name))}</span><div class="dshTitle"><h3 title="${esc(x.name)}">${esc(x.name)}</h3><small>${esc(x.owner || '社区')}${x.npm ? ' · ' + esc(x.npm) : ''}</small></div><span class="dshCatTag">${esc(x.categoryZh)}</span></div>
      <p class="dshDesc">${esc(x.zh || x.en || '暂无简介')}</p>
      <div class="dshStats"><span title="总下载量">${icon('download', 13)}${fmtNum(x.downloads)}</span><span title="GitHub Star">${icon('star', 13)}${fmtNum(x.stars)}</span>${x.version ? `<span>v${esc(x.version)}</span>` : ''}${x.added ? `<span>${esc(x.added)}</span>` : ''}${x.risky ? '<span class="dshRisk">需审查</span>' : ''}</div>
      <div class="dshActs"><button class="pBtn primary" data-do="marketDetail" data-val="${esc(x.name)}">${icon('info', 15)}详情 / 安装</button><button class="pBtn" data-do="marketCopy" data-val="${esc(x.name)}">${icon('copy', 14)}复制安装命令</button></div>
    </article>`,
      )
      .join('')
    return `<div class="dshGrid">${cards}</div>
      <div class="dshFoot"><span>共 ${m.total.toLocaleString()} 个插件 · 第 ${m.page} / ${m.pages} 页</span><div class="dshPager"><button class="pBtn" data-do="marketPage" data-val="${m.page - 1}" ${m.page <= 1 ? 'disabled' : ''}>${icon('chevron-left', 15)}上一页</button><button class="pBtn" data-do="marketPage" data-val="${m.page + 1}" ${m.page >= m.pages ? 'disabled' : ''}>下一页${icon('chevron-right', 15)}</button></div></div>`
  }
  function marketPanel() {
    const m = marketState
    const meta = m?.meta || {}
    const cats = m?.categories || []
    return `<div class="pHead"><div><h1>${icon('store', 26)}DSH Market <small class="dshH1Sub">插件市场</small></h1>
      <p>DeepSeek Harness 社区插件市场 · ${meta.count ? meta.count.toLocaleString() + ' 个插件' : '16,000+ 个插件'}${meta.updated ? ' · 目录更新于 ' + esc(meta.updated) : ''} · 数据来源 dshmarket / awesome-dsh-plugin.com</p></div>
      <div class="pHeadActs"><button class="pBtn primary" data-do="pluginInstallOpen">${icon('plus', 16)}安装算策插件</button><button class="pBtn" data-do="panelRefresh">${icon('refresh-cw', 15)}刷新</button></div></div>
      <div class="dshBar"><label class="pSearch">${icon('search', 16)}<input id="marketSearch" type="search" placeholder="搜索${meta.count ? ' ' + meta.count.toLocaleString() : ''} 个插件：名称、作者、用途…" value="${esc(marketParams.q)}"></label>
        <select id="marketSort" class="dshSelect" aria-label="排序">${[['popular', '下载榜'], ['stars', 'Star 榜'], ['newest', '最新收录'], ['name', '名称 A-Z']].map(([k, v]) => `<option value="${k}" ${marketParams.sort === k ? 'selected' : ''}>${v}</option>`).join('')}</select></div>
      <div class="dshCatBar"><button class="dshCatBtn ${!marketParams.category ? 'on' : ''}" data-do="marketCat" data-val="">全部<small>${meta.count || 0}</small></button>${cats.map((c) => `<button class="dshCatBtn ${marketParams.category === c.id ? 'on' : ''}" data-do="marketCat" data-val="${esc(c.id)}">${esc(c.zh)}<small>${c.count}</small></button>`).join('')}</div>
      <div id="marketResults">${marketResultsHTML()}</div>`
  }
  function marketDetailHTML(p) {
    return `<div class="dshDetail">
      <div class="dshCardHead"><span class="dshAvatar big">${esc(initialOf(p.name))}</span><div class="dshTitle"><h2>${esc(p.name)}</h2><small>${esc(p.owner || '社区')}${p.npm ? ' · ' + esc(p.npm) : ''} · ${esc(p.categoryZh)}${p.version ? ' · v' + esc(p.version) : ''}</small></div></div>
      <p class="dshDetailDesc">${esc(p.zh || '暂无中文简介')}</p>
      ${p.en && p.en !== p.zh ? `<p class="dshDetailEn">${esc(p.en)}</p>` : ''}
      <div class="dshStats"><span>下载 ${fmtNum(p.downloads)}</span><span>Star ${fmtNum(p.stars)}</span><span>收录 ${esc(p.added || '—')}</span></div>
      ${p.capabilities?.length ? `<div class="dshCaps">${p.capabilities.map((c) => `<code>${esc(c)}</code>`).join('')}</div>` : ''}
      <div class="dshCmdBox"><div class="dshCmdHead"><b>官方安装命令（原生 DSH）</b><button class="pBtn" data-do="marketCopyPicked">${icon('copy', 14)}复制</button></div><pre>${esc(p.install || '暂无安装命令')}</pre></div>
      <p class="hint">DSH 社区插件面向原生 DeepSeek Harness 客户端 / 宿主。算策运行在嵌入式 DSH 内核上，不能直接加载带客户端 UI 的社区组合包；可以复制命令到自己的 DSH 安装，或让算策按这个插件的思路写一个算策单文件插件。</p>
      <div class="pModalActs">${p.url ? `<a class="pBtn" href="${esc(p.url)}" target="_blank" rel="noopener noreferrer">打开仓库 ${icon('external-link', 14)}</a>` : ''}<button class="pBtn primary" data-do="marketAskPicked">${icon('sparkles', 15)}让算策实现类似能力</button></div>
    </div>`
  }
  function drawPanel() {
    document.body.classList.remove('canvasOpen', 'focusWriting', 'menuopen')
    const isMemory = panel === 'memory'
    const title = panel === 'plugins' ? '插件管理' : isMemory ? '记忆系统' : '插件市场'
    document.title = title + ' · 算策'
    history.replaceState(null, '', '#' + panel)
    const scrollTop = $('.railBody')?.scrollTop || 0
    const topMeta = isMemory
      ? `<span class="pTopCount">${icon('brain', 15)}${esc(memoryUI?.topBadge?.() || '记忆系统')}</span>`
      : `<span class="pTopCount">${icon('plug', 15)}${displayPlugins().length} 个插件</span>`
    const content = panel === 'plugins' ? pluginsPanel() : isMemory ? memoryUI?.panelHTML?.() || '' : marketPanel()
    root.innerHTML = `<div class="shade" data-do="collapse"></div>${side()}<div class="desk"><div class="chatPane panelPane"><div class="cTop">
      ${ic('collapse', 'panel-left', '打开侧栏')}
      <button class="model pBack" data-do="panelBack">${icon('arrow-left', 16)}返回对话</button>
      <div class="chatTitle">${title}</div>
      <div class="topRight">${get().preview ? btn(get().space === 'demo' ? '示例空间' : '个人空间', 'switch', 'layers', 'space') : ''}${topMeta}</div>
    </div><div class="surface" id="surface"><div class="pPage${isMemory ? ' memPage' : ''}">${content}</div></div></div></div>`
    $('.railBody').scrollTop = scrollTop
    if (isMemory) memoryUI?.applyFocus?.($('#surface'))
  }
  function pluginInstallDialog() {
    const template = `import { defineTool } from '@deepseek-ai/dsh-tools'

export default {
  name: 'my-plugin',
  inject: ['tools'],
  apply(ctx) {
    ctx.tools.register(defineTool({
      name: 'my_tool',
      description: '工具说明',
      parameters: { input: { type: 'json', required: true, description: '参数对象' } },
      output: { schema: { type: 'json' }, render: (_a, v) => [{ type: 'text', text: typeof v === 'string' ? v : JSON.stringify(v) }] },
      async execute(args) { return { ok: true, input: args.input || {} } },
    }))
  },
}
`
    pop('安装自定义插件', `<p class="hint">安装单文件 ESM DSH 插件（导出 default 的 Cordis 插件对象）。同名插件会替换旧版本；加载失败会保留旧版本并返回错误。</p><div class="pForm"><label>插件名（kebab-case）<input id="pluginName" value="my-plugin" maxlength="64" spellcheck="false" autocomplete="off"></label><label>插件源码<textarea id="pluginCode" rows="16" spellcheck="false">${esc(template)}</textarea></label></div><div class="pModalActs"><button class="pBtn primary" data-do="pluginInstall">${icon('check', 16)}安装并加载</button><button class="pBtn" data-action="dismiss">取消</button></div>`, true)
  }
  function suggestions() {
    return `<div class="sampleTitle"><span>从业务场景开始</span>${cmd('shift', '换一组', 'refresh-cw')}</div><div class="starters">${recipes
      .slice(offer, offer + 3)
      .map(
        (
          [ext, cat, title],
          n,
        ) => `<button data-do="recipe" data-val="${offer + n}" class="recipe rec-${ext}">
    <div class="miniArt">${art(ext, title)}</div><div class="sampleCaption"><span>${esc(title)}</span>${icon('arrow-up-right', 15)}</div></button>`,
      )
      .join('')}</div>`
  }
  function art(ext, title) {
    const mark = ext === 'pptx' ? 'P' : ext === 'docx' ? 'W' : 'X'
    return `<div class="fileMock ${ext}"><div class="sheetHeader">${esc(title)}</div>${ext === 'pptx' ? '<div class="wedge"><i></i><i></i><i></i></div><hr><hr>' : ext === 'docx' ? '<hr><hr><hr><div class="mockChart"><b></b><b></b><b></b><b></b><b></b></div>' : '<div class="mockGrid"></div>'}</div><b class="officeMark">${mark}</b><small>${ext.toUpperCase()}</small>`
  }
  function composer() {
    return `<div id="compose">${mode === 'ultra' ? `<div class="ultraBanner"><span class="ultraBadge">${icon('infinity', 14)}ULTRA</span><div><strong>Ultra 长程模式</strong><small>不限模型步数、工具调用与联网检索次数 · 60% 自动压缩上下文 · 适合多阶段研究与交付</small></div></div>` : ''}<div id="chips"></div><textarea id="prompt" rows="1" placeholder="输入需求，@ 引用产品，/ 选择技能" aria-label="发送消息"></textarea>
   <div class="composeRow">${ic('add', 'plus', '上传文件或关联资料')}${cmd('mode', modes[mode][0], modes[mode][2], '', 'modePick' + (mode === 'ultra' ? ' ultraMode' : ''))}${cmd('thinking', thinkingLevels[thinking][0], thinkingLevels[thinking][2], '', 'modePick thinkingPick')}${cmd('web', '联网', 'globe', '', 'webPick' + (web ? ' has' : ''))}${ic('skills', 'blocks', '选择技能')}<span class="spacer"></span>${ic('expand', 'maximize-2', '展开输入框')}<div id="sendButtons"></div></div>
   <div id="slash" hidden></div><input id="files" type="file" hidden multiple accept=".pdf,.docx,.xlsx,.pptx,.md,.txt,.csv,.tsv,.json"></div>`
  }
  function draw({
    keepMenu = false,
    scrollTop = $('.railBody')?.scrollTop || 0,
    threadScrollTop = $('#threadList')?.scrollTop || 0,
  } = {}) {
    if (!visible) return
    if (panel) return drawPanel()
    if (!keepMenu) document.body.classList.remove('menuopen')
    document.body.classList.toggle('canvasOpen', !!doc)
    document.body.classList.toggle('focusWriting', focusMode)
    document.title = (thread?.title || doc?.title || '新对话') + ' · 算策'
    history.replaceState(null, '', thread ? '#c/' + thread.id : doc?.id ? '#d/' + doc.id : '#chat')
    const welcome = !thread && !doc
    root.innerHTML = `<div class="shade" data-do="collapse"></div>${side()}
    <div class="desk"><div class="chatPane ${welcome ? 'greet' : ''}"><div class="cTop">
     ${ic('collapse', 'panel-left', '打开侧栏')}<button class="model" data-do="mode">${esc(get().model || '配置模型')} ${icon('chevron-down', 15)}</button>
     <div class="chatTitle">${esc(thread?.title || '')}</div><div class="topRight">${get().preview ? btn(get().space === 'demo' ? '示例空间' : '个人空间', 'switch', 'layers', 'space') : ''}${thread ? ic('threadOptions', 'ellipsis', '对话操作', thread.id) : ''}${ic('toggleDoc', 'panel-right', '打开文档画布')}</div></div>
     <div class="surface" id="surface">
     ${
       welcome
         ? `<div class="welcome"><div class="greetMark">${logo(48)}</div><h1>今天想推进什么工作？</h1>${composer()}<div class="sceneRow">${scenarios.map(([title, i], n) => cmd('scene', title, i, n, 'scene')).join('')}</div><div id="suggestions">${suggestions()}</div></div>`
         : `<div class="flow" id="flow">${thread ? thread.messages.map(messageHTML).join('') + threadBillHTML(thread) : '<div class="canvasHey">' + logo(36) + '<h2>一起完善这份文档</h2><p>可以选中右侧原文，告诉我保留什么、修改什么。</p>' + cmd('prefill', '检查事实与引用', 'scan-text', '检查当前稿件的结论、数据、引用和缺失条件。请先列出具体问题，不要直接改稿。') + cmd('prefill', '改成客户版', 'pencil-line', '保留已核实的事实和证据，去掉内部策略、价格底线和个人信息，另存为客户版。') + '</div>'}</div>`
     }</div>
     ${!welcome ? `<div class="bottomCompose">${composer()}</div>` : ''}
     <div class="footnote">${get().model ? '使用 DeepSeek Harness · 重要参数与商务承诺请核对原文' : '尚未配置模型 · 可先使用产品工具和画布'}</div></div>
     ${doc ? '<section class="canvas" id="canvas"></section>' : ''}</div>`
    $('.railBody').scrollTop = scrollTop
    $('#threadList').scrollTop = threadScrollTop
    if (doc) renderCanvas()
    updateComposer()
    $('#prompt').value = text
    autoGrow()
    if (!welcome) bottom()
  }
  function bottom() {
    const s = $('#surface')
    if (s) s.scrollTop = s.scrollHeight
  }
  function updateComposer() {
    if (!$('#prompt')) return
    const chip = (label, k, id = '') => cmd(k, label, 'x', id, 'pill')
    $('#chips').innerHTML =
      (branch ? chip('修改后新建分支', 'cancelBranch') : '') +
      (deal ? chip(record('deals', deal)?.title || '已关联商机', 'unlink') : '') +
      (skill ? chip(skillTitle(), 'unskill') : '') +
      (format ? chip(formats[format], 'unformat') : '') +
      (selected ? chip('引用 · ' + selected.slice(0, 28), 'unselect') : '') +
      files.map((f) => chip(f.name, 'dropFile', f.id)).join('') +
      (pending ? '<small>正在读取文件…</small>' : '')
    $('#compose .modePick').innerHTML =
      icon(modes[mode][2], 17) + modes[mode][0] + icon('chevron-down', 13)
    const tOption = thinkingOption()
    $('#compose .thinkingPick').innerHTML =
      icon(tOption[2], 17) + tOption[0] + icon('chevron-down', 13)
    $('#compose .webPick').classList.toggle('has', web)
    const running = thread?.running
    $('#sendButtons').innerHTML =
      (running ? ic('stop', 'square', '停止生成') : '') +
      (!running || text.trim()
        ? cmd(
            'send',
            '',
            running ? 'corner-down-left' : 'arrow-up',
            '',
            'goSend',
            running ? '追加指令' : '发送消息',
          )
        : '')
    const b = $('.goSend')
    if (b) b.disabled = !!pending || sendBusy || !text.trim()
    $('#prompt').placeholder = running
      ? '补充要求，按 Enter 追加到当前任务…'
      : thread
        ? '继续追问，或要求我修改…'
        : doc
          ? '希望我怎么修改这份文稿？'
          : '输入需求，@ 引用产品，/ 选择技能'
  }
  function formatM(n) {
    const v = (Number(n) || 0) / 1e6
    if (!v) return '0M'
    return (v >= 100 ? v.toFixed(1) : v >= 1 ? v.toFixed(2) : v.toFixed(3)) + 'M'
  }
  function formatCNY(n) {
    const v = Number(n)
    if (!Number.isFinite(v)) return '—'
    return v < 0.01 ? v.toFixed(4) : v.toFixed(2)
  }
  function billHTML(m) {
    const b = m?.billing
    if (!b || !b.totalTokens) return ''
    const cost = b.priced && b.costCNY != null ? '¥' + formatCNY(b.costCNY) : '未配置官方单价'
    const compaction = b.compactionRequests > 0 ? ` · 压缩 ${b.compactionRequests} 次` : ''
    const period = b.peakRequests && b.offpeakRequests ? '含高峰/空闲时段' : b.peakRequests ? '高峰时段' : b.offpeakRequests ? '空闲时段' : ''
    return `<details class="billRow"><summary><span class="billLead">${icon('receipt-text', 15)}<span>本次账单</span></span><span class="billSummary">${formatM(b.totalTokens)} tokens · ${cost}${b.compactionRequests ? ' · 压缩' + b.compactionRequests + '次' : ''}</span><span class="chev">${icon('chevron-down', 14)}</span></summary><div class="billBody"><div class="billGrid"><div><small>总 tokens</small><b>${formatM(b.totalTokens)}</b><span>${Number(b.totalTokens).toLocaleString()} tokens</span></div><div><small>估算费用</small><b>${cost}</b><span>官方标价${period ? ' · ' + period : ''}</span></div><div><small>输入</small><b>${formatM(b.inputTokens)}</b><span>缓存命中 ${formatM(b.cacheHitTokens)} / 未命中 ${formatM(b.cacheMissTokens)}</span></div><div><small>输出</small><b>${formatM(b.outputTokens)}</b><span>${b.reasoningTokens ? '其中推理 ' + formatM(b.reasoningTokens) : '含推理 tokens'}</span></div></div><p class="billNote">${b.requests || 0} 次请求${compaction} · 按 DeepSeek 官方价目（${esc(b.pricingVersion || '')}）估算，以官方账单为准。</p></div></details>`
  }
  function threadBillHTML(t) {
    if (!t || t.running) return ''
    const bills = (t.messages || []).filter((m) => m?.role === 'assistant' && m.billing?.totalTokens)
    if (!bills.length) return ''
    const sum = (key) => bills.reduce((a, m) => a + (Number(m.billing[key]) || 0), 0)
    const priced = bills.filter((m) => m.billing.priced && m.billing.costCNY != null)
    const cost = priced.length ? '¥' + formatCNY(priced.reduce((a, m) => a + Number(m.billing.costCNY || 0), 0)) : '未配置官方单价'
    const total = sum('totalTokens'), input = sum('inputTokens'), output = sum('outputTokens'), cached = sum('cacheHitTokens')
    const requests = sum('requests'), compactions = sum('compactionRequests')
    return `<details class="billRow threadBill"><summary><span class="billLead">${icon('wallet', 15)}<span>本对话累计</span></span><span class="billSummary">${formatM(total)} tokens · ${cost}</span><span class="chev">${icon('chevron-down', 14)}</span></summary><div class="billBody"><div class="billGrid"><div><small>总 tokens</small><b>${formatM(total)}</b><span>${Number(total).toLocaleString()} tokens</span></div><div><small>估算费用</small><b>${cost}</b><span>官方标价估算</span></div><div><small>输入</small><b>${formatM(input)}</b><span>缓存命中 ${formatM(cached)}</span></div><div><small>输出</small><b>${formatM(output)}</b><span>${requests} 次请求${compactions ? ' · 压缩 ' + compactions + ' 次' : ''}</span></div></div><p class="billNote">累计本对话全部已计费请求；上下文自动压缩产生的请求也已计入。</p></div></details>`
  }
  function messageHTML(m, i) {
    if (m.role === 'user')
      return `<section class="userBubble" data-mid="${m.id}">${(m.files || []).map((f) => `<small>${icon('paperclip', 14)} ${esc(f.name)}</small>`).join('')}<div>${esc(m.text)}</div><div class="msgActs">${ic('copy', 'copy', '复制', m.id)}${ic('revise', 'pencil-line', '编辑并新建分支', m.id)}</div></section>`
    return `<section class="answer" data-mid="${m.id}"><div class="byline">${logo(23)}算策 <small>${esc(m.model)}</small></div>${answer(m, i)}</section>`
  }
  function compactionHTML(m) {
    return (m.compactions || [])
      .map((c) => {
        const saved = Number(c.measuredSavedTokens ?? c.savedTokens) || 0
        return `<details class="compactRow"><summary><span class="compactLead">${icon('archive-restore', 15)}<span>上下文已自动压缩</span></span><span class="compactMeta">${saved ? '释放约 ' + formatM(saved) + ' tokens' : '已摘要较早历史'}</span><span class="chev">${icon('chevron-down', 14)}</span></summary><div class="compactBody">上下文达到 ${esc(c.threshold || '60%')} 阈值后，较早的对话已自动压缩为检查点，近期对话和工具调用保持完整；压缩请求产生的 token 与费用已计入本次账单。</div></details>`
      })
      .join('')
  }
  function memoryRefsHTML(refs) {
    if (!Array.isArray(refs) || !refs.length) return ''
    const groups = new Map()
    for (const r of refs) {
      if (!r || typeof r !== 'object') continue
      const action = String(r.action || 'recalled')
      if (!groups.has(action)) groups.set(action, [])
      groups.get(action).push(r)
    }
    const rank = (a) => {
      const i = memoryActionOrder.indexOf(a)
      return i < 0 ? 99 : i
    }
    const chips = [...groups.entries()]
      .sort((a, b) => rank(a[0]) - rank(b[0]))
      .flatMap(([action, list]) =>
        list.map((r) => {
          const ref = { kind: r.kind || 'runtime', id: r.id || '', title: r.title || '', spaceId: r.spaceId || '' }
          const label = memoryActionLabels[action] || action || '召回'
          const kindLabel = memoryKindLabels[r.kind] || '记忆'
          const title = r.title || kindLabel
          const cls = /^[a-z_-]+$/i.test(action) ? action : 'recalled'
          return `<button type="button" class="memRefChip act-${esc(cls)}" data-do="openMemoryRef" data-val="${esc(JSON.stringify(ref))}" title="${esc(label + ' · ' + kindLabel + '：' + title)}"><em>${esc(label)}</em><span>${esc(title)}</span></button>`
        }),
      )
      .join('')
    if (!chips) return ''
    return `<div class="memRefs" aria-label="本回合记忆"><span class="memRefsHead">${icon('brain', 14)}本回合记忆</span><div class="memRefsChips">${chips}</div></div>`
  }
  function answer(m, i) {
    const active = thread.running && i === thread.messages.length - 1
    const input = m.tokens?.input || 0,
      output = m.tokens?.output || 0,
      cached = m.tokens?.cached || 0,
      reasoningTokens = m.tokens?.reasoning || 0
    const acts = `<div class="msgActs">${ic('saveMemory', 'brain', '存入记忆', m.id)}${ic('copy', 'copy', '复制回答', m.id)}${ic('retry', 'refresh-cw', '重新生成分支', m.id)}${ic('turnDoc', 'file-pen-line', '将回答放入画布', m.id)}${ic('more', 'arrow-right', '继续回答', m.id)}${input || output ? `<small title="统计各次模型请求，输入包含历史上下文；缓存命中仍计入输入，并非全部按未缓存价格计费">${m.calls || 0} 次请求 · 输入 ${input.toLocaleString()} · 缓存 ${cached.toLocaleString()} · 输出 ${output.toLocaleString()}${reasoningTokens ? '（其中推理 ' + reasoningTokens.toLocaleString() + '）' : ''}</small>` : ''}</div>`
    const thoughts = (m.reasonings || [])
      .map((r) => {
        const text = reasoningText(r.text)
        if (!text.trim()) return ''
        const running = !!active && !r.done
        const preview = reasoningPreview(text, running)
        return `<details class="thinkRow${running ? ' running' : ''}" data-reasoning="${esc(r.id || '')}"><summary><span class="thinkLead">${icon('brain', 15)}<span>思考</span></span>${preview ? `<span class="thinkDot" aria-hidden="true"></span><span class="thinkPreview">${esc(preview)}</span>` : ''}<span class="chev">${icon('chevron-down', 14)}</span></summary><div class="thinkBody">${md(text)}</div></details>`
      })
      .join('')
    const steps = m.steps?.length
      ? `<details class="trace" data-progress ${active ? 'open' : ''}><summary>${icon('activity', 15)} 研究与执行过程 · ${m.steps.filter((x) => x.ok === true).length}/${m.steps.length} 成功</summary>${m.steps.map((x) => `<details><summary>${icon(x.ok === false ? 'circle-alert' : x.ok ? 'circle-check' : 'loader-circle', 14)} ${esc(x.title)}${x.detail ? ' · ' + esc(x.detail) : ''} ${x.ms != null ? (x.ms / 1000).toFixed(1) + 's' : ''}</summary>${x.results?.length ? x.results.filter((r) => /^https:\/\//i.test(r.url)).map((r) => `<div class="traceResult"><a href="${esc(r.url)}" target="_blank" rel="noopener noreferrer">${esc(r.title || r.url)} ${icon('arrow-up-right', 12)}</a><small>${esc(r.snippet || new URL(r.url).hostname)}</small></div>`).join('') : `<pre>${esc(x.preview || '正在执行')}</pre>`}</details>`).join('')}</details>`
      : ''
    const p = m.proposal
    return (
      (m.plan ? `<div class="planBox">${esc(m.plan)}</div>` : '') +
      compactionHTML(m) +
      thoughts +
      steps +
      (m.extensions || []).map((d) =>
        `<div class="suggest"><details><summary>${d.kind === 'skill' ? '技能草稿' : '插件源码'} · ${esc(d.name)}</summary><p>${esc(d.description || '')}</p><pre>${esc(d.body)}</pre></details>${
          d.kind === 'plugin' ? cmd('downloadPlugin', '下载源码', 'download', d.id, 'pick') +
            (d.installed ? '<small>已安装 · ' + esc(d.installed) + '</small>' :
              !active && get().space === 'real' ? cmd('installPlugin', '确认安装插件', 'check', d.id, 'primary') : '') :
            d.installed ? '<small>已保存 · /' + esc(d.installed) + '</small>' :
              !active && get().space === 'real' ? cmd('installSkill', '确认保存技能', 'check', d.id, 'primary') : ''
        }</div>`).join('') +
      (m.steering || []).map((v) => `<blockquote>已追加 · ${esc(v)}</blockquote>`).join('') +
      `<article class="reply">${md(m.text)}</article>` +
      (m.refs || [])
        .map(
          (x, n) =>
            `<a class="cite" target="_blank" rel="noopener noreferrer" href="${esc(x.url)}">${n + 1}　${esc(x.title)} ${icon('arrow-up-right', 13)}</a>`,
        )
        .join('') +
      (m.docs || [])
        .map((d) =>
          cmd(
            'file',
            d.title + ' · v' + d.version,
            fileIcons[d.format],
            d.id + '@' + d.version,
            'artifact',
          ),
        )
        .join('') +
      (p
        ? `<div class="suggest"><b>${p.applied ? '已记录' : '建议跟进'}</b><p>${esc(p.due + '　' + p.owner + '　' + (get().stages[p.stage]?.name || ''))}</p>${esc(p.next)}<p>${esc(p.log)}</p>${!p.applied && !thread.running ? cmd('apply', '确认更新商机', 'check', m.id, 'primary') : ''}</div>`
        : '') +
      memoryRefsHTML(m.memoryRefs) +
      (m.error ? `<p class="errorMsg">${esc(m.error)}</p>` : '') +
      (!active && m.tokens?.lastInput >= 40000 ? '<small class="runState">最近一次请求的上下文已很长。换话题时建议新建对话，减少重复携带的资料。</small>' : '') +
      (active
        ? `<div class="runState"><i></i> ${esc(m.status || '正在处理')}</div>`
        : (m.stopped ? '<small>已停止生成</small>' : '') + acts + billHTML(m))
    )
  }

  function autoGrow() {
    const input = $('#prompt')
    if (!input) return
    input.style.height = 'auto'
    input.style.height =
      Math.min(
        input.scrollHeight + 3,
        $('#compose').classList.contains('big') ? innerHeight * 0.42 : 210,
      ) + 'px'
    const slash = $('#slash')
    const lookup = text.match(/[@＠]([^@＠\n]{0,48})$/)
    if (lookup) {
      slash.hidden = false
      slash.innerHTML =
        searchProducts(get().products, lookup[1])
          .slice(0, 8)
          .map((p) =>
            cmd(
              'mention',
              p.name + '　· ' + p.kind + ' · ' + (p.platform || statusText[p.status]),
              'boxes',
              p.id,
              'pick',
            ),
          )
          .join('') || '<small>未匹配型号，继续输入或按 Esc 退出</small>'
      return
    }
    slash.hidden = !/^\/[^ \n]*$/.test(text)
    if (!slash.hidden)
      slash.innerHTML =
        availableSkills()
          .filter((s) => ('/' + s.name + s.title).includes(text.slice(1)))
          .map((s) => cmd('slash', s.title + '　/' + s.name, 'blocks', s.name, 'pick'))
          .join('') || '<small>没有匹配的技能</small>'
  }
  function pushText(v) {
    text = v
    $('#prompt').value = text
    autoGrow()
    updateComposer()
    $('#prompt').focus()
  }
  function refreshAnswer() {
    if (!thread || !$('#flow')) return
    const m = thread.messages.at(-1),
      node = $('[data-mid="' + m.id + '"]')
    if (!node) return
    const container = $('#surface'),
      near = container.scrollHeight - container.scrollTop - container.clientHeight < 135
    const opened = Array.from(node.querySelectorAll('details')).map((x) => x.open)
    node.innerHTML =
      `<div class="byline">${logo(23)}算策 <small>${esc(m.model)}</small></div>` +
      answer(m, thread.messages.length - 1)
    node.querySelectorAll('details').forEach((x, i) => { if (i < opened.length) x.open = opened[i] })
    if (near) bottom()
  }
  async function watch(id) {
    watcher?.abort()
    const ctrl = new AbortController()
    watcher = ctrl
    let delay = null
    const paint = () => {
      if (!delay)
        delay = setTimeout(() => {
          delay = null
          if (!ctrl.signal.aborted) refreshAnswer()
        }, 80)
    }
    try {
      const res = await fetch('./api/studio/watch/' + id, {
        headers: { 'X-Space': localStorage.getItem('schub.space') || 'demo' },
        signal: ctrl.signal,
      })
      if (res.status === 401) return login()
      if (!res.ok) throw Error()
      let buf = ''
      const reader = res.body.pipeThrough(new TextDecoderStream()).getReader()
      while (!ctrl.signal.aborted) {
        const { value, done } = await reader.read()
        if (done) break
        buf += value
        const packets = buf.split('\n\n')
        buf = packets.pop()
        for (const p of packets) {
          if (!p.startsWith('data: ')) continue
          const { type, v } = JSON.parse(p.slice(6))
          if (ctrl.signal.aborted) return
          if (type === 'state' || type === 'done') {
            thread = v
            const final = type === 'done'
            if (final) {
              await refresh()
              if (ctrl.signal.aborted) return
              if (thread.doc && !dirty) {
                doc = record('docs', thread.doc) || null
                edit = false
                selected = ''
              }
              rows = await route('list')
            }
            if (ctrl.signal.aborted) return
            const focused = document.activeElement?.id === 'prompt',
              position = $('#surface')?.scrollTop || 0
            const near =
              !$('#flow') || $('#surface').scrollHeight - position - $('#surface').clientHeight < 140
            if (dirty && doc && $('#bodyText')) doc.body = $('#bodyText').value
            draw()
            if (!near) $('#surface').scrollTop = position
            if (focused) $('#prompt').focus()
            if (final) return
          } else {
            const m = thread.messages.at(-1)
            if (type === 'text') m.text += v
            if (type === 'reasoning') {
              const list = (m.reasonings ??= [])
              let r = list.find((x) => x.id === v.id)
              if (!r) {
                r = { id: v.id, step: v.step, text: '', done: false, created: new Date().toISOString() }
                list.push(r)
              }
              r.text += v.text || ''
            }
            if (type === 'reasoningDone') {
              for (const r of m.reasonings || []) if (r.step === v.step) r.done = true
            }
            if (type === 'meta') Object.assign(m, v)
            paint()
          }
        }
      }
      if (!ctrl.signal.aborted) throw Error()
    } catch {
      if (!ctrl.signal.aborted) {
        say('正在重新连接，任务会在后台继续')
        setTimeout(() => {
          if (!ctrl.signal.aborted && visible) watch(id)
        }, 2600)
      }
    } finally {
      clearTimeout(delay)
    }
  }
  async function send() {
    if (sendBusy || pending || !text.trim()) return
    if (!get().model) {
      pop(
        '先连接模型',
        `<p>填写模型 ID 和 Key 后即可开始对话。资料库、产品配置和文档画布可直接使用。</p>${btn('配置模型', 'provider', 'settings', 'primary')}`,
      )
      return
    }
    sendBusy = true
    updateComposer()
    try {
      if (thread?.running) {
        await route('command', { id: thread.id, action: 'steer', value: text })
        sessionStorage.removeItem(draftKey())
        pushText('')
        return
      }
      if (doc && (dirty || !doc.id)) {
        if (!doc.body.trim()) {
          doc = null
          dirty = false
        } else await saveDoc()
      }
      const q = selected ? text + '\n\n画布中选中的原文：\n' + selected : text
      const out = await route('run', {
        id: thread?.id,
        branch,
        mode,
        thinking,
        skill,
        format,
        deal,
        web,
        doc: doc?.id || '',
        files: files.map((f) => f.id),
        text: q,
      })
      sessionStorage.removeItem(draftKey())
      files = []
      branch = ''
      text = ''
      selected = ''
      format = ''
      edit = false
      await open({ id: out.id })
    } finally {
      sendBusy = false
      updateComposer()
    }
  }
  async function previewSlides(node) {
    const { title, body } = doc
    const pages = await route('slides', { body })
    if (!node.isConnected) return
    const para = (t) => '<div>' + esc(t) + '</div>'
    node.innerHTML =
      '<section class="slidePage coverPage"><small>算策　 /　 COMPUTING</small><h1>' +
      esc(title) +
      '</h1><div class="orb"></div></section>' +
      pages
        .map((p, i) => {
          let table = ''
          if (p.style === 'bars') {
            const rows = p.table.slice(1),
              max = Math.max(...rows.map((r) => Number(r[1])))
            table =
              '<b>' +
              esc(p.table[0][1]) +
              '</b>' +
              rows
                .map(
                  (r) =>
                    '<div class="barChart"><span>' +
                    esc(r[0]) +
                    '</span><i style="width:' +
                    (Number(r[1]) / max) * 56 +
                    '%"></i>' +
                    esc(r[1]) +
                    '</div>',
                )
                .join('')
          } else if (p.table)
            table =
              '<table>' +
              p.table
                .map(
                  (r, i) =>
                    '<tr>' +
                    r.map((c) => (i ? '<td>' + esc(c) + '</td>' : '<th>' + esc(c) + '</th>')).join('') +
                    '</tr>',
                )
                .join('') +
              '</table>'
          return (
            '<section class="slidePage"><small>' +
            esc(title) +
            '</small><h2>' +
            esc(p.heading) +
            '</h2><div class="sv ' +
            p.style +
            '">' +
            p.lines.map(para).join('') +
            '</div>' +
            table +
            '<footer>' +
            String(i + 1).padStart(2, '0') +
            ' / ' +
            pages.length +
            '</footer></section>' +
            (p.notes.length
              ? '<details><summary>讲者备注</summary>' + esc(p.notes.join(' ')) + '</details>'
              : '')
          )
        })
        .join('')
  }
  function renderCanvas() {
    if (!$('#canvas') || !doc) return
    const type = docType(doc)
    $('#canvas').innerHTML =
      `<div class="cvTop">${ic('focus', focusMode ? 'minimize-2' : 'maximize-2', '切换全宽画布')}<span class="spacer"></span>${cmd('docMode', edit ? '预览' : '编辑', edit ? 'book-open' : 'pencil-line')}${ic('versions', 'history', '版本与恢复')}${ic('save', 'save', '保存版本')}${cmd('download', '导出', 'download', '', 'solid')}${ic('closeDoc', 'x', '收起画布')}</div>
  <div class="docLine">${icon(fileIcons[type] || 'file-text', 20)}<input id="docTitle" maxlength="160" value="${esc(doc.title)}" aria-label="文档名">${type === 'pptx' && !edit ? cmd('slideMode', slideMode ? '正文' : '放映', slideMode ? 'align-left' : 'presentation') : ''}<span id="saveFlag">${dirty ? '未保存' : 'v' + (doc.version || 1)}</span></div>
  <div class="cvBody">${!edit && type === 'pptx' && slideMode ? '<div id="paper" class="slides">正在排版…</div>' : edit ? `<textarea id="bodyText" placeholder="在这里写正文，输入 ## 作为章节或幻灯片标题">${esc(doc.body)}</textarea>` : `<article id="paper"><span>${formats[type]}　/　工作稿</span><h1>${esc(doc.title)}</h1>${md(doc.body)}</article>`}</div>
  <div class="cvBar">${cmd('quote', '选段改写', 'wand-sparkles')}${cmd('audit', '检查文稿', 'list-checks')}<span class="spacer"></span>${doc.id && !doc.shared && get().gateway && get().user ? cmd('publishDoc', isDocShared(doc) ? '更新共享' : '发布共享', 'share-2', '', '', isDocShared(doc) ? '更新共享文档库中的版本' : '发布到共享文档库，其他租户可见') : ''}${ic('linkDoc', 'briefcase-business', '关联商机')}${ic('cloneDoc', 'copy', '另存一份')}${doc.id ? btn('', 'remove', 'trash-2', 'bare', 'docs/' + doc.id) : ''}</div>`
    if ($('#paper.slides')) handle(() => previewSlides($('#paper.slides')))
  }
  async function saveDoc() {
    if (!doc || thread?.running) return say('生成期间请等本轮结束后保存')
    if (!dirty && doc.id) return
    const saved = await api('save/docs', { ...doc, deal: doc.deal || deal || '' })
    doc = saved
    dirty = false
    if (thread?.id && thread.doc !== doc.id) {
      await route('doc', { id: thread.id, doc: doc.id })
      thread.doc = doc.id
    }
    await refresh()
    renderCanvas()
    say('已保存 v' + doc.version)
  }
  async function canvasFor(d) {
    if (blocked()) return
    close()
    doc = { ...d, format: docType(d), body: d.body || '', title: d.title || '新建文档' }
    dirty = !doc.id
    edit = !doc.id
    selected = ''
    draw()
  }
  function popup(to) {
    if (to === 'mode')
      return pop(
        '工作方式',
        Object.entries(modes)
          .map(
            ([id, [title, desc, i]]) =>
              `<button class="pick${id === 'ultra' ? ' ultraPick' : ''}" data-do="chooseMode" data-val="${id}">${icon(i)}<div>${title}${id === 'ultra' ? ' <span class="ultraTag">LONG-HORIZON</span>' : ''}<small>${desc}</small></div>${mode === id ? icon('check') : ''}</button>`,
          )
          .join('') +
          `<p class="hint">当前模型　${esc(get().model || '未配置')}　${btn('配置模型', 'provider', 'settings', 'textbtn')}</p>`,
      )
    if (to === 'thinking') {
      const allowed = acceptedThinking()
      const entries = Object.entries(thinkingLevels).filter(([id]) => allowed.includes(id))
      const shown = entries.length ? entries : [['standard', thinkingLevels.standard]]
      return pop(
        '思考强度',
        shown
          .map(
            ([id, [title, desc, i]]) =>
              `<button class="pick" data-do="chooseThinking" data-val="${id}">${icon(i)}<div>${title}<small>${desc}</small></div>${thinking === id ? icon('check') : ''}</button>`,
          )
          .join('') +
          `<p class="hint">${allowed.length ? '当前模型接受档位：' + allowed.map((id) => (thinkingLevels[id] || [id])[0]).join(' / ') + '。' : '当前模型未配置思考档位参数，仅通过指令调整分析深度。'}关闭会禁用官方接口的思考开关；各档位请求参数可在模型高级配置中修改。</p>`,
      )
    }
    if (to === 'add')
      return pop(
        '添加到对话',
        cmd('upload', '上传文件', 'paperclip', '', 'pick') +
          cmd('mentionStart', '引用产品型号', 'boxes', '', 'pick') +
          cmd('pickDoc', '引用已有文档', 'file-text', '', 'pick') +
          cmd('dealPick', '关联商机', 'briefcase-business', '', 'pick') +
          cmd('sourcePick', '引用资料摘录', 'book-open', '', 'pick') +
          cmd('format', '指定交付格式', 'presentation', '', 'pick') +
          '<p class="hint">支持 PDF、DOCX、PPTX、XLSX、CSV 与纯文本，每份最多 12 MB。上传后由本站解析，发送时模型可读取该对话的附件和已关联内容，请先脱敏。</p>',
      )
    if (to === 'toolbox')
      return pop(
        '产品与业务工具',
        [
          ['size', '产品配置', 'cpu'],
          ['compare', '竞品分析', 'git-compare'],
          ['tech', '技术详解', 'book-open'],
          ['products', '产品库', 'boxes'],
          ['home', '业务概览', 'layout-dashboard'],
          ['skills', '技能管理', 'blocks'],
        ]
          .map(([k, t, i]) => cmd('nav', t, i, k, 'pick'))
          .join(''),
      )
    if (to === 'skills')
      return pop(
        '技能与工作流',
        availableSkills()
          .map(
            (s) =>
              `<button class="pick" data-do="chooseSkill" data-val="${esc(s.name)}">${icon('blocks')}<div>${esc(s.title)}<small>${esc(s.description)}</small></div></button>`,
          )
          .join(''),
      )
    if (to === 'pickDoc' || to === 'toggleDoc')
      return pop(
        '文档画布',
        cmd('blank', '新建空白文档', 'square-pen', '', 'pick') +
          get()
            .docs.map((d) => cmd('file', d.title, fileIcons[docType(d)], d.id, 'pick'))
            .join(''),
      )
    if (to === 'dealPick' || to === 'linkDoc')
      return pop(
        '关联商机',
        get()
          .deals.map((d) =>
            cmd(
              to === 'dealPick' ? 'selectDeal' : 'bindDoc',
              d.title + ' · ' + d.customer,
              'briefcase-business',
              d.id,
              'pick',
            ),
          )
          .join('') || btn('新建商机', 'deal', 'plus', 'primary'),
      )
    if (to === 'sourcePick')
      return pop(
        '选择资料摘录',
        get()
          .sources.map((d) => cmd('cite', d.title, 'book-open', d.id, 'pick'))
          .join('') || cmd('nav', '到资料库收录原文', 'library-big', 'sources', 'pick'),
      )
    if (to === 'format')
      return pop(
        '交付格式',
        Object.entries(formats)
          .map(([id, title]) => cmd('chooseFormat', title, fileIcons[id], id, 'pick'))
          .join(''),
      )
    if (to === 'download')
      return pop(
        '导出当前版本',
        `<label>演示与表格配色<select id="theme">${options(
          [
            ['jade', '松绿'],
            ['ink', '深蓝'],
            ['red', '商务红'],
          ],
          theme,
        )}</select></label>` +
          Object.entries(formats)
            .map(([id, title]) => cmd('export', title + '　.' + id, fileIcons[id], id, 'pick'))
            .join('') +
          cmd('print', '打印 / 另存 PDF', 'printer', '', 'pick') +
          '<p class="hint">导出使用当前正文。PPT 以二级标题分页，Excel 提取表格并分工作表。导出前请检查自动排版与数字。</p>',
      )
    if (to === 'search') {
      pop(
        '搜索对话',
        `<input type="search" placeholder="搜索对话标题或消息内容…" id="chatSearch" autofocus><div id="chatHits">${historyList()}</div>`,
      )
      return
    }
  }
  async function upload(list) {
    if (!list.length) return
    for (const file of list) {
      if (files.length >= 8 || file.size > 12 * 1024 * 1024) {
        say('最多 8 个附件，每个不超过 12 MB')
        break
      }
      pending++
      updateComposer()
      try {
        const base64 = await new Promise((resolve, reject) => {
          const r = new FileReader()
          r.onload = () => resolve(r.result.split(',')[1])
          r.onerror = reject
          r.readAsDataURL(file)
        })
        const f = await route('file', { name: file.name, base64 })
        files.push(f)
        say(
          f.name +
            ' · 已提取 ' +
            f.count +
            ' 字符' +
            (f.limited ? '（PDF 最多前 100 页，长文件有截取）' : ''),
        )
      } finally {
        pending--
        updateComposer()
      }
    }
  }

  const memoryHost = {
    pop,
    close,
    redraw: () => draw({ keepMenu: true }),
    skillsChanged() {
      if (skill && !availableSkills().some((s) => s.name === skill)) skill = ''
      updateComposer()
    },
    async afterSaveTurn() {
      try {
        await refresh()
      } catch {}
      if (!thread?.id) return
      if (thread.running) {
        if (!panel) draw({ keepMenu: true })
        return
      }
      try {
        const t = await route('thread/' + thread.id)
        if (t?.id === thread.id) thread = t
      } catch {}
      if (!panel) draw({ keepMenu: true })
      else if (panel === 'memory') drawPanel()
    },
  }
  async function event(k, id, el) {
    if (memoryUI?.isAction?.(k)) return memoryUI.handleEvent(k, id, el, memoryHost)
    const m = thread?.messages.find((x) => x.id === id)
    const r = rows.find((x) => x.id === id)
    const command = (action, value, tid = id) => route('command', { action, id: tid, value })
    switch (k) {
      case 'projects': {
        const deals = get().deals
        return pop(
          '项目空间',
          deals.length
            ? deals
                .map(
                  (d) =>
                    `<button class="pick" data-do="project" data-val="${d.id}">${icon('folder-open')}<div>${esc(d.title)}<small>${esc(get().stages[d.stage].name)} · ${rows.filter((x) => x.deal === d.id).length} 段对话 · ${get().docs.filter((x) => x.deal === d.id && !x.shared).length} 份文稿</small></div>${icon('chevron-right')}</button>`,
                )
                .join('')
            : '<p>在销售跟进里创建商机后，这里会按项目汇集对话、行动和文稿。</p>' +
                cmd('nav', '打开销售跟进', 'briefcase-business', 'sales', 'primary'),
        )
      }
      case 'project': {
        const d = record('deals', id)
        if (!d) return
        const chats = rows.filter((r) => r.deal === id),
          docs = get().docs.filter((x) => x.deal === id && !x.shared)
        const picks = [
          ['项目复盘', 'sales-review'],
          ['准备客户拜访', 'meeting-to-action'],
          ['技术验证计划', 'poc-design'],
          ['准备汇报', 'executive-deck'],
        ]
        return pop(
          d.title,
          `<p>${esc(d.customer)} · ${esc(get().stages[d.stage].name)} · ${esc(d.owner)}</p><div class="tip"><b>${d.done ? '已完成' : '下一步'}　${esc(d.due)}</b><br>${esc(d.next || '暂未安排')}<br>${esc(d.risk || get().stages[d.stage].gate)}</div><div class="tabs">${picks.map(([title, key]) => cmd('projectTask', title, 'plus', id + '|' + key)).join('')}</div>
        <h3>相关对话 · ${chats.length}</h3>${chats.length ? historyList('', chats) : '<small>从上方任务开始，这个项目的对话会保留在这里。</small>'}
        <h3>项目文稿 · ${docs.length}</h3>${docs.map((d) => cmd('file', d.title, fileIcons[docType(d)], d.id, 'pick')).join('') || '<small>关联商机后生成的文稿会自动汇集到这里。</small>'}`,
          true,
        )
      }
      case 'projectTask': {
        const [dealId, key] = id.split('|')
        const tasks = {
          'sales-review':
            '请基于当前商机的实际进展，按时间线复核上一轮行动，识别最可能阻塞下一个里程碑的因素，给出下一步跟进提议。',
          'meeting-to-action':
            '基于这个项目已知的信息，整理会前简报。给出五个能验证当前关键假设的客户问题、议程、会议结束前要确认的事项。',
          'poc-design':
            '为当前项目设计供客户评审的验证方案。请列出现场准备、测试用例、记录字段、验收标准和退出条件，未确认的指标保留空位。',
          'executive-deck':
            '围绕当前项目制作客户汇报，明确本次决策请求、技术选择、风险及下一步。不得写入内部销售判断与客户私人信息。',
        }
        return open({
          deal: dealId,
          skill: key,
          text: tasks[key],
          format: key === 'executive-deck' ? 'pptx' : key === 'sales-review' ? '' : 'docx',
        })
      }
      case 'nav':
        if (blocked()) return
        if (id === 'memory') return openPanel('memory')
        close()
        await refresh()
        return id === 'tech' ? explain(get().products[0].id) : navigate(id)
      case 'portal':
        if (get().portalUrl) location.href = get().portalUrl
        return
      case 'panel':
        if (blocked()) return
        close()
        return openPanel(id)
      case 'panelBack':
        close()
        return backToChat()
      case 'panelRefresh':
        await refresh()
        if (panel === 'market') await refreshMarket()
        if (panel === 'memory') {
          try {
            await memoryUI?.load(true)
          } catch (e) {
            say(e?.message || '加载记忆失败')
          }
        }
        return draw({ keepMenu: true })
      case 'openMemoryRef': {
        let ref
        try {
          ref = JSON.parse(id)
        } catch {
          return say('记忆引用格式无效')
        }
        if (blocked()) return
        close()
        return openPanel('memory', { focus: ref })
      }
      case 'saveMemory': {
        if (!thread || !m) return say('当前消息暂时无法存入记忆')
        const node = Array.from(document.querySelectorAll('[data-mid]')).find((x) => x.dataset.mid === id)
        let picked = ''
        const sel = window.getSelection()
        if (sel && !sel.isCollapsed) {
          const text = sel.toString().trim()
          if (text && (!node || (sel.anchorNode && node.contains(sel.anchorNode)))) picked = text
        }
        const lastAssistant = thread.messages.filter((x) => x.role === 'assistant' && x.text).at(-1)
        const text = (picked || m.text || lastAssistant?.text || '').trim().slice(0, 2000)
        return memoryUI?.openSaveTurn({ thread, message: m, text }, memoryHost)
      }
      case 'marketRetry':
        await refreshMarket()
        return draw({ keepMenu: true })
      case 'marketCat':
        await refreshMarket({ category: id || '', page: 1 })
        return draw({ keepMenu: true })
      case 'marketPage': {
        const page = Number(id)
        if (!Number.isFinite(page) || page < 1) return
        await refreshMarket({ page })
        draw({ keepMenu: true })
        const surface = $('#surface')
        if (surface) surface.scrollTop = 0
        return
      }
      case 'marketCopy': {
        const p = marketState?.items?.find((x) => x.name === id)
        if (!p) return
        const ok = await copyText(p.install || p.name)
        return say(ok ? '已复制安装命令' : '复制失败，请手动选择命令')
      }
      case 'marketDetail': {
        marketPicked = await api('market/plugin?name=' + encodeURIComponent(id))
        return pop('DSH Market · 插件详情', marketDetailHTML(marketPicked), true)
      }
      case 'marketCopyPicked': {
        if (!marketPicked) return
        const ok = await copyText(marketPicked.install || marketPicked.name)
        return say(ok ? '已复制安装命令' : '复制失败，请手动选择命令')
      }
      case 'marketAskPicked': {
        if (!marketPicked) return
        const p = marketPicked
        close()
        return open({
          text: `请参考 DSH Market 插件「${p.name}」（${p.url || p.npm || p.owner}）：${p.zh || p.en || ''}\n\n先分析它解决什么问题、核心能力是什么，然后为算策设计并安装一个等价的单文件 DSH 插件（先 write_plugin，再 install_plugin）。如果它的能力已经被算策现有工具覆盖，直接说明不需要安装。做好后告诉我怎么调用。`,
        })
      }
      case 'more':
        return pop(
          '更多',
          `<div class="moreMenu">
            ${cmd('panel', '插件管理', 'plug', 'plugins', 'moreItem')}
            ${cmd('dshMarketNotice', '插件市场', 'store', '', 'moreItem')}
            ${cmd('panel', '记忆系统', 'brain', 'memory', 'moreItem')}
            ${cmd('pluginCreate', '创建你的插件', 'sparkles', '', 'moreItem')}
            ${cmd('nav', '技能管理', 'blocks', 'skills', 'moreItem')}
            ${cmd('nav', '系统设置', 'settings', 'settings', 'moreItem')}
            ${cmd('shortcuts', '快捷键与帮助', 'keyboard', '', 'moreItem')}
          </div>`,
        )
      case 'shortcuts':
        return pop(
          '快捷键与帮助',
          `<div class="pHelp">
            <p><kbd>Enter</kbd> 发送消息　<kbd>Shift</kbd> + <kbd>Enter</kbd> 换行　<kbd>Esc</kbd> 停止生成</p>
            <p><kbd>Ctrl</kbd> + <kbd>Shift</kbd> + <kbd>O</kbd> 新对话　<kbd>Ctrl</kbd> + <kbd>K</kbd> 搜索对话　<kbd>Ctrl</kbd> + <kbd>S</kbd> 保存画布</p>
            <p>输入 <kbd>@</kbd> 引用产品库型号，输入 <kbd>/</kbd> 选择技能。</p>
            <p>插件管理可查看已安装插件和对话工具；插件市场为 DSH Market 社区目录（16,000+ 插件，支持搜索、分类、复制官方安装命令）；也可以在对话里让算策用 write_plugin / install_plugin 自己写插件并安装。</p>
          </div>`,
        )
      case 'pluginCreate':
        if (blocked()) return
        close()
        return open({
          text: '创建一个 DSH 插件并安装到算策：先说明它解决什么问题、注册哪些工具，然后 write_plugin 生成源码并调用 install_plugin 安装。做好后告诉我怎么调用。',
        })
      case 'pluginInstallOpen':
        return pluginInstallDialog()
      case 'pluginInstall': {
        const name = ($('#pluginName')?.value || '').trim().toLowerCase()
        const code = $('#pluginCode')?.value || ''
        if (!name || !code.trim()) return say('请填写插件名和插件源码')
        await api('plugins/install', { name, code })
        await refresh()
        close()
        say('插件已安装并加载')
        return draw({ keepMenu: true })
      }
      case 'dshMarketNotice':
        return showMarketUnavailable()
      case 'pluginRemove': {
        if (!confirm('卸载插件「' + id + '」？卸载后它注册的工具会立即从对话中移除。')) return
        await api('plugins/remove', { name: id })
        await refresh()
        say('插件已卸载')
        return draw({ keepMenu: true })
      }
      case 'logoff':
        if (blocked()) return
        if (get().gateway) {
          location.href = get().logoutUrl || '/logout'
          return
        }
        await api('logout', {})
        location.reload()
        return
      case 'collapse':
        document.body.classList.toggle(
          innerWidth < 901 || (doc && innerWidth <= 1180) ? 'menuopen' : 'tiny',
        )
        return
      case 'new':
        if (!thread) sessionStorage.removeItem(draftKey())
        return open({ text: '' })
      case 'open':
        return open({ id })
      case 'archived':
        historyTab = !historyTab
        draw({ keepMenu: true })
        return
      case 'threadOptions':
        if (r)
          return pop(
            r.title,
            cmd('rename', '重命名', 'pencil-line', id, 'pick') +
              cmd('pin', r.pinned ? '取消置顶' : '置顶', 'pin', id, 'pick') +
              cmd('archive', r.archived ? '移回对话' : '归档', 'archive', id, 'pick') +
              cmd('delete', '删除此对话', 'trash-2', id, 'pick danger'),
          )
        return
      case 'rename':
      case 'delete':
      case 'pin':
      case 'archive': {
        const value = k === 'rename' ? prompt('新的对话名称', r.title) : undefined
        if (
          (k === 'rename' && !value) ||
          (k === 'delete' && !confirm('删除此对话和专属附件？已保存的文档会保留。'))
        )
          return
        await command(k, value)
        close()
        if (k === 'delete' && thread?.id === id) return open()
        if (k === 'rename' && thread?.id === id) thread.title = value
        rows = await route('list')
        draw()
        return
      }
      case 'send':
        return send()
      case 'stop':
        return command('stop', null, thread.id)
      case 'installSkill':
        if (confirm('保存或替换这个自定义技能？保存后可以在后续对话选择。')) {
          thread = await command('installSkill', id, thread.id)
          await refresh()
          draw()
          say('技能已保存')
        }
        return
      case 'installPlugin':
        if (confirm('安装并加载这个插件？插件代码会以算策服务权限运行，请确认来源可信。')) {
          thread = await command('installPlugin', id, thread.id)
          await refresh()
          draw()
          say('插件已安装并加载')
        }
        return
      case 'downloadPlugin': {
        const draft = thread.messages.flatMap((m) => m.extensions || []).find((d) => d.id === id && d.kind === 'plugin')
        if (draft) download(draft.name + '.mjs', new Blob([draft.body + '\n'], { type: 'text/plain' }))
        return
      }
      case 'apply':
        if (confirm('将这条跟进计划写入当前商机并记录历史？')) {
          thread = await command('apply', id, thread.id)
          await refresh()
          draw()
          say('商机已更新')
        }
        return
      case 'scene': {
        const s = scenarios[id]
        skill = s[3]
        format = s[5]
        pushText(s[4])
        return
      }
      case 'recipe': {
        const s = recipes[id]
        skill = s[4]
        format = s[0]
        pushText(s[3])
        if (id === '2') popup('add')
        return
      }
      case 'shift':
        offer = offer ? 0 : 3
        $('#suggestions').innerHTML = suggestions()
        return
      case 'expand':
        $('#compose').classList.toggle('big')
        autoGrow()
        $('#prompt').focus()
        return
      case 'web':
        web = !web
        if (web)
          say(
            '已开启全网公开搜索和网页读取，请勿检索客户信息',
          )
        break
      case 'chooseMode':
        mode = id
        thinking = mode === 'fast' ? 'off' : mode === 'deep' ? 'high' : mode === 'ultra' ? 'max' : 'standard'
        close()
        draw({ keepMenu: true })
        return
      case 'chooseThinking': {
        const allowed = acceptedThinking()
        thinking =
          Object.hasOwn(thinkingLevels, id) && allowed.includes(id)
            ? id
            : allowed.includes('standard')
              ? 'standard'
              : allowed[0] || 'standard'
        if (!get().thinkingControl && thinking !== 'standard')
          say('当前网关未声明支持模型档位。算策将通过指令调整分析深度。')
        break
      }
      case 'format':
      case 'add':
      case 'skills':
      case 'mode':
      case 'thinking':
      case 'dealPick':
      case 'pickDoc':
      case 'linkDoc':
      case 'sourcePick':
      case 'download':
      case 'toolbox':
      case 'search':
        return popup(k)
      case 'cancelBranch':
        branch = ''
        break
      case 'unskill':
        skill = ''
        break
      case 'mentionStart':
        close()
        pushText(text + '@')
        return
      case 'mention': {
        const product = record('products', id)
        const v = text.replace(/[@＠][^@＠\n]{0,48}$/, () => product.name + '（' + product.id + '） ')
        pushText(v)
        sessionStorage.setItem(draftKey(), v)
        return
      }
      case 'chooseSkill':
      case 'slash':
        skill = id
        if (k === 'slash') pushText('')
        break
      case 'chooseFormat':
        format = id
        break
      case 'unformat':
        format = ''
        break
      case 'unlink':
        if (thread?.deal) return say('已绑定商机的历史会话请新建对话切换客户')
        deal = ''
        break
      case 'selectDeal':
        if (thread?.deal && thread.deal !== id) return say('请新建对话切换客户')
        deal = id
        break
      case 'bindDoc':
        doc.deal = id
        dirty = true
        close()
        renderCanvas()
        return
      case 'upload':
        close()
        $('#files').click()
        return
      case 'dropFile':
        files = files.filter((f) => f.id !== id)
        break
      case 'cite': {
        const src = record('sources', id)
        pushText(
          text +
            '\n\n参考摘录（' +
            src.title +
            ' ' +
            src.edition +
            '）\n' +
            src.url +
            '\n' +
            src.excerpt,
        )
        break
      }
      case 'prefill':
        pushText(id)
        return
      case 'copy':
        await navigator.clipboard.writeText(m.text)
        say('已复制')
        return
      case 'turnDoc':
        return canvasFor({ title: thread.title, body: m.text, format: 'docx', deal })
      case 'retry':
      case 'revise': {
        if (thread.running) return say('请先停止当前任务')
        const orig = m.role === 'user' ? m : thread.messages[thread.messages.indexOf(m) - 1]
        branch = orig.id
        skill = orig.skill
        web = orig.web
        mode = orig.mode
        format = orig.format
        files = orig.files || []
        pushText(orig.text)
        if (k === 'retry') return send()
        say('修改后发送会新建分支，原对话保留')
        return
      }
      case 'more':
        pushText('请从上次结束的位置继续，避免重复。')
        return
      case 'file': {
        const [fileId, v] = id.split('@')
        const list = await route('versions/' + fileId)
        const d = list.find((d) => d.version === Number(v)) || list[0]
        if (d.version !== list[0].version)
          return canvasFor({ ...d, id: '', title: d.title + ' · 历史 v' + v })
        return canvasFor(d)
      }
      case 'blank':
        return canvasFor({})
      case 'toggleDoc':
        if (!doc) return popup(k)
        if (innerWidth < 901 && !document.body.classList.contains('canvasOpen')) {
          document.body.classList.add('canvasOpen')
          return
        }
      case 'closeDoc':
        if (blocked()) return
        doc = null
        dirty = false
        edit = false
        focusMode = false
        selected = ''
        draw()
        return
      case 'focus':
        focusMode = !focusMode
        document.body.classList.toggle('focusWriting', focusMode)
        renderCanvas()
        return
      case 'save':
        return saveDoc()
      case 'publishDoc': {
        if (blocked()) return
        if (!doc?.id) return say('请先保存文档')
        if (doc.shared) return say('共享文档只读，请先复制为我的草稿')
        if (dirty) await saveDoc()
        const saved = record('docs', doc.id) || doc
        await publishSharedDoc(saved)
        draw()
        say('已发布到共享文档库，其他租户可见')
        return
      }
      case 'cloneDoc': {
        const copy = { ...doc, id: undefined, version: undefined, title: doc.title + ' · 副本' }
        doc = copy
        dirty = true
        return saveDoc()
      }
      case 'slideMode':
        slideMode = !slideMode
        renderCanvas()
        return
      case 'docMode':
        edit = !edit
        renderCanvas()
        return
      case 'quote': {
        const input = $('#bodyText'),
          sel = window.getSelection()
        const quote = input
          ? input.value.slice(input.selectionStart, input.selectionEnd)
          : $('#paper')?.contains(sel?.anchorNode)
            ? sel.toString()
            : ''
        if (!quote?.trim()) return say('请先在正文里选中需要修改的文字')
        selected = quote.slice(0, 6000)
        document.body.classList.remove('focusWriting', 'canvasOpen')
        focusMode = false
        if (innerWidth >= 901) document.body.classList.add('canvasOpen')
        pushText('只修改选中段落，其他内容不变。要求是')
        return
      }
      case 'unselect':
        selected = ''
        break
      case 'audit': {
        const notes = []
        if (!/https:|出处|来源|依据/.test(doc.body)) notes.push('未标明资料来源')
        if (/待定|待核|待确认|TODO|\[待补/.test(doc.body)) notes.push('仍有未核实事项，外发前请逐项确认')
        if (/底价|折扣权限|赢率|决策链|内部策略|毛利|1[3-9]\d{9}/.test(doc.body))
          notes.push('检查内部商务信息或手机号')
        if (/https?:\/\/\S+/.test(doc.body)) notes.push('请逐项打开来源链接，确认版本和适用范围')
        return pop(
          '文稿检查',
          '<p>' +
            esc(notes.join(' · ') || '未发现常见格式问题，事实仍需复核。') +
            '</p>' +
            cmd('auditAsk', '交给助手逐项审阅', 'scan-text', '', 'primary'),
        )
      }
      case 'auditAsk':
        close()
        focusMode = false
        document.body.classList.remove('focusWriting')
        if (innerWidth < 901) document.body.classList.remove('canvasOpen')
        pushText('请审阅当前文档，逐条指出缺乏证据、计算不一致、交付风险和不宜外发的内容，先不要改稿。')
        return
      case 'versions':
        if (!doc.id) return say('请先保存一个版本')
        versions = await route('versions/' + doc.id)
        return pop(
          '版本记录',
          versions
            .map((v, i) =>
              cmd(
                'inspect',
                'v' + v.version + ' · ' + new Date(v.updated).toLocaleString('zh-CN') + ' · ' + v.title,
                'history',
                i,
                'pick',
              ),
            )
            .join(''),
        )
      case 'diff': {
        const a = versions[id],
          b = doc
        const delta = (a, b) => {
          const bag = new Map()
          for (const x of b.split('\n')) bag.set(x, (bag.get(x) || 0) + 1)
          return a.split('\n').filter((x) => {
            const n = bag.get(x) || 0
            if (n) bag.set(x, n - 1)
            return !n && x.trim()
          })
        }
        const plus = delta(b.body, a.body),
          minus = delta(a.body, b.body)
        return pop(
          'v' + a.version + ' 与当前稿的文字差异',
          '<p>按完整行比较，位置变动不计入增删。</p><h3>新增或改写 · ' +
            plus.length +
            ' 行</h3><pre style="background:#e6f4ec;padding:14px">' +
            esc(plus.join('\n')) +
            '</pre><h3>删除或被替换 · ' +
            minus.length +
            ' 行</h3><pre style="background:#fff0ec;padding:14px">' +
            esc(minus.join('\n')) +
            '</pre>' +
            cmd('inspect', '查看历史全文', 'history', id),
          true,
        )
      }
      case 'inspect': {
        const v = versions[id]
        return pop(
          '查看 v' + v.version,
          cmd('diff', '与当前稿比较', 'git-compare', id) +
            '<article>' +
            md(v.body) +
            '</article>' +
            cmd('restore', '恢复为新版本', 'history', id, 'primary'),
          true,
        )
      }
      case 'restore': {
        if (blocked()) return
        doc = { ...versions[id], version: versions[0].version }
        dirty = true
        close()
        return saveDoc()
      }
      case 'export': {
        theme = $('#theme').value
        const file = await route('export', { title: doc.title, body: doc.body, format: id, theme }, true)
        download(doc.title + '.' + id, file)
        close()
        return
      }
      case 'print': {
        close()
        const node = document.createElement('article')
        node.id = 'printing'
        node.innerHTML = '<h1>' + esc(doc.title) + '</h1>' + md(doc.body)
        document.body.append(node)
        window.addEventListener('afterprint', () => node.remove(), { once: true })
        window.print()
        return
      }
    }
    close()
    updateComposer()
    $('#prompt')?.focus()
  }
  document.addEventListener('click', (e) => {
    if (!visible) return
    const b = e.target.closest('[data-do]')
    if (!b) return
    e.preventDefault()
    handle(() => event(b.dataset.do, b.dataset.val, b))
  })
  document.addEventListener('pointerdown', (e) => {
    if (e.target.closest('[data-do=quote], [data-do=saveMemory]')) e.preventDefault()
  })
  document.addEventListener('input', (e) => {
    if (!visible) return
    const el = e.target
    if (memoryUI?.isInputTarget?.(el)) {
      memoryUI.handleInput(el)
      return
    }
    if (el.id === 'prompt') {
      text = el.value
      autoGrow()
      updateComposer()
      if (text) sessionStorage.setItem(draftKey(), text)
      else sessionStorage.removeItem(draftKey())
    }
    if (el.id === 'chatSearch') {
      clearTimeout(searchHandle)
      const q = el.value.trim()
      $('#chatHits').innerHTML = historyList(q)
      if (q)
        searchHandle = setTimeout(
          () =>
            handle(async () => {
              const hits = await route('search', { term: q })
              if (el.isConnected && el.value.trim() === q)
                $('#chatHits').innerHTML = historyList('', hits)
            }),
          200,
        )
    }
    if (el.id === 'marketSearch') {
      clearTimeout(marketSearchTimer)
      const value = el.value
      marketSearchTimer = setTimeout(
        () =>
          handle(async () => {
            await refreshMarket({ q: value, page: 1 })
            const box = $('#marketResults')
            if (box && el.isConnected && el.value === value) box.innerHTML = marketResultsHTML()
          }),
        260,
      )
    }
    if (el.id === 'docTitle' || el.id === 'bodyText') {
      dirty = true
      doc[el.id === 'docTitle' ? 'title' : 'body'] = el.value
      $('#saveFlag').textContent = '未保存'
    }
  })
  document.addEventListener('change', (e) => {
    if (visible && memoryUI?.isChangeTarget?.(e.target)) {
      handle(() => memoryUI.handleChange(e.target, memoryHost))
      return
    }
    if (visible && e.target.id === 'files') {
      const list = [...e.target.files]
      e.target.value = ''
      handle(() => upload(list))
    }
    if (visible && e.target.id === 'marketSort') {
      const sort = e.target.value
      handle(async () => {
        await refreshMarket({ sort, page: 1 })
        draw({ keepMenu: true })
      })
    }
  })
  document.addEventListener('dragover', (e) => {
    if (visible && e.dataTransfer.types.includes('Files')) e.preventDefault()
  })
  document.addEventListener('drop', (e) => {
    if (visible && e.dataTransfer.files.length) {
      e.preventDefault()
      handle(() => upload([...e.dataTransfer.files]))
    }
  })
  document.addEventListener('keydown', (e) => {
    if (!visible || e.isComposing || modal.open) return
    if (e.target.id === 'prompt' && e.key === 'Enter' && !e.shiftKey) {
      e.preventDefault()
      if (!$('#slash').hidden && $('#slash button')) $('#slash button').click()
      else handle(send)
    }
    if (e.key === 'Escape' && $('#slash') && !$('#slash').hidden) {
      $('#slash').hidden = true
      return
    }
    if (e.key === 'Escape' && thread?.running) handle(() => event('stop'))
    if (!(e.ctrlKey || e.metaKey)) return
    const k = e.key.toLowerCase()
    if (k === 'k') {
      e.preventDefault()
      popup('search')
    }
    if (k === 's' && doc) {
      e.preventDefault()
      handle(saveDoc)
    }
    if (k === 'o' && e.shiftKey) {
      e.preventDefault()
      handle(() => open())
    }
  })
  window.addEventListener('beforeunload', (e) => {
    if (visible && dirty) {
      e.preventDefault()
      e.returnValue = ''
    }
  })
  return {
    open,
    leave,
    visible: () => visible,
    draw,
    discard() {
      dirty = false
      doc = null
      open()
    },
  }
}

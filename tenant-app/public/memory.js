const TABS = [
  ['runtime', '运行时记忆', 'brain'],
  ['documents', '项目档案', 'file-text'],
  ['spaces', '记忆空间', 'library-big'],
  ['skills', '技能管理', 'blocks'],
  ['settings', '设置', 'settings'],
]
const IMPORTANCE = [
  ['high', '高'],
  ['medium', '中'],
  ['low', '低'],
]
const IMPORTANCE_TEXT = Object.fromEntries(IMPORTANCE)
const REF_ACTION_TEXT = { injected: '注入', recalled: '召回', read: '读取', written: '写入' }
const REF_KIND_TEXT = { runtime: '运行时', document: '档案', space_entry: '空间条目', space: '空间' }
const SETTING_LABELS = {
  runtime_enabled: '运行时记忆',
  documents_enabled: '项目档案',
  spaces_enabled: '记忆空间',
  auto_recall_enabled: '自动召回',
}
const SOURCE_TEXT = {
  manual: '手动添加',
  chat: '对话存入',
  save_turn: '对话存入',
  conversation: '对话存入',
  turn: '对话存入',
  import: '导入',
  seed: '初始数据',
}
const MEMORY_ACTIONS = new Set([
  'memTab',
  'memToggleRuntimeMaster',
  'memAddRuntime',
  'memEditRuntime',
  'memSaveRuntime',
  'memDeleteRuntime',
  'memToggleRuntime',
  'memToggleDocumentsMaster',
  'memAddDoc',
  'memEditDoc',
  'memSaveDoc',
  'memDeleteDoc',
  'memToggleDoc',
  'memRevisions',
  'memRestoreDoc',
  'memToggleSpacesMaster',
  'memSpaceSelect',
  'memAddSpace',
  'memEditSpace',
  'memSaveSpace',
  'memDeleteSpace',
  'memToggleSpace',
  'memAddEntry',
  'memEditEntry',
  'memSaveEntry',
  'memDeleteEntry',
  'memToggleEntry',
  'memToggleSkill',
  'memViewSkill',
  'memSaveSettings',
  'saveTurnMemory',
])

const intOr = (v, fallback = 0) => {
  if (v === '' || v == null) return fallback
  const n = Number(v)
  return Number.isFinite(n) ? Math.trunc(n) : fallback
}
const normalizeImportance = (v) => (Object.hasOwn(IMPORTANCE_TEXT, v) ? v : 'medium')
const normalizeTags = (v) => {
  const list = Array.isArray(v) ? v : typeof v === 'string' ? v.split(/[,，]/) : []
  return list
    .map((x) => String(x ?? '').trim())
    .filter(Boolean)
    .slice(0, 30)
}
const parseTags = (v) => normalizeTags(v)
function when(v, full = false) {
  if (!v) return ''
  const d = new Date(v)
  if (Number.isNaN(d.getTime())) return String(v)
  return d.toLocaleString(
    'zh-CN',
    full
      ? { year: 'numeric', month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit', hour12: false }
      : { month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit', hour12: false },
  )
}
function normalizeSettings(raw = {}) {
  const s = raw && typeof raw === 'object' ? raw : {}
  return {
    runtime_enabled: s.runtime_enabled !== false,
    documents_enabled: s.documents_enabled !== false,
    spaces_enabled: s.spaces_enabled !== false,
    auto_recall_enabled: s.auto_recall_enabled !== false,
    runtime_budget_chars: intOr(s.runtime_budget_chars, 0),
    recall_budget_chars: intOr(s.recall_budget_chars, 0),
    recall_max_items: intOr(s.recall_max_items, 0),
  }
}
function normalizeRuntime(raw = {}) {
  const x = raw && typeof raw === 'object' ? raw : {}
  return {
    ...x,
    id: String(x.id ?? ''),
    text: String(x.text ?? ''),
    importance: normalizeImportance(x.importance),
    enabled: x.enabled !== false,
    source: String(x.source ?? ''),
  }
}
function normalizeDoc(raw = {}) {
  const x = raw && typeof raw === 'object' ? raw : {}
  return {
    ...x,
    id: String(x.id ?? ''),
    title: String(x.title ?? ''),
    summary: String(x.summary ?? ''),
    tags: normalizeTags(x.tags),
    importance: normalizeImportance(x.importance),
    enabled: x.enabled !== false,
    version: intOr(x.version, 1),
  }
}
function normalizeEntry(raw = {}, spaceId = '') {
  const x = raw && typeof raw === 'object' ? raw : {}
  return {
    ...x,
    id: String(x.id ?? ''),
    space_id: String(x.space_id ?? spaceId ?? ''),
    title: String(x.title ?? ''),
    content: String(x.content ?? ''),
    tags: normalizeTags(x.tags),
    importance: normalizeImportance(x.importance),
    enabled: x.enabled !== false,
  }
}
function normalizeSpace(raw = {}) {
  const x = raw && typeof raw === 'object' ? raw : {}
  const id = String(x.id ?? '')
  return {
    ...x,
    id,
    name: String(x.name ?? ''),
    description: String(x.description ?? ''),
    enabled: x.enabled !== false,
    entries: (Array.isArray(x.entries) ? x.entries : []).map((e) => normalizeEntry(e, id)),
  }
}

export function createMemoryUI({ api, get, icon, esc, md, say }) {
  const enc = encodeURIComponent
  const $ = (s) => document.querySelector(s)
  let data = {
    settings: normalizeSettings({}),
    runtime: [],
    documents: [],
    spaces: [],
  }
  let loaded = false
  let error = ''
  let loadingPromise = null
  let tab = 'runtime'
  let selectedSpaceId = ''
  let docQuery = ''
  let entryQuery = ''
  let focus = null
  let modalCtx = null
  let turnCtx = null

  const runtimeById = (id) => data.runtime.find((x) => x.id === id)
  const docById = (id) => data.documents.find((x) => x.id === id)
  const spaceById = (id) => data.spaces.find((x) => x.id === id)
  const findEntry = (id) => {
    for (const space of data.spaces) {
      const entry = (space.entries || []).find((x) => x.id === id)
      if (entry) return { space, entry }
    }
    return null
  }
  const selectedSpace = () => spaceById(selectedSpaceId) || data.spaces[0] || null
  function ensureSelections() {
    if (!data.spaces.length) {
      selectedSpaceId = ''
      return
    }
    if (!selectedSpaceId || !spaceById(selectedSpaceId)) selectedSpaceId = data.spaces[0].id
  }
  function applyData(raw) {
    const x = raw && typeof raw === 'object' ? raw : {}
    data = {
      settings: normalizeSettings(x.settings || {}),
      runtime: (Array.isArray(x.runtime) ? x.runtime : []).map(normalizeRuntime),
      documents: (Array.isArray(x.documents) ? x.documents : []).map(normalizeDoc),
      spaces: (Array.isArray(x.spaces) ? x.spaces : []).map(normalizeSpace),
    }
    ensureSelections()
  }

  async function load(force = false) {
    if (!force && loaded) return data
    if (loadingPromise) return loadingPromise
    loadingPromise = (async () => {
      try {
        const raw = await api('memory/state')
        applyData(raw)
        loaded = true
        error = ''
        return data
      } catch (e) {
        error = e?.message || '加载记忆设置失败'
        throw e
      } finally {
        loadingPromise = null
      }
    })()
    return loadingPromise
  }

  const mbtn = (label, action, ic = '', id = '', cls = 'pBtn', tip = '') =>
    `<button type="button" class="${cls}" data-do="${action}" data-val="${esc(id)}"${tip ? ` title="${esc(tip)}"` : ''}>${ic ? icon(ic, 15) : ''}${esc(label)}</button>`
  const micon = (action, ic, tip, id = '', cls = '') =>
    `<button type="button" class="iconOnly${cls ? ' ' + cls : ''}" data-do="${action}" data-val="${esc(id)}" title="${esc(tip)}" aria-label="${esc(tip)}">${icon(ic, 16)}</button>`
  const switchHTML = (on, action, id, label) =>
    `<button type="button" class="skillToggle memSwitch${on ? ' on' : ''}" data-do="${action}" data-val="${esc(id)}" role="switch" aria-checked="${on}" aria-label="${esc(label)}"><span class="knob" aria-hidden="true"></span><em>${on ? '已开启' : '已停用'}</em></button>`
  const importanceOptions = (value) =>
    IMPORTANCE.map(
      ([k, text]) =>
        `<option value="${k}" ${normalizeImportance(value) === k ? 'selected' : ''}>${text}</option>`,
    ).join('')
  const importanceBadge = (value) => {
    const v = normalizeImportance(value)
    return `<span class="memImp imp-${v}">${IMPORTANCE_TEXT[v]}</span>`
  }
  const tagsHTML = (tags) => {
    const list = normalizeTags(tags)
    return list.length ? `<span class="memTags">${list.map((t) => `<span>${esc(t)}</span>`).join('')}</span>` : ''
  }
  const sourceText = (source) => SOURCE_TEXT[String(source || '').toLowerCase()] || String(source || '')
  const renderMarkdown = (text) =>
    md ? md(String(text ?? '')) : `<pre>${esc(String(text ?? ''))}</pre>`
  const notice = (text, ic = 'info') =>
    `<div class="memNotice">${icon(ic, 15)}<span>${esc(text)}</span></div>`

  function stats() {
    const runtime = data.runtime
    const enabled = runtime.filter((x) => x.enabled !== false).length
    const runtimeEnabled = data.settings.runtime_enabled !== false
    const chars = runtimeEnabled
      ? runtime.reduce((n, x) => n + (x.enabled !== false ? String(x.text || '').length : 0), 0)
      : 0
    const budget = Number(data.settings.runtime_budget_chars) || 0
    return {
      enabled,
      total: runtime.length,
      chars,
      budget,
      over: budget > 0 && chars > budget,
      runtimeEnabled,
    }
  }
  function summaryText() {
    const s = stats()
    return `已启用 ${s.enabled} / ${s.total} 条 · 本轮注入约 ${s.chars} / ${s.budget} 字符`
  }
  function topBadge() {
    if (!loaded) return error ? '加载失败' : '加载中'
    const s = stats()
    return `运行时 ${s.enabled}/${s.total} 条`
  }
  function summaryHTML() {
    const s = stats()
    const sub = s.over
      ? `注入预算为 ${s.budget} 字符，已启用内容约 ${s.chars} 字符，超出约 ${s.chars - s.budget} 字符，将按预算截断。`
      : s.runtimeEnabled
        ? '运行时记忆每轮自动注入；停用条目会保留，不会删除。'
        : '运行时记忆总开关已关闭，以下条目保留但本轮不注入。'
    return `<div class="memSummary${s.over ? ' over' : ''}">
      <div class="memSummaryMain">${icon('brain', 16)}<span>${esc(summaryText())}</span></div>
      <small>${esc(sub)}</small>
    </div>`
  }
  function tabsHTML() {
    return `<div class="memTabs" role="tablist" aria-label="记忆系统分区">${TABS.map(
      ([key, label, ic]) =>
        `<button type="button" role="tab" aria-selected="${tab === key}" class="memTab${tab === key ? ' on' : ''}" data-do="memTab" data-val="${key}">${icon(ic, 16)}<span>${label}</span></button>`,
    ).join('')}</div>`
  }

  function runtimeRowHTML(x) {
    const on = x.enabled !== false
    const meta = [
      x.source ? '来源 ' + esc(sourceText(x.source)) : '',
      x.updated_at ? '更新于 ' + esc(when(x.updated_at)) : x.created_at ? '创建于 ' + esc(when(x.created_at)) : '',
    ]
      .filter(Boolean)
      .join(' · ')
    return `<article class="memRow${on ? '' : ' off'}" data-mem-focus="runtime:${esc(x.id)}">
      <div class="memRowHead">
        ${switchHTML(on, 'memToggleRuntime', x.id, `启用或停用运行时记忆：${x.text.slice(0, 24)}`)}
        <div class="memRowMain memRowText">${esc(x.text)}</div>
        <div class="memRowActions">${micon('memEditRuntime', 'pencil-line', '编辑记忆', x.id)}${micon('memDeleteRuntime', 'trash-2', '删除记忆', x.id, 'dangerIcon')}</div>
      </div>
      <div class="memRowFoot">
        <label class="memInlineSelect">重要度<select data-mem-importance="runtime" data-mem-id="${esc(x.id)}" aria-label="重要度">${importanceOptions(x.importance)}</select></label>
        <small class="memMeta">${meta}</small>
        ${on ? '' : '<span class="memOffTag">已停用</span>'}
      </div>
    </article>`
  }
  function runtimeTab() {
    const masterOn = data.settings.runtime_enabled !== false
    const rows = data.runtime.map(runtimeRowHTML).join('')
    const empty = `<div class="pEmpty">${icon('brain', 30)}<p>还没有运行时记忆。可以记录汇报偏好、常用口径、客户约定等简短事实，之后每轮对话按预算自动注入。</p>${mbtn('新增记忆', 'memAddRuntime', 'plus', '', 'pBtn primary')}</div>`
    return `<section class="memPanelCard">
      <div class="memBar">
        <div><b>运行时记忆</b><small>每轮对话自动注入的简短事实与约定，注入总量受预算控制。</small></div>
        <div class="memBarActs">${switchHTML(masterOn, 'memToggleRuntimeMaster', '', '运行时记忆总开关')}${mbtn('新增记忆', 'memAddRuntime', 'plus', '', 'pBtn primary')}</div>
      </div>
      ${!masterOn ? notice('运行时记忆总开关已关闭：现有条目均保留，但本轮不会注入。') : ''}
      <div class="memList" id="memList">${rows || empty}</div>
    </section>`
  }

  function filteredDocs() {
    const q = docQuery.trim().toLowerCase()
    if (!q) return data.documents
    return data.documents.filter((d) =>
      [d.title, d.summary, d.tags.join(' ')].join(' ').toLowerCase().includes(q),
    )
  }
  function docsCountText() {
    const total = data.documents.length
    const shown = filteredDocs().length
    return docQuery.trim() ? `${shown} / ${total} 份` : `共 ${total} 份`
  }
  function docRowHTML(d) {
    const on = d.enabled !== false
    return `<article class="memRow memDocRow${on ? '' : ' off'}" data-mem-focus="document:${esc(d.id)}">
      <div class="memRowHead">
        ${switchHTML(on, 'memToggleDoc', d.id, `启用或停用项目档案：${d.title}`)}
        <div class="memRowMain">
          <h4>${esc(d.title || '未命名档案')}</h4>
          ${d.summary ? `<p>${esc(d.summary)}</p>` : ''}
          <div class="memRowTags">${importanceBadge(d.importance)}${tagsHTML(d.tags)}<small>v${esc(d.version ?? 1)}${d.updated_at ? ' · 更新于 ' + esc(when(d.updated_at)) : ''}</small>${on ? '' : '<span class="memOffTag">已停用</span>'}</div>
        </div>
        <div class="memRowActions">${micon('memRevisions', 'history', '版本记录与恢复', d.id)}${micon('memEditDoc', 'pencil-line', '编辑档案', d.id)}${micon('memDeleteDoc', 'trash-2', '删除档案', d.id, 'dangerIcon')}</div>
      </div>
    </article>`
  }
  function docsListHTML() {
    const list = filteredDocs()
    if (list.length) return list.map(docRowHTML).join('')
    if (data.documents.length)
      return `<div class="pEmpty">${icon('search', 28)}<p>没有匹配的项目档案，换个关键词试试。</p></div>`
    return `<div class="pEmpty">${icon('file-text', 30)}<p>还没有项目档案。档案适合保存较长的项目背景、方案与复盘，助手可按需读取。</p>${mbtn('新建档案', 'memAddDoc', 'plus', '', 'pBtn primary')}</div>`
  }
  function docsTab() {
    const masterOn = data.settings.documents_enabled !== false
    return `<section class="memPanelCard">
      <div class="memBar">
        <div><b>项目档案</b><small>Markdown 长文档案，支持停用、版本记录与恢复；档案内容可按需读取，不会全部注入。</small></div>
        <div class="memBarActs">${switchHTML(masterOn, 'memToggleDocumentsMaster', '', '项目档案总开关')}${mbtn('新建档案', 'memAddDoc', 'plus', '', 'pBtn primary')}</div>
      </div>
      ${!masterOn ? notice('项目档案总开关已关闭：档案均保留，但不会参与检索或读取。') : ''}
      <div class="pToolbar">
        <label class="pSearch">${icon('search', 16)}<input id="memDocSearch" type="search" placeholder="搜索标题、摘要或标签" value="${esc(docQuery)}" autocomplete="off" aria-label="搜索项目档案"></label>
        <span class="memCount" id="memDocCount">${esc(docsCountText())}</span>
      </div>
      <div class="memList" id="memList">${docsListHTML()}</div>
    </section>`
  }

  function spaceItemHTML(space, activeId) {
    const on = space.enabled !== false
    const active = space.id === activeId
    return `<article class="memSpaceItem${active ? ' on' : ''}${on ? '' : ' off'}" data-mem-focus="space:${esc(space.id)}">
      <button type="button" class="memSpacePick" data-do="memSpaceSelect" data-val="${esc(space.id)}">
        <strong>${esc(space.name || '未命名空间')}</strong>
        <small>${esc(space.description || '暂无说明')}</small>
        <span class="memSpaceCount">${(space.entries || []).length} 条${on ? '' : ' · 已停用'}</span>
      </button>
      <div class="memSpaceItemFoot">${switchHTML(on, 'memToggleSpace', space.id, `启用或停用记忆空间：${space.name}`)}<span class="grow"></span>${micon('memEditSpace', 'pencil-line', '编辑空间', space.id)}${micon('memDeleteSpace', 'trash-2', '删除空间', space.id, 'dangerIcon')}</div>
    </article>`
  }
  function filteredEntries(space) {
    const q = entryQuery.trim().toLowerCase()
    const entries = space?.entries || []
    if (!q) return entries
    return entries.filter((e) =>
      [e.title, e.content, e.tags.join(' ')].join(' ').toLowerCase().includes(q),
    )
  }
  function entriesCountText(space) {
    const total = (space?.entries || []).length
    const shown = filteredEntries(space).length
    return entryQuery.trim() ? `${shown} / ${total} 条` : `共 ${total} 条`
  }
  function entryRowHTML(entry) {
    const on = entry.enabled !== false
    return `<article class="memRow memEntryRow${on ? '' : ' off'}" data-mem-focus="space_entry:${esc(entry.id)}">
      <div class="memRowHead">
        ${switchHTML(on, 'memToggleEntry', entry.id, `启用或停用条目：${entry.title}`)}
        <div class="memRowMain">
          <h4>${esc(entry.title || '未命名条目')}</h4>
          <div class="memEntryContent">${esc(entry.content || '')}</div>
          <div class="memRowTags">${tagsHTML(entry.tags)}${on ? '' : '<span class="memOffTag">已停用</span>'}</div>
        </div>
        <div class="memRowActions">${micon('memEditEntry', 'pencil-line', '编辑条目', entry.id)}${micon('memDeleteEntry', 'trash-2', '删除条目', entry.id, 'dangerIcon')}</div>
      </div>
      <div class="memRowFoot">
        <label class="memInlineSelect">重要度<select data-mem-importance="space_entry" data-mem-id="${esc(entry.id)}" aria-label="重要度">${importanceOptions(entry.importance)}</select></label>
        <small class="memMeta">${entry.updated_at ? '更新于 ' + esc(when(entry.updated_at)) : ''}</small>
      </div>
    </article>`
  }
  function entriesListHTML(space) {
    const list = filteredEntries(space)
    if (list.length) return list.map(entryRowHTML).join('')
    if ((space.entries || []).length)
      return `<div class="pEmpty">${icon('search', 28)}<p>没有匹配的条目，换个关键词试试。</p></div>`
    return `<div class="pEmpty">${icon('library-big', 30)}<p>这个空间还没有条目。可以新增案例、话术、客户背景等可复用内容。</p><button type="button" class="pBtn primary" data-do="memAddEntry" data-val="${esc(space.id)}">${icon('plus', 15)}新增条目</button></div>`
  }
  function spaceDetailHTML(space) {
    const on = space.enabled !== false
    return `<div class="memSpaceHead">
        <div><h3>${esc(space.name || '未命名空间')}</h3><p>${esc(space.description || '暂无说明')}</p></div>
        <div class="memBarActs">${mbtn('新增条目', 'memAddEntry', 'plus', space.id, 'pBtn primary')}</div>
      </div>
      ${!on ? notice(`空间「${space.name}」已停用：条目仍保留，但不会参与召回。`) : ''}
      <div class="pToolbar">
        <label class="pSearch">${icon('search', 16)}<input id="memEntrySearch" type="search" placeholder="搜索条目标题、内容或标签" value="${esc(entryQuery)}" autocomplete="off" aria-label="搜索空间条目"></label>
        <span class="memCount" id="memEntryCount">${esc(entriesCountText(space))}</span>
      </div>
      <div class="memList${on ? '' : ' memDimmed'}" id="memList">${entriesListHTML(space)}</div>`
  }
  function spacesTab() {
    const spaces = data.spaces
    const selected = spaces.find((s) => s.id === selectedSpaceId) || spaces[0] || null
    const masterOn = data.settings.spaces_enabled !== false
    const empty = `<div class="pEmpty">${icon('library-big', 30)}<p>还没有记忆空间。创建一个空间，把案例、话术或客户背景按主题归档。</p>${mbtn('新建空间', 'memAddSpace', 'plus', '', 'pBtn primary')}</div>`
    return `<section class="memPanelCard">
      <div class="memBar">
        <div><b>记忆空间</b><small>按主题组织条目。一个空间可包含多个条目，适合案例库、话术库、客户背景等。</small></div>
        <div class="memBarActs">${switchHTML(masterOn, 'memToggleSpacesMaster', '', '记忆空间总开关')}${mbtn('新建空间', 'memAddSpace', 'plus', '', 'pBtn primary')}</div>
      </div>
      ${!masterOn ? notice('记忆空间总开关已关闭：空间与条目均保留，但不会参与检索或召回。') : ''}
      ${
        spaces.length
          ? `<div class="memSpacesLayout">
              <div class="memSpacesList" role="list" aria-label="记忆空间列表">${spaces.map((s) => spaceItemHTML(s, selected?.id)).join('')}</div>
              <div class="memSpaceMain">${selected ? spaceDetailHTML(selected) : ''}</div>
            </div>`
          : empty
      }
    </section>`
  }

  function skillsTab() {
    const skills = Array.isArray(get()?.skills) ? get().skills : []
    const enabled = skills.filter((s) => s.enabled !== false).length
    const cards = skills
      .map((s) => {
        const on = s.enabled !== false
        const title = s.title || s.name
        return `<article class="pCard memSkillCard${on ? '' : ' off'}">
          <div class="pCardHead"><b class="pIcon${on ? '' : ' soft'}">${icon('blocks', 19)}</b><div class="pMeta"><h3>${esc(title)}</h3><small>${esc(s.description || '')}</small></div></div>
          <div class="memSkillFoot"><span class="pTag">v${esc(s.version || '本地')}</span><code>${esc(s.name)}</code><span class="grow"></span>${s.content ? mbtn('查看指令', 'memViewSkill', 'book-open', s.name) : ''}${switchHTML(on, 'memToggleSkill', s.name, `${on ? '停用' : '启用'}技能 ${title}`)}</div>
        </article>`
      })
      .join('')
    return `<section class="memPanelCard">
      <div class="memBar">
        <div><b>技能管理 <span class="pCount">已启用 ${enabled} / ${skills.length}</span></b><small>按任务加载的方法与指令，与经典「技能管理」共用同一份配置。开关立即生效。</small></div>
        <div class="memBarActs">${mbtn('打开经典技能管理', 'nav', 'blocks', 'skills')}</div>
      </div>
      ${skills.length ? `<div class="memSkillGrid">${cards}</div>` : `<div class="pEmpty">${icon('blocks', 30)}<p>还没有可用技能。</p></div>`}
    </section>`
  }

  function settingsTab() {
    const s = data.settings
    const toggleRow = (key, title, desc) =>
      `<label class="memSettingRow"><div><b>${title}</b><small>${desc}</small></div><input type="checkbox" data-mem-setting="${key}" ${s[key] !== false ? 'checked' : ''}></label>`
    const numberField = (key, label, hint) =>
      `<label class="memField"><span>${label}</span><input type="number" min="0" step="1" data-mem-setting="${key}" value="${esc(String(s[key] ?? 0))}"><small>${hint}</small></label>`
    return `<section class="memPanelCard" id="memSettingsPanel">
      <div class="memBar">
        <div><b>记忆设置</b><small>控制各记忆模块总开关、注入预算与自动召回数量。</small></div>
      </div>
      <div class="memSettingsGrid">
        ${toggleRow('runtime_enabled', '运行时记忆', '每轮对话自动注入已启用的运行时记忆。')}
        ${toggleRow('documents_enabled', '项目档案', '允许助手检索、读取和写入项目档案。')}
        ${toggleRow('spaces_enabled', '记忆空间', '允许助手检索和读取记忆空间中的条目。')}
        ${toggleRow('auto_recall_enabled', '自动召回', '按当前问题自动召回档案或空间条目；关闭后仍可按需读取。')}
      </div>
      <h4 class="memSubTitle">预算与召回</h4>
      <div class="memBudgetGrid">
        ${numberField('runtime_budget_chars', '运行时注入预算（字符）', '每轮注入的运行时记忆字数上限，超出时按预算截断。')}
        ${numberField('recall_budget_chars', '召回注入预算（字符）', '自动召回内容注入对话的字数上限。')}
        ${numberField('recall_max_items', '最多召回条数', '单轮自动召回的最大条目数量。')}
      </div>
      ${notice('停用模块或条目只会停止注入与召回，内容仍会保留，不会删除。', 'info')}
      <div class="memStorageNote">${icon('lock', 16)}<div><b>按租户隔离存储</b><small>记忆保存在当前租户的工作区数据中，不会跨租户共享。删除条目后不可恢复，请谨慎操作。</small></div></div>
      <div class="memSettingsActs"><button type="button" class="pBtn primary" data-do="memSaveSettings">${icon('save', 15)}保存设置</button></div>
    </section>`
  }

  function tabHTML() {
    if (tab === 'documents') return docsTab()
    if (tab === 'spaces') return spacesTab()
    if (tab === 'skills') return skillsTab()
    if (tab === 'settings') return settingsTab()
    return runtimeTab()
  }

  function errorStateHTML() {
    return `<div class="memErrorState"><div class="pEmpty">${icon('circle-alert', 30)}<p>${esc(error || '加载记忆设置失败')}</p><button type="button" class="pBtn primary" data-do="panelRefresh">${icon('refresh-cw', 15)}重新加载</button></div></div>`
  }
  function panelHTML() {
    const head = `<div class="pHead"><div><h1>${icon('brain', 26)}记忆系统</h1><p>管理当前租户的长期记忆：运行时记忆每轮注入，项目档案与记忆空间按需读取/召回，技能按任务加载。停用条目会保留，不会删除。</p></div><div class="pHeadActs"><button type="button" class="pBtn" data-do="panelRefresh">${icon('refresh-cw', 15)}刷新</button></div></div>`
    if (!loaded) {
      if (error) return head + errorStateHTML()
      return head + `<div class="pEmpty">${icon('loader-circle', 28)}<p>正在读取记忆设置…</p></div>`
    }
    const banner = error
      ? `<div class="memError" role="alert">${icon('circle-alert', 16)}<span>${esc(error)}</span><button type="button" class="pBtn" data-do="panelRefresh">${icon('refresh-cw', 14)}重试</button></div>`
      : ''
    return `${head}${banner}${summaryHTML()}${tabsHTML()}<div class="memTabBody" role="tabpanel">${tabHTML()}</div>`
  }

  function prepare(opts = {}) {
    if (opts.focus && typeof opts.focus === 'object') focusRef(opts.focus)
    else {
      focus = null
      if (opts.tab && TABS.some((t) => t[0] === opts.tab)) tab = opts.tab
    }
  }
  function focusRef(ref) {
    if (!ref || typeof ref !== 'object') return
    const kind = ref.kind
    const id = String(ref.id ?? '')
    const title = String(ref.title ?? '')
    if (kind === 'document') {
      tab = 'documents'
      docQuery = ''
      focus = { kind: 'document', id, title }
    } else if (kind === 'space_entry') {
      tab = 'spaces'
      entryQuery = ''
      let sid = String(ref.spaceId || '')
      const current = spaceById(sid)
      if (!current || !(current.entries || []).some((e) => e.id === id)) {
        const found = data.spaces.find((s) => (s.entries || []).some((e) => e.id === id))
        if (found) sid = found.id
      }
      if (sid && spaceById(sid)) selectedSpaceId = sid
      focus = { kind: 'space_entry', id, title }
    } else if (kind === 'space') {
      tab = 'spaces'
      entryQuery = ''
      let sid = id && spaceById(id) ? id : String(ref.spaceId || '')
      if (!sid || !spaceById(sid)) sid = selectedSpaceId
      if (sid && spaceById(sid)) selectedSpaceId = sid
      focus = { kind: 'space', id: id || String(ref.spaceId || ''), title }
    } else {
      tab = 'runtime'
      focus = { kind: 'runtime', id, title }
    }
  }
  function applyFocus(container) {
    if (!focus || !container) return
    const target = focus
    const nodes = Array.from(container.querySelectorAll('[data-mem-focus]'))
    const key = target.kind + ':' + target.id
    let el = nodes.find((n) => n.dataset.memFocus === key)
    if (!el && target.title)
      el = nodes.find(
        (n) => n.dataset.memFocus.startsWith(target.kind + ':') && n.textContent.includes(target.title),
      )
    if (!el) {
      if (container.querySelector('.memTabs')) focus = null
      return
    }
    focus = null
    el.classList.add('memFocus')
    try {
      el.scrollIntoView({ block: 'center' })
    } catch {
      try {
        el.scrollIntoView()
      } catch {}
    }
  }

  function applyRuntime(raw) {
    if (!raw?.id) return null
    const idx = data.runtime.findIndex((x) => x.id === raw.id)
    const saved = normalizeRuntime(idx >= 0 ? { ...data.runtime[idx], ...raw } : raw)
    if (idx >= 0) data.runtime.splice(idx, 1, saved)
    else data.runtime.unshift(saved)
    return saved
  }
  function applyDoc(raw, { add = false } = {}) {
    if (!raw?.id) return null
    const idx = data.documents.findIndex((x) => x.id === raw.id)
    const saved = normalizeDoc(idx >= 0 ? { ...data.documents[idx], ...raw } : raw)
    if (idx >= 0) data.documents.splice(idx, 1, saved)
    else if (add) data.documents.unshift(saved)
    return saved
  }
  function applySpace(raw, { select = false } = {}) {
    if (!raw?.id) return null
    const idx = data.spaces.findIndex((s) => s.id === raw.id)
    const base = idx >= 0 ? data.spaces[idx] : null
    const merged = normalizeSpace(
      base
        ? { ...base, ...raw, entries: Array.isArray(raw.entries) ? raw.entries : base.entries || [] }
        : raw,
    )
    if (idx >= 0) data.spaces.splice(idx, 1, merged)
    else data.spaces.push(merged)
    if (select) selectedSpaceId = merged.id
    ensureSelections()
    return merged
  }
  function applyEntry(raw, fallbackSpaceId = '') {
    if (!raw?.id) return null
    let space =
      spaceById(String(raw.space_id || fallbackSpaceId || '')) ||
      data.spaces.find((s) => (s.entries || []).some((e) => e.id === raw.id))
    if (!space) return null
    const entries = space.entries || (space.entries = [])
    const idx = entries.findIndex((e) => e.id === raw.id)
    const merged = normalizeEntry(
      idx >= 0 ? { ...entries[idx], ...raw, space_id: space.id } : { ...raw, space_id: space.id },
      space.id,
    )
    if (idx >= 0) entries.splice(idx, 1, merged)
    else entries.unshift(merged)
    return merged
  }
  async function reloadAfterConflict(host, e) {
    try {
      await load(true)
    } catch {}
    host.redraw()
    say((e?.message || '记录已变更') + '，已刷新为最新数据，请重新打开')
  }
  const isConflict = (e) => e?.status === 409 || e?.status === 404
  const del = (path) => api(path, undefined, false, 0, 'DELETE')

  async function toggleSetting(key, host) {
    const next = data.settings[key] === false
    const res = await api('memory/settings', { [key]: next })
    data.settings = normalizeSettings({ ...data.settings, [key]: next, ...(res?.settings || {}) })
    host.redraw()
    say(`${SETTING_LABELS[key] || '设置'}已${next ? '开启' : '关闭'}`)
  }

  function openRuntimeModal(item, host) {
    modalCtx = { type: 'runtime', id: item?.id || '' }
    host.pop(
      item ? '编辑运行时记忆' : '新增运行时记忆',
      `<div class="memModal"><div class="memForm">
        <label class="memField"><span>记忆内容</span><textarea id="memRuntimeText" rows="6" maxlength="4000" placeholder="例如：汇报材料先给结论，再列依据；客户偏好国产化方案。">${esc(item?.text || '')}</textarea><small>写入前请确认不含密码、密钥或客户敏感信息。</small></label>
        <div class="memFormRow">
          <label class="memField"><span>重要度</span><select id="memRuntimeImportance">${importanceOptions(item?.importance)}</select></label>
          <label class="memCheck"><input type="checkbox" id="memRuntimeEnabled" ${item?.enabled !== false ? 'checked' : ''}>启用这条记忆</label>
        </div>
      </div><div class="memModalActs"><button type="button" class="pBtn primary" data-do="memSaveRuntime">${icon('check', 15)}保存</button><button type="button" class="pBtn" data-action="dismiss">取消</button></div></div>`,
    )
  }
  async function saveRuntime(host) {
    const ctx = modalCtx || {}
    const text = ($('#memRuntimeText')?.value || '').trim()
    if (!text) return say('请填写记忆内容')
    const importance = normalizeImportance($('#memRuntimeImportance')?.value)
    const enabledEl = $('#memRuntimeEnabled')
    const enabled = enabledEl ? enabledEl.checked : true
    try {
      const res = ctx.id
        ? await api('memory/runtime/' + enc(ctx.id), { text, importance, enabled })
        : await api('memory/runtime', { text, importance, enabled })
      const existing = ctx.id ? runtimeById(ctx.id) : null
      const item = res?.item || res
      if (item?.id) {
        applyRuntime({ ...(existing || {}), ...item, text: item.text ?? text, importance: item.importance ?? importance, enabled: item.enabled ?? enabled })
      } else {
        await load(true)
      }
      modalCtx = null
      host.close()
      host.redraw()
      say(ctx.id ? '运行时记忆已更新' : '已添加运行时记忆')
    } catch (e) {
      if (isConflict(e)) {
        modalCtx = null
        host.close()
        return reloadAfterConflict(host, e)
      }
      throw e
    }
  }
  async function deleteRuntime(id, host) {
    const item = runtimeById(id)
    if (!item) return say('记忆条目不存在')
    if (!confirm('删除这条运行时记忆？删除后不可恢复。')) return
    try {
      await del('memory/runtime/' + enc(id))
    } catch (e) {
      if (isConflict(e)) return reloadAfterConflict(host, e)
      throw e
    }
    data.runtime = data.runtime.filter((x) => x.id !== id)
    host.redraw()
    say('运行时记忆已删除')
  }
  async function toggleRuntime(id, host) {
    const item = runtimeById(id)
    if (!item) return say('记忆条目不存在')
    const next = item.enabled === false
    try {
      const res = await api('memory/runtime/' + enc(id), { enabled: next })
      applyRuntime({ ...item, ...(res?.item || {}), enabled: res?.item?.enabled ?? next })
      host.redraw()
      say(next ? '运行时记忆已启用' : '已停用运行时记忆（内容保留）')
    } catch (e) {
      if (isConflict(e)) return reloadAfterConflict(host, e)
      host.redraw()
      throw e
    }
  }
  async function changeImportance(kind, id, value, host) {
    const importance = normalizeImportance(value)
    try {
      if (kind === 'runtime') {
        const item = runtimeById(id)
        if (!item) return
        if (normalizeImportance(item.importance) === importance) return
        const res = await api('memory/runtime/' + enc(id), { importance })
        applyRuntime({ ...item, ...(res?.item || {}), importance: res?.item?.importance ?? importance })
        host.redraw()
        say('重要度已更新')
      } else if (kind === 'space_entry') {
        const found = findEntry(id)
        if (!found) return
        if (normalizeImportance(found.entry.importance) === importance) return
        const res = await api('memory/space-entries/' + enc(id), { importance })
        applyEntry({ ...found.entry, ...(res?.entry || {}), importance: res?.entry?.importance ?? importance }, found.space.id)
        host.redraw()
        say('重要度已更新')
      }
    } catch (e) {
      if (isConflict(e)) return reloadAfterConflict(host, e)
      host.redraw()
      throw e
    }
  }

  async function fetchDocument(id) {
    const res = await api('memory/documents/' + enc(id))
    const document = normalizeDoc(res?.document || {})
    if (document.id) applyDoc(document)
    return { document, revisions: Array.isArray(res?.revisions) ? res.revisions : [] }
  }
  async function openDocEditor(doc, host) {
    let src = { title: '', summary: '', tags: [], importance: 'medium', enabled: true, body: '' }
    let version = 0
    if (doc?.id) {
      try {
        const res = await fetchDocument(doc.id)
        src = { ...src, ...res.document }
        version = res.document.version ?? doc.version ?? 0
      } catch (e) {
        if (isConflict(e)) return reloadAfterConflict(host, e)
        throw e
      }
    }
    modalCtx = { type: 'document', id: doc?.id || '', version }
    host.pop(
      doc?.id ? '编辑项目档案' : '新建项目档案',
      `<div class="memModal"><div class="memForm">
        <label class="memField"><span>档案标题</span><input id="memDocTitle" type="text" maxlength="200" value="${esc(src.title || '')}" placeholder="例如：某政务云扩容项目背景"></label>
        <label class="memField"><span>摘要（可选）</span><input id="memDocSummary" type="text" maxlength="500" value="${esc(src.summary || '')}" placeholder="列表中显示的简短说明"></label>
        <div class="memFormRow memFormRow3">
          <label class="memField"><span>标签（可选，逗号分隔）</span><input id="memDocTags" type="text" value="${esc((src.tags || []).join(', '))}" placeholder="例如：政务云, 汇报"></label>
          <label class="memField"><span>重要度</span><select id="memDocImportance">${importanceOptions(src.importance)}</select></label>
          <label class="memCheck"><input type="checkbox" id="memDocEnabled" ${src.enabled !== false ? 'checked' : ''}>启用这份档案</label>
        </div>
        <label class="memField"><span>正文（Markdown）</span><textarea id="memDocBody" class="memMarkdown" rows="14" placeholder="支持 Markdown 标题、列表、表格与链接…">${esc(src.body || '')}</textarea></label>
        <p class="memHint">${doc?.id ? `保存时会校验版本（当前 v${esc(src.version ?? 1)}）；如已被其他会话更新，会提示版本冲突并刷新。` : '创建后可在列表中启用/停用、查看历史版本并恢复；旧版本保存在版本记录中。'}</p>
      </div><div class="memModalActs"><button type="button" class="pBtn primary" data-do="memSaveDoc">${icon('check', 15)}保存档案</button><button type="button" class="pBtn" data-action="dismiss">取消</button></div></div>`,
      true,
    )
  }
  async function saveDocFromModal(host) {
    const ctx = modalCtx || {}
    const title = ($('#memDocTitle')?.value || '').trim()
    const body = ($('#memDocBody')?.value || '').trim()
    const summary = ($('#memDocSummary')?.value || '').trim()
    const tags = parseTags($('#memDocTags')?.value || '')
    const importance = normalizeImportance($('#memDocImportance')?.value)
    const enabledEl = $('#memDocEnabled')
    const enabled = enabledEl ? enabledEl.checked : true
    if (!title) return say('请填写档案标题')
    if (!body) return say('请填写档案正文')
    const payload = { title, body, summary, tags, importance, enabled }
    if (ctx.id) {
      payload.id = ctx.id
      payload.baseVersion = ctx.version
    }
    try {
      const res = await api('memory/documents', payload)
      if (res?.document?.id) applyDoc(res.document, { add: !ctx.id })
      else await load(true)
      modalCtx = null
      host.close()
      host.redraw()
      say(ctx.id ? '项目档案已更新' : '项目档案已创建')
    } catch (e) {
      if (isConflict(e)) {
        modalCtx = null
        host.close()
        return reloadAfterConflict(host, e)
      }
      throw e
    }
  }
  async function toggleDoc(doc, host) {
    const next = doc.enabled === false
    try {
      const { document: full } = await fetchDocument(doc.id)
      const res = await api('memory/documents', {
        id: doc.id,
        title: full.title || doc.title,
        body: full.body || '',
        summary: full.summary || '',
        tags: full.tags || [],
        importance: full.importance || doc.importance || 'medium',
        enabled: next,
        baseVersion: full.version ?? doc.version,
      })
      if (res?.document?.id) applyDoc(res.document)
      else applyDoc({ ...full, enabled: next })
      host.redraw()
      say(`项目档案「${doc.title}」已${next ? '启用' : '停用'}`)
    } catch (e) {
      if (isConflict(e)) return reloadAfterConflict(host, e)
      throw e
    }
  }
  async function deleteDoc(doc, host) {
    if (!confirm(`删除项目档案「${doc.title}」？历史版本也会一并删除，操作不可恢复。`)) return
    try {
      await del('memory/documents/' + enc(doc.id))
    } catch (e) {
      if (isConflict(e)) return reloadAfterConflict(host, e)
      throw e
    }
    data.documents = data.documents.filter((x) => x.id !== doc.id)
    host.redraw()
    say('项目档案已删除')
  }
  function revisionsHTML(docId, full, revisions) {
    const rows = revisions.length
      ? revisions
          .map((r) => {
            const preview =
              typeof r.body === 'string' && r.body
                ? `<details class="memRevPreview"><summary>查看正文</summary><article>${renderMarkdown(r.body)}</article></details>`
                : ''
            return `<div class="memRevRow">
              <div class="memRevInfo"><b>v${esc(r.version ?? '?')}</b><span>${esc(r.title || full.title || '未命名档案')}</span><small>${esc(when(r.created_at, true) || r.created_at || '')}</small></div>
              <div class="memRevActs">${preview}<button type="button" class="pBtn" data-do="memRestoreDoc" data-val="${esc(JSON.stringify({ id: docId, version: r.version }))}">${icon('history', 14)}恢复</button></div>
            </div>`
          })
          .join('')
      : `<div class="pEmpty">${icon('history', 26)}<p>暂无历史版本。保存修改后，旧版本会出现在这里。</p></div>`
    return `<div class="memModal memRevisions">
      <div class="memRevCurrent"><span><b>当前版本 v${esc(full.version ?? 1)}</b><small>${esc(full.title || '')}${full.updated_at ? ' · 更新于 ' + esc(when(full.updated_at, true)) : ''}</small></span><span class="pTag">最新</span></div>
      <p class="memHint">恢复历史版本会生成一个新的版本，当前版本仍会保留在版本记录中。</p>
      <div class="memRevList">${rows}</div>
      <details class="memRevCurrentBody"><summary>查看当前正文</summary><article>${renderMarkdown(full.body || '')}</article></details>
      <div class="memModalActs"><button type="button" class="pBtn" data-action="dismiss">关闭</button></div>
    </div>`
  }
  async function openRevisions(doc, host) {
    try {
      const res = await fetchDocument(doc.id)
      host.pop('版本记录 · ' + (res.document.title || doc.title), revisionsHTML(doc.id, res.document, res.revisions), true)
    } catch (e) {
      if (isConflict(e)) return reloadAfterConflict(host, e)
      throw e
    }
  }
  async function restoreDoc(rawId, host) {
    let info
    try {
      info = JSON.parse(rawId)
    } catch {
      return say('版本参数无效')
    }
    const version = Number(info?.version)
    if (!info?.id || !Number.isFinite(version)) return say('版本参数无效')
    try {
      const res = await api('memory/documents/' + enc(info.id) + '/restore', { version })
      if (res?.document?.id) applyDoc(res.document)
      host.close()
      try {
        await load(true)
      } catch {}
      host.redraw()
      say(`已恢复到 v${version}（恢复前版本仍保留在版本记录中）`)
    } catch (e) {
      if (isConflict(e)) {
        host.close()
        return reloadAfterConflict(host, e)
      }
      throw e
    }
  }

  function openSpaceModal(space, host) {
    modalCtx = { type: 'space', id: space?.id || '' }
    host.pop(
      space ? '编辑记忆空间' : '新建记忆空间',
      `<div class="memModal"><div class="memForm">
        <label class="memField"><span>空间名称</span><input id="memSpaceName" type="text" maxlength="120" value="${esc(space?.name || '')}" placeholder="例如：政务云案例库"></label>
        <label class="memField"><span>说明（可选）</span><textarea id="memSpaceDesc" rows="3" maxlength="500" placeholder="这个空间用来存放什么内容？">${esc(space?.description || '')}</textarea></label>
        <label class="memCheck"><input type="checkbox" id="memSpaceEnabled" ${space?.enabled !== false ? 'checked' : ''}>启用这个空间</label>
      </div><div class="memModalActs"><button type="button" class="pBtn primary" data-do="memSaveSpace">${icon('check', 15)}保存</button><button type="button" class="pBtn" data-action="dismiss">取消</button></div></div>`,
    )
  }
  async function saveSpace(host) {
    const ctx = modalCtx || {}
    const name = ($('#memSpaceName')?.value || '').trim()
    if (!name) return say('请填写空间名称')
    const description = ($('#memSpaceDesc')?.value || '').trim()
    const enabledEl = $('#memSpaceEnabled')
    const enabled = enabledEl ? enabledEl.checked : true
    const payload = { name, description, enabled }
    try {
      const res = ctx.id
        ? await api('memory/spaces/' + enc(ctx.id), payload)
        : await api('memory/spaces', payload)
      const saved = res?.space || res
      if (saved?.id) applySpace(saved, { select: !ctx.id })
      else await load(true)
      modalCtx = null
      host.close()
      host.redraw()
      say(ctx.id ? '记忆空间已更新' : '记忆空间已创建')
    } catch (e) {
      if (isConflict(e)) {
        modalCtx = null
        host.close()
        return reloadAfterConflict(host, e)
      }
      throw e
    }
  }
  async function toggleSpace(id, host) {
    const space = spaceById(id)
    if (!space) return say('记忆空间不存在')
    const next = space.enabled === false
    try {
      const res = await api('memory/spaces/' + enc(id), { enabled: next })
      applySpace({ ...space, ...(res?.space || {}), entries: res?.space?.entries || space.entries, enabled: res?.space?.enabled ?? next })
      host.redraw()
      say(`记忆空间「${space.name}」已${next ? '启用' : '停用'}`)
    } catch (e) {
      if (isConflict(e)) return reloadAfterConflict(host, e)
      host.redraw()
      throw e
    }
  }
  async function deleteSpace(id, host) {
    const space = spaceById(id)
    if (!space) return say('记忆空间不存在')
    const count = (space.entries || []).length
    if (!confirm(`删除记忆空间「${space.name}」${count ? `及其 ${count} 个条目` : ''}？操作不可恢复。`)) return
    try {
      await del('memory/spaces/' + enc(id))
    } catch (e) {
      if (isConflict(e)) return reloadAfterConflict(host, e)
      throw e
    }
    data.spaces = data.spaces.filter((s) => s.id !== id)
    ensureSelections()
    host.redraw()
    say('记忆空间已删除')
  }

  function openEntryModal(space, entry, host) {
    modalCtx = { type: 'entry', spaceId: space.id, id: entry?.id || '' }
    host.pop(
      entry ? '编辑空间条目' : '新增空间条目',
      `<div class="memModal"><div class="memForm">
        <p class="memHint">所属空间：${esc(space.name || '未命名空间')}</p>
        <label class="memField"><span>条目标题</span><input id="memEntryTitle" type="text" maxlength="200" value="${esc(entry?.title || '')}" placeholder="例如：政务云扩容汇报的三个要点"></label>
        <label class="memField"><span>条目内容</span><textarea id="memEntryContent" rows="9" maxlength="12000" placeholder="写入可复用的案例、话术、客户背景或注意事项…">${esc(entry?.content || '')}</textarea></label>
        <div class="memFormRow">
          <label class="memField"><span>标签（可选，逗号分隔）</span><input id="memEntryTags" type="text" value="${esc((entry?.tags || []).join(', '))}" placeholder="例如：政务云, 案例"></label>
          <label class="memField"><span>重要度</span><select id="memEntryImportance">${importanceOptions(entry?.importance)}</select></label>
          <label class="memCheck"><input type="checkbox" id="memEntryEnabled" ${entry?.enabled !== false ? 'checked' : ''}>启用这个条目</label>
        </div>
      </div><div class="memModalActs"><button type="button" class="pBtn primary" data-do="memSaveEntry">${icon('check', 15)}保存条目</button><button type="button" class="pBtn" data-action="dismiss">取消</button></div></div>`,
      true,
    )
  }
  async function saveEntry(host) {
    const ctx = modalCtx || {}
    const title = ($('#memEntryTitle')?.value || '').trim()
    const content = ($('#memEntryContent')?.value || '').trim()
    if (!title) return say('请填写条目标题')
    if (!content) return say('请填写条目内容')
    const tags = parseTags($('#memEntryTags')?.value || '')
    const importance = normalizeImportance($('#memEntryImportance')?.value)
    const enabledEl = $('#memEntryEnabled')
    const enabled = enabledEl ? enabledEl.checked : true
    const payload = { title, content, tags, importance, enabled }
    try {
      let res
      if (ctx.id) res = await api('memory/space-entries/' + enc(ctx.id), payload)
      else {
        const spaceId = ctx.spaceId || selectedSpaceId
        if (!spaceId) return say('请先新建记忆空间')
        res = await api('memory/spaces/' + enc(spaceId) + '/entries', payload)
      }
      const saved = res?.entry || res
      if (saved?.id) applyEntry(saved, ctx.spaceId || selectedSpaceId)
      else await load(true)
      modalCtx = null
      host.close()
      host.redraw()
      say(ctx.id ? '空间条目已更新' : '空间条目已创建')
    } catch (e) {
      if (isConflict(e)) {
        modalCtx = null
        host.close()
        return reloadAfterConflict(host, e)
      }
      throw e
    }
  }
  async function toggleEntry(id, host) {
    const found = findEntry(id)
    if (!found) return say('空间条目不存在')
    const next = found.entry.enabled === false
    try {
      const res = await api('memory/space-entries/' + enc(id), { enabled: next })
      applyEntry({ ...found.entry, ...(res?.entry || {}), enabled: res?.entry?.enabled ?? next }, found.space.id)
      host.redraw()
      say(next ? '空间条目已启用' : '已停用空间条目（内容保留）')
    } catch (e) {
      if (isConflict(e)) return reloadAfterConflict(host, e)
      host.redraw()
      throw e
    }
  }
  async function deleteEntry(id, host) {
    const found = findEntry(id)
    if (!found) return say('空间条目不存在')
    if (!confirm(`删除条目「${found.entry.title}」？删除后不可恢复。`)) return
    try {
      await del('memory/space-entries/' + enc(id))
    } catch (e) {
      if (isConflict(e)) return reloadAfterConflict(host, e)
      throw e
    }
    found.space.entries = (found.space.entries || []).filter((x) => x.id !== id)
    host.redraw()
    say('空间条目已删除')
  }

  async function toggleSkill(name, host) {
    const skills = Array.isArray(get()?.skills) ? get().skills : []
    const s = skills.find((x) => x.name === name)
    if (!s) return say('技能不存在')
    const enable = s.enabled === false
    const r = await api('skills/toggle', { name, enabled: enable })
    if (Array.isArray(r?.skills)) get().skills = r.skills
    else s.enabled = enable
    host.skillsChanged?.()
    host.redraw()
    say((enable ? '已开启技能：' : '已停用技能：') + (s.title || s.name))
  }
  function viewSkill(name, host) {
    const s = (Array.isArray(get()?.skills) ? get().skills : []).find((x) => x.name === name)
    if (!s) return say('技能不存在')
    return host.pop(
      s.title || s.name,
      `<div class="memModal"><p class="memHint">${esc(s.description || '')}</p><div class="memSkillView"><article>${renderMarkdown(s.content || '暂无指令内容')}</article></div><div class="memModalActs"><button type="button" class="pBtn" data-action="dismiss">关闭</button></div></div>`,
      true,
    )
  }

  async function saveSettings(host) {
    const scope = $('#memSettingsPanel') || document
    const next = { ...data.settings }
    scope.querySelectorAll('[data-mem-setting]').forEach((el) => {
      const key = el.dataset.memSetting
      if (!Object.hasOwn(next, key)) return
      if (el.type === 'checkbox') {
        next[key] = el.checked
        return
      }
      const raw = String(el.value ?? '').trim()
      const n = Number(raw)
      if (!raw || !Number.isInteger(n) || n < 0) throw Error('预算与召回数量需要填写非负整数')
      next[key] = n
    })
    const res = await api('memory/settings', next)
    data.settings = normalizeSettings({ ...data.settings, ...next, ...(res?.settings || {}) })
    host.redraw()
    say('记忆设置已保存')
  }

  function turnFormHTML(body, title) {
    const spaces = data.spaces || []
    const spaceOptions = spaces
      .map(
        (s) =>
          `<option value="${esc(s.id)}">${esc(s.name || '未命名空间')}${s.enabled === false ? '（已停用）' : ''}</option>`,
      )
      .join('')
    return `<div class="memModal memTurnModal"><div class="memForm">
      <label class="memField"><span>要保存的内容</span><textarea id="memTurnText" rows="7" maxlength="4000" placeholder="输入要长期保存的内容…">${esc(body)}</textarea><small>默认取选中文字或本条回答（最多约 2000 字），可继续编辑。</small></label>
      <div class="memFormRow">
        <label class="memField"><span>存入位置</span><select id="memTurnTarget"><option value="runtime" selected>运行时记忆</option><option value="document">项目档案</option><option value="space">记忆空间</option></select></label>
        <label class="memField"><span>重要度</span><select id="memTurnImportance">${importanceOptions('medium')}</select></label>
      </div>
      <div id="memTurnDocFields" hidden>
        <div class="memFormRow">
          <label class="memField"><span>档案标题</span><input id="memTurnTitle" type="text" maxlength="200" value="${esc(title)}"></label>
          <label class="memField"><span>标签（可选，逗号分隔）</span><input id="memTurnTags" type="text" placeholder="例如：客户偏好, 汇报"></label>
        </div>
      </div>
      <div id="memTurnSpaceFields" hidden>
        ${
          spaces.length
            ? `<div class="memFormRow"><label class="memField"><span>选择记忆空间</span><select id="memTurnSpace">${spaceOptions}</select></label><label class="memField"><span>标签（可选，逗号分隔）</span><input id="memTurnSpaceTags" type="text" placeholder="例如：案例, 话术"></label></div>`
            : `<div class="memNotice">${icon('info', 15)}<span>还没有记忆空间。请先到「记忆系统 → 记忆空间」新建一个空间，再存入。</span></div>`
        }
      </div>
      <p class="memHint">项目档案适合较长的背景与方案；记忆空间适合按主题归档的案例、话术或偏好。存入后可在「记忆系统」继续编辑。</p>
    </div><div class="memModalActs"><button type="button" class="pBtn primary" data-do="saveTurnMemory">${icon('brain', 15)}存入记忆</button><button type="button" class="pBtn" data-action="dismiss">取消</button></div></div>`
  }
  function syncTurnTarget() {
    const target = $('#memTurnTarget')?.value || 'runtime'
    const docBox = $('#memTurnDocFields')
    const spaceBox = $('#memTurnSpaceFields')
    if (docBox) docBox.hidden = target !== 'document'
    if (spaceBox) spaceBox.hidden = target !== 'space'
  }
  async function openSaveTurn({ thread, message, text } = {}, host) {
    if (!thread?.id || !message?.id) return say('当前消息暂时无法存入记忆')
    await load(true).catch(() => {})
    const body = String(text || message.text || '').trim().slice(0, 2000)
    const title = body.replace(/\s+/g, ' ').trim().slice(0, 30)
    turnCtx = { threadId: thread.id, messageId: message.id }
    host.pop('存入记忆', turnFormHTML(body, title), true)
  }
  async function submitTurn(host) {
    const ctx = turnCtx
    if (!ctx) return say('请重新打开「存入记忆」')
    const text = ($('#memTurnText')?.value || '').trim()
    if (!text) return say('请填写要保存的内容')
    const target = $('#memTurnTarget')?.value || 'runtime'
    if (!['runtime', 'document', 'space'].includes(target)) return say('请选择存入位置')
    const importance = normalizeImportance($('#memTurnImportance')?.value)
    const payload = { threadId: ctx.threadId, messageId: ctx.messageId, target, text, importance }
    if (target === 'document') {
      payload.title =
        ($('#memTurnTitle')?.value || '').trim() || text.replace(/\s+/g, ' ').trim().slice(0, 30)
      payload.tags = parseTags($('#memTurnTags')?.value || '')
    } else if (target === 'space') {
      const spaceId = $('#memTurnSpace')?.value || ''
      if (!spaceId || !spaceById(spaceId)) return say('还没有可用的记忆空间，请先到「记忆系统 → 记忆空间」创建')
      payload.spaceId = spaceId
      payload.tags = parseTags($('#memTurnSpaceTags')?.value || '')
    }
    const res = await api('memory/save-turn', payload)
    turnCtx = null
    host.close()
    const receipt = res?.message || '已存入记忆'
    say(res?.warning ? receipt + '（' + res.warning + '）' : receipt)
    try {
      await load(true)
    } catch {}
    await host.afterSaveTurn?.()
  }

  function isAction(k) {
    return MEMORY_ACTIONS.has(k)
  }
  function isChangeTarget(el) {
    return !!(el && (el.id === 'memTurnTarget' || el.dataset?.memImportance))
  }
  function isInputTarget(el) {
    return !!(el && (el.id === 'memDocSearch' || el.id === 'memEntrySearch'))
  }
  function handleInput(el) {
    if (el.id === 'memDocSearch') {
      docQuery = el.value
      const list = document.getElementById('memList')
      if (list) list.innerHTML = docsListHTML()
      const count = document.getElementById('memDocCount')
      if (count) count.textContent = docsCountText()
    } else if (el.id === 'memEntrySearch') {
      entryQuery = el.value
      const space = selectedSpace()
      const list = document.getElementById('memList')
      if (list && space) list.innerHTML = entriesListHTML(space)
      const count = document.getElementById('memEntryCount')
      if (count && space) count.textContent = entriesCountText(space)
    }
  }
  async function handleChange(el, host) {
    if (!el) return
    if (el.id === 'memTurnTarget') {
      syncTurnTarget()
      return
    }
    if (el.dataset?.memImportance) {
      await changeImportance(el.dataset.memImportance, el.dataset.memId || '', el.value, host)
    }
  }

  async function handleEvent(k, id, el, host) {
    switch (k) {
      case 'memTab':
        if (!TABS.some((t) => t[0] === id)) return
        tab = id
        focus = null
        host.redraw()
        return
      case 'memToggleRuntimeMaster':
        return toggleSetting('runtime_enabled', host)
      case 'memToggleDocumentsMaster':
        return toggleSetting('documents_enabled', host)
      case 'memToggleSpacesMaster':
        return toggleSetting('spaces_enabled', host)
      case 'memAddRuntime':
        return openRuntimeModal(null, host)
      case 'memEditRuntime': {
        const item = runtimeById(id)
        if (!item) return say('记忆条目不存在')
        return openRuntimeModal(item, host)
      }
      case 'memSaveRuntime':
        return saveRuntime(host)
      case 'memDeleteRuntime':
        return deleteRuntime(id, host)
      case 'memToggleRuntime':
        return toggleRuntime(id, host)
      case 'memAddDoc':
        return openDocEditor(null, host)
      case 'memEditDoc': {
        const doc = docById(id)
        if (!doc) return say('项目档案不存在')
        return openDocEditor(doc, host)
      }
      case 'memSaveDoc':
        return saveDocFromModal(host)
      case 'memDeleteDoc': {
        const doc = docById(id)
        if (!doc) return say('项目档案不存在')
        return deleteDoc(doc, host)
      }
      case 'memToggleDoc': {
        const doc = docById(id)
        if (!doc) return say('项目档案不存在')
        return toggleDoc(doc, host)
      }
      case 'memRevisions': {
        const doc = docById(id)
        if (!doc) return say('项目档案不存在')
        return openRevisions(doc, host)
      }
      case 'memRestoreDoc':
        return restoreDoc(id, host)
      case 'memSpaceSelect':
        if (!spaceById(id)) return
        if (selectedSpaceId !== id) entryQuery = ''
        selectedSpaceId = id
        focus = null
        host.redraw()
        return
      case 'memAddSpace':
        return openSpaceModal(null, host)
      case 'memEditSpace': {
        const space = spaceById(id)
        if (!space) return say('记忆空间不存在')
        return openSpaceModal(space, host)
      }
      case 'memSaveSpace':
        return saveSpace(host)
      case 'memDeleteSpace':
        return deleteSpace(id, host)
      case 'memToggleSpace':
        return toggleSpace(id, host)
      case 'memAddEntry': {
        const space = spaceById(id || selectedSpaceId)
        if (!space) return say('请先新建记忆空间')
        return openEntryModal(space, null, host)
      }
      case 'memEditEntry': {
        const found = findEntry(id)
        if (!found) return say('空间条目不存在')
        return openEntryModal(found.space, found.entry, host)
      }
      case 'memSaveEntry':
        return saveEntry(host)
      case 'memDeleteEntry':
        return deleteEntry(id, host)
      case 'memToggleEntry':
        return toggleEntry(id, host)
      case 'memToggleSkill':
        return toggleSkill(id, host)
      case 'memViewSkill':
        return viewSkill(id, host)
      case 'memSaveSettings':
        return saveSettings(host)
      case 'saveTurnMemory':
        return submitTurn(host)
      default:
        return false
    }
  }

  return {
    load,
    panelHTML,
    summaryText,
    topBadge,
    prepare,
    applyFocus,
    isAction,
    handleEvent,
    isChangeTarget,
    isInputTarget,
    handleChange,
    handleInput,
    openSaveTurn,
    syncTurnTarget,
    get loaded() {
      return loaded
    },
    get error() {
      return error
    },
  }
}

import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync, existsSync } from 'node:fs'

const readPublic = (name) => readFileSync(new URL('../public/' + name, import.meta.url), 'utf8')
const readSprite = () => readFileSync(new URL('../node_modules/lucide-static/sprite.svg', import.meta.url), 'utf8')

test('记忆系统前端：面板、侧栏与聊天接入', () => {
  const index = readPublic('index.html')
  const memory = readPublic('memory.js')
  const memoryCss = readPublic('memory.css')
  const studio = readPublic('studio.js')
  const app = readPublic('app.js')

  assert.match(index, /<link rel="stylesheet" href="\.\/memory\.css" \/>/)
  assert.match(memory, /export function createMemoryUI\(/)
  for (const tab of ['运行时记忆', '项目档案', '记忆空间', '技能管理', '设置'])
    assert.match(memory, new RegExp(tab))
  for (const endpoint of [
    "'memory/state'",
    "'memory/settings'",
    "'memory/runtime'",
    "'memory/documents'",
    "'memory/spaces'",
    "'memory/space-entries/'",
    "'memory/save-turn'",
  ])
    assert.ok(memory.includes(endpoint), 'memory module calls ' + endpoint)
  assert.match(memory, /data-mem-importance="runtime"/)
  assert.match(memory, /data-mem-importance="space_entry"/)
  assert.match(memory, /baseVersion/)
  assert.match(memory, /memRestoreDoc/)
  assert.match(memory, /skills\/toggle/)
  assert.match(memory, /本轮注入约/)
  assert.match(memoryCss, /\.memRefs\b/)
  assert.match(memoryCss, /\.memRow\.off\b/)
  assert.match(memoryCss, /\.memDimmed\b/)
  assert.match(memoryCss, /\.skillToggle/)

  assert.match(studio, /memoryUI/)
  assert.match(studio, /openMemoryRef/)
  assert.match(studio, /saveMemory/)
  assert.match(studio, /memoryRefsHTML\(m\.memoryRefs\)/)
  assert.match(studio, /本回合记忆/)
  assert.match(studio, /data-do="panel"|cmd\('panel', '记忆系统', 'brain', 'memory'/)
  assert.match(studio, /存入记忆/)
  assert.match(studio, /function openPanel\(name, opts = \{\}\)/)
  assert.match(studio, /panel === 'memory'/)
  assert.match(studio, /memoryUI\?\.load\(true\)/)

  assert.match(app, /import \{ createMemoryUI \} from '\.\/memory\.js'/)
  assert.match(app, /memory: \['记忆系统', 'brain'\]/)
  assert.match(app, /'skills', 'memory'\]\.map\(nav\)/)
  assert.match(app, /to === 'memory'\) return studio\.open\(\{ panel: to \}\)/)
  assert.match(app, /const memoryUI = createMemoryUI\(/)
  assert.match(app, /memoryUI,/)
})

test('记忆系统与公共产品/资料前端图标可用', () => {
  const sprite = readSprite()
  for (const name of [
    'brain',
    'history',
    'save',
    'lock',
    'users-round',
    'file-text',
    'library-big',
    'blocks',
    'settings',
    'pencil-line',
    'trash-2',
    'plus',
    'check',
    'search',
    'refresh-cw',
    'x',
  ])
    assert.ok(sprite.includes(`id="${name}"`), 'lucide sprite has icon ' + name)
})

test('公共产品库与共享资料库前端：协作提示、元数据与编辑入口', () => {
  const app = readPublic('app.js')
  const hardware = readPublic('hardware.js')
  const hardwareCss = readPublic('hardware.css')
  const styleCss = readPublic('style.css')

  assert.ok(hardware.includes('公共产品库 · 所有租户共同维护'))
  assert.match(hardware, /最近由 \$\{by\} 更新/)
  assert.match(hardware, /hwByline/)
  assert.match(hardwareCss, /\.hwByline\b/)
  assert.match(hardware, /版本冲突/)

  assert.ok(app.includes('共享资料库（所有租户共同维护）'))
  assert.match(app, /id="sourceEditForm"/)
  assert.match(app, /case 'sourceEdit'/)
  assert.match(app, /case 'sourceEditForm'/)
  assert.match(app, /await api\('save\/sources', \{/)
  assert.match(app, /version: old\.version \?\? 0/)
  assert.match(app, /tags,/)
  assert.match(app, /btn\('编辑', 'sourceEdit', 'pencil-line', '', d\.id\)/)
  assert.doesNotMatch(app, /共享资料只读/)
  assert.doesNotMatch(app, /d\.shared \? '' : btn\('删除'/)
  assert.match(app, /sourceUpdatedText\(d\)/)
  assert.match(app, /<dt>更新人<\/dt>/)
  assert.match(app, /<dt>更新时间<\/dt>/)
  assert.match(styleCss, /\.sourceMeta\b/)

  assert.ok(existsSync(new URL('../public/memory.js', import.meta.url)))
  assert.ok(existsSync(new URL('../public/memory.css', import.meta.url)))
})

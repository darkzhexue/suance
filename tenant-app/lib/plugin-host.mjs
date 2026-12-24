import {
  existsSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  rmSync,
  writeFileSync,
} from 'node:fs'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { randomUUID } from 'node:crypto'

const NAME = /^[a-z0-9]+(?:-[a-z0-9]+)*$/

export const validPluginName = (name) =>
  typeof name === 'string' && name.length <= 64 && NAME.test(name)

// Installed plugins live under DATA_DIR, outside the app's node_modules tree.
// Rewrite bare package imports (for example @deepseek-ai/dsh-tools) to file URLs
// resolved from this application so generated plugins share the host's module
// instances. The /releases/<stamp>/ -> /current/ rewrite keeps imports valid
// across upgrades.
function rewriteImports(code) {
  return code.replace(
    /(\bfrom\s+|\bimport\s+|\bimport\s*\(\s*)(['"])([^'"]+)\2/g,
    (all, lead, quote, spec) => {
      if (/^(?:\.|node:|file:|\/)/.test(spec)) return all
      try {
        const url = import.meta.resolve(spec).replace(/\/releases\/[^/]+\//, '/current/')
        return url.startsWith('file:') ? `${lead}${quote}${url}${quote}` : all
      } catch {
        return all
      }
    },
  )
}

function normalizePlugin(value, name) {
  if (typeof value === 'function') return { name, apply: value }
  if (value && typeof value === 'object' && typeof value.apply === 'function') {
    if (!value.name) value.name = name
    return value
  }
  throw new Error('插件必须 export default 一个 DSH 插件对象（含 apply(ctx) 函数）')
}

export function createPluginHost({ ctx, dir, log = console }) {
  const loaded = new Map()
  const errors = new Map()
  const allTools = () => {
    try {
      return new Set(ctx.tools.names().restrictable)
    } catch {
      return new Set()
    }
  }
  const metaOf = (name) => {
    try {
      return JSON.parse(readFileSync(join(dir, name, 'meta.json'), 'utf8'))
    } catch {
      return {}
    }
  }
  async function unmount(name) {
    const rec = loaded.get(name)
    if (!rec) return null
    loaded.delete(name)
    const out = { name, tools: [...rec.tools] }
    try {
      await rec.fork?.dispose?.()
    } catch (e) {
      log.warn?.('[plugin] dispose failed:', name, e.message)
    }
    return out
  }
  async function mount(name, source, file) {
    mkdirSync(join(dir, name), { recursive: true, mode: 0o700 })
    writeFileSync(file, rewriteImports(source), { encoding: 'utf8', mode: 0o600 })
    const mod = await import(pathToFileURL(file).href + '?v=' + Date.now() + '-' + randomUUID().slice(0, 8))
    const plugin = normalizePlugin(mod.default ?? mod, name)
    const before = allTools()
    const fork = ctx.plugin(plugin)
    try {
      await fork
    } catch (e) {
      try {
        await fork.dispose?.()
      } catch {}
      throw e
    }
    const added = [...allTools()].filter((n) => !before.has(n))
    const rec = { name, fork, tools: added }
    loaded.set(name, rec)
    errors.delete(name)
    return rec
  }
  return {
    async loadAll() {
      if (!existsSync(dir)) return
      for (const entry of readdirSync(dir, { withFileTypes: true })) {
        if (!entry.isDirectory() || !validPluginName(entry.name)) continue
        const folder = join(dir, entry.name)
        const srcFile = join(folder, 'source.mjs')
        const file = join(folder, 'index.mjs')
        const source = existsSync(srcFile)
          ? readFileSync(srcFile, 'utf8')
          : existsSync(file)
            ? readFileSync(file, 'utf8')
            : null
        if (!source) continue
        try {
          await mount(entry.name, source, file)
        } catch (e) {
          errors.set(entry.name, String(e.message || e).slice(0, 300))
          log.warn?.('[plugin] failed to load', entry.name, e.message)
        }
      }
    },
    async install(name, rawCode) {
      if (!validPluginName(name)) throw new Error('插件名必须是小写 kebab-case（a-z0-9-，最长 64）')
      const source = String(rawCode || '')
      if (!source.trim()) throw new Error('插件源码不能为空')
      if (source.length > 200000) throw new Error('插件源码过长（最多 200000 字符）')
      const folder = join(dir, name)
      const srcFile = join(folder, 'source.mjs')
      const file = join(folder, 'index.mjs')
      const oldSource = existsSync(srcFile)
        ? readFileSync(srcFile, 'utf8')
        : existsSync(file)
          ? readFileSync(file, 'utf8')
          : null
      const replaced = oldSource !== null
      await unmount(name)
      try {
        mkdirSync(folder, { recursive: true, mode: 0o700 })
        writeFileSync(srcFile, source, { encoding: 'utf8', mode: 0o600 })
        const rec = await mount(name, source, file)
        writeFileSync(
          join(folder, 'meta.json'),
          JSON.stringify({ name, installedAt: new Date().toISOString() }, null, 2),
          { encoding: 'utf8', mode: 0o600 },
        )
        return { name, tools: rec.tools, replaced }
      } catch (e) {
        await unmount(name)
        try {
          if (oldSource !== null) {
            writeFileSync(srcFile, oldSource, { encoding: 'utf8', mode: 0o600 })
            await mount(name, oldSource, file)
          } else {
            rmSync(folder, { recursive: true, force: true })
          }
        } catch {}
        throw new Error('插件加载失败：' + String(e.message || e).slice(0, 300))
      }
    },
    async remove(name) {
      if (!validPluginName(name)) throw new Error('插件名必须是小写 kebab-case（a-z0-9-，最长 64）')
      const rec = await unmount(name)
      errors.delete(name)
      const folder = join(dir, name)
      const existed = existsSync(folder)
      if (existed) rmSync(folder, { recursive: true, force: true })
      return { name, removed: existed, tools: rec?.tools || [] }
    },
    list() {
      const names = new Set(loaded.keys())
      for (const name of errors.keys()) names.add(name)
      if (existsSync(dir)) {
        for (const entry of readdirSync(dir, { withFileTypes: true })) {
          if (entry.isDirectory() && validPluginName(entry.name)) names.add(entry.name)
        }
      }
      return [...names]
        .filter((name) => {
          const rec = loaded.get(name)
          return (
            rec ||
            errors.has(name) ||
            existsSync(join(dir, name, 'index.mjs')) ||
            existsSync(join(dir, name, 'source.mjs'))
          )
        })
        .sort()
        .map((name) => {
          const rec = loaded.get(name)
          return {
            name,
            loaded: !!rec,
            tools: rec?.tools || [],
            ...(errors.has(name) ? { error: errors.get(name) } : {}),
            ...(metaOf(name).installedAt ? { installedAt: metaOf(name).installedAt } : {}),
          }
        })
    },
    async close() {
      for (const name of [...loaded.keys()]) await unmount(name)
    },
  }
}

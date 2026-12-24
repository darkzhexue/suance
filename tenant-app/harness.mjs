import { Context } from '@deepseek-ai/cordis'
import Persisted from '@deepseek-ai/dsh-session-data-persisted'
import Store from '@deepseek-ai/dsh-session-store'
import * as Jsonl from '@deepseek-ai/dsh-session-persistence-jsonl'
import AgentLoop from '@deepseek-ai/dsh-agent-loop'
import Agents from '@deepseek-ai/dsh-agent'
import Llm from '@deepseek-ai/dsh-llm'
import Projection from '@deepseek-ai/dsh-session-projection'
import SystemPrompt from '@deepseek-ai/dsh-system-prompt'
import Tools, { defineTool } from '@deepseek-ai/dsh-tools'
import * as Native from '@deepseek-ai/dsh-tool-registry-native'
import Skills from '@deepseek-ai/dsh-skill'
import * as Filesystem from '@deepseek-ai/dsh-skill-filesystem'
import { randomUUID } from 'node:crypto'
import { fileURLToPath } from 'node:url'
import { createPluginHost } from './lib/plugin-host.mjs'

export function businessPlugin(definitions) {
  return {
    name: 'compute-workbench',
    inject: ['tools', 'skills'],
    apply(ctx) {
      for (const [name, description, run] of definitions) {
        ctx.tools.register(
          defineTool({
            name,
            description,
            parameters: { input: { type: 'json', required: true, description: '业务参数对象' } },
            output: {
              schema: { type: 'json' },
              render: (_args, value) => [{ type: 'text', text: JSON.stringify(value) }],
            },
            async execute({ input }, exec) {
              exec.signal.throwIfAborted()
              return run(input, exec.signal, ctx)
            },
          }),
        )
      }
    },
  }
}
export async function bootstrap(definitions, runtime) {
  const ctx = new Context()
  const roots = runtime ? [ctx.plugin(Jsonl, { root: runtime.path })] : []
  for (const component of [
    Store,
    Persisted,
    Projection,
    SystemPrompt,
    Tools,
    Native,
    Skills,
    Llm,
    Agents,
    AgentLoop,
  ])
    roots.push(ctx.plugin(component))
  roots.push(
    ctx.plugin(Filesystem, {
      includeDefaultRoots: false,
      watch: false,
      customSkillDirs: [
        fileURLToPath(new URL('./.dsh/skills/', import.meta.url)),
        ...(runtime?.skillDirs || []),
      ],
    }),
  )
  roots.push(ctx.plugin(businessPlugin(definitions)))
  if (runtime) roots.push(ctx.plugin(runtime.plugin))
  await new Promise((r) => setImmediate(r))
  const plugins = runtime?.pluginDir ? createPluginHost({ ctx, dir: runtime.pluginDir }) : null
  if (plugins) await plugins.loadAll()
  const call = async (name, input, signal = AbortSignal.timeout(75000)) => {
    const batch = await ctx.tools.execute({
      calls: [{ id: randomUUID(), type: 'tool-call', name, arguments: JSON.stringify({ input }) }],
      signal,
    })
    const result = batch.results[0].result
    if (result.isError) throw Error(result.error.message)
    return result.value
  }
  return {
    ctx,
    call,
    plugins,
    close: async () => {
      if (plugins) await plugins.close()
      for (const root of roots.reverse()) await root.dispose()
    },
  }
}

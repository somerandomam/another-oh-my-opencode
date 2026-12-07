import { readFile } from "node:fs/promises"
import { homedir } from "node:os"
import { join } from "node:path"
import { z } from "zod"
import type { Plugin } from "@opencode/plugin"

const ref = z.object({ providerID: z.string(), id: z.string(), variant: z.string().optional() })
const modelsSchema = z.record(z.string(), ref)
const bindingSchema = z.object({ name: z.string(), models: modelsSchema })
const output = z.object({ names: z.array(z.string()), selected: z.string().nullable(), models: modelsSchema })
const configSchema = z.object({ agentsByPreset: z.record(z.string(), z.record(z.string(), z.object({ model: z.string().min(3) }))) })
type Models = z.infer<typeof modelsSchema>

export async function registerPresets(ctx: Plugin.Context): Promise<() => Promise<void>> {
  const path = join(process.env.OPENCODE_CONFIG_DIR ?? join(process.env.XDG_CONFIG_HOME ?? join(homedir(), ".config"), "opencode"), "omo-model-presets.json")
  async function config(): Promise<Record<string, Models>> {
    let source: string
    try { source = await readFile(path, "utf8") }
    catch (error) {
      if (error instanceof Error && "code" in error && error.code === "ENOENT") return {}
      throw error
    }
    const parsed = configSchema.parse(JSON.parse(source))
    return Object.fromEntries(Object.entries(parsed.agentsByPreset).map(([name, roles]) => [name, Object.fromEntries(
      Object.entries(roles).map(([agent, { model }]) => {
        const match = /^([^/#\s]+)\/([^#\s]+)(?:#([^#\s]+))?$/.exec(model)
        if (!match) throw new Error(`Invalid model in preset ${name}, agent ${agent}`)
        return [agent, { providerID: match[1], id: match[2], ...(match[3] ? { variant: match[3] } : {}) }]
      }),
    )]))
  }
  async function root(id: string) {
    let session = await ctx.session.get({ sessionID: id })
    const seen = new Set<string>()
    while (session.parentID && !session.fork) {
      if (seen.has(session.id)) throw new Error("Cyclic session ancestry")
      seen.add(session.id)
      session = await ctx.session.get({ sessionID: session.parentID })
    }
    return session
  }
  const queues = new Map<string, Promise<void>>()
  async function serial<T>(id: string, action: () => Promise<T>): Promise<T> {
    const previous = queues.get(id) ?? Promise.resolve()
    const result = previous.then(action, action)
    const settled = result.then(() => {}, () => {})
    queues.set(id, settled)
    try { return await result }
    finally { if (queues.get(id) === settled) queues.delete(id) }
  }
  const key = (id: string) => `preset:${id}`
  const binding = async (id: string) => {
    const value = await ctx.storage.get(key(id))
    return value === undefined ? undefined : bindingSchema.parse(value)
  }
  async function select(sessionID: string, model: z.infer<typeof ref>) {
    await ctx.session.switchModel({ sessionID, model })
  }
  const rpc = await ctx.rpc.register({
    id: "omo.presets",
    methods: {
      list: { input: z.object({ sessionID: z.string() }), output },
      apply: { input: z.object({ sessionID: z.string(), name: z.string() }), output },
    },
    events: { changed: { schema: z.object({ sessionID: z.string(), selected: z.string() }) } },
  }, {
    list: async ({ sessionID }) => {
      const session = await root(sessionID)
      return serial(session.id, async () => {
        const presets = await config(), selected = await binding(session.id)
        return { names: Object.keys(presets), selected: selected?.name ?? null, models: selected?.models ?? {} }
      })
    },
    apply: async ({ sessionID, name }): Promise<z.infer<typeof output>> => {
      const session = await root(sessionID)
      if (session.id !== sessionID) throw new Error("Select a preset from the parent session")
      return serial(session.id, async () => {
        const current = await ctx.session.get({ sessionID })
        const presets = await config(), models = Object.hasOwn(presets, name) ? presets[name] : undefined
        if (!models) throw new Error(`Unknown preset: ${name}`)
        const model = current.agent && Object.hasOwn(models, current.agent) ? models[current.agent] : undefined
        if (!model) throw new Error("Preset has no model for the current primary agent")
        const available = (await ctx.model.list()).data
        for (const candidate of Object.values(models)) {
          const found = available.find(m => m.providerID === candidate.providerID && m.id === candidate.id && m.enabled)
          if (!found) throw new Error(`Model unavailable: ${candidate.providerID}/${candidate.id}`)
          if (candidate.variant && !found.variants.some(v => v.id === candidate.variant)) throw new Error(`Unknown variant: ${candidate.variant}`)
        }
        const previous = await binding(sessionID)
        await ctx.storage.set(key(sessionID), { name, models })
        try { await select(sessionID, model) }
        catch (error) {
          if (previous) await ctx.storage.set(key(sessionID), previous)
          else await ctx.storage.remove(key(sessionID))
          throw error
        }
        // A display notification cannot roll back an already committed switch.
        await rpc.events.emit("changed", { sessionID, selected: name }).catch(error => console.warn("[OmO] preset display notification failed", error))
        return { names: Object.keys(presets), selected: name, models }
      })
    },
  })
  try {
    const hook = await ctx.session.hook("prompt", async ({ sessionID }) => {
      const parent = await root(sessionID)
      await serial(parent.id, async () => {
        const selected = await binding(parent.id)
        if (!selected) return
        const session = await ctx.session.get({ sessionID })
        const model = session.agent && Object.hasOwn(selected.models, session.agent) ? selected.models[session.agent] : undefined
        if (model && (session.model?.providerID !== model.providerID || session.model.id !== model.id || session.model.variant !== model.variant)) {
          await select(sessionID, model)
        }
      })
    })
    return async () => { await hook.dispose(); await rpc.dispose() }
  } catch (error) { await rpc.dispose(); throw error }
}

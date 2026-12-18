import { randomUUID } from "node:crypto"
import { readFile } from "node:fs/promises"
import { homedir } from "node:os"
import { isDeepStrictEqual } from "node:util"
import { join } from "node:path"
import { z } from "zod"
import type { Plugin } from "@opencode/plugin"

import {
  ensurePresetChildAppliedIndex,
  migratePresetChildAppliedIndex,
  outcomeSchema,
  parsePresetChildAppliedKey,
  presetChildAppliedKey,
  presetChildAppliedPrefix,
  presetReceipts,
  PresetRejection,
  withPresetSession,
} from "./preset-receipts"

export { PresetRejection } from "./preset-receipts"

const ref = z.object({ providerID: z.string(), id: z.string(), variant: z.string().optional() })
const modelsSchema = z.record(z.string(), ref)
// `stamp` identifies one act of selecting a preset; bindings stored before it existed have none.
const bindingSchema = z.object({
  name: z.string(),
  models: modelsSchema,
  restore: ref.optional(),
  stamp: z.string().optional(),
})
// One record per session: for every role the preset model it was given and the model it last ran
// with, and the role and model of the previous prompt.
const appliedSchema = z.object({
  name: z.string(),
  stamp: z.string().optional(),
  root: z.string().optional(),
  roles: z.record(z.string(), z.object({ preset: ref, model: ref })),
  last: z.object({ agent: z.string(), model: ref }).optional(),
})
// Records written before roles were tracked name the one role the preset was applied for.
const legacyAppliedSchema = z.object({
  name: z.string(),
  agent: z.string(),
  model: ref,
  stamp: z.string().optional(),
})
// `problem` reports a presets file that cannot be read next to the state it cannot change.
// `stamp` names the selection in force: a client that lost an answer can tell from it whether
// selecting the active preset again took place, which the preset's name cannot show.
// `outcome` answers a question about one request (see `presetReceipts`). `revision` counts the
// changes of the session's preset: an answer that arrives late can be older than an event the
// client has already shown, and only this number puts the two in order.
const output = z.object({
  names: z.array(z.string()),
  selected: z.string().nullable(),
  models: modelsSchema,
  problem: z.string().optional(),
  stamp: z.string().optional(),
  outcome: outcomeSchema.optional(),
  revision: z.number().optional(),
})
const requestID = z.string().min(1).max(128)
const configSchema = z.object({
  agentsByPreset: z.record(
    z.string(),
    z.record(z.string(), z.object({ model: z.string().min(3) })),
  ),
})
// The message is the whole payload: the client shows it to the user as is.
const errors = { "preset.rejected": z.object({}).optional() }

export type ModelRef = z.infer<typeof ref>
type Models = z.infer<typeof modelsSchema>
export type Applied = z.infer<typeof appliedSchema>

/** The host reports an unset variant as "default". */
export function sameModel(a: ModelRef | undefined, b: ModelRef | undefined): boolean {
  if (!a || !b) return a === b
  return (
    a.providerID === b.providerID &&
    a.id === b.id &&
    (a.variant ?? "default") === (b.variant ?? "default")
  )
}

/**
 * The host's name for "no variant" is "default". Always send it: host clients merge a selected
 * model into the one they hold, so a model sent without a variant keeps the previous variant
 * and the client sends that stale variant back with the next prompt.
 */
export function selectable(model: ModelRef): ModelRef {
  return { providerID: model.providerID, id: model.id, variant: model.variant ?? "default" }
}

export function parsePresetConfig(source: string): Record<string, Models> {
  let json: unknown
  try {
    json = JSON.parse(source)
  } catch {
    throw new PresetRejection("omo-model-presets.json is not valid JSON")
  }
  const parsed = configSchema.safeParse(json)
  if (!parsed.success)
    throw new PresetRejection(
      "omo-model-presets.json must map agentsByPreset.<preset>.<agent>.model to a model string",
    )
  return Object.fromEntries(
    Object.entries(parsed.data.agentsByPreset).map(([name, roles]) => [
      name,
      Object.fromEntries(
        Object.entries(roles).map(([agent, { model }]) => {
          const match = /^([^/#\s]+)\/([^#\s]+)(?:#([^#\s]+))?$/.exec(model)
          if (!match)
            throw new PresetRejection(
              `Invalid model in preset ${name}, agent ${agent}: use provider/model or provider/model#variant`,
            )
          return [
            agent,
            { providerID: match[1], id: match[2], ...(match[3] ? { variant: match[3] } : {}) },
          ]
        }),
      ),
    ]),
  )
}

/** A missing file means no presets. A file that is there but cannot be read is the user's to fix, like a broken one. */
export async function readPresetConfig(path: string): Promise<Record<string, Models>> {
  let source: string
  try {
    source = await readFile(path, "utf8")
  } catch (error) {
    const code =
      error instanceof Error && "code" in error && typeof error.code === "string"
        ? error.code
        : undefined
    if (code === "ENOENT") return {}
    throw new PresetRejection(
      "omo-model-presets.json cannot be read" + (code ? " (" + code + ")" : ""),
    )
  }
  return parsePresetConfig(source)
}

/**
 * The agent the host runs for a session that names none. The host lists that agent first; a
 * first entry that is a subagent or hidden means the host has no default to offer.
 */
export function defaultAgent(
  agents: readonly { readonly id: string; readonly mode: string; readonly hidden?: boolean }[],
): string | undefined {
  const first = agents.at(0)
  return first && first.mode !== "subagent" && !first.hidden ? String(first.id) : undefined
}

export function readApplied(value: unknown): Applied | undefined {
  const current = appliedSchema.safeParse(value)
  if (current.success) return current.data
  const legacy = legacyAppliedSchema.safeParse(value)
  if (!legacy.success) return undefined
  const { name, agent, model, stamp } = legacy.data
  return { name, ...(stamp ? { stamp } : {}), roles: { [agent]: { preset: model, model } } }
}

export function sameApplied(a: Applied | undefined, b: Applied): boolean {
  return (
    a !== undefined &&
    a.name === b.name &&
    a.stamp === b.stamp &&
    a.root === b.root &&
    a.last?.agent === b.last?.agent &&
    sameModel(a.last?.model, b.last?.model) &&
    Object.keys(a.roles).length === Object.keys(b.roles).length &&
    Object.entries(b.roles).every(
      ([id, role]) =>
        Object.hasOwn(a.roles, id) &&
        sameModel(a.roles[id].preset, role.preset) &&
        sameModel(a.roles[id].model, role.model),
    )
  )
}

/**
 * A preset gives each role its model once per selection. After that the role's model belongs to
 * the user: a hand-picked model stays through later prompts and through visits to other roles,
 * until a preset is selected again (even the same one) or the mapped model changes.
 * A role the preset does not name is never switched, but its prompt is recorded as the previous
 * one: otherwise the model it ran with would look like a hand pick of the role that follows.
 * Returns the model the role runs with and the record to keep.
 *
 * `confirm` works around the host TUI. It merges a selected model into the one it holds, so the
 * model it announces for a newly chosen role keeps the previous model's variant in its store.
 * The TUI then never sees its own selection confirmed and sends it with every later message,
 * over the preset. Announcing that model once more with its default variant named lets the TUI
 * confirm it and follow the session again.
 */
export function presetSwitch(input: {
  preset: string
  stamp: string | undefined
  agent: string | undefined
  models: Models
  current: ModelRef | undefined
  applied: Applied | undefined
}): { model: ModelRef; switch: boolean; confirm?: ModelRef; applied: Applied } | undefined {
  const { preset, stamp, agent, models, current } = input
  if (agent === undefined) return undefined
  const applied =
    input.applied && input.applied.name === preset && input.applied.stamp === stamp
      ? input.applied
      : undefined
  const record = (roles: Applied["roles"], model: ModelRef): Applied => ({
    name: preset,
    ...(stamp ? { stamp } : {}),
    roles,
    last: { agent, model },
  })
  const desired = Object.hasOwn(models, agent) ? models[agent] : undefined
  if (!desired)
    return current
      ? { model: current, switch: false, applied: record(applied?.roles ?? {}, current) }
      : undefined
  const role = applied && Object.hasOwn(applied.roles, agent) ? applied.roles[agent] : undefined
  const leftover =
    applied?.last !== undefined &&
    applied.last.agent !== agent &&
    sameModel(current, applied.last.model)
  const first = !role || !sameModel(role.preset, desired)
  const model = first
    ? desired
    : // A client that keeps no model per role leaves the previous role's model on the session.
      leftover
      ? role.model
      : (current ?? role.model)
  const unnamed = (value: ModelRef | undefined) => (value?.variant ?? "default") === "default"
  const stale =
    first &&
    current !== undefined &&
    !leftover &&
    !sameModel(current, desired) &&
    unnamed(current) &&
    applied?.last !== undefined &&
    !unnamed(applied.last.model)
  return {
    model,
    switch: !sameModel(current, model),
    ...(stale ? { confirm: current } : {}),
    applied: record({ ...applied?.roles, [agent]: { preset: desired, model } }, model),
  }
}

export async function registerPresets(ctx: Plugin.Context): Promise<() => Promise<void>> {
  const path = join(
    process.env.OPENCODE_CONFIG_DIR ??
      join(process.env.XDG_CONFIG_HOME ?? join(homedir(), ".config"), "opencode"),
    "omo-model-presets.json",
  )
  const config = () => readPresetConfig(path)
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
  type SessionContextRef = {
    readonly agent?: string
    readonly location?: { readonly directory: string }
  }
  const locationOf = (session?: SessionContextRef) => {
    const directory = session?.location?.directory ?? ctx.location?.directory
    return directory ? { location: { directory } } : undefined
  }
  const key = (id: string) => `preset:${id}`
  const appliedPrefix = "preset-applied:"
  const appliedKey = (id: string) => appliedPrefix + id
  const parseBinding = (value: unknown) => {
    if (value === undefined) return undefined
    const parsed = bindingSchema.safeParse(value)
    if (parsed.success) return parsed.data
    console.warn("[OmO] ignoring malformed preset binding", parsed.error.issues)
    return undefined
  }
  const binding = async (id: string) => parseBinding(await ctx.storage.get(key(id)))
  // A rejected KV write may have committed before losing its acknowledgement.
  async function mutateBinding(
    id: string,
    previousRaw: unknown,
    write: () => Promise<void>,
    mayHaveChanged: (value: boolean) => void,
  ) {
    mayHaveChanged(true)
    try {
      await write()
    } catch (error) {
      const unchanged = await ctx.storage.get(key(id)).then(
        value => isDeepStrictEqual(value, previousRaw),
        () => false,
      )
      if (unchanged) mayHaveChanged(false)
      throw error
    }
  }
  async function removeAppliedFamily(rootID: string) {
    await ctx.storage
      .remove(appliedKey(rootID))
      .catch(error => console.warn("[OmO] could not drop the preset's role record", error))
    if (!("scan" in ctx.storage) || typeof ctx.storage.scan !== "function") return
    const prefix = presetChildAppliedPrefix(rootID)
    try {
      let after: string | undefined
      for (;;) {
        const page = await ctx.storage.scan({ prefix, after, limit: 100 })
        for (const entry of page.entries) {
          const pair = parsePresetChildAppliedKey(entry.key)
          if (!pair || pair.rootID !== rootID || pair.childID === rootID) continue
          await withPresetSession(pair.childID, async () => {
            await ctx.storage.remove(appliedKey(pair.childID))
            await ctx.storage.remove(entry.key)
          })
        }
        if (!page.next || page.next === after || !page.entries.length) break
        after = page.next
      }
    } catch (error) {
      console.warn("[OmO] could not drop child preset role records", error)
    }
  }
  const applied = async (id: string) => readApplied(await ctx.storage.get(appliedKey(id)))
  const agentOf = async (session: SessionContextRef) =>
    session.agent ?? defaultAgent((await ctx.agent.list(locationOf(session))).data)
  const receipts = presetReceipts(ctx.storage)
  const revisionKey = (id: string) => `preset-revision:${id}`
  const revision = async (id: string) => {
    const stored = z
      .number()
      .int()
      .nonnegative()
      .safeParse(await ctx.storage.get(revisionKey(id)))
    return stored.success ? stored.data : 0
  }
  // The change itself already happened; without the new number clients cannot order it, which they tolerate.
  async function advance(id: string): Promise<number | undefined> {
    try {
      const next = (await revision(id)) + 1
      await ctx.storage.set(revisionKey(id), next)
      return next
    } catch (error) {
      console.warn("[OmO] could not advance the preset revision", error)
      return undefined
    }
  }
  async function select(sessionID: string, model: ModelRef) {
    await ctx.session.switchModel({ sessionID, model: selectable(model) })
  }
  // The active preset works from the models stored with it, so a presets file that cannot be
  // read must not hide that preset or the way out of it.
  async function catalog(): Promise<{ names: string[]; problem?: string }> {
    try {
      return { names: Object.keys(await config()) }
    } catch (error) {
      if (error instanceof PresetRejection) return { names: [], problem: error.message }
      throw error
    }
  }
  // What every call reports about a session: the catalog, the active preset and the revision.
  async function state(rootID: string) {
    const selected = await binding(rootID)
    return {
      ...(await catalog()),
      selected: selected?.name ?? null,
      models: selected?.models ?? {},
      ...(selected?.stamp ? { stamp: selected.stamp } : {}),
      revision: await revision(rootID),
    }
  }
  type Available = { readonly providerID: string; readonly id: string; readonly enabled: boolean }
  // What the host runs for a session that never had a model selected, in the host's own order:
  // the agent's configured model, the model of the session's last assistant message, the host default.
  async function implicit(
    sessionID: string,
    agentID: string,
    available: readonly Available[],
    session?: SessionContextRef,
  ): Promise<ModelRef | undefined> {
    const location = locationOf(session)
    const usable = (model: { providerID: string; id: string }) =>
      available.some(m => m.providerID === model.providerID && m.id === model.id && m.enabled)
    const plain = (model: ModelRef): ModelRef => ({
      providerID: model.providerID,
      id: model.id,
      ...(model.variant ? { variant: model.variant } : {}),
    })
    const configured = (await ctx.agent.list(location)).data.find(
      agent => agent.id === agentID,
    )?.model
    if (configured && usable(configured)) return plain(configured)
    const last = (await ctx.session.context({ sessionID })).findLast(
      message => message.type === "assistant",
    )
    if (last?.type === "assistant" && usable(last.model)) return plain(last.model)
    const fallback = (await ctx.model.default(location)).data
    return fallback && usable(fallback)
      ? { providerID: fallback.providerID, id: fallback.id }
      : undefined
  }
  await migratePresetChildAppliedIndex(ctx)
  const rpc = await ctx.rpc.register(
    {
      id: "omo.presets",
      methods: {
        list: { input: z.object({ sessionID: z.string() }), output, errors },
        apply: {
          input: z.object({
            sessionID: z.string(),
            name: z.string(),
            request: requestID.optional(),
          }),
          output,
          errors,
        },
        clear: {
          input: z.object({ sessionID: z.string(), request: requestID.optional() }),
          output,
          errors,
        },
        outcome: { input: z.object({ sessionID: z.string(), request: requestID }), output, errors },
      },
      events: {
        changed: {
          schema: z.object({
            sessionID: z.string(),
            selected: z.string().nullable(),
            stamp: z.string().optional(),
            revision: z.number().optional(),
          }),
        },
      },
    },
    {
      list: async ({ sessionID }, call) => {
        try {
          const session = await root(sessionID)
          return await withPresetSession(session.id, () => state(session.id))
        } catch (error) {
          if (error instanceof PresetRejection) return call.error("preset.rejected", error.message)
          throw error
        }
      },
      outcome: async ({ sessionID, request }, call) => {
        try {
          const session = await root(sessionID)
          return await withPresetSession(session.id, async () => {
            const outcome = await receipts.outcome(session.id, request)
            return { ...(await state(session.id)), ...(outcome ? { outcome } : {}) }
          })
        } catch (error) {
          if (error instanceof PresetRejection) return call.error("preset.rejected", error.message)
          throw error
        }
      },
      apply: async ({ sessionID, name, request }, call) => {
        try {
          const session = await root(sessionID)
          if (session.id !== sessionID)
            throw new PresetRejection("Select a preset from the parent session")
          return await withPresetSession(session.id, () =>
            receipts.settle(
              sessionID,
              request,
              async mayHaveChanged => {
                const current = await ctx.session.get({ sessionID })
                const presets = await config(),
                  models = Object.hasOwn(presets, name) ? presets[name] : undefined
                if (!models) throw new PresetRejection(`Unknown preset: ${name}`)
                const agent = await agentOf(current)
                const model =
                  agent !== undefined && Object.hasOwn(models, agent) ? models[agent] : undefined
                if (!model || agent === undefined)
                  throw new PresetRejection(
                    `Preset ${name} has no model for the current agent${agent ? " " + agent : ""}`,
                  )
                const available = (await ctx.model.list(locationOf(current))).data
                for (const candidate of Object.values(models)) {
                  const found = available.find(
                    m =>
                      m.providerID === candidate.providerID && m.id === candidate.id && m.enabled,
                  )
                  if (!found)
                    throw new PresetRejection(
                      `Model unavailable: ${candidate.providerID}/${candidate.id}`,
                    )
                  if (candidate.variant && !found.variants.some(v => v.id === candidate.variant))
                    throw new PresetRejection(
                      `Unknown variant ${candidate.variant} for ${candidate.providerID}/${candidate.id}`,
                    )
                }
                const previousRaw = await ctx.storage.get(key(sessionID))
                const previous = parseBinding(previousRaw)
                // Remember the model that preceded the first preset, so clearing can return to it.
                const restore = previous
                  ? previous.restore
                  : (current.model ?? (await implicit(sessionID, agent, available, current)))
                // A new stamp per selection: choosing a preset again reaches sessions that hold a manual model.
                const stamp = randomUUID()
                await mutateBinding(
                  sessionID,
                  previousRaw,
                  () =>
                    ctx.storage.set(key(sessionID), {
                      name,
                      models,
                      stamp,
                      ...(restore ? { restore } : {}),
                    }),
                  mayHaveChanged,
                )
                try {
                  await select(sessionID, model)
                } catch (error) {
                  try {
                    if (previousRaw === undefined) await ctx.storage.remove(key(sessionID))
                    else await ctx.storage.set(key(sessionID), previousRaw)
                    if (sameModel((await ctx.session.get({ sessionID })).model, current.model))
                      mayHaveChanged(false)
                  } catch {
                    /* If either rollback or model readback fails, the outcome is unknown. */
                  }
                  throw error
                }
                // The preset is in force from here on. The first prompt writes this record again if it is missing.
                await ctx.storage
                  .set(appliedKey(sessionID), {
                    name,
                    stamp,
                    roles: { [agent]: { preset: model, model } },
                    last: { agent, model },
                  })
                  .catch(error =>
                    console.warn("[OmO] could not record the preset's role model", error),
                  )
                const changed = await advance(sessionID)
                // A display notification cannot roll back an already committed switch.
                await rpc.events
                  .emit("changed", {
                    sessionID,
                    selected: name,
                    stamp,
                    ...(changed === undefined ? {} : { revision: changed }),
                  })
                  .catch(error => console.warn("[OmO] preset display notification failed", error))
                return {
                  names: Object.keys(presets),
                  selected: name,
                  models,
                  stamp,
                  ...(changed === undefined ? {} : { revision: changed }),
                }
              },
              () => state(sessionID),
            ),
          )
        } catch (error) {
          if (error instanceof PresetRejection) return call.error("preset.rejected", error.message)
          throw error
        }
      },
      clear: async ({ sessionID, request }, call) => {
        try {
          const session = await root(sessionID)
          if (session.id !== sessionID)
            throw new PresetRejection("Clear the preset from the parent session")
          await ensurePresetChildAppliedIndex(ctx)
          return await withPresetSession(session.id, () =>
            receipts.settle(
              sessionID,
              request,
              async mayHaveChanged => {
                const previousRaw = await ctx.storage.get(key(sessionID))
                const previous = parseBinding(previousRaw)
                // Everything that can fail is read before the preset is removed: once it is gone the
                // answer must say so, whatever happens to the file or to the steps that follow.
                const listing = await catalog()
                const current = previous?.restore ? await ctx.session.get({ sessionID }) : undefined
                await mutateBinding(
                  sessionID,
                  previousRaw,
                  () => ctx.storage.remove(key(sessionID)),
                  mayHaveChanged,
                )
                await removeAppliedFamily(sessionID)
                if (previous?.restore && !sameModel(current?.model, previous.restore)) {
                  await select(sessionID, previous.restore).catch(error =>
                    console.warn("[OmO] could not restore the pre-preset model", error),
                  )
                }
                const hadBinding = previousRaw !== undefined
                // Clearing a session that has no preset changes nothing and is no new revision.
                const changed = hadBinding ? await advance(sessionID) : await revision(sessionID)
                if (hadBinding)
                  await rpc.events
                    .emit("changed", {
                      sessionID,
                      selected: null,
                      ...(changed === undefined ? {} : { revision: changed }),
                    })
                    .catch(error => console.warn("[OmO] preset display notification failed", error))
                return {
                  ...listing,
                  selected: null,
                  models: {},
                  ...(changed === undefined ? {} : { revision: changed }),
                }
              },
              () => state(sessionID),
            ),
          )
        } catch (error) {
          if (error instanceof PresetRejection) return call.error("preset.rejected", error.message)
          throw error
        }
      },
    },
  )
  try {
    const hook = await ctx.session.hook("prompt", async ({ sessionID }) => {
      const parent = await root(sessionID)
      const inLock = <T>(work: () => Promise<T>) =>
        parent.id === sessionID
          ? withPresetSession(parent.id, work)
          : withPresetSession(parent.id, () => withPresetSession(sessionID, work))
      await inLock(async () => {
        const selected = await binding(parent.id)
        if (!selected) return
        const session = await ctx.session.get({ sessionID })
        const known = await applied(sessionID)
        const decision = presetSwitch({
          preset: selected.name,
          stamp: selected.stamp,
          agent: await agentOf(session),
          models: selected.models,
          current: session.model,
          applied: known,
        })
        if (!decision) return
        if (decision.switch) await select(sessionID, decision.model)
        if (decision.confirm) {
          await select(sessionID, decision.confirm)
          await select(sessionID, decision.model)
        }
        const nextApplied =
          parent.id === sessionID ? decision.applied : { ...decision.applied, root: parent.id }
        if (
          parent.id !== sessionID &&
          (await ctx.storage.get(presetChildAppliedKey(parent.id, sessionID))) === undefined
        ) {
          await ctx.storage.set(presetChildAppliedKey(parent.id, sessionID), 1)
        }
        if (!sameApplied(known, nextApplied)) {
          await ctx.storage.set(appliedKey(sessionID), nextApplied)
        }
      })
    })
    return async () => {
      await hook.dispose()
      await rpc.dispose()
    }
  } catch (error) {
    await rpc.dispose()
    throw error
  }
}

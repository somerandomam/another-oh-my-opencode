import type { Plugin } from "@opencode/plugin"
import { z } from "zod"
import { presetRequestPrefix } from "./preset-request-id"

export const outcomeSchema = z.object({
  result: z.enum(["done", "refused", "failed", "withdrawn"]),
  message: z.string().optional(),
})
const receiptSchema = z.union([outcomeSchema, z.literal("claimed")])
const legacyEntry = outcomeSchema.extend({ id: z.string() })
/** A request the user can correct, unlike an internal failure. */
export class PresetRejection extends Error {}

const legacyKey = (sessionID: string) => "preset-requests:" + sessionID
export const presetReceiptPrefix = (sessionID: string) =>
  `preset-receipt:${JSON.stringify(sessionID)}:`
export const presetChildAppliedScanPrefix = "preset-applied-child:"
export const presetChildAppliedPrefix = (rootID: string) =>
  `${presetChildAppliedScanPrefix}${JSON.stringify(rootID)}:`
export const presetChildAppliedKey = (rootID: string, childID: string) =>
  presetChildAppliedPrefix(rootID) + JSON.stringify(childID)
export const presetChildAppliedMigratedKey = "preset-meta:child-applied-index-v1"
const appliedScanPrefix = "preset-applied:"

export function parsePresetChildAppliedKey(
  key: string,
): { rootID: string; childID: string } | undefined {
  if (!key.startsWith(presetChildAppliedScanPrefix)) return undefined
  const match = /^("(?:[^"\\]|\\.)*"):("(?:[^"\\]|\\.)*")$/.exec(
    key.slice(presetChildAppliedScanPrefix.length),
  )
  if (!match) return undefined
  try {
    return { rootID: JSON.parse(match[1]), childID: JSON.parse(match[2]) }
  } catch {
    return undefined
  }
}

function isNotFoundError(error: unknown, expectedID: string): boolean {
  return (
    typeof error === "object" &&
    error !== null &&
    "_tag" in error &&
    (error._tag === "Session.NotFoundError" || error._tag === "SessionNotFoundError") &&
    "sessionID" in error &&
    error.sessionID === expectedID
  )
}

const completedMigrations = new WeakSet<object>()
const inFlightMigrations = new WeakMap<object, Promise<void>>()

/**
 * One-time backfill of `preset-applied-child:<root>:<child>` for child `preset-applied:<child>`
 * records written by older versions (both records that already carry `root` and pre-`root` records
 * whose parent must be resolved via `session.get`). Throws when migration cannot complete so callers
 * like `clear` and `catchUp` never treat an incomplete index as authoritative.
 */
export async function ensurePresetChildAppliedIndex(
  ctx: Pick<Plugin.Context, "storage" | "session">,
  signal?: AbortSignal,
): Promise<void> {
  if (
    !("scan" in ctx.storage) ||
    typeof ctx.storage.scan !== "function" ||
    !("get" in ctx.storage) ||
    typeof ctx.storage.get !== "function" ||
    !("set" in ctx.storage) ||
    typeof ctx.storage.set !== "function"
  )
    return
  if (completedMigrations.has(ctx.storage)) return
  const existing = inFlightMigrations.get(ctx.storage)
  if (existing) {
    try {
      await existing
      return
    } catch {
      /* Previous attempt failed; run a fresh attempt below. */
    }
  }
  const run = (async (): Promise<void> => {
    if ((await ctx.storage.get(presetChildAppliedMigratedKey)) === 1) {
      completedMigrations.add(ctx.storage)
      return
    }
    let firstError: unknown
    let after: string | undefined
    while (!signal?.aborted) {
      const page = await ctx.storage.scan({ prefix: appliedScanPrefix, after, limit: 100 })
      for (const entry of page.entries) {
        if (signal?.aborted)
          throw signal.reason ?? new Error("Preset child index migration aborted")
        const childID = entry.key.slice(appliedScanPrefix.length)
        if (!childID) continue
        let rootID =
          typeof entry.value === "object" &&
          entry.value !== null &&
          "root" in entry.value &&
          typeof entry.value.root === "string" &&
          entry.value.root
            ? entry.value.root
            : undefined
        if (!rootID) {
          let queriedID = childID
          try {
            let session = await ctx.session.get({ sessionID: queriedID })
            const seen = new Set<string>()
            while (session.parentID && !session.fork) {
              if (seen.has(session.id)) throw new Error("Cyclic session ancestry")
              seen.add(session.id)
              queriedID = session.parentID
              session = await ctx.session.get({ sessionID: queriedID })
            }
            if (session.id !== childID) rootID = session.id
          } catch (error) {
            if (isNotFoundError(error, queriedID)) {
              if (
                queriedID !== childID &&
                "remove" in ctx.storage &&
                typeof ctx.storage.remove === "function"
              ) {
                try {
                  await withPresetSession(childID, () => ctx.storage.remove(entry.key))
                } catch (removeError) {
                  firstError ??= removeError
                }
              }
              continue
            }
            firstError ??= error
            continue
          }
        }
        if (!rootID || rootID === childID) continue
        try {
          await withPresetSession(rootID, () =>
            withPresetSession(childID, async () => {
              const latest = await ctx.storage.get(entry.key)
              if (latest === undefined) return
              await ctx.storage.set(presetChildAppliedKey(rootID, childID), 1)
              if (
                typeof latest === "object" &&
                latest !== null &&
                !("root" in latest && latest.root === rootID)
              ) {
                await ctx.storage.set(entry.key, { ...latest, root: rootID })
              }
            }),
          )
        } catch (error) {
          firstError ??= error
        }
      }
      if (!page.next || page.next === after || !page.entries.length) break
      after = page.next
    }
    if (signal?.aborted) throw signal.reason ?? new Error("Preset child index migration aborted")
    if (firstError !== undefined) throw firstError
    await ctx.storage.set(presetChildAppliedMigratedKey, 1)
    completedMigrations.add(ctx.storage)
  })()
  inFlightMigrations.set(ctx.storage, run)
  try {
    await run
  } finally {
    if (inFlightMigrations.get(ctx.storage) === run) inFlightMigrations.delete(ctx.storage)
  }
}

export async function migratePresetChildAppliedIndex(
  ctx: Pick<Plugin.Context, "storage" | "session">,
  signal?: AbortSignal,
): Promise<void> {
  try {
    await ensurePresetChildAppliedIndex(ctx, signal)
  } catch (error) {
    console.warn("[OmO] could not migrate child preset records", error)
  }
}

// All registrations in this runtime serialize changes and receipt cleanup by root session.
const queues = new Map<string, Promise<void>>()
export async function withPresetSession<T>(id: string, action: () => Promise<T>): Promise<T> {
  const previous = queues.get(id) ?? Promise.resolve()
  const result = previous.then(action, action)
  const settled = result.then(
    () => {},
    () => {},
  )
  queues.set(id, settled)
  try {
    return await result
  } finally {
    if (queues.get(id) === settled) queues.delete(id)
  }
}

/** All operations run inside the preset queue for this root session. */
export function presetReceipts(storage: Pick<Plugin.Context["storage"], "get" | "set">) {
  const key = (sessionID: string, id: string) => presetReceiptPrefix(sessionID) + JSON.stringify(id)
  async function lookup(sessionID: string, id: string) {
    const stored = await storage.get(key(sessionID, id))
    if (stored !== undefined) {
      const parsed = receiptSchema.safeParse(stored)
      if (!parsed.success)
        console.warn("[OmO] treating malformed preset receipt as claimed", parsed.error.issues)
      return { receipt: parsed.success ? parsed.data : ("claimed" as const) }
    }
    const raw = await storage.get(legacyKey(sessionID))
    if (Array.isArray(raw)) {
      for (const entry of raw) {
        if (!entry || typeof entry !== "object" || entry.id !== id) continue
        const parsed = legacyEntry.safeParse(entry)
        return { receipt: parsed.success ? parsed.data : ("claimed" as const) }
      }
    }
    // Pre-upgrade pickers issued bare UUIDs. Known entries still win for custom RPC clients.
    const incomplete = Array.isArray(raw)
      ? raw.length >= 8 || raw.some(entry => typeof entry?.id !== "string")
      : raw != null
    return {
      receipt: undefined,
      possiblyEvicted: incomplete && !id.startsWith(presetRequestPrefix),
    }
  }
  async function outcome(sessionID: string, id: string) {
    const { receipt, possiblyEvicted } = await lookup(sessionID, id)
    if (receipt !== undefined)
      return receipt === "claimed" ? undefined : outcomeSchema.parse(receipt)
    // Never confirm a withdrawal unless it is durable AND the request was not previously run.
    const marker = possiblyEvicted ? "claimed" : { result: "withdrawn" as const }
    try {
      await storage.set(key(sessionID, id), marker)
    } catch (error) {
      console.warn("[OmO] could not withdraw a preset request", error)
      return undefined
    }
    return marker === "claimed" ? undefined : marker
  }
  async function settle<T, S>(
    sessionID: string,
    id: string | undefined,
    change: (mayHaveChanged: (value: boolean) => void) => Promise<T>,
    current: () => Promise<S>,
  ): Promise<T | S> {
    if (id === undefined) return change(() => {})
    const { receipt } = await lookup(sessionID, id)
    if (receipt === "claimed") throw new Error("The outcome of this preset request is unknown")
    switch (receipt?.result) {
      case "withdrawn":
        throw new PresetRejection("This request was withdrawn by its client before it arrived")
      case "refused":
        throw new PresetRejection(receipt.message ?? "This preset request was refused")
      case "failed":
        throw new Error("This preset request failed")
      case "done":
        return current()
    }
    const receiptKey = key(sessionID, id)
    // If the host stops between changing the preset and finalizing the receipt, do not replay
    // or invent an outcome. A failed claim write, conversely, must prevent the change itself.
    await storage.set(receiptKey, "claimed")
    const finish = (value: z.infer<typeof outcomeSchema>) =>
      storage
        .set(receiptKey, value)
        .catch(error =>
          console.warn("[OmO] could not record the outcome of a preset request", error),
        )
    let uncertain = false
    try {
      const changed = await change(value => {
        uncertain = value
      })
      await finish({ result: "done" })
      return changed
    } catch (error) {
      if (error instanceof PresetRejection)
        await finish({ result: "refused", message: error.message })
      else if (!uncertain) await finish({ result: "failed" })
      throw error
    }
  }
  return { outcome, settle }
}

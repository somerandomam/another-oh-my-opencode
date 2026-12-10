import { setTimeout as wait } from "node:timers/promises"
import type { Plugin } from "@opencode/plugin"

import {
  ensurePresetChildAppliedIndex,
  parsePresetChildAppliedKey,
  presetChildAppliedKey,
  presetChildAppliedPrefix,
  presetChildAppliedScanPrefix,
  presetReceiptPrefix,
  withPresetSession,
} from "./preset-receipts"

const appliedPrefix = "preset-applied:"
const statePrefixes = ["preset:", appliedPrefix, "preset-revision:", "preset-requests:"]
const receiptPrefix = "preset-receipt:"

async function* keys(ctx: Plugin.Context, prefix: string, signal: AbortSignal) {
  let after: string | undefined
  while (!signal.aborted) {
    const page = await ctx.storage.scan({ prefix, after, limit: 100 })
    for (const { key } of page.entries) {
      if (signal.aborted) return
      yield key
    }
    if (!page.next || page.next === after || !page.entries.length) return
    after = page.next
  }
}

async function removeState(
  ctx: Plugin.Context,
  id: string,
  signal: AbortSignal,
  extraKeys: readonly string[] = [],
) {
  await ensurePresetChildAppliedIndex(ctx, signal)
  await withPresetSession(id, async () => {
    if ("get" in ctx.storage && typeof ctx.storage.get === "function") {
      const current = await ctx.storage.get(appliedPrefix + id)
      if (
        typeof current === "object" &&
        current !== null &&
        "root" in current &&
        typeof current.root === "string" &&
        current.root
      ) {
        await ctx.storage.remove(presetChildAppliedKey(current.root, id))
      }
    }
    for (const prefix of statePrefixes) {
      if (signal.aborted) return
      await ctx.storage.remove(prefix + id)
    }
    for (const extra of extraKeys) {
      if (signal.aborted) return
      await ctx.storage.remove(extra)
    }
    for await (const key of keys(ctx, presetReceiptPrefix(id), signal))
      await ctx.storage.remove(key)
    for await (const key of keys(ctx, presetChildAppliedPrefix(id), signal)) {
      const pair = parsePresetChildAppliedKey(key)
      if (pair && pair.rootID === id && pair.childID !== id) {
        await withPresetSession(pair.childID, async () => {
          await ctx.storage.remove(appliedPrefix + pair.childID)
          await ctx.storage.remove(key)
        })
      } else {
        await ctx.storage.remove(key)
      }
    }
  })
}

function receiptOwner(key: string): string | undefined {
  // Receipt keys contain two independently JSON-quoted IDs, not two colon-delimited strings.
  const match = /^("(?:[^"\\]|\\.)*"):/.exec(key.slice(receiptPrefix.length))
  if (!match) return
  try {
    return JSON.parse(match[1])
  } catch {
    return
  }
}

async function catchUp(ctx: Plugin.Context, signal: AbortSignal) {
  await ensurePresetChildAppliedIndex(ctx, signal)
  const ids = new Set<string>()
  const childIndexByChild = new Map<string, string[]>()
  for (const prefix of [...statePrefixes, receiptPrefix, presetChildAppliedScanPrefix]) {
    for await (const key of keys(ctx, prefix, signal)) {
      if (prefix === presetChildAppliedScanPrefix) {
        const pair = parsePresetChildAppliedKey(key)
        if (!pair) continue
        ids.add(pair.rootID)
        ids.add(pair.childID)
        const list = childIndexByChild.get(pair.childID) ?? []
        list.push(key)
        childIndexByChild.set(pair.childID, list)
        continue
      }
      const id = prefix === receiptPrefix ? receiptOwner(key) : key.slice(prefix.length)
      if (id) ids.add(id)
    }
  }
  let incomplete: unknown
  for (const sessionID of ids) {
    if (signal.aborted) return
    try {
      await ctx.session.get({ sessionID })
    } catch (error) {
      // The in-process session domain and HTTP client use different tags for the same lookup.
      if (
        typeof error === "object" &&
        error !== null &&
        "_tag" in error &&
        (error._tag === "Session.NotFoundError" || error._tag === "SessionNotFoundError")
      ) {
        if ("sessionID" in error && error.sessionID === sessionID)
          await removeState(ctx, sessionID, signal, childIndexByChild.get(sessionID))
      } else incomplete ??= error
    }
  }
  if (incomplete !== undefined) throw incomplete
}

const firstPause = 100,
  longestPause = 60_000

/** The wait before subscribing again: it doubles while streams end early and starts over after one that held. */
export function retryPause(last: number | undefined, held: number): number {
  return last === undefined || held >= longestPause ? firstPause : Math.min(longestPause, last * 2)
}

export function registerPresetCleanup(ctx: Plugin.Context): () => Promise<void> {
  const stop = new AbortController()
  async function run() {
    let pause: number | undefined
    while (!stop.signal.aborted) {
      const attempt = new AbortController()
      const signal = AbortSignal.any([stop.signal, attempt.signal])
      const opened = Date.now()
      let held = 0
      async function listen() {
        try {
          for await (const event of ctx.event.subscribe({ types: ["session.deleted"], signal })) {
            if (event.type === "session.deleted")
              await removeState(ctx, event.data.sessionID, signal)
          }
        } finally {
          held = Date.now() - opened
        }
      }
      // Subscribe before scanning so a delete during the snapshot is queued as a live event.
      // A stream that ends or fails must not cut the sweep short; a failed sweep ends the attempt.
      const results = await Promise.allSettled([
        listen(),
        catchUp(ctx, stop.signal).catch(error => {
          attempt.abort()
          throw error
        }),
      ])
      attempt.abort()
      if (stop.signal.aborted) return
      for (const result of results)
        if (result.status === "rejected")
          console.warn("[OmO] retrying preset cleanup", result.reason)
      pause = retryPause(pause, held)
      await wait(pause, undefined, { signal: stop.signal }).catch(error => {
        if (!stop.signal.aborted) throw error
      })
    }
  }
  const done = run()
  return async () => {
    stop.abort()
    await done
  }
}

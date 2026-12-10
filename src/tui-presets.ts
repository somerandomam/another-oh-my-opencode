import type { Plugin } from "@opencode/plugin/tui"
import { presetRequestID } from "./preset-request-id"

interface Outcome {
  result: "done" | "refused" | "failed" | "withdrawn"
  message?: string
}
interface PresetState {
  names: string[]
  selected: string | null
  problem?: string
  stamp?: string
  outcome?: Outcome
  revision?: number
}
function parseOutcome(value: unknown): Outcome | undefined {
  if (typeof value !== "object" || value === null || !("result" in value)) return undefined
  const result = value.result
  if (result !== "done" && result !== "refused" && result !== "failed" && result !== "withdrawn")
    return undefined
  const message: unknown = "message" in value ? value.message : undefined
  return { result, ...(typeof message === "string" && message ? { message } : {}) }
}
function parseState(value: unknown): PresetState {
  if (
    typeof value !== "object" ||
    value === null ||
    !("names" in value) ||
    !("selected" in value) ||
    !Array.isArray(value.names) ||
    !value.names.every((name: unknown) => typeof name === "string") ||
    !(value.selected === null || typeof value.selected === "string")
  )
    throw new Error("Invalid preset response")
  const problem: unknown = "problem" in value ? value.problem : undefined
  const stamp: unknown = "stamp" in value ? value.stamp : undefined
  const outcome = parseOutcome("outcome" in value ? value.outcome : undefined)
  const revision: unknown = "revision" in value ? value.revision : undefined
  return {
    names: value.names,
    selected: value.selected,
    ...(typeof problem === "string" && problem ? { problem } : {}),
    ...(typeof stamp === "string" && stamp ? { stamp } : {}),
    ...(outcome ? { outcome } : {}),
    ...(typeof revision === "number" ? { revision } : {}),
  }
}
// With no preset active an unreadable presets file leaves nothing to show or select.
const blocked = (value: PresetState) => (value.selected === null ? value.problem : undefined)

/**
 * What this client's own apply or clear did when the call failed. The failure alone does not
 * say, and neither does the state of the session: another client may be the one that changed
 * it, or may have changed it again, and a request that timed out may still be on its way. So
 * the server is asked about the request itself: `now` is its answer. Only an outcome settles
 * it: done, or one of the ways of not having changed anything, which include "withdrawn" for a
 * request that had not arrived and is refused from then on. No answer or no outcome settles
 * nothing.
 */
export function afterFailedChange(
  now: { outcome?: Outcome } | undefined,
): "changed" | "unchanged" | "unknown" {
  if (!now?.outcome) return "unknown"
  return now.outcome.result === "done" ? "changed" : "unchanged"
}
/**
 * Whether a state with this revision may replace what is shown. An answer can arrive after the
 * event of a later change; the server numbers the changes, and an older number loses. A state
 * without a number comes from a server that does not count and is taken as it comes.
 */
export function supersedes(revision: number | undefined, seen: number | undefined): boolean {
  return revision === undefined || seen === undefined || revision >= seen
}
/** Whether the session's preset selection is another one than before, by name or by stamp. */
export function moved(
  from: { selected: string | null; stamp?: string },
  now: { selected: string | null; stamp?: string },
): boolean {
  return now.selected !== from.selected || now.stamp !== from.stamp
}

// Preset names are JSON keys chosen by the user; a control character keeps this entry apart from them.
const sessionDefaults = "\u0000session-defaults"
const reason = (error: unknown) =>
  error instanceof Error && error.message ? error.message : String(error)

export function presetPicker(ctx: Plugin.Context) {
  const [state, mutate] = ctx.storage.memory<{
    session: string
    value?: PresetState
    error?: string
    busy: boolean
  }>("presets-ui", { initial: { session: "", busy: false } })
  let selected = ""
  let queued = ""
  let disposed = false
  let generation = 0
  let rpcSeq = 0
  let newestRpc = 0
  let latestEvent: { selected: string | null; stamp?: string } | undefined
  // The newest revision of the session's preset shown so far, whether an answer or an event brought it.
  let seen: number | undefined
  const off = ctx.data.listen(({ details }) => {
    if (details.type !== "rpc.omo.presets.changed") return
    const name: unknown = details.data.selected
    if (name !== null && typeof name !== "string") return
    if (
      !selected ||
      (details.data.sessionID !== selected &&
        details.data.sessionID !== ctx.data.session.root(selected))
    )
      return
    const revision: unknown = details.data.revision
    const number = typeof revision === "number" ? revision : undefined
    const rawStamp: unknown = "stamp" in details.data ? details.data.stamp : undefined
    const stamp = typeof rawStamp === "string" && rawStamp ? rawStamp : undefined
    if (!supersedes(number, seen)) return
    seen = number ?? seen
    latestEvent = { selected: name, ...(stamp ? { stamp } : {}) }
    const hadProblem = Boolean(state.value?.problem)
    const activeSession = selected
    const activeToken = generation
    mutate(d => {
      if (d.value) {
        d.value.selected = name
        if (stamp) d.value.stamp = stamp
        else delete d.value.stamp
      }
      d.error = d.value ? blocked(d.value) : undefined
    })
    if (hadProblem) {
      void callWithSeq(activeSession, "list")
        .then(({ value, seq }) => {
          if (!disposed && activeToken === generation) show(value, seq)
        })
        .catch(() => {})
    }
  })
  /** Shows a state unless something newer is on display already. Says whether it was shown. */
  function show(value: PresetState, seq?: number): boolean {
    if (!supersedes(value.revision, seen)) return false
    const strictlyNewerRevision =
      value.revision !== undefined && seen !== undefined && value.revision > seen
    if (!strictlyNewerRevision && seq !== undefined && seq < newestRpc) return false
    seen = value.revision ?? seen
    if (seq !== undefined && seq > newestRpc) newestRpc = seq
    latestEvent = undefined
    mutate(d => {
      d.value = value
      d.error = blocked(value)
    })
    return true
  }
  // The host's prompt keeps the model picked in it for each agent, sends it with every message
  // and gives a plugin no way to reset it. Such a pick outlives selecting or clearing a preset.
  function promptModel(sessionID: string) {
    const route = ctx.ui.router.current()
    return route.type === "session" && route.sessionID === sessionID
      ? ctx.ui.model.current()
      : undefined
  }
  // The prompt's model when it is not the one the session has on the server. The local copy of
  // the session can lag behind a change made a moment ago, so it is given time to catch up first.
  async function ownModel(sessionID: string) {
    const name = (providerID: string, id: string, variant: string | undefined) =>
      `${providerID}/${id}#${variant ?? "default"}`
    const server = (await ctx.client.session.get({ sessionID })).model
    if (!server) return undefined
    const wanted = name(server.providerID, server.id, server.variant)
    const local = () => {
      const model = ctx.data.session.get(sessionID)?.model
      return model && name(model.providerID, model.id, model.variant)
    }
    for (let attempt = 0; attempt < 20 && local() !== wanted; attempt++)
      await new Promise(resolve => setTimeout(resolve, 50))
    const prompt = promptModel(sessionID)
    return prompt && name(prompt.providerID, prompt.modelID, prompt.variant) !== wanted
      ? prompt
      : undefined
  }
  async function callAtLocationWithSeq(
    sessionID: string,
    location: Awaited<ReturnType<Plugin.Context["client"]["session"]["get"]>>["location"],
    method: "list" | "apply" | "clear" | "outcome",
    extra: { name?: string; request?: string } = {},
  ) {
    const seq = ++rpcSeq
    const result = await ctx.client.rpc.call({
      rpcID: "omo.presets",
      method,
      input: { sessionID, ...extra },
      location,
    })
    return { value: parseState(result.output), seq }
  }
  // `request` is this client's id for a change; `outcome` takes it to ask what became of that change.
  async function callWithSeq(
    sessionID: string,
    method: "list" | "apply" | "clear" | "outcome",
    extra: { name?: string; request?: string } = {},
  ) {
    const seq = ++rpcSeq
    const session = await ctx.client.session.get({ sessionID })
    const result = await ctx.client.rpc.call({
      rpcID: "omo.presets",
      method,
      input: { sessionID, ...extra },
      location: session.location,
    })
    return { value: parseState(result.output), seq }
  }
  function resetSession(sessionID: string): number {
    if (queued === sessionID) queued = ""
    selected = sessionID
    latestEvent = undefined
    seen = undefined
    newestRpc = 0
    const token = ++generation
    mutate(d => {
      d.session = sessionID
      d.value = undefined
      d.error = undefined
      d.busy = false
    })
    return token
  }
  function select(sessionID: string) {
    if (disposed || selected === sessionID) return
    const token = resetSession(sessionID)
    void callWithSeq(sessionID, "list")
      .then(({ value, seq }) => {
        if (disposed || token !== generation) return
        // An event can come in before this first answer, with nothing on display to update yet.
        // The answer is then the frame, and the event's selection goes into it unless the answer is newer.
        const event = latestEvent
        const newer = value.revision !== undefined && seen !== undefined && value.revision > seen
        const current =
          event && !newer
            ? {
                ...value,
                selected: event.selected,
                ...(event.stamp ? { stamp: event.stamp } : {}),
                revision: seen ?? value.revision,
              }
            : value
        seen = current.revision ?? seen
        if (seq > newestRpc) newestRpc = seq
        latestEvent = undefined
        mutate(d => {
          d.value = current
          d.error = blocked(current)
        })
        if (event && !newer && value.problem && value.revision !== seen) {
          void callWithSeq(sessionID, "list")
            .then(({ value: refreshed, seq: refreshSeq }) => {
              if (!disposed && token === generation) show(refreshed, refreshSeq)
            })
            .catch(() => {})
        }
      })
      .catch(error => {
        if (!disposed && token === generation)
          mutate(d => {
            d.error = reason(error)
          })
      })
  }
  function view(sessionID: string) {
    const active = state.session === sessionID
    const current = {
      busy: active ? state.busy : false,
      error: active ? state.error : undefined,
      value: active ? state.value : undefined,
    }
    if (!disposed && selected !== sessionID && queued !== sessionID) {
      queued = sessionID
      queueMicrotask(() => {
        if (queued === sessionID) queued = ""
        select(sessionID)
      })
    }
    return current
  }
  async function open(sessionID: string) {
    if (disposed || (state.busy && state.session === sessionID)) return
    const startedOnRoute = (() => {
      const route = ctx.ui.router.current()
      return route.type === "session" && route.sessionID === sessionID
    })()
    const previousError =
      selected === sessionID && state.session === sessionID ? state.error : undefined
    const token = selected !== sessionID ? resetSession(sessionID) : ++generation
    const stale = () => {
      if (disposed || token !== generation) return true
      if (!startedOnRoute) return false
      const route = ctx.ui.router.current()
      return route.type !== "session" || route.sessionID !== sessionID
    }
    let listed = false
    let applied = false
    mutate(d => {
      d.busy = true
      d.error = undefined
    })
    try {
      const session = await ctx.client.session.get({ sessionID })
      if (stale()) return
      if (session.parentID && !session.fork) {
        ctx.ui.toast.show({
          message: "Select a preset from the parent session",
          variant: "warning",
        })
        return
      }
      const { value: available, seq: listSeq } = await callAtLocationWithSeq(
        sessionID,
        session.location,
        "list",
      )
      if (stale()) return
      show(available, listSeq)
      const unreadable = blocked(available)
      if (unreadable) throw new Error(unreadable)
      listed = true
      if (!available.names.length && available.selected === null) {
        ctx.ui.toast.show({ message: "No presets configured", variant: "warning" })
        return
      }
      // The active preset stays in force while its file is unreadable; clearing it is the one thing left to offer.
      if (available.problem)
        ctx.ui.toast.show({
          message: `${available.problem}. Only clearing the preset is available until the file is fixed.`,
          variant: "warning",
        })
      const choice = await ctx.ui.dialog.select({
        title: "Session preset",
        current: available.selected ?? undefined,
        options: [
          ...available.names.map(value => ({ title: value, value })),
          // Offered only while a preset is active: it stops the preset and returns to the earlier model.
          ...(available.selected === null
            ? []
            : [{ title: "Session defaults (clear preset)", value: sessionDefaults }]),
        ],
      })
      if (choice === undefined || stale()) return
      const clear = choice === sessionDefaults
      const to = clear ? null : choice
      const request = presetRequestID()
      const has = (state: PresetState) =>
        state.selected === null ? "session defaults" : `preset ${state.selected}`
      let value: PresetState
      let valueSeq: number | undefined
      // The error of a request whose change was confirmed only by asking the server afterwards.
      let lost: string | undefined
      try {
        const changed = await callAtLocationWithSeq(
          sessionID,
          session.location,
          clear ? "clear" : "apply",
          { ...(clear ? {} : { name: choice }), request },
        )
        value = changed.value
        valueSeq = changed.seq
        if (value.selected !== to) throw new Error("Server did not confirm the selected preset")
      } catch (error) {
        // A failed call does not say what the server did with the request, so ask about it. The
        // question also withdraws a request that has not arrived: it cannot take effect later.
        const asked = await callAtLocationWithSeq(sessionID, session.location, "outcome", {
          request,
        }).catch(() => undefined)
        if (stale()) return
        const now = asked?.value
        if (now) show(now, asked?.seq)
        const left = afterFailedChange(now)
        if (left !== "changed" || !now) {
          const why = now?.outcome?.message ?? reason(error)
          // The session can be another one than before although this request did nothing.
          const elsewhere = left === "unchanged" && now !== undefined && moved(available, now)
          ctx.ui.toast.show({
            message:
              left === "unknown"
                ? `Could not confirm whether the preset changed: ${why}`
                : elsewhere
                  ? `Preset not changed by this request: ${why}. The session now has ${has(now)}, set from elsewhere.`
                  : `Preset not changed: ${why}`,
            variant: "error",
          })
          return
        }
        value = now
        valueSeq = asked?.seq
        lost = reason(error)
      }
      applied = true
      if (stale()) return
      // This request did its work. Its answer can still be older than what is on display: then
      // the display stays, and what the session holds now is someone else's later change.
      const latestSelected =
        state.session === sessionID && state.value
          ? state.value.selected
          : latestEvent
            ? latestEvent.selected
            : value.selected
      const current = show(value, valueSeq) ? value : { ...value, selected: latestSelected }
      await ctx.data.session.sync(sessionID)
      const done = clear ? "Preset cleared" : `Preset ${choice} applied`
      const held = await ownModel(sessionID)
      const prompt = held
        ? `the prompt has ${held.providerID}/${held.modelID}${held.variant ? "#" + held.variant : ""} selected. A model picked in the prompt is sent as is until you pick another one there.`
        : undefined
      const since =
        current.selected !== to
          ? `The session has since been changed to ${has(current)} from elsewhere`
          : undefined
      if (lost || since)
        ctx.ui.toast.show({
          message: [
            lost ? `${done}, but the request ended with an error: ${lost}` : done,
            since,
            prompt && "Also, " + prompt,
          ]
            .filter(Boolean)
            .join(". "),
          variant: "warning",
        })
      else if (prompt) ctx.ui.toast.show({ message: `${done}, but ${prompt}`, variant: "warning" })
      else ctx.ui.toast.show({ message: done, variant: "success" })
    } catch (error) {
      if (!stale()) {
        // A failure before the request leaves the active preset as it was; only a failed list
        // makes the row unavailable. After the change only the display refresh can still fail.
        if (!listed)
          mutate(d => {
            d.error = reason(error)
          })
        ctx.ui.toast.show({
          message: `${applied ? "Preset changed; display refresh failed" : "Preset not changed"}: ${reason(error)}`,
          variant: applied ? "warning" : "error",
        })
      }
    } finally {
      if (token === generation) {
        mutate(d => {
          d.busy = false
          if (!listed && d.error === undefined && previousError !== undefined)
            d.error = previousError
        })
        if (
          !disposed &&
          selected === sessionID &&
          state.value === undefined &&
          state.error === undefined
        )
          selected = ""
      }
    }
  }
  const unmount = ctx.ui.slot({
    append: "app",
    render: () => {
      ctx.keymap.layer(() => ({
        mode: "global",
        commands: [
          {
            id: "omo.preset",
            title: "Switch session preset",
            slash: { name: "preset" },
            palette: true,
            enabled: () => ctx.ui.router.current().type === "session",
            run: () => {
              const route = ctx.ui.router.current()
              if (route.type === "session") return open(route.sessionID)
            },
          },
        ],
      }))
      return null
    },
  })
  return {
    state,
    select,
    view,
    open,
    dispose() {
      disposed = true
      ++generation
      unmount()
      off()
    },
  }
}

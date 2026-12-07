import type { Plugin } from "@opencode/plugin/tui"

interface PresetState { names: string[]; selected: string | null }
function parseState(value: unknown): PresetState {
  if (typeof value !== "object" || value === null || !("names" in value) || !("selected" in value)
    || !Array.isArray(value.names) || !value.names.every((name: unknown) => typeof name === "string")
    || !(value.selected === null || typeof value.selected === "string")) throw new Error("Invalid preset response")
  return { names: value.names, selected: value.selected }
}

export function presetPicker(ctx: Plugin.Context) {
  const [state, mutate] = ctx.storage.memory<{ session: string; value?: PresetState; error?: string; busy: boolean }>(
    "presets-ui", { initial: { session: "", busy: false } },
  )
  let selected = ""
  let generation = 0
  let latestEvent: string | undefined
  const off = ctx.data.listen(({ details }) => {
    if (details.type !== "rpc.omo.presets.changed" || typeof details.data.selected !== "string") return
    if (!selected || (details.data.sessionID !== selected && details.data.sessionID !== ctx.data.session.root(selected))) return
    const name: string = details.data.selected
    latestEvent = name
    mutate(d => { if (d.value) d.value.selected = name; d.error = undefined })
  })
  async function call(sessionID: string, method: "list" | "apply", name?: string) {
    const session = await ctx.client.session.get({ sessionID })
    const result = await ctx.client.rpc.call({
      rpcID: "omo.presets", method, input: { sessionID, ...(name === undefined ? {} : { name }) },
      location: session.location,
    })
    return parseState(result.output)
  }
  function select(sessionID: string) {
    if (selected === sessionID) return
    selected = sessionID
    latestEvent = undefined
    const token = ++generation
    mutate(d => { d.session = sessionID; d.value = undefined; d.error = undefined; d.busy = false })
    void call(sessionID, "list").then(value => {
      if (token === generation) mutate(d => { d.value = { ...value, selected: latestEvent ?? value.selected } })
    }).catch(error => {
      if (token === generation) mutate(d => { d.error = String(error) })
    })
  }
  async function open(sessionID: string) {
    if (state.busy) return
    select(sessionID)
    const token = ++generation
    let applied = false
    mutate(d => { d.busy = true; d.error = undefined })
    try {
      const available = await call(sessionID, "list")
      if (token !== generation) return
      mutate(d => { d.value = available })
      if (!available.names.length) {
        ctx.ui.toast.show({ message: "No presets configured", variant: "warning" })
        return
      }
      const name = await ctx.ui.dialog.select({
        title: "Session preset", current: available.selected ?? undefined,
        options: available.names.map(value => ({ title: value, value })),
      })
      if (name === undefined || token !== generation) return
      const value = await call(sessionID, "apply", name)
      if (value.selected !== name) throw new Error("Server did not confirm the selected preset")
      applied = true
      if (token !== generation) return
      mutate(d => { d.value = value })
      await ctx.data.session.sync(sessionID)
      ctx.ui.toast.show({ message: `Preset ${name} applied`, variant: "success" })
    } catch (error) {
      if (token === generation) {
        if (!applied) mutate(d => { d.error = String(error) })
        ctx.ui.toast.show({ message: `${applied ? "Preset applied; display refresh failed" : "Preset not applied"}: ${String(error)}`, variant: applied ? "warning" : "error" })
      }
    } finally {
      if (token === generation) mutate(d => { d.busy = false })
    }
  }
  const unmount = ctx.ui.slot({ append: "app", render: () => {
    ctx.keymap.layer(() => ({ mode: "global", commands: [{
      id: "omo.preset", title: "Switch session preset", slash: { name: "preset" }, palette: true,
      enabled: () => ctx.ui.router.current().type === "session",
      run: () => { const route = ctx.ui.router.current(); if (route.type === "session") return open(route.sessionID) },
    }] }))
    return null
  } })
  return { state, select, open, dispose() { ++generation; unmount(); off() } }
}

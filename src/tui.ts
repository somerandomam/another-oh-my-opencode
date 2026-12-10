import type { Plugin } from "@opencode/plugin/tui"
import type { BoxRenderable, MouseEvent, RGBA } from "@opentui/core"
import { jsx, jsxs } from "@opentui/solid/jsx-runtime"
import { sidebarTasks } from "./tui-tasks"
import { agentKey, childHistory } from "./tui-history"
import { presetPicker } from "./tui-presets"

type Color = RGBA | string
const agentColumnWidth = "35%"
const cell = (value: string, fg: Color, width?: number | `${number}%`) =>
  jsx("text", {
    fg,
    width,
    flexShrink: width ? 0 : 1,
    flexGrow: width ? 0 : 1,
    truncate: true,
    wrapMode: "none",
    children: value,
  })

export async function registerTui(ctx: Plugin.Context): Promise<() => void> {
  if (ctx.options.sidebar === false) return presetPicker(ctx).dispose
  const agents = ctx.data.location.agent
  await agents.sync(ctx.location)
  const tasks = sidebarTasks(ctx)
  const presets = presetPicker(ctx)
  const [disclosure, setDisclosure] = ctx.storage.memory<{
    parent: string
    overrides: Record<string, boolean>
  }>("sidebar-disclosure-v2", { initial: { parent: "", overrides: {} } })
  const { text, categorical } = ctx.theme
  const statusColor = {
    running: text.feedback.success.base,
    completed: text.feedback.info.base,
    cancelled: text.muted,
    error: text.feedback.error.base,
  }
  function interactive(action: () => void, normal: Color) {
    return {
      backgroundColor: normal,
      onMouseOver(this: BoxRenderable) {
        this.backgroundColor = ctx.theme.background.raised.high
      },
      onMouseOut(this: BoxRenderable, e: MouseEvent) {
        if (
          e.x < this.x ||
          e.x >= this.x + this.width ||
          e.y < this.y ||
          e.y >= this.y + this.height
        )
          this.backgroundColor = normal
      },
      onMouseUp(e: MouseEvent) {
        // OpenTUI starts selection on mouse-down even for a click on plain text.
        if (e.button !== 0 || ctx.renderer.getSelection()?.getSelectedText()) return
        e.stopPropagation()
        action()
      },
    }
  }
  const go = (sessionID: string) => ctx.ui.router.navigate({ type: "session", sessionID })
  async function openChild(parent: string, id: string) {
    try {
      const child = await ctx.client.session.get({ sessionID: id })
      if (child.parentID === parent && !child.time.archived) return go(id)
    } catch {
      /* A child can be deleted while the sidebar is open. */
    }
    ctx.ui.toast.show({ message: "Subagent session unavailable", variant: "warning" })
  }
  const unregister = ctx.ui.slot({
    append: "sidebar.content",
    render: input =>
      jsxs("box", {
        flexDirection: "column",
        get children() {
          const preset = presets.view(input.sessionID)
          const rows = tasks.list(input.sessionID)
          const session = ctx.data.session.get(input.sessionID)
          const messages = ctx.data.session.message.list(input.sessionID)
          const lastAgent = messages.findLast(
            m => m.type === "agent-switched" || m.type === "assistant",
          )
          const primary = session?.agent ?? lastAgent?.agent
          const children = childHistory(ctx.data.session, input.sessionID, messages, rows)
          const catalog = agents.list(ctx.location) ?? []
          const primaryKey = primary ? agentKey(catalog, primary) : undefined
          const participants = new Set([
            ...(primaryKey ? [primaryKey] : []),
            ...children.map(c => agentKey(catalog, c.agent)),
          ])
          const roster = [...participants]
            .map(id => {
              const agent = catalog.find(a => a.id.toLowerCase() === id) ?? {
                id,
                name: id,
                model: undefined,
                color: undefined,
              }
              const targets = children.filter(c => agentKey(catalog, c.agent) === id)
              const runningCount = targets.filter(c => c.status === "running").length
              const isPrimary = id === primaryKey
              const childID = targets[0]?.id
              const model = isPrimary
                ? (session?.model ?? agent.model)
                : ((childID && (targets.length === 1 || runningCount === 1)
                    ? ctx.data.session.get(childID)?.model
                    : undefined) ??
                  agent.model ??
                  session?.model)
              return { agent, targets, running: runningCount > 0, model, isPrimary }
            })
            .sort(
              (a, b) =>
                Number(b.isPrimary) - Number(a.isPrimary) || Number(b.running) - Number(a.running),
            )
          return [
            jsxs("box", {
              flexDirection: "row",
              ...interactive(() => {
                void presets.open(input.sessionID)
              }, ctx.theme.background.base),
              children: [
                cell("Preset", text.muted, 8),
                cell(
                  preset.busy
                    ? "Selecting…"
                    : preset.error
                      ? "Unavailable — retry"
                      : preset.value
                        ? (preset.value.selected ?? "Session defaults")
                        : "Loading…",
                  text.feedback.info.base,
                ),
              ],
            }),
            jsx("text", { marginTop: 1, fg: text.feedback.info.base, children: "Models" }),
            jsxs("box", {
              flexDirection: "row",
              columnGap: 1,
              children: [
                cell("", text.muted, 1),
                cell("Agent", text.muted, agentColumnWidth),
                cell("Model", text.muted),
              ],
            }),
            ...roster.flatMap(({ agent, targets, running, model }) => {
              const colorIndex = Array.from(agent.id).reduce(
                (hash, char) => (hash * 31 + char.charCodeAt(0)) >>> 0,
                0,
              )
              const color = agent.color?.match(/^#[0-9a-f]{6}$/i)
                ? agent.color
                : (categorical[colorIndex % categorical.length]?.[
                    ctx.themeMode === "dark" ? 300 : 700
                  ] ?? text.base)
              const parent = input.sessionID
              const key = `agent:${agent.id}`
              const override = disclosure.parent === parent ? disclosure.overrides[key] : undefined
              const isExpanded = targets.length > 0 && (override ?? targets.length === 1)
              const toggle = () =>
                setDisclosure(draft => {
                  draft.overrides = {
                    ...(draft.parent === parent ? draft.overrides : {}),
                    [key]: !isExpanded,
                  }
                  draft.parent = parent
                })
              const header = jsxs("box", {
                flexDirection: "row",
                columnGap: 1,
                ...(targets.length
                  ? interactive(
                      toggle,
                      running ? ctx.theme.background.raised.base : ctx.theme.background.base,
                    )
                  : {}),
                children: [
                  cell(
                    running ? "↗" : targets.length ? "✦" : "·",
                    running
                      ? statusColor.running
                      : targets.length
                        ? statusColor.completed
                        : text.faint,
                    1,
                  ),
                  cell(
                    (agent.name || agent.id) +
                      (targets.length ? ` ${isExpanded ? "▾" : "▸"}${targets.length}` : ""),
                    color,
                    agentColumnWidth,
                  ),
                  cell(
                    model
                      ? model.id +
                          (model.variant && model.variant !== "default"
                            ? ` · ${model.variant}`
                            : "")
                      : "session model",
                    model ? color : text.muted,
                  ),
                ],
              })
              if (!isExpanded) return [header]
              return [
                header,
                ...targets.map(child =>
                  jsxs("box", {
                    flexDirection: "row",
                    paddingLeft: 2,
                    columnGap: 1,
                    ...interactive(() => {
                      void openChild(parent, child.id)
                    }, ctx.theme.background.base),
                    children: [
                      cell(
                        { running: "↗", completed: "✓", cancelled: "–", error: "!", history: "·" }[
                          child.status
                        ],
                        child.status === "history" ? text.muted : statusColor[child.status],
                        1,
                      ),
                      cell(child.title, text.base),
                    ],
                  }),
                ),
              ]
            }),
          ]
        },
      }),
  })
  return () => {
    presets.dispose()
    tasks.dispose()
    unregister()
  }
}

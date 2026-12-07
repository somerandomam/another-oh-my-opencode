import type { Plugin } from "@opencode/plugin/tui"
import { jsx, jsxs } from "@opentui/solid/jsx-runtime"

/** Show the host's effective roster; 2.4.4 already owns /btw and session navigation. */
export async function registerTui(ctx: Plugin.Context): Promise<() => void> {
  if (ctx.options.sidebar === false) return () => {}
  const agents = ctx.data.location.agent
  await agents.sync(ctx.location)
  return ctx.ui.slot({
    append: "sidebar.content",
    render: () => jsxs("box", {
      flexDirection: "column",
      borderStyle: "single",
      borderColor: ctx.theme.border.base,
      padding: 1,
      get children() {
        const roster = (agents.list(ctx.location) ?? []).filter(agent => !agent.hidden)
        return [
          jsx("text", { fg: ctx.theme.text.feedback.info.base, children: "Models" }),
          ...roster.map(agent => {
            const model = agent.model
            return jsx("text", {
              fg: ctx.theme.text.base,
              children: `${agent.id} ${model ? `${model.providerID}/${model.id}` : "session model"}`,
            })
          }),
        ]
      },
    }),
  })
}

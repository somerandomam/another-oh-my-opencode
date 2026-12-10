import { Plugin } from "@opencode/plugin/tui"

import { registerTui } from "./tui"

/**
 * TUI entry of the plugin. The host resolves it through the package export `./tui`; the
 * server side lives in `index.ts`.
 *
 * The id is the server plugin's id with a `:tui` suffix and is part of the compatibility
 * surface.
 */
export const omoTuiPlugin = Plugin.define({
  id: "oh-my-openagent:tui",
  async setup(ctx) {
    return registerTui(ctx)
  },
})

export { registerTui }

export default omoTuiPlugin

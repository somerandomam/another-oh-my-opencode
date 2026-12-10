import { Plugin } from "@opencode/plugin"
import { z } from "zod"
import { registerPlanWriter } from "./host-prompt-plan-write"
import { registerAgents } from "./agents"
import { registerMcp } from "./mcp"
import { registerSkills } from "./skills"
import { registerToolsAndHooks } from "./tools"
import { registerPresets } from "./presets"
import { registerPresetCleanup } from "./preset-cleanup"

/**
 * [OMC] v2 entry point — full server-side wiring (tasks 9-15).
 *
 * This is the opencode v2 plugin contract port of the V1 `PluginModule`
 * server entry (src/index.ts → testing/create-plugin-module.ts). The TUI
 * binding layer is exposed as a separate `tui` entrypoint
 * (`src/v2/tui-entry.ts`, package exports `./tui`) mirroring the V1
 * `PluginModule { server, tui }` shape via `Host.resolve`
 * `Entrypoints{server, tui, rpc}`.
 *
 * Publish status only after all features have registered. A missing agent
 * catalog must be visible as a failed load, not as a healthy plugin.
 */
const bootstrapRpc = {
  id: "omo",
  methods: {
    status: {
      input: z.object({}),
      output: z.object({ ok: z.boolean(), stage: z.string() }),
    },
  },
  events: {},
}

export const omoV2Plugin = Plugin.define({
  id: "oh-my-openagent",
  async setup(ctx) {
    const cleanups: Array<() => Promise<void>> = []
    const cleanup = async () => {
      for (const dispose of cleanups.splice(0).reverse()) {
        try {
          await dispose()
        } catch (error) {
          console.error("[OMC] v2 dispose step failed:", error)
        }
      }
    }
    try {
      for (const register of [
        registerToolsAndHooks,
        registerPlanWriter,
        registerAgents,
        registerMcp,
        registerSkills,
        registerPresets,
        registerPresetCleanup,
      ]) {
        cleanups.push(await register(ctx))
      }
      const status = await ctx.rpc.register(bootstrapRpc, {
        status: async () => ({ ok: true, stage: "ready" }),
      })
      cleanups.push(() => status.dispose())
      return cleanup
    } catch (error) {
      await cleanup()
      throw error
    }
  },
})

export default omoV2Plugin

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
 * Server entry of the plugin. The TUI side is a separate entry, `tui-entry.ts`, which the
 * host resolves through the package export `./tui`.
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

export const omoPlugin = Plugin.define({
  id: "oh-my-openagent",
  async setup(ctx) {
    const cleanups: Array<() => Promise<void>> = []
    const cleanup = async () => {
      for (const dispose of cleanups.splice(0).reverse()) {
        try {
          await dispose()
        } catch (error) {
          console.error("[OmO] dispose step failed:", error)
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

export default omoPlugin

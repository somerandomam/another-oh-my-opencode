import type { Plugin } from "@opencode/plugin"
import { z } from "zod"

type Context = Parameters<Parameters<typeof Plugin.define>[0]["setup"]>[0]

/** Tools execute through the host (including its permission checks), never through RPC. */
export async function registerToolsAndHooks(ctx: Context): Promise<() => Promise<void>> {
  const registration = await ctx.rpc.register(
    {
      id: "omo.tools",
      methods: { list: { input: z.object({}), output: z.object({ tools: z.array(z.string()) }) } },
      events: {},
    },
    { list: async () => ({ tools: (await ctx.tool.list()).map((tool) => tool.id) }) },
  )
  return () => registration.dispose()
}

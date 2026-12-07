import type { Plugin } from "@opencode/plugin"
import { z } from "zod"

/** 2.4.4 discovers skill/ and skills/ in each config root and handles reload itself. */
export async function registerSkills(ctx: Plugin.Context): Promise<() => Promise<void>> {
  const registration = await ctx.rpc.register({
    id: "omo.skill",
    methods: { list: {
      input: z.object({}),
      output: z.object({ skills: z.array(z.object({
        id: z.string(), name: z.string(), description: z.string().optional(), path: z.string(),
      })) }),
    } },
    events: {},
  }, {
    list: async () => ({
      skills: (await ctx.skill.list()).data.map(({id, name, description, path}) => ({id, name, description, path})),
    }),
  })
  return () => registration.dispose()
}

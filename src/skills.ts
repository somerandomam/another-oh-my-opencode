import type { Plugin } from "@opencode/plugin"
import { z } from "zod"
import { planningSkill } from "./planning-skill"

type SkillEditor = Parameters<Parameters<Plugin.Context["skill"]["transform"]>[0]>[0]

export function addPlanningSkill(editor: Pick<SkillEditor, "list" | "add">): void {
  if (
    !editor.list().some(skill => skill.id === planningSkill.id || skill.name === planningSkill.name)
  ) {
    editor.add(planningSkill)
  }
}

export async function registerSkills(ctx: Plugin.Context): Promise<() => Promise<void>> {
  const rpc = await ctx.rpc.register(
    {
      id: "omo.skill",
      methods: {
        list: {
          input: z.object({}),
          output: z.object({
            skills: z.array(
              z.object({
                id: z.string(),
                name: z.string(),
                description: z.string().optional(),
                path: z.string(),
              }),
            ),
          }),
        },
      },
      events: {},
    },
    {
      list: async () => {
        const location = ctx.location?.directory
          ? { location: { directory: ctx.location.directory } }
          : undefined
        return {
          skills: (await ctx.skill.list(location)).data.map(({ id, name, description, path }) => ({
            id,
            name,
            description,
            path,
          })),
        }
      },
    },
  )
  try {
    const transform = await ctx.skill.transform(addPlanningSkill)
    return async () => {
      try {
        await transform.dispose()
      } finally {
        await rpc.dispose()
      }
    }
  } catch (error) {
    await rpc.dispose()
    throw error
  }
}

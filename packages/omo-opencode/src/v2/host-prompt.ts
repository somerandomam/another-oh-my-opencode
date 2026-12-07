import type { Plugin } from "@opencode/plugin"
import { adaptHostPrompt } from "./host-prompt-adapter"
import { planTool } from "./host-prompt-plan-write"
import { renderOriginalPrompt } from "./original-prompts"
import { PLANNING_WORKFLOW } from "./planning-skill"

export const marker = (role: string) => "[[omo:original-role:" + role + "]]"

export async function registerRolePrompts(ctx: Plugin.Context, planActions: readonly string[]) {
  const registrations: { dispose(): Promise<void> }[] = []
  const cleanup = async () => { for (const handle of registrations.reverse()) await handle.dispose() }
  try {
    registrations.push(await ctx.permission.hook("evaluate", check => {
      if ((check.agent === "prometheus" && !planActions.includes(check.action)) ||
          (check.action === planTool && check.agent !== "prometheus")) check.effect = "deny"
    }))
    registrations.push(await ctx.tool.hook("execute.before", call => {
      if (call.agent === "prometheus" && !planActions.includes(call.tool)) throw new Error("Planning-only agent: this tool is not permitted")
    }))
    registrations.push(await ctx.session.hook("context", async request => {
      if (request.agent === "prometheus") {
        for (const tool of Object.keys(request.tools)) if (!planActions.includes(tool)) delete request.tools[tool]
      } else delete request.tools[planTool]
      const token = marker(request.agent)
      if (!request.system.some(part => part.text.includes(token))) return
      const location = { directory: ctx.location.directory }
      const catalog = (await ctx.agent.list({ location })).data
      if (catalog.find(a => a.id === request.agent)?.system !== token) return
      const tools = Object.keys(request.tools)
      // 2.4.x publishes the *per-request* eligible IDs in the tool description;
      // config-level visibility alone can include children denied to this caller.
      const advertised = new Set(Array.from((request.tools.subagent?.description ?? "").matchAll(/^- ([^:\n]+):/gm), m => m[1]))
      const agents = catalog.filter(a => !a.hidden && a.mode !== "primary" && advertised.has(a.id)).map(a => String(a.id))
      const registeredSkills = (await ctx.skill.list({ location })).data
      const skills = registeredSkills.map(skill => String(skill.id))
      const inventory = { tools, agents, skills, categories: [] }
      const original = renderOriginalPrompt(request.agent, request.model.providerID + "/" + request.model.id, inventory)
      let prompt = original === undefined
        ? "No upstream " + request.agent + " prompt is supported for the selected model " + request.model.id + ". Explain this constraint and ask the user to select a supported model or a different agent. Do not start work under a different role."
        : adaptHostPrompt(original, inventory, request.agent)
      if (request.agent === "prometheus") {
        const workflow = registeredSkills.find(s => s.id === "ulw-plan" || s.name === "ulw-plan")
        const load = workflow && tools.includes("skill")
        prompt = prompt.replace(/call the `skill` tool with `skill\(name="ulw-plan"\)`/g,
          load ? 'call the native skill tool with ' + JSON.stringify({ id: workflow.id }) : "read the attached ulw-plan workflow")
        if (!load) prompt += "\n\n" + (workflow ? workflow.content.trim() || "This user-defined planning workflow is not readable in this request. Ask the user for its instructions before proceeding." : PLANNING_WORKFLOW)

      }
      const exact = request.system.findIndex(part => part.text.trim() === token)
      const index = exact < 0 ? request.system.findIndex(part => part.text.includes(token)) : exact
      const part = request.system[index]
      if (part) request.system[index] = { ...part, text: part.text.replace(token, () => prompt) }
    }))
    return cleanup
  } catch (error) { await cleanup(); throw error }
}

import type { Plugin } from "@opencode/plugin"
import { adaptHostPrompt } from "./host-prompt-adapter"
import { planTool } from "./host-prompt-plan-write"
import { renderOriginalPrompt } from "./original-prompts"
import { PLANNING_WORKFLOW } from "./planning-skill"

export const marker = (role: string) => "[[omo:original-role:" + role + "]]"

/** The part of a primary, compaction or generate request that a role prompt depends on. */
interface RoleRequest<Part extends { text: string }> {
  readonly agent: string
  readonly model: { readonly providerID: string; readonly id: string }
  system: Part[]
  tools: Record<string, { description: string }>
}

interface Rule {
  readonly action: string
  readonly resource: string
  readonly effect: string
}
interface CatalogAgent {
  readonly id: string
  readonly hidden: boolean
  readonly mode: string
  readonly permissions?: readonly Rule[]
}

/**
 * Whether an agent's permission rules leave it a way to change files. File changes are the
 * host's `edit` action, and this is the host's own test for an action: a matching rule with a
 * universal resource replaces what was reachable before it, any other matching rule adds its
 * effect, and the action is out of reach when only "deny" is left.
 */
export function changesFiles(rules: readonly Rule[] | undefined): boolean {
  const matches = (pattern: string) =>
    new RegExp(
      "^" +
        pattern
          .replace(/[.+^${}()|[\]\\]/g, "\\$&")
          .replace(/\*/g, ".*")
          .replace(/\?/g, ".") +
        "$",
      "s",
    ).test("edit")
  let reachable = new Set(["ask"])
  for (const rule of rules ?? []) {
    if (!matches(rule.action)) continue
    if (/^\*+(?: \*)?$/.test(rule.resource)) reachable = new Set([rule.effect])
    else reachable.add(rule.effect)
  }
  return !(reachable.size === 1 && reachable.has("deny"))
}

/**
 * 2.4.x appends one list item per child this caller may dispatch to the subagent tool
 * description, and appends nothing when no child is eligible. Only an ID that heads a list
 * item counts (bullet and emphasis markup may vary). The catalog never widens the result:
 * it also holds children that are denied to this caller.
 */
export function eligibleChildren(
  description: string | undefined,
  catalog: readonly CatalogAgent[],
): string[] {
  if (description === undefined) return []
  const heads = (id: string) =>
    new RegExp(
      "^[ \\t]*(?:[-*\u2022]|\\d+[.)])[ \\t]+[*_`\"'\\[]*" +
        id.replace(/[.*+?^${}()|[\]\\]/g, "\\$&") +
        "(?![\\w.-])",
      "m",
    )
  return catalog
    .filter(a => !a.hidden && a.mode !== "primary")
    .map(a => String(a.id))
    .filter(id => heads(id).test(description))
}

/** Appended when the host offers the subagent tool to a caller with no eligible child. */
export const undispatchable =
  "The subagent tool is part of this request, but the host lists no child agent you may call with it. Do not call it."

export async function registerRolePrompts(
  ctx: Plugin.Context,
  planActions: readonly string[],
  readsAudioVideo: boolean,
) {
  const registrations: { dispose(): Promise<void> }[] = []
  const cleanup = async () => {
    for (const handle of registrations.reverse()) await handle.dispose()
  }
  // Compaction and generate requests carry the same agent system and tools as the primary
  // loop. Render them identically, otherwise the model receives the bare marker and the
  // request no longer shares the primary request's prefix.
  const prepare = async <Part extends { text: string }>(request: RoleRequest<Part>) => {
    if (request.agent === "prometheus") {
      for (const tool of Object.keys(request.tools))
        if (!planActions.includes(tool)) delete request.tools[tool]
    } else delete request.tools[planTool]
    const token = marker(request.agent)
    if (!request.system.some(part => part.text.includes(token))) return
    const location = { directory: ctx.location.directory }
    const catalogPending = ctx.agent.list({ location })
    const skillsPending = (async () => ctx.skill.list({ location }))().then(
      result => ({ ok: true as const, data: result.data }),
      (error: unknown) => ({ ok: false as const, error }),
    )
    const catalog = (await catalogPending).data
    if (catalog.find(a => a.id === request.agent)?.system !== token) return
    const skillsOutcome = await skillsPending
    if (!skillsOutcome.ok) throw skillsOutcome.error
    const registeredSkills = skillsOutcome.data
    const agents = eligibleChildren(request.tools.subagent?.description, catalog)
    // The host can offer subagent to a caller with no eligible child; every call would be
    // denied, so the workflow is rendered as it is for a request without child dispatch.
    const stranded = request.tools.subagent !== undefined && agents.length === 0
    const tools = Object.keys(request.tools).filter(tool => tool !== "subagent" || !stranded)
    const skills = registeredSkills.map(skill => String(skill.id))
    // An orchestration prompt names a child to implement; only a child that can change files qualifies.
    const executors = agents.filter(id =>
      changesFiles(catalog.find(a => String(a.id) === id)?.permissions),
    )
    const inventory = { tools, agents, skills, executors, categories: [], readsAudioVideo }
    const original = renderOriginalPrompt(
      request.agent,
      request.model.providerID + "/" + request.model.id,
      inventory,
    )
    let prompt =
      original === undefined
        ? "No upstream " +
          request.agent +
          " prompt is supported for the selected model " +
          request.model.id +
          ". Explain this constraint and ask the user to select a supported model or a different agent. Do not start work under a different role."
        : adaptHostPrompt(original, inventory, request.agent) +
          (stranded ? "\n" + undispatchable : "")
    if (request.agent === "prometheus") {
      const workflow = registeredSkills.find(s => s.id === "ulw-plan" || s.name === "ulw-plan")
      const load = workflow && tools.includes("skill")
      prompt = prompt.replace(
        /call the `skill` tool with `skill\(name="ulw-plan"\)`/g,
        load
          ? "call the native skill tool with " + JSON.stringify({ id: workflow.id })
          : "read the attached ulw-plan workflow",
      )
      if (!load)
        prompt +=
          "\n\n" +
          (workflow
            ? workflow.content.trim() ||
              "This user-defined planning workflow is not readable in this request. Ask the user for its instructions before proceeding."
            : PLANNING_WORKFLOW)
    }
    const exact = request.system.findIndex(part => part.text.trim() === token)
    const index = exact < 0 ? request.system.findIndex(part => part.text.includes(token)) : exact
    const part = request.system[index]
    if (part) request.system[index] = { ...part, text: part.text.replace(token, () => prompt) }
  }
  try {
    registrations.push(
      await ctx.permission.hook("evaluate", check => {
        if (
          (check.agent === "prometheus" && !planActions.includes(check.action)) ||
          (check.action === planTool && check.agent !== "prometheus")
        )
          check.effect = "deny"
      }),
    )
    registrations.push(
      await ctx.tool.hook("execute.before", call => {
        if (call.agent === "prometheus" && !planActions.includes(call.tool))
          throw new Error("Planning-only agent: this tool is not permitted")
      }),
    )
    registrations.push(await ctx.session.hook("context", prepare))
    registrations.push(await ctx.session.hook("compaction", prepare))
    registrations.push(await ctx.session.hook("generate", prepare))
    return cleanup
  } catch (error) {
    await cleanup()
    throw error
  }
}

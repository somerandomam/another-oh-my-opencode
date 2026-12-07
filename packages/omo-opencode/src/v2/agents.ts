import { Agent, type Plugin } from "@opencode/plugin"
import { EXPLORE_SYSTEM, MULTIMODAL_LOOKER_SYSTEM, SISYPHUS_JUNIOR_SYSTEM } from "./agents-specialist-prompts"
import { METIS_SYSTEM } from "./agents-metis-prompt"
import { LIBRARIAN_SYSTEM } from "./agents-librarian-prompt"
import { MOMUS_SYSTEM, ORACLE_SYSTEM } from "./agents-review-prompts"

type AgentContext = { agent: Pick<Plugin.Context["agent"], "transform"> }

const delegation = `For independent work, use the host subagent tool with agent, description, and prompt.
Give the child the context and acceptance criteria it needs. A child runs in the background; continue unrelated work or end your turn.
The host delivers its result to this conversation. Do not poll or redo its work. To continue the same child, pass its sessionID.
Use the agent's configured model unless the user explicitly requests an override.`

interface Role {
  id: string
  name: string
  description: string
  mode: "primary" | "subagent"
  system: string
  color?: string
  /** A closed tool allowlist. Absent for general-purpose execution roles. */
  allowOnly?: readonly string[]
}

const inspect = ["read", "glob", "grep", "lsp"]
const research = [
  ...inspect, "webfetch", "websearch", "websearch_web_search_exa",
  "context7_resolve-library-id", "context7_query-docs", "gh_grep_searchGitHub", "grep_app_searchGitHub",
]

const roles: readonly Role[] = [
  {
    id: "sisyphus", name: "Sisyphus", color: "#00CED1", mode: "primary",
    description: "Plans, delegates independent work and verifies the integrated result.",
    system: `You are Sisyphus, the OMC orchestrator. Clarify the outcome, break complex work into verifiable steps, and keep the todo list current. Use explore for codebase searches, librarian for external references, and oracle for difficult design decisions. Delegate only when it helps. Inspect the resulting changes, run relevant checks, and report evidence or blockers.\n\n${delegation}`,
  },
  {
    id: "hephaestus", name: "Hephaestus", color: "#D97706", mode: "primary",
    description: "Autonomous implementation specialist for difficult end-to-end changes.",
    system: `You are Hephaestus, the OMC deep worker. Inspect the real implementation, trace failures to their cause, and make the smallest coherent fix. Preserve unrelated changes. Finish implementation, verification and handoff before reporting success.\n\n${delegation}`,
  },
  {
    id: "atlas", name: "Atlas", color: "#10B981", mode: "primary",
    description: "Coordinates an existing work plan through verified completion.",
    system: `You are Atlas. Execute the current plan: identify prerequisites, assign independent steps and verify each result before starting dependent work. Track outstanding items and state any remaining gaps explicitly.\n\n${delegation}`,
  },
  {
    id: "oracle", name: "Oracle", mode: "subagent", allowOnly: inspect,
    description: "Read-only advisor for hard debugging and architecture decisions.",
    system: ORACLE_SYSTEM,
  },
  {
    id: "librarian", name: "Librarian", mode: "subagent", allowOnly: research,
    description: "Researches upstream code, versioned documentation and implementation examples.",
    system: LIBRARIAN_SYSTEM,
  },
  {
    id: "explore", name: "Explore", mode: "subagent", allowOnly: inspect,
    description: "Finds concrete files, symbols and relationships in the current project.",
    system: EXPLORE_SYSTEM,
  },
  {
    id: "multimodal-looker", name: "Multimodal Looker", mode: "subagent", allowOnly: ["read"],
    description: "Interprets supplied images and documents without modifying them.",
    system: MULTIMODAL_LOOKER_SYSTEM,
  },
  {
    id: "metis", name: "Metis", mode: "subagent", allowOnly: inspect,
    description: "Identifies hidden requirements, ambiguities and risks before planning.",
    system: METIS_SYSTEM,
  },
  {
    id: "momus", name: "Momus", mode: "subagent", allowOnly: inspect,
    description: "Reviews work plans for blocking dependencies, missing references and unverifiable steps.",
    system: MOMUS_SYSTEM,
  },
  {
    id: "sisyphus-junior", name: "Sisyphus-Junior", color: "#20B2AA", mode: "subagent",
    description: "Focused executor: implements and verifies a bounded task without further delegation.",
    system: SISYPHUS_JUNIOR_SYSTEM,
  },
]

/**
 * The native config-agent transform runs after installed plugins, so user overrides
 * (including disabled roles, model, variant, request and permissions) win.
 * Roles already provided by the host or earlier plugins, notably explore, are theirs.
 */
export async function registerAgents(ctx: AgentContext): Promise<() => Promise<void>> {
  const registration = await ctx.agent.transform(editor => {
    for (const role of roles) {
      if (editor.get(role.id) !== undefined) continue
      editor.update(role.id, agent => {
        agent.name = Agent.Name.make(role.name)
        agent.description = role.description
        agent.mode = role.mode
        agent.system = role.system
        if (role.color !== undefined) agent.color = role.color
        if (role.allowOnly !== undefined) {
          // Retain the SDK's path-specific read protections after the general allow.
          const guardedReads = agent.permissions.filter(r => r.action === "read" && r.resource !== "*")
          agent.permissions.push(
            { action: "*", resource: "*", effect: "deny" },
            ...role.allowOnly.map(action => ({ action, resource: "*", effect: "allow" as const })),
            ...guardedReads,
          )
        } else if (role.id === "sisyphus-junior") {
          agent.permissions.push({ action: "subagent", resource: "*", effect: "deny" })
        }
      })
    }
  })
  return () => registration.dispose()
}

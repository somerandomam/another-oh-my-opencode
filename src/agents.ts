import { Agent, type Plugin } from "@opencode/plugin"
import { marker, registerRolePrompts } from "./host-prompt"
import { planTool } from "./host-prompt-plan-write"

interface Role {
  id: string
  name: string
  description: string
  mode: "primary" | "subagent"
  color?: string
  /** A closed tool allowlist. Absent for general-purpose execution roles. */
  allowOnly?: readonly string[]
  /** The allowlist also takes the read-only tools the user names in the plugin options. */
  extensible?: boolean
}

const graph = ["explore", "node", "search", "callers", "callees", "impact", "files", "status"].map(
  name => "codegraph_codegraph_" + name,
)
const inspect = ["read", "glob", "grep", "lsp", ...graph]
const planActions = ["read", "glob", "grep", "question", "skill", planTool]
const research = [
  ...inspect,
  "webfetch",
  "websearch",
  "websearch_web_search_exa",
  "context7_resolve-library-id",
  "context7_query-docs",
  "gh_grep_searchGitHub",
  "grep_app_searchGitHub",
]

const roles: readonly Role[] = [
  {
    id: "prometheus",
    name: "Prometheus",
    color: "#FF5722",
    mode: "primary",
    allowOnly: planActions,
    description:
      "Interviews, researches and writes work plans; never implements or delegates implementation.",
  },
  {
    id: "sisyphus",
    name: "Sisyphus",
    color: "#00CED1",
    mode: "primary",
    description: "Plans, delegates independent work and verifies the integrated result.",
  },
  {
    id: "hephaestus",
    name: "Hephaestus",
    color: "#D97706",
    mode: "primary",
    description: "Autonomous implementation specialist for difficult end-to-end changes.",
  },
  {
    id: "atlas",
    name: "Atlas",
    color: "#10B981",
    mode: "primary",
    description: "Coordinates an existing work plan through verified completion.",
  },
  {
    id: "oracle",
    name: "Oracle",
    mode: "subagent",
    allowOnly: inspect,
    extensible: true,
    description: "Read-only advisor for hard debugging and architecture decisions.",
  },
  {
    id: "librarian",
    name: "Librarian",
    mode: "subagent",
    allowOnly: research,
    extensible: true,
    description: "Researches upstream code, versioned documentation and implementation examples.",
  },
  {
    id: "explore",
    name: "Explore",
    mode: "subagent",
    allowOnly: inspect,
    extensible: true,
    description: "Finds concrete files, symbols and relationships in the current project.",
  },
  {
    id: "multimodal-looker",
    name: "Multimodal Looker",
    mode: "subagent",
    allowOnly: ["read"],
    description: "Interprets supplied images and documents without modifying them.",
  },
  {
    id: "metis",
    name: "Metis",
    mode: "subagent",
    allowOnly: inspect,
    extensible: true,
    description: "Identifies hidden requirements, ambiguities and risks before planning.",
  },
  {
    id: "momus",
    name: "Momus",
    mode: "subagent",
    allowOnly: inspect,
    extensible: true,
    description:
      "Reviews work plans for blocking dependencies, missing references and unverifiable steps.",
  },
  {
    id: "sisyphus-junior",
    name: "Sisyphus-Junior",
    color: "#20B2AA",
    mode: "subagent",
    description:
      "Focused executor: implements and verifies a bounded task without further delegation.",
  },
]

/**
 * Read-only tools (for example the tools of an MCP server) the user allows for the closed
 * research roles, from the plugin option `readOnlyTools`. A bare "*" would reopen the
 * allowlist and is ignored.
 */
export function readOnlyExtras(options: Readonly<Record<string, unknown>>): string[] {
  const value = options.readOnlyTools
  if (!Array.isArray(value)) return []
  return [
    ...new Set(
      value
        .filter(
          (item): item is string =>
            typeof item === "string" && item.trim() !== "" && item.trim() !== "*",
        )
        .map(item => item.trim()),
    ),
  ]
}

/**
 * The native config-agent transform runs after installed plugins, so user overrides
 * (including disabled roles, model, variant, request, permissions and `default_agent`) win.
 * For native explore replace only its system and allow the read-only tools the user names;
 * the rest of its native configuration stays intact.
 */
export async function registerAgents(ctx: Plugin.Context): Promise<() => Promise<void>> {
  const extras = readOnlyExtras(ctx.options)
  // The native read tool first returns local audio/video as media in OpenCode 2.4.6.
  const readsAudioVideo = Bun.semver.satisfies(ctx.app.version, ">=2.4.6")
  const registration = await ctx.agent.transform(editor => {
    for (const role of roles) {
      if (editor.get(role.id) !== undefined) {
        if (role.id === "explore")
          editor.update(role.id, agent => {
            agent.system = marker(role.id)
            agent.permissions.push(
              ...extras.map(action => ({ action, resource: "*", effect: "allow" as const })),
            )
          })
        continue
      }
      const allowOnly =
        role.allowOnly && role.extensible ? [...role.allowOnly, ...extras] : role.allowOnly
      editor.update(role.id, agent => {
        agent.name = Agent.Name.make(role.name)
        agent.description =
          role.id === "multimodal-looker" && readsAudioVideo
            ? "Interprets supplied images, audio, video and documents without modifying them."
            : role.description
        agent.mode = role.mode
        agent.system = marker(role.id)
        if (role.color !== undefined) agent.color = role.color
        if (allowOnly !== undefined) {
          // Retain the SDK's path-specific read protections after the general allow.
          const guardedReads = agent.permissions.filter(
            r => r.action === "read" && r.resource !== "*",
          )
          agent.permissions.push(
            { action: "*", resource: "*", effect: "deny" },
            ...allowOnly.map(action => ({ action, resource: "*", effect: "allow" as const })),
            ...guardedReads,
          )
        } else if (role.id === "sisyphus-junior") {
          agent.permissions.push(
            { action: "subagent", resource: "*", effect: "deny" },
            { action: "opencode_session_create", resource: "*", effect: "deny" },
            { action: "opencode_session_prompt", resource: "*", effect: "deny" },
          )
        }
      })
      // Sisyphus is the OmO entry point. Without this a fresh install answers as the native
      // build agent; `default_agent` in the host config is applied later and still wins.
      if (role.id === "sisyphus") editor.default(role.id)
    }
  })
  try {
    const prompts = await registerRolePrompts(ctx, planActions, readsAudioVideo)
    return async () => {
      try {
        await prompts()
      } finally {
        await registration.dispose()
      }
    }
  } catch (error) {
    await registration.dispose()
    throw error
  }
}

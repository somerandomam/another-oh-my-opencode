import {
  buildNativeAgentPrompt,
  isHephaestusSupportedModel,
  withRefusalRule,
} from "./native.generated.js"
import {
  buildDefaultSisyphusPrompt,
  buildDynamicOrchestratorPrompt,
  buildHephaestusPrompt,
  categorizeTools2,
  data,
  isGpt5_5Model,
  isGpt5_6Model,
  isGpt6Model,
  isGptModel,
  isKimiK2CodeModel,
  librarianPrompt,
} from "./roles.generated.js"

export interface OriginalPromptContext {
  tools: readonly string[]
  agents?: readonly string[]
  skills?: readonly string[]
  categories?: readonly string[]
  readsAudioVideo?: boolean
}

interface HostModelRoute {
  routeId: string
  preset: string
  labelSwap?: readonly [from: string, to: string]
}

// Upstream native presets gate rules on OpenCode 1 and Senpi tool IDs; host-prompt-adapter maps rendered names back.
function nativeFrameTools(tools: readonly string[]): string[] {
  return [
    ...new Set(
      tools.map(name =>
        name === "subagent"
          ? "task"
          : name === "patch" && !tools.includes("apply_patch")
            ? "apply_patch"
            : name === "shell" && !tools.includes("bash")
              ? "bash"
              : name === "execute" && !tools.includes("eval")
                ? "eval"
                : (name === "websearch" || name === "websearch_web_search_exa") &&
                    !tools.includes("web_search")
                  ? "web_search"
                  : name,
      ),
    ),
  ]
}

// Canonicalize matched model IDs (including space-separated or nested-slash forms such as
// "GPT 6.3 Astra" or "gpt-6.3-astra/fast", plus OpenCode 2.6.7 IDs lacking direct upstream regexes)
// before role/Hephaestus variant selection, then restore the caller's exact ID in Model metadata.
function resolveHostModelRoute(id: string): HostModelRoute | undefined {
  const normalized = id.trim().toLowerCase().replace(/\s+/g, "-")
  if (!normalized) return undefined

  if (
    /(?:^|[/@:._-])gpt[._-]?6(?:[._-]3|3)[._-]astra(?:$|[/@:._-])/.test(normalized) ||
    /^(?:[^/]+[/@.])?gpt[._-]?6(?:[._-]3|3)$/.test(normalized)
  ) {
    return { routeId: "gpt-6.3-astra", preset: "gpt-6.3" }
  }
  if (
    /(?:^|[/@:._-])gpt[._-]?6(?:[._-]2|2)[._-](?:astra|sol)(?:$|[/@:._-])/.test(normalized) ||
    /^(?:[^/]+[/@.])?gpt[._-]?6(?:[._-]2|2)$/.test(normalized)
  ) {
    return { routeId: "gpt-6.2-astra", preset: "gpt-6.2" }
  }
  if (/(?:^|[/@:._-])gpt[._-]?6[._-]astra(?:$|[/@:._-])/.test(normalized)) {
    return { routeId: "gpt-6-astra", preset: "gpt-6-astra" }
  }
  if (
    /(?:^|[/@:._-])gpt[._-]?6(?:[._-]\d+|\d)?[._-](?:astra|sol|luna|terra|cyber)(?:$|[/@:._-])/.test(
      normalized,
    ) ||
    /^(?:[^/]+[/@.])?gpt[._-]?6$/.test(normalized)
  ) {
    return { routeId: "gpt-6-sol", preset: "gpt-6-astra" }
  }
  if (normalized.includes("opus-5-6") || normalized.includes("opus-5.6")) {
    return { routeId: "claude-opus-5-6", preset: "claude-opus-5-6" }
  }
  if (normalized.includes("sonnet-5-6") || normalized.includes("sonnet-5.6")) {
    return { routeId: "claude-sonnet-5-5", preset: "claude-sonnet-5-5" }
  }
  if (/(?:^|[/@:._-])gemini[._-](?:4[._-])?helium(?:$|[/@:._-])/.test(normalized)) {
    return {
      routeId: "gemini-4-argon",
      preset: "gemini-4-argon",
      labelSwap: ["running on Gemini 4 Argon", "running on Gemini Helium"],
    }
  }
  const gemini4Tier = /(?:^|[/@:._-])gemini[._-]?4[._-](hydrogen|neon|carbon)(?:$|[/@:._-])/.exec(
    normalized,
  )?.[1]
  if (gemini4Tier) {
    const tierLabel = gemini4Tier[0].toUpperCase() + gemini4Tier.slice(1)
    return {
      routeId: "gemini-4-argon",
      preset: "gemini-4-argon",
      labelSwap: ["running on Gemini 4 Argon", "running on Gemini 4 " + tierLabel],
    }
  }
  return undefined
}

export function renderOriginalPrompt(
  role: string,
  model: string,
  context: OriginalPromptContext,
): string | undefined {
  const slash = model.indexOf("/")
  const provider = slash === -1 ? "" : model.slice(0, slash)
  const id = slash === -1 ? model : model.slice(slash + 1)
  const route = resolveHostModelRoute(id)
  const routeModel = route ? (provider ? `${provider}/${route.routeId}` : route.routeId) : model
  const frameTools = nativeFrameTools(context.tools)
  const core = (body: string, restriction?: "hephaestus") => {
    let rendered = buildNativeAgentPrompt(routeModel, body, frameTools, restriction)
    if (!route || !model) return rendered
    const routedIdentity = `Model: ${JSON.stringify({ provider, id: route.routeId, preset: route.preset })}`
    const actualIdentity = `Model: ${JSON.stringify({ provider, id, preset: route.preset })}`
    rendered = rendered.replace(routedIdentity, () => actualIdentity)
    if (route.labelSwap) {
      const [from, to] = route.labelSwap
      rendered = rendered.replace(from, () => to)
    }
    return rendered
  }
  switch (role) {
    case "explore":
      return data.explore
    case "librarian":
      return librarianPrompt()
    case "multimodal-looker":
      return data.looker
    case "sisyphus-junior":
      return core(withRefusalRule(data.junior))
    case "prometheus":
      return withRefusalRule(data.prometheus)
    case "metis":
      return withRefusalRule(data.metis[isKimiK2CodeModel(routeModel) ? 1 : 0])
    case "momus":
      return withRefusalRule(
        data.momus[
          isGpt5_6Model(routeModel) || isGpt6Model(routeModel) ? 2 : isGptModel(routeModel) ? 1 : 0
        ],
      )
    case "oracle":
      return withRefusalRule(
        data.oracle[
          isGpt5_5Model(routeModel) || isGpt5_6Model(routeModel) || isGpt6Model(routeModel)
            ? 2
            : isGptModel(routeModel)
              ? 1
              : 0
        ],
      )
    case "sisyphus":
    case "atlas":
    case "hephaestus": {
      if (role === "hephaestus" && !isHephaestusSupportedModel(routeModel)) return undefined
      const agents = (context.agents ?? []).flatMap(name => {
        const agent = Object.hasOwn(data.agents, name) ? data.agents[name] : undefined
        if (!agent) return []
        if (role === "atlas" && name === "multimodal-looker" && context.readsAudioVideo) {
          return {
            ...agent,
            description: agent.description.replace(
              "(PDFs, images, diagrams)",
              "(PDFs, images, audio, video, diagrams)",
            ),
          }
        }
        return agent
      })
      const skills = (context.skills ?? []).map(name => ({ name, location: "user" }))
      const categories = (context.categories ?? Object.keys(data.categories)).map(name => {
        const category = Object.hasOwn(data.categories, name) ? data.categories[name] : undefined
        return {
          name,
          description: category?.description ?? name,
          temperature: category?.temperature,
        }
      })
      if (role === "atlas")
        return core(
          buildDynamicOrchestratorPrompt({
            model: routeModel,
            availableAgents: agents,
            availableSkills: skills,
            userCategories: Object.fromEntries(
              categories.map(category => [category.name, category]),
            ),
          }),
        )
      const tools = categorizeTools2(context.tools)
      if (role === "sisyphus")
        return core(
          withRefusalRule(
            buildDefaultSisyphusPrompt(routeModel, agents, tools, skills, categories),
          ),
        )
      const specialists = agents.filter(agent =>
        ["explore", "librarian", "oracle"].includes(agent.name),
      )
      return core(
        withRefusalRule(buildHephaestusPrompt(specialists, tools, skills, categories)),
        "hephaestus",
      )
    }
    default:
      return undefined
  }
}

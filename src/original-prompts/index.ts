import {
  buildNativeAgentPrompt,
  withRefusalRule,
  isHephaestusSupportedModel,
} from "./native.generated.js"
import {
  buildDefaultSisyphusPrompt,
  buildDynamicOrchestratorPrompt,
  buildHephaestusPrompt,
  categorizeTools2,
  data,
  isGptModel,
  isGpt5_5Model,
  isGpt5_6Model,
  isGpt6Model,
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

// Route GPT-6.3 Astra IDs to the standalone gpt-6.2 preset and GPT-6 role variants until an upstream tarball ships gpt-6.3.
function isGpt63AstraModel(model: string): boolean {
  return /(?:^|[/@:._-])gpt[._-]?6(?:[._-]3|3)[._-]astra(?:$|[/@:._-])/i.test(
    model.trim().replace(/\s+/g, "-"),
  )
}

export function renderOriginalPrompt(
  role: string,
  model: string,
  context: OriginalPromptContext,
): string | undefined {
  const astra63 = isGpt63AstraModel(model)
  const slash = model.indexOf("/")
  const provider = slash === -1 ? "" : model.slice(0, slash)
  const id = slash === -1 ? model : model.slice(slash + 1)
  const routeModel = astra63 ? (provider ? `${provider}/gpt-6.2-astra` : "gpt-6.2-astra") : model
  const frameTools = nativeFrameTools(context.tools)
  const core = (body: string, restriction?: "hephaestus") => {
    const rendered = buildNativeAgentPrompt(routeModel, body, frameTools, restriction)
    if (!astra63 || !model) return rendered
    const routedIdentity = `Model: ${JSON.stringify({ provider, id: "gpt-6.2-astra", preset: "gpt-6.2" })}`
    const actualIdentity = `Model: ${JSON.stringify({ provider, id, preset: "gpt-6.2" })}`
    return rendered.replace(routedIdentity, () => actualIdentity)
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

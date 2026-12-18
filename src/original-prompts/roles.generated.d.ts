interface AgentMetadata {
  name: string
  description: string
  metadata: {
    category: string
    cost: string
    triggers: readonly { domain: string; trigger: string }[]
  }
}
interface Category {
  description: string
  temperature?: number
}
interface NamedCategory {
  name: string
  description: string
}
interface Skill {
  name: string
  location: string
}
interface Tool {
  name: string
  category: string
}

export const data: {
  agents: Readonly<Record<string, AgentMetadata | undefined>>
  categories: Readonly<Record<string, Category | undefined>>
  explore: string
  looker: string
  junior: string
  prometheus: string
  oracle: readonly [string, string, string]
  momus: readonly [string, string, string]
  metis: readonly [string, string]
}
export function buildDefaultSisyphusPrompt(
  model: string,
  agents: AgentMetadata[],
  tools: Tool[],
  skills: Skill[],
  categories: NamedCategory[],
): string
export function buildHephaestusPrompt(
  agents: AgentMetadata[],
  tools: Tool[],
  skills: Skill[],
  categories: NamedCategory[],
): string
export function buildDynamicOrchestratorPrompt(ctx: {
  model: string
  availableAgents: AgentMetadata[]
  availableSkills: Skill[]
  userCategories: Record<string, Category>
}): string
export function categorizeTools2(names: readonly string[]): Tool[]
export function librarianPrompt(): string
export function isGptModel(model: string): boolean
export function isGpt5_5Model(model: string): boolean
export function isGpt5_6Model(model: string): boolean
export function isGpt6Model(model: string): boolean
export function isKimiK2CodeModel(model: string): boolean

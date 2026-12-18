export function buildNativeAgentPrompt(
  model: string,
  role: string,
  tools: readonly string[],
  restriction?: "hephaestus",
): string
export function withRefusalRule(text: string): string
export function isHephaestusSupportedModel(model: string): boolean

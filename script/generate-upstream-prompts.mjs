// bun script/generate-upstream-prompts.mjs /path/to/unpacked/npm/package
// Extraction only: the runtime never imports the original plugin or reads this archive.
import { createHash } from "node:crypto"
import { mkdtemp, mkdir, readFile, rm, symlink, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join, resolve } from "node:path"
import { fileURLToPath, pathToFileURL } from "node:url"

const root = fileURLToPath(new URL("../", import.meta.url))
const dest = join(root, "packages/omo-opencode/src/v2/original-prompts")
const pkg = resolve(process.argv[2] ?? "")
const bundle = await readFile(join(pkg, "dist/index.js"), "utf8")
const hash = createHash("sha256").update(bundle).digest("hex")
if (hash !== "69565b1868d51b811a7c834b3ea16e3ab1df9a90ec2305b7a7098329b6e3ec66")
  throw Error("Expected the unmodified oh-my-opencode@5.1.101 npm dist/index.js")
const lines = bundle.split("\n")
const slice = (first, last) => lines.slice(first - 1, last).join("\n")
const header = "// allow: SIZE_OK — generated original prompt data/renderers; do not edit.\n" +
  "// Modified from oh-my-opencode@5.1.101 for OpenCode V2; see UPSTREAM-LICENSE.md,\n" +
  "// UPSTREAM-THIRD-PARTY-NOTICES.md and SENPI-NOTICE.md. dist/index.js SHA-256 " + hash + "\n"
const temp = await mkdtemp(join(tmpdir(), "omo-prompt-build-"))
try {
  await symlink(join(root, "node_modules"), join(temp, "node_modules"))
  await symlink(join(pkg, "packages/shared-skills/skills"), join(temp, "skills"))
  const instrumented = join(temp, "original.mjs")
  await writeFile(instrumented, bundle + "\nexport { agentSources, agentMetadata, PROMPT_PRESET_MODEL_CASES, catalog, resolvePresetName2, atlasPromptVariants, loadPromptSync, PROMETHEUS_SYSTEM_PROMPT, DEFAULT_CATEGORIES, CATEGORY_DESCRIPTIONS, getPrometheusPrompt, buildNativeAgentPrompt, isHephaestusSupportedModel, withRefusalRule, recall, composeNativeAgentPrompt };\n")
  const u = await import(pathToFileURL(instrumented).href)
  await mkdir(dest, { recursive: true })
  for (const name of ["LICENSE.md", "THIRD-PARTY-NOTICES.md"])
    await writeFile(join(dest, "UPSTREAM-" + name), await readFile(join(pkg, name)))
  const overrides = []
  for (const [key, model] of u.catalog) {
    const sep = key.indexOf("/")
    const simple = { provider: key.slice(0, sep), id: key.slice(sep + 1) }
    const preset = v => u.resolvePresetName2(v, { promptPreset: "auto" })
    if (model.provider !== simple.provider || model.id !== simple.id || preset(simple) !== preset(model))
      overrides.push([key, { provider: model.provider, id: model.id, promptPreset: preset(model) }])
  }
  const native = [
    header, slice(174448,174451), slice(174461,174702), slice(174736,176704),
    "const APP_NAME = 'OmO';", slice(177653,177701), "const catalog = new Map(" + JSON.stringify(overrides) + ");",
    slice(177705,177734), slice(177735,177749),
    '  return { frame: body, role: standalone ? "" : role };\n}', slice(177763,177778),
    'export { buildNativeAgentPrompt, withRefusalRule, isHephaestusSupportedModel };',
  ].join("\n")
  await writeFile(join(dest, "native.generated.js"), native)
  const example = "openai/gpt-5.4"
  const roleText = (name, model) => {
    const config = name === "sisyphus-junior" ? u.agentSources[name]({}, model) : u.agentSources[name](model)
    return config.prompt.replace(/^<omo-model-core ref="[a-f0-9]+">[\s\S]*?\n<\/omo-model-core>\n\n/, "")
  }
  const agents = Object.fromEntries(Object.entries(u.agentMetadata).map(([name,metadata]) =>
    [name,{name,metadata,description:(name === "atlas" ? u.agentSources[name]({ model: example }) : u.agentSources[name](example)).description}]))
  const roleData = {
    agents,
    categories: Object.fromEntries(Object.entries(u.DEFAULT_CATEGORIES).map(([name,c]) => [name, {description:u.CATEGORY_DESCRIPTIONS[name], temperature:c.temperature}])),
    explore:roleText("explore",example), looker:roleText("multimodal-looker",example),
    junior:roleText("sisyphus-junior",example), prometheus:u.PROMETHEUS_SYSTEM_PROMPT,
    oracle:[roleText("oracle","local/test"),roleText("oracle",example),roleText("oracle","openai/gpt-5.5")],
    momus:[roleText("momus","local/test"),roleText("momus",example),roleText("momus","openai/gpt-5.6")],
    metis:[roleText("metis","local/test"),roleText("metis","kimi/kimi-for-coding")],
  }
  const atlas = Object.fromEntries(Object.entries(u.atlasPromptVariants)
    .filter(([key])=>key !== "swe-2")
    .map(([key,source])=>[key,u.loadPromptSync({source}).body]))
  const roles = [
    header, "import { withRefusalRule } from './native.generated.js';",
    "export const data = " + JSON.stringify(roleData,null,2) + ";",
    "const atlasPromptVariants = " + JSON.stringify(atlas,null,2) + ";",
    // Preserve upstream key order, including the SWE alias before the generic Kimi match.
    "const atlasVariants = Object.fromEntries(" + JSON.stringify(Object.keys(u.atlasPromptVariants)) + ".map(k=>[k,atlasPromptVariants[k === 'swe-2' ? 'kimi-k3' : k]]));",
    slice(23019,23126), slice(26136,26155), slice(25958,25966),
    slice(111017,111055), slice(177812,178714), slice(180573,180870),
    'const CATEGORY_DESCRIPTIONS = Object.fromEntries(Object.entries(data.categories).map(([k,v])=>[k,v.description]));',
    'const mergeCategories = categories => categories ?? data.categories;',
    slice(180025,180165).replaceAll("atlasPromptVariants","atlasVariants"),
    'function loadPromptSync({source,inject}) { return {body:inject.reduce((s,i)=>s.replaceAll(i.placeholder,i.resolver()), source)}; }',
    "export const librarianPrompt = () => " + slice(179186,179462).trimStart().slice("prompt: ".length) + ";",
    "export { buildDefaultSisyphusPrompt, buildHephaestusPrompt, buildDynamicOrchestratorPrompt, categorizeTools2, isGptModel, isGpt5_5Model, isGpt5_6Model, isGpt6Model, isKimiK2CodeModel };",
  ].join("\n")
  await writeFile(join(dest,"roles.generated.js"), roles)
} finally {
  await rm(temp, { recursive:true, force:true })
}

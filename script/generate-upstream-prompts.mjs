// bun script/generate-upstream-prompts.mjs /path/to/unpacked/npm/package [/path/to/second/package]
// Extraction only: the runtime never imports the original plugin or reads these archives.
// - oh-my-opencode@5.1.101 -> emits src/original-prompts/roles.generated.js (all 11 OpenCode 2 roles)
// - oh-my-opencode@5.1.193 -> emits src/original-prompts/native.generated.js (37 native model presets)
import { createHash } from "node:crypto"
import { mkdir, mkdtemp, readFile, rm, symlink, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join, resolve } from "node:path"
import { fileURLToPath, pathToFileURL } from "node:url"

const ROLES_HASH_5_1_101 = "69565b1868d51b811a7c834b3ea16e3ab1df9a90ec2305b7a7098329b6e3ec66"
const NATIVE_HASH_5_1_193 = "b3d15abba0a7edd970eaeb096118195a8a71b5efd076a4a2f571f1cdc3f4ff5d"

const root = fileURLToPath(new URL("../", import.meta.url))
const dest = join(root, "src/original-prompts")
const args = process.argv.slice(2).filter(Boolean)
if (args.length === 0) {
  throw Error(
    "Usage: bun script/generate-upstream-prompts.mjs <unpacked-5.1.101-or-5.1.193-package> [second-package]",
  )
}

const makeHeader = (version, hash) =>
  "// allow: SIZE_OK \u2014 generated original prompt data/renderers; do not edit.\n" +
  `// Modified from oh-my-opencode@${version} for OpenCode 2; see UPSTREAM-LICENSE.md,\n` +
  "// UPSTREAM-THIRD-PARTY-NOTICES.md and SENPI-NOTICE.md. dist/index.js SHA-256 " +
  hash +
  "\n"

const replaceExact = (source, anchor, replacement) => {
  const next = source.replace(anchor, () => replacement)
  if (next === source) {
    throw Error("Expected patch anchor in upstream native slice: " + anchor.slice(0, 80))
  }
  return next
}

const nativePatches = [
  [
    "  return os4.cpus()[0]?.model?.trim() || undefined;",
    "  try {\n    return os4.cpus()[0]?.model?.trim() || undefined;\n  } catch {\n    return undefined;\n  }",
  ],
  [
    'function readWorkstationFacts(env = process.env) {\n  let pinned = pinnedHost(env), cpu = pinned ? pinned.cpuModel : cpuModel(), cores = pinned ? pinned.cores : os4.availableParallelism(), gpu = process.platform === "darwin" && os4.arch() === "arm64" && cpu?.startsWith("Apple ") ? cpu : undefined, terminal = terminalName(env);\n  return { osLine: os4.platform(), kernel: pinned ? pinned.kernel : `${os4.type()} ${os4.release()}`.trim(), arch: os4.arch(), ...cpu === undefined ? {} : { cpu: `${cpu} (${cores} cores)` }, ...gpu === undefined ? {} : { gpu }, ...terminal === undefined ? {} : { terminal } };\n}',
    'function cpuCores() {\n  try {\n    return os4.availableParallelism();\n  } catch {\n    return undefined;\n  }\n}\nfunction osKernel() {\n  try {\n    return `${os4.type()} ${os4.release()}`.trim();\n  } catch {\n    return os4.platform();\n  }\n}\nfunction readWorkstationFacts(env = process.env) {\n  let pinned = pinnedHost(env), cpu = pinned ? pinned.cpuModel : cpuModel(), cores = pinned ? pinned.cores : cpuCores(), gpu = process.platform === "darwin" && os4.arch() === "arm64" && cpu?.startsWith("Apple ") ? cpu : undefined, terminal = terminalName(env);\n  return { osLine: os4.platform(), kernel: pinned ? pinned.kernel : osKernel(), arch: os4.arch(), ...cpu === undefined ? {} : { cpu: cores === undefined ? cpu : `${cpu} (${cores} cores)` }, ...gpu === undefined ? {} : { gpu }, ...terminal === undefined ? {} : { terminal } };\n}',
  ],
  [
    'function buildClaudeOpus47Tuning() {\n  return `Apply instructions at the scope the user evidently intends: "every", "all", and "each" mean the full set rather than the first item, and a fix that plainly recurs covers every occurrence. State the scope you applied.\n\nPrefer tool calls over reasoning when a tool can resolve the question directly; do not reason past a fact you can look up.\n\nSpawn the subagents for a fan-out across items or files in the same turn, not one at a time.\n\nFor frontend design with no specified visual direction, derive one from the project\'s context or propose distinct options before building; do not fall back to your default cream/serif/terracotta house style or generic AI aesthetics.`;\n}\nfunction buildClaudeOpus47Prompt(options) {\n  return buildDynamicSystemPrompt({ ...options, tuningSection: [buildExecutionToolingSection({ toolNames: options.selectedTools, dialect: "claude", sharedSections: options.sharedSections }), buildClaudeOpus47Tuning()].filter((section) => section.length > 0).join(`\n\n`), workstationDialect: "claude" });\n}\nfunction buildClaudeOpus48Tuning() {\n  return `Apply instructions at the scope the user evidently intends: "every", "all", and "each" mean the full set rather than the first item, and a fix that plainly recurs covers every occurrence. State the scope you applied.\n\nPrefer tool calls over reasoning when a tool can resolve the question directly; do not reason past a fact you can look up. After a user turn, reason over what changed rather than over the whole conversation.\n\nSpawn the subagents for a fan-out across items or files in the same turn, not one at a time.\n\nFor frontend design with no specified visual direction, derive one from the project\'s context or propose distinct options before building; do not fall back to your default cream/serif/terracotta house style or generic AI aesthetics.`;\n}\nfunction buildClaudeOpus48Prompt(options) {\n  return buildDynamicSystemPrompt({ ...options, tuningSection: [buildExecutionToolingSection({ toolNames: options.selectedTools, dialect: "claude", sharedSections: options.sharedSections }), buildClaudeOpus48Tuning()].filter((section) => section.length > 0).join(`\n\n`), workstationDialect: "claude" });\n}',
    'function buildClaudeOpus47Tuning(toolNames = []) {\n  const fanOut = toolNames.includes("task") ? `\\n\\nSpawn the subagents for a fan-out across items or files in the same turn, not one at a time.` : "";\n  return `Apply instructions at the scope the user evidently intends: "every", "all", and "each" mean the full set rather than the first item, and a fix that plainly recurs covers every occurrence. State the scope you applied.\n\nPrefer tool calls over reasoning when a tool can resolve the question directly; do not reason past a fact you can look up.${fanOut}\n\nFor frontend design with no specified visual direction, derive one from the project\'s context or propose distinct options before building; do not fall back to your default cream/serif/terracotta house style or generic AI aesthetics.`;\n}\nfunction buildClaudeOpus47Prompt(options) {\n  return buildDynamicSystemPrompt({ ...options, tuningSection: [buildExecutionToolingSection({ toolNames: options.selectedTools, dialect: "claude", sharedSections: options.sharedSections }), buildClaudeOpus47Tuning(options.selectedTools)].filter((section) => section.length > 0).join(`\n\n`), workstationDialect: "claude" });\n}\nfunction buildClaudeOpus48Tuning(toolNames = []) {\n  const fanOut = toolNames.includes("task") ? `\\n\\nSpawn the subagents for a fan-out across items or files in the same turn, not one at a time.` : "";\n  return `Apply instructions at the scope the user evidently intends: "every", "all", and "each" mean the full set rather than the first item, and a fix that plainly recurs covers every occurrence. State the scope you applied.\n\nPrefer tool calls over reasoning when a tool can resolve the question directly; do not reason past a fact you can look up. After a user turn, reason over what changed rather than over the whole conversation.${fanOut}\n\nFor frontend design with no specified visual direction, derive one from the project\'s context or propose distinct options before building; do not fall back to your default cream/serif/terracotta house style or generic AI aesthetics.`;\n}\nfunction buildClaudeOpus48Prompt(options) {\n  return buildDynamicSystemPrompt({ ...options, tuningSection: [buildExecutionToolingSection({ toolNames: options.selectedTools, dialect: "claude", sharedSections: options.sharedSections }), buildClaudeOpus48Tuning(options.selectedTools)].filter((section) => section.length > 0).join(`\n\n`), workstationDialect: "claude" });\n}',
  ],
  [
    'function buildDeepseekV4Tuning(preset, intro) {\n  let directives = DEEPSEEK_V4_RULES.filter((rule) => rule.presets.includes(preset)).map((rule) => rule.directive);\n  return [intro, ...directives].join(`\n\n`);\n}\nfunction buildDeepseekV4FlashPrompt(options) {\n  return buildDynamicSystemPrompt({ ...options, tuningSection: buildDeepseekV4Tuning("deepseek-v4-flash", buildDeepseekV4FlashIntro("DeepSeek V4 Flash")), workstationDialect: "claude" });\n}\nfunction buildDeepseekV4Flash0731Prompt(options) {\n  return buildDynamicSystemPrompt({ ...options, tuningSection: buildDeepseekV4Tuning("deepseek-v4-flash-0731", buildDeepseekV4FlashIntro("DeepSeek V4 Flash (0731 snapshot)")), workstationDialect: "claude" });\n}\nvar PRO_INTRO = "You are running on DeepSeek V4 Pro - a deep reasoner with a decisive finish. Reasoning depth is a budget spent on the problem, not a ritual: routine classification, file edits, and lookups are decided directly, while hard design and debugging work gets the full depth.";\nfunction buildDeepseekV4ProPrompt(options) {\n  return buildDynamicSystemPrompt({ ...options, tuningSection: buildDeepseekV4Tuning("deepseek-v4-pro", PRO_INTRO), workstationDialect: "claude" });\n}',
    'function buildDeepseekV4Tuning(preset, intro, toolNames = []) {\n  let directives = DEEPSEEK_V4_RULES.filter((rule) => rule.presets.includes(preset) && (rule.id !== "todo-discipline" || toolNames.includes("todo"))).map((rule) => rule.directive);\n  return [intro, ...directives].join(`\n\n`);\n}\nfunction buildDeepseekV4FlashPrompt(options) {\n  return buildDynamicSystemPrompt({ ...options, tuningSection: buildDeepseekV4Tuning("deepseek-v4-flash", buildDeepseekV4FlashIntro("DeepSeek V4 Flash"), options.selectedTools), workstationDialect: "claude" });\n}\nfunction buildDeepseekV4Flash0731Prompt(options) {\n  return buildDynamicSystemPrompt({ ...options, tuningSection: buildDeepseekV4Tuning("deepseek-v4-flash-0731", buildDeepseekV4FlashIntro("DeepSeek V4 Flash (0731 snapshot)"), options.selectedTools), workstationDialect: "claude" });\n}\nvar PRO_INTRO = "You are running on DeepSeek V4 Pro - a deep reasoner with a decisive finish. Reasoning depth is a budget spent on the problem, not a ritual: routine classification, file edits, and lookups are decided directly, while hard design and debugging work gets the full depth.";\nfunction buildDeepseekV4ProPrompt(options) {\n  return buildDynamicSystemPrompt({ ...options, tuningSection: buildDeepseekV4Tuning("deepseek-v4-pro", PRO_INTRO, options.selectedTools), workstationDialect: "claude" });\n}',
  ],
  [
    '  let toolNames = context.tools.map((tool) => tool.name), rule = (id) => ruleText(id, toolNames), hasEval = toolNames.includes("eval"), monitor = hasEval ? MONITOR_CONDITIONS : MONITOR_CONDITIONS.replace(MONITOR_EVAL_FORM, "A `monitor` CALL").replace(MONITOR_KERNEL_CLAUSE, ""), asyncDefault = hasEval ? ASYNC_DEFAULT : ASYNC_DEFAULT.replace(ASYNC_EVAL_CLAUSE, ASYNC_NO_EVAL_CLAUSE), unrunChecks = context.surface !== "terminal" ? `${GPT_APP_UNRUN_CHECK_RULE} Fix failures your change caused and any that sit in the code you changed; report other pre-existing ones.` : "Say what you could not run and why; fix failures your change caused and any that sit in the code you changed; report other pre-existing ones.", guidelinesAt = context.toolSection.indexOf("## Tool Guidelines"), toolSection = guidelinesAt === -1 ? "" : `',
    '  let toolNames = context.tools.map((tool) => tool.name), rule = (id) => ruleText(id, toolNames), hasEval = toolNames.includes("eval"), hasBash = toolNames.includes("bash"), hasTask = toolNames.includes("task"), hasMonitor = toolNames.includes("monitor"), monitor = !hasMonitor ? "" : hasEval ? MONITOR_CONDITIONS : MONITOR_CONDITIONS.replace(MONITOR_EVAL_FORM, "A `monitor` CALL").replace(MONITOR_KERNEL_CLAUSE, ""), asyncDefault = hasMonitor ? (hasEval ? ASYNC_DEFAULT : ASYNC_DEFAULT.replace(ASYNC_EVAL_CLAUSE, ASYNC_NO_EVAL_CLAUSE)) : "**ASYNCHRONOUS IS THE DEFAULT FOR LONG-RUNNING CALLS THAT OFFER IT: NEVER SIT ON A `--watch` PROCESS OR POLL IN A LOOP.** Asynchronous calls return a handle at once and deliver their result later as a message; keep working on everything that does not need it.", foreground = hasTask ? FOREGROUND_EXCEPTION : "Block only on a call that finishes within a reply\'s time and decides your very next call, or on an approval-gated or destructive action you must watch.", asyncSection = hasBash || hasEval || hasTask ? `\\n\\n## Asynchronous Work\\n\\n${joinSentences(asyncDefault, foreground, TURN_END_IS_WAIT, monitor)}` : "", delegationLine = joinSentences(hasTask ? DELEGATION2 : "Do the work yourself with the tools in this request: reading, lookups, edits, and checks on your change stay yours.", LEGIBLE_MESSAGES), unrunChecks = context.surface !== "terminal" ? `${GPT_APP_UNRUN_CHECK_RULE} Fix failures your change caused and any that sit in the code you changed; report other pre-existing ones.` : "Say what you could not run and why; fix failures your change caused and any that sit in the code you changed; report other pre-existing ones.", guidelinesAt = context.toolSection.indexOf("## Tool Guidelines"), toolSection = guidelinesAt === -1 ? "" : `',
  ],
  [
    '${DELEGATION2} ${LEGIBLE_MESSAGES}${rule("todo-granularity") ? `\n\n${rule("todo-granularity")}` : ""}\n\n## Asynchronous Work\n\n${asyncDefault} ${FOREGROUND_EXCEPTION} ${TURN_END_IS_WAIT} ${monitor}',
    '${delegationLine}${rule("todo-granularity") ? `\n\n${rule("todo-granularity")}` : ""}${asyncSection}',
  ],
]

async function loadInstrumented(pkg, bundle, exportsLine) {
  const temp = await mkdtemp(join(tmpdir(), "omo-prompt-build-"))
  await symlink(join(root, "node_modules"), join(temp, "node_modules"))
  await symlink(join(pkg, "packages/shared-skills/skills"), join(temp, "skills"))
  const instrumented = join(temp, "original.mjs")
  await writeFile(instrumented, bundle + "\n" + exportsLine + "\n")
  const mod = await import(pathToFileURL(instrumented).href)
  return { mod, cleanup: () => rm(temp, { recursive: true, force: true }) }
}

async function generateRoles51101(pkg, bundle, hash) {
  const lines = bundle.split("\n")
  const slice = (first, last) => lines.slice(first - 1, last).join("\n")
  const header = makeHeader("5.1.101", hash)
  const { mod: u, cleanup } = await loadInstrumented(
    pkg,
    bundle,
    "export { agentSources, agentMetadata, atlasPromptVariants, loadPromptSync, PROMETHEUS_SYSTEM_PROMPT, DEFAULT_CATEGORIES, CATEGORY_DESCRIPTIONS };",
  )
  try {
    const example = "openai/gpt-5.4"
    const roleText = (name, model) => {
      const config =
        name === "sisyphus-junior" ? u.agentSources[name]({}, model) : u.agentSources[name](model)
      return config.prompt.replace(
        /^<omo-model-core ref="[a-f0-9]+">[\s\S]*?\n<\/omo-model-core>\n\n/,
        "",
      )
    }
    const agents = Object.fromEntries(
      Object.entries(u.agentMetadata).map(([name, metadata]) => [
        name,
        {
          name,
          metadata,
          description: (name === "atlas"
            ? u.agentSources[name]({ model: example })
            : u.agentSources[name](example)
          ).description,
        },
      ]),
    )
    const roleData = {
      agents,
      categories: Object.fromEntries(
        Object.entries(u.DEFAULT_CATEGORIES).map(([name, c]) => [
          name,
          { description: u.CATEGORY_DESCRIPTIONS[name], temperature: c.temperature },
        ]),
      ),
      explore: roleText("explore", example),
      looker: roleText("multimodal-looker", example),
      junior: roleText("sisyphus-junior", example),
      prometheus: u.PROMETHEUS_SYSTEM_PROMPT,
      oracle: [
        roleText("oracle", "local/test"),
        roleText("oracle", example),
        roleText("oracle", "openai/gpt-5.5"),
      ],
      momus: [
        roleText("momus", "local/test"),
        roleText("momus", example),
        roleText("momus", "openai/gpt-5.6"),
      ],
      metis: [roleText("metis", "local/test"), roleText("metis", "kimi/kimi-for-coding")],
    }
    const atlas = Object.fromEntries(
      Object.entries(u.atlasPromptVariants)
        .filter(([key]) => key !== "swe-2")
        .map(([key, source]) => [key, u.loadPromptSync({ source }).body]),
    )
    const roles = [
      header,
      "import { withRefusalRule } from './native.generated.js';",
      "export const data = " + JSON.stringify(roleData, null, 2) + ";",
      "const atlasPromptVariants = " + JSON.stringify(atlas, null, 2) + ";",
      // Preserve upstream key order, including the SWE alias before the generic Kimi match.
      "const atlasVariants = Object.fromEntries(" +
        JSON.stringify(Object.keys(u.atlasPromptVariants)) +
        ".map(k=>[k,atlasPromptVariants[k === 'swe-2' ? 'kimi-k3' : k]]));",
      slice(23019, 23126),
      slice(26136, 26155),
      slice(25958, 25966),
      slice(111017, 111055),
      slice(177812, 178714),
      slice(180573, 180870),
      "const CATEGORY_DESCRIPTIONS = Object.fromEntries(Object.entries(data.categories).map(([k,v])=>[k,v.description]));",
      "const mergeCategories = categories => categories ?? data.categories;",
      slice(180025, 180165).replaceAll("atlasPromptVariants", "atlasVariants"),
      "function loadPromptSync({source,inject}) { return {body:inject.reduce((s,i)=>s.replaceAll(i.placeholder,i.resolver()), source)}; }",
      "export const librarianPrompt = () => " +
        slice(179186, 179462).trimStart().slice("prompt: ".length) +
        ";",
      "export { buildDefaultSisyphusPrompt, buildHephaestusPrompt, buildDynamicOrchestratorPrompt, categorizeTools2, isGptModel, isGpt5_5Model, isGpt5_6Model, isGpt6Model, isKimiK2CodeModel };",
    ].join("\n")
    await writeFile(join(dest, "roles.generated.js"), roles)
  } finally {
    await cleanup()
  }
}

async function generateNative51193(pkg, bundle, hash) {
  const lines = bundle.split("\n")
  const slice = (first, last) => lines.slice(first - 1, last).join("\n")
  const header = makeHeader("5.1.193", hash)
  const { mod: u, cleanup } = await loadInstrumented(
    pkg,
    bundle,
    "export { catalog, resolvePresetName2 };",
  )
  try {
    for (const name of ["LICENSE.md", "THIRD-PARTY-NOTICES.md"]) {
      await writeFile(join(dest, "UPSTREAM-" + name), await readFile(join(pkg, name)))
    }
    const overrides = []
    for (const [key, model] of u.catalog) {
      const sep = key.indexOf("/")
      const simple = { provider: key.slice(0, sep), id: key.slice(sep + 1) }
      const preset = v => u.resolvePresetName2(v, { promptPreset: "auto" })
      if (
        model.provider !== simple.provider ||
        model.id !== simple.id ||
        preset(simple) !== preset(model)
      ) {
        overrides.push([
          key,
          { provider: model.provider, id: model.id, promptPreset: preset(model) },
        ])
      }
    }
    const rawNative = [
      header,
      slice(229208, 229211),
      slice(229221, 229486),
      slice(229519, 231573),
      "const APP_NAME = 'OmO';",
      slice(232535, 232587),
      "const catalog = new Map(" + JSON.stringify(overrides) + ");",
      slice(232591, 232635),
      '  return { frame: body, role: standalone ? "" : role };\n}',
      slice(232649, 232664),
      "export { buildNativeAgentPrompt, withRefusalRule, isHephaestusSupportedModel };",
    ].join("\n")
    const native = nativePatches.reduce(
      (acc, [anchor, replacement]) => replaceExact(acc, anchor, replacement),
      rawNative,
    )
    await writeFile(join(dest, "native.generated.js"), native)
  } finally {
    await cleanup()
  }
}

await mkdir(dest, { recursive: true })
for (const rawArg of args) {
  const pkg = resolve(rawArg)
  const bundle = await readFile(join(pkg, "dist/index.js"), "utf8")
  const hash = createHash("sha256").update(bundle).digest("hex")
  if (hash === ROLES_HASH_5_1_101) {
    await generateRoles51101(pkg, bundle, hash)
  } else if (hash === NATIVE_HASH_5_1_193) {
    await generateNative51193(pkg, bundle, hash)
  } else {
    throw Error(
      `Expected unmodified oh-my-opencode@5.1.101 (${ROLES_HASH_5_1_101}) or oh-my-opencode@5.1.193 (${NATIVE_HASH_5_1_193}) npm dist/index.js; got ${hash}`,
    )
  }
}

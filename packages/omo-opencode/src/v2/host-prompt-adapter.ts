import { adaptMedia, adaptReadOnlyResearch } from "./host-prompt-research"

interface Inventory { tools: readonly string[]; agents: readonly string[]; skills: readonly string[] }

const callStart = /\b(task|call_omo_agent|delegate_task|background_output|background_cancel|TodoWrite|TodoRead)\(/gi

// Upstream examples use both Python keyword arguments and JS object literals.
// Consume a balanced call, including multiline prompts, rather than leaking a
// trailing legacy argument list into the host contract.
function translateCalls(source: string, inventory: Inventory): string {
  const calls = new RegExp(callStart)
  let out = "", cursor = 0
  for (let match; (match = calls.exec(source));) {
    out += source.slice(cursor, match.index)
    const piece = source.slice(match.index)
    let depth = 1, quote = "", end = match[0].length
    for (; end < piece.length && depth; end++) {
      const c = piece[end]
      if (quote) {
        if (c === "\\") end++
        else if (c === quote) quote = ""
      } else if ('"\'`'.includes(c)) quote = c
      else if (c === "(") depth++
      else if (c === ")") depth--
    }
    if (depth) end = match[0].length
    const args = piece.slice(match[0].length, end - 1)
    const id = match[1].toLowerCase()
    const literal = (key: string) => new RegExp("\\b" + key + "\\s*[:=]\\s*([\"'`])((?:\\\\.|(?!\\1)[\\s\\S])*?)\\1").exec(args)?.[2]
    if (id.startsWith("background_")) out += "the host-delivered child result (do not poll or cancel)"
    else if (id === "todowrite" || id === "todoread") out += inventory.tools.includes(id) ? match[0] + args + ")" : "maintain a checklist in the response"
    else if (!inventory.tools.includes("subagent")) out += "local inspection with available tools (no child dispatch)" + (literal("prompt") ? ": " + literal("prompt") : "")
    else if (!args.trim()) out += "the native subagent tool"
    else {
      const requested = literal("subagent_type") ?? literal("agent")
      const target = requested && inventory.agents.includes(requested) ? requested :
        !requested && /\bcategory\s*[:=]/.test(args) && inventory.agents.includes("sisyphus-junior") ? "sisyphus-junior" : "<registered child>"
      const expertise = literal("category")
      const skills = Array.from((/\bload_skills\s*[:=]\s*\[([^\]]*)\]/.exec(args)?.[1] ?? "").matchAll(/["'`]([^"'`]+)["'`]/g), m => m[1])
      const prompt = [literal("prompt") ?? "<specific task with six sections>",
        expertise && "Expertise requested: " + expertise,
        ...skills.map(skill => inventory.skills.includes(skill) ? "Load registered skill: " + skill : "Describe the desired expertise (" + skill + "); do not assume an unregistered skill is installed."),
      ].filter(Boolean).join("\n")
      const continuation = /\b(?:session_id|task_id|sessionID)\s*[:=]/.test(args)
      if (requested && /^[a-z0-9_-]+$/i.test(requested) && !inventory.agents.includes(requested)) {
        out += "The requested " + requested + " role is not an eligible child here. Do not dispatch a substitute or claim a review. Inspect locally where permitted, otherwise report the limitation. Assignment: " + prompt
      } else out += "subagent " + JSON.stringify({ agent: target, description: literal("description") ?? "<short assignment>", prompt, ...(continuation ? { sessionID: "<returned child session ID>" } : {}) })
    }
    cursor = calls.lastIndex = match.index + end
  }
  return out + source.slice(cursor)
}

export function adaptHostPrompt(source: string, inventory: Inventory, role?: string): string {
  const has = (id: string) => inventory.tools.includes(id)
  const capability = (tool: string, fallback: string) => has(tool) ? tool : fallback
  const child = has("subagent")
  // Translate command examples as a unit. A shell recipe is not an actionable
  // alternative for a read-only researcher; retain its evidence requirement.
  const shell = has("bash") || has("shell")
  const roleSource = role === "multimodal-looker" ? adaptMedia(source, has("read")) :
    role === "librarian" && !shell ? adaptReadOnlyResearch(source) : source
  const planning = inventory.agents.includes("plan") && child ? roleSource : roleSource.replace(
    /^### Plan Agent Dependency[^\n]*\n[\s\S]*?(?=^### |(?![\s\S]))/m,
    "### Multi-step planning prerequisite\n\nFor a trivial single-file change proceed directly. For anything else, prepare a structured local plan BEFORE implementation, including dependencies and opportunities for parallel work. Resolve ambiguity with the user rather than guessing. No planning agent is eligible for child dispatch here. For a dedicated planning-only workflow, the user can select the Prometheus primary agent if registered. Do not invent an independent review.\n\n",
  )
  const compatible = planning.split("\n").map(line => {
    if (!shell && /(?:^|[\s`])(?:gh (?:repo clone|issue view|pr view|api |search )|git (?:clone|blame|log|rev-parse)|python3 scripts\/ast_grep_helper|sg --pattern)/.test(line)) {
      return "Use available read-only source/navigation tools to locate the relevant version and lines; report when independent verification is unavailable."
    }
    if (/Collect with background task IDs|Cleanup: Cancel disposable tasks|Cancel DISPOSABLE background tasks|^.*NEVER `background_cancel\(all=true\)/i.test(line)) return "Use the host-delivered result; do not poll or cancel children."
    if (/EITHER category OR agent|MUST PASS SKILL AS TASK PARAMETER/i.test(line)) return child ? "Select a registered agent; describe relevant expertise and skills inside the assignment prompt." : "Use available evidence locally; do not dispatch child work."
    const external = line.match(/\b(websearch(?:_web_search_exa)?|webfetch|(?:grep_app|gh_grep)_searchGitHub|context7_(?:resolve-library-id|query-docs))\s*\(/)
    if (external && !has(external[1]) && !(external[1] === "websearch" && has("websearch_web_search_exa"))) {
      return "Check available documentation or source at the relevant revision, and report any missing evidence."
    }
    return line
  }).join("\n")
  const text = translateCalls(compatible, inventory)
    .replace(/each category runs on a model optimized for that specific domain/g, "assignments need the right expertise (OpenCode keeps the child’s configured model)")
    .replace(/MUST go to `visual-engineering`/g, "MUST describe visual-engineering requirements in the child prompt")
    .replace(/Never delegate it to `quick`, `unspecified-\*`, or any other category/g, "Do not omit the visual expertise from the assignment")

    .replace(/\bcategory\s*=\s*["']([^"']*)["']/g, "expertise: $1")
    .replace(/\bwebsearch_exa\b|\bwebsearch\b/g, id => capability(id, capability("websearch_web_search_exa", "available documentation search")))
    .replace(/\blsp_\*/g, "available symbol navigation")
    .replace(/\bskill_mcp\b/g, "available registered tool")
    .replace(/\b(?:task_[a-z]+|background_task)\b/g, id => ["task_id", "task_sessions"].includes(id) ? id : capability(id, "host checklist"))
    .replace(/\b(?:run_in_background|runInBackground)\s*[:=]\s*(?:true|false|True|False)/g, "native asynchronous delivery")
    .replace(/\bbackground_output\b/g, "the host-delivered child result")
    .replace(/\bbackground_cancel\b/g, "stop assigning further work (no cancellation call)")
    .replace(/\b(?:call_omo_agent|delegate_task)\b|\x60task\x60/g, child ? "subagent" : "local inspection")
    .replace(/\bsubagent_type\b/g, "agent")
    .replace(/\b(?:task_id|session_id)\b/g, "sessionID")
    .replace(/\bload_skills\b/g, "skill names in the prompt")
    .replace(/\brun_in_background\b/g, "native asynchronous delivery")
    .replace(/\blsp_(diagnostics|goto_definition|find_references|prepare_rename|symbols|rename)\b/g, (id, op: string) =>
      capability(id, has("lsp") && !/rename|diagnostics/.test(op) ? "native lsp navigation" : "available project checks"))
    .replace(/\b(?:TodoWrite|todowrite|todo_write|TodoRead|todoread)\b/gi, id => capability(id.toLowerCase(), "the task checklist in your response"))
    .replace(/\b(?:interactive_bash|look_at|webfetch|websearch_web_search_exa|gh_grep_searchGitHub|grep_app_searchGitHub|context7_resolve-library-id|context7_query-docs)\b/g,
      id => capability(id, "an available equivalent (otherwise report the limitation)"))
  const contract = [
    "OpenCode 2 request contract (applies to the workflow above):",
    "Use only the tools in this request. Tool schemas and permission decisions are authoritative. An unavailable check is a reported gap, not a successful check.",
    "Available tools: " + (inventory.tools.join(", ") || "none") + ".",
    child ? "Delegate only to registered child agents: " + (inventory.agents.join(", ") || "none") +
      ". Use subagent with agent, description, prompt and optional sessionID for a continuation. Put TASK, EXPECTED OUTCOME, REQUIRED TOOLS, MUST DO, MUST NOT DO and CONTEXT in the prompt. A child runs asynchronously; do other independent work or end the turn. Results arrive automatically. Never poll. Categories are expertise descriptions, not dispatch keys. Describe pertinent skills in the child prompt; do not override the configured model."
      : "There is no child dispatch in this request. Where a workflow calls for another agent, inspect locally within permissions or recommend a separate review; do not invent another agent's verdict.",
    "Available skills: " + (inventory.skills.join(", ") || "none") + ". Use the host's offered skill loading mechanism; don't assume names or external runtimes exist.",
  ]
  return text + "\n\n" + contract.join("\n")
}

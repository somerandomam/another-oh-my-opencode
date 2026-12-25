import { adaptMedia, adaptReadOnlyResearch } from "./host-prompt-research"
import {
  adaptModelFrame,
  adaptNoChildPrimaryWorkflow,
  adaptOrchestrationSections,
  adaptStructuralSearch,
  implementers,
} from "./host-prompt-sections"

interface Inventory {
  tools: readonly string[]
  agents: readonly string[]
  skills: readonly string[]
  executors?: readonly string[]
  readsAudioVideo?: boolean
}

// The pinned Atlas workflow registers two milestones. OpenCode replaces the session
// list on each write; items have content and status, not OpenCode 1 IDs or priorities.
const finalWave = "Pass Final Verification Wave - ALL reviewers APPROVE"
const atlasTracking =
  "todowrite(" +
  JSON.stringify({
    todos: [
      { content: "Complete ALL implementation tasks", status: "in_progress" },
      { content: finalWave, status: "pending" },
    ],
  }) +
  ")"

const callStart =
  /\b(task|call_omo_agent|delegate_task|background_output|background_cancel|TodoWrite|TodoRead)\(/gi

// Upstream examples use both Python keyword arguments and JS object literals.
// Consume a balanced call, including multiline prompts, rather than leaking a
// trailing legacy argument list into the host contract.
function translateCalls(source: string, inventory: Inventory): string {
  const calls = new RegExp(callStart)
  let out = "",
    cursor = 0
  for (let match; (match = calls.exec(source)); ) {
    out += source.slice(cursor, match.index)
    const piece = source.slice(match.index)
    let depth = 1,
      quote = "",
      end = match[0].length
    for (; end < piece.length && depth; end++) {
      const c = piece[end]
      if (quote) {
        if (c === "\\") end++
        else if (c === quote) quote = ""
      } else if ("\"'`".includes(c)) quote = c
      else if (c === "(") depth++
      else if (c === ")") depth--
    }
    if (depth) end = match[0].length
    const args = piece.slice(match[0].length, end - 1)
    const id = match[1].toLowerCase()
    const literal = (key: string) =>
      new RegExp("\\b" + key + "\\s*[:=]\\s*([\"'`])((?:\\\\.|(?!\\1)[\\s\\S])*?)\\1").exec(
        args,
      )?.[2]
    if (id === "background_cancel" && /(?:^|[{,])\s*["']?all["']?\s*[:=]\s*true\b/i.test(args))
      out += "bulk cancellation (unsupported)"
    else if (id === "background_cancel" && inventory.tools.includes("cancel")) {
      const handle =
        literal("taskId") ?? literal("task_id") ?? literal("session_id") ?? literal("id")
      out +=
        handle && handle !== "..." && !handle.startsWith("bg_")
          ? "cancel " + JSON.stringify({ ids: [handle] })
          : "cancel with the ID returned by the call that started the work"
    } else if (id.startsWith("background_"))
      out +=
        "the host-delivered child result (do not poll" +
        (inventory.tools.includes("cancel") ? ")" : " or cancel)")
    else if (id === "todowrite" && inventory.tools.includes(id)) {
      out +=
        literal("id") === "orchestrate-plan"
          ? atlasTracking
          : "use todowrite with the full session checklist"
    } else if (id === "todowrite") out += "maintain a checklist in the response"
    else if (id === "todoread") out += "review the checklist already in this conversation"
    else if (!inventory.tools.includes("subagent"))
      out +=
        "local inspection with available tools (no child dispatch)" +
        (literal("prompt") ? ": " + literal("prompt") : "")
    else if (!args.trim()) out += "the native subagent tool"
    else {
      const requested = literal("subagent_type") ?? literal("agent")
      // An upstream call keyed by category is implementation work: it goes to the child the
      // delegation section names for it, which is Sisyphus-Junior only when Junior can change files.
      const target =
        requested && inventory.agents.includes(requested)
          ? requested
          : !requested && /\bcategory\s*[:=]/.test(args)
            ? (implementers(inventory).at(0) ?? "<registered child>")
            : "<registered child>"
      const expertise = literal("category")
      const skills = Array.from(
        (/\bload_skills\s*[:=]\s*\[([^\]]*)\]/.exec(args)?.[1] ?? "").matchAll(
          /["'`]([^"'`]+)["'`]/g,
        ),
        m => m[1],
      )
      const prompt = [
        literal("prompt") ?? "<specific task with six sections>",
        // An upstream placeholder such as [category-name] names a dispatch key this host lacks.
        expertise &&
          "Expertise requested: " +
            expertise.replace(
              /^\[[^\]]*cat(?:egory)?[^\]]*\]$/i,
              "[the expertise this task needs]",
            ),
        ...skills.map(skill =>
          inventory.skills.includes(skill)
            ? "Load registered skill: " + skill
            : "Describe the desired expertise (" +
              skill +
              "); do not assume an unregistered skill is installed.",
        ),
      ]
        .filter(Boolean)
        .join("\n")
      const continuation = /\b(?:session_id|task_id|sessionID)\s*[:=]/.test(args)
      if (requested && /^[a-z0-9_-]+$/i.test(requested) && !inventory.agents.includes(requested)) {
        out +=
          "The requested " +
          requested +
          " role is not an eligible child here. Do not dispatch a substitute or claim a review. Inspect locally where permitted, otherwise report the limitation. Assignment: " +
          prompt
      } else
        out +=
          "subagent " +
          JSON.stringify({
            agent: target,
            description: literal("description") ?? "<short assignment>",
            prompt,
            ...(continuation ? { sessionID: "<returned child session ID>" } : {}),
          })
    }
    cursor = calls.lastIndex = match.index + end
  }
  return out + source.slice(cursor)
}

export function adaptHostPrompt(source: string, inventory: Inventory, role?: string): string {
  const has = (id: string) => inventory.tools.includes(id)
  const capability = (tool: string, fallback: string) => (has(tool) ? tool : fallback)
  const child = has("subagent")
  // Translate command examples as a unit. A shell recipe is not an actionable
  // alternative for a read-only researcher; retain its evidence requirement.
  const shell = has("bash") || has("shell")
  const todo = has("todowrite")
  const cancel = has("cancel")
  const tracksWork =
    role === "atlas" || role === "sisyphus" || role === "hephaestus" || role === "sisyphus-junior"
  const preCleaned = !child
    ? source.replace(/<Anti_Duplication>[\s\S]*?<\/Anti_Duplication>\s*(?:---\s*)?/, "")
    : source
  const roleSource = adaptOrchestrationSections(
    role === "multimodal-looker"
      ? adaptMedia(preCleaned, has("read"), inventory.readsAudioVideo === true)
      : role === "librarian" && !shell
        ? adaptReadOnlyResearch(preCleaned)
        : preCleaned,
    inventory,
    role,
  )
  const planning =
    inventory.agents.includes("plan") && child
      ? roleSource
      : roleSource.replace(
          /^### Plan Agent Dependency[^\n]*\n[\s\S]*?(?=^### |(?![\s\S]))/m,
          "### Multi-step planning prerequisite\n\nProceed directly when the action, scope, success criteria, and verification are already clear, even if the work takes several steps (such as an edit followed by its test); step count alone is not a reason to pause for a plan. For ambiguous requirements, architecture or data-model choices, consumer-contract risks, or multi-track work, prepare a structured local plan BEFORE implementation, including dependencies and opportunities for parallel work. Resolve ambiguity with the user rather than guessing. No planning agent is eligible for child dispatch here. For a dedicated planning-only workflow, the user can select the Prometheus primary agent if registered. Do not invent an independent review.\n\n",
        )
  const compatible = planning
    .split("\n")
    .map(line => {
      if (
        !shell &&
        /(?:^|[\s`])(?:gh (?:repo clone|issue view|pr view|api |search )|git (?:clone|blame|log|rev-parse)|python3 scripts\/ast_grep_helper|sg --pattern)/.test(
          line,
        )
      ) {
        return "Use available read-only source/navigation tools to locate the relevant version and lines; report when independent verification is unavailable."
      }
      const marker = /^[ \t]*(?:[-*+]|\d+[.)])[ \t]+/.exec(line)?.[0] ?? ""
      if (/Keep IDs separate:.*`bg_/.test(line))
        return child
          ? marker +
              "Results arrive automatically. Keep the session ID returned by subagent for follow-ups."
          : ""
      if (
        line.includes("Always cancel individually by taskId.") ||
        /^\*\*NEVER (?:use )?`background_cancel\(all=true\)/i.test(line.slice(marker.length))
      )
        return child && cancel ? marker + "Never cancel children in bulk." : ""
      if (/Collect with background task IDs/i.test(line))
        return marker + "Use the host-delivered result; do not poll children."
      if (
        /Cleanup: Cancel disposable tasks|Cancel DISPOSABLE background tasks|BEFORE final answer, cancel DISPOSABLE tasks/i.test(
          line,
        )
      ) {
        return (
          marker +
          (child && cancel
            ? "Cancel only unneeded children, using the session ID returned by subagent."
            : "Use the host-delivered result; do not poll or cancel children.")
        )
      }
      if (/EITHER category OR agent|MUST PASS SKILL AS TASK PARAMETER/i.test(line))
        return child
          ? "Select a registered agent; describe relevant expertise and skills inside the assignment prompt."
          : "Use available evidence locally; do not dispatch child work."
      const external = line.match(
        /\b(websearch(?:_web_search_exa)?|webfetch|(?:grep_app|gh_grep)_searchGitHub|context7_(?:resolve-library-id|query-docs))\s*\(/,
      )
      if (
        external &&
        !has(external[1]) &&
        !(external[1] === "websearch" && has("websearch_web_search_exa"))
      ) {
        return "Check available documentation or source at the relevant revision, and report any missing evidence."
      }
      return line.replace(
        "receive background task IDs (`bg_...`) for results and continuation session IDs",
        "receive results automatically and keep the returned session IDs",
      )
    })
    .join("\n")
  const adapted = translateCalls(compatible, inventory)
    .replace(
      /each category runs on a model optimized for that specific domain/g,
      "assignments need the right expertise (OpenCode keeps the child’s configured model)",
    )
    .replace(
      /MUST go to `visual-engineering`/g,
      "MUST describe visual-engineering requirements in the child prompt",
    )
    .replace(
      /Never delegate it to `quick`, `unspecified-\*`, or any other category/g,
      "Do not omit the visual expertise from the assignment",
    )

    .replace(/\bcategory\s*=\s*["']([^"']*)["']/g, "expertise: $1")
    .replace(/\bwebsearch_exa\b|\bwebsearch\b/g, id =>
      capability(id, capability("websearch_web_search_exa", "available documentation search")),
    )
    .replace(/\blsp_\*/g, "available symbol navigation")
    .replace(/\bskill_mcp\b/g, "available registered tool")
    .replace(/\b(?:task_[a-z]+|background_task)\b/g, id =>
      ["task_id", "task_sessions"].includes(id) ? id : capability(id, "host checklist"),
    )
    .replace(
      /\b(?:run_in_background|runInBackground)\s*[:=]\s*(?:true|false|True|False)/g,
      "native asynchronous delivery",
    )
    .replace(/\bbackground_output\b/g, "the host-delivered child result")
    .replace(
      /\bbackground_cancel\b/g,
      cancel ? "cancel" : "stop assigning further work (no cancellation call)",
    )
    .replace(
      /\b(?:call_omo_agent|delegate_task)\b|\x60task\x60/g,
      child ? "subagent" : "local inspection",
    )
    .replace(/\bsubagent_type\b/g, "agent")
    .replace(/\b(?:task_id|session_id)\b/g, "sessionID")
    .replace(/\bload_skills\b/g, "skill names in the prompt")
    .replace(/\brun_in_background\b/g, "native asynchronous delivery")
    .replace(
      /\blsp_(diagnostics|goto_definition|find_references|prepare_rename|symbols|rename)\b/g,
      (id, op: string) =>
        capability(
          id,
          has("lsp") && !/rename|diagnostics/.test(op)
            ? "native lsp navigation"
            : "available project checks",
        ),
    )
    .replace(/`pass-final-wave`/g, '"' + finalWave + '"')
    .replace(
      /A one-step ask or a question gets no list\./g,
      "Skip the list for a simple question unless the user asks for one.",
    )
    .replace(
      /ONLY ADD TODOS TO IMPLEMENT SOMETHING, ONLY WHEN USER WANTS YOU TO IMPLEMENT SOMETHING\./g,
      "Creating a requested checklist is not permission to implement its items.",
    )
    // Without a todo tool a quoted tool name reads as something to call; say what to do instead.
    .replace(/\bin the todo tool\b/g, todo ? "in todowrite" : "in a checklist in your response")
    .replace(/\bBatch todo calls\b/g, todo ? "Batch todowrite calls" : "Update your checklist")
    .replace(/\bon todo alone\b/g, todo ? "on todowrite alone" : "on the checklist alone")
    .replace(/\bcall `(?:TodoWrite|todowrite|todo_write)`/gi, match =>
      todo ? match : "write a task checklist in your response",
    )
    .replace(/`(?:TodoWrite|todowrite|todo_write)`/gi, match =>
      todo ? match : "a task checklist in your response",
    )
    .replace(/\b(?:TodoWrite|todowrite|todo_write|TodoRead|todoread)\b/gi, id =>
      capability(id.toLowerCase(), "the task checklist in your response"),
    )
    .replace(
      /\b(?:interactive_bash|look_at|webfetch|websearch_web_search_exa|gh_grep_searchGitHub|grep_app_searchGitHub|context7_resolve-library-id|context7_query-docs)\b/g,
      id => capability(id, "an available equivalent (otherwise report the limitation)"),
    )
    .replace(/\bapply_patch\b/g, id =>
      capability(id, has("patch") ? "patch" : has("edit") ? "edit" : "an available file edit tool"),
    )
  let text = adaptStructuralSearch(adaptModelFrame(adapted, inventory), inventory)
  if (has("shell") && !has("bash")) {
    text = text.replace(/`bash`/g, "`shell`").replace(/\b(via|through) bash\b/g, "$1 shell")
  }
  if (has("execute") && !has("eval")) {
    text = text
      .replace(/`eval`/g, "`execute`")
      .replace(/\b(inside|in) eval\b/g, "$1 `execute`")
      .replace(/\btool\.([a-z_]+|<name>)\(/g, "tools.$1(")
      .replace(/`parallel\(thunks\)`/g, "`Promise.allSettled([...])`")
      .replace(/\bparallel\s*\(\s*thunks\s*\)/g, "Promise.allSettled([...])")
      .replace(/with the runtime's parallel helper/g, "with `Promise.allSettled([...])`")
      .replace(/\bReduce in the kernel\b/g, "Reduce in the script")
  }
  // Apply the stranded-primary pass once, after all contextual section and call adaptations.
  if (!child && (role === "sisyphus" || role === "hephaestus"))
    text = adaptNoChildPrimaryWorkflow(text)
  const canEditCode = has("patch") || has("apply_patch") || has("edit") || has("write")
  const delegatedExecutors =
    !canEditCode && !has("omo_plan_write") && child ? implementers(inventory) : []
  const contract = [
    "OpenCode 2 request contract (applies to the workflow above):",
    "Use only the tools in this request. Tool schemas and permission decisions are authoritative. An unavailable check is a reported gap, not a successful check.",
    "Available tools: " + (inventory.tools.join(", ") || "none") + ".",
    ...(!canEditCode
      ? [
          has("omo_plan_write")
            ? "Role scope: planning only. Save plans or drafts exclusively via omo_plan_write; never modify source or config files."
            : delegatedExecutors.length > 0
              ? "Role scope: coordinator without direct file-edit tools. Carry out implementation by delegating file changes to " +
                delegatedExecutors.join(" or ") +
                " via subagent and verifying with your offered tools; never attempt direct file edits yourself."
              : "Role scope: read-only. Inspect and report with the offered read/search tools; never attempt file edits.",
        ]
      : []),
    child
      ? "Delegate only to registered child agents: " +
        (inventory.agents.join(", ") || "none") +
        ". Use subagent with agent, description, prompt and optional sessionID for a continuation. Put TASK, EXPECTED OUTCOME, REQUIRED TOOLS, MUST DO, MUST NOT DO and CONTEXT in the prompt. A child runs asynchronously; do other independent work or end the turn. Results arrive automatically. Never poll. Describe the needed expertise and pertinent skills in the child prompt; do not override the configured model."
      : "There is no child dispatch in this request. Where a workflow calls for another agent, inspect locally within permissions or recommend a separate review; do not invent another agent's verdict, and do not start another agent by other means such as a CLI or a service run from the shell.",
    ...(child && cancel
      ? [
          "To cancel an unneeded child, pass the same session ID (ses_...) returned by subagent in the cancel tool's ids array. A successfully cancelled child sends no completion result.",
        ]
      : []),
    "Available skills: " +
      (inventory.skills.join(", ") || "none") +
      ". Use the host's offered skill loading mechanism; don't assume names or external runtimes exist.",
    ...(tracksWork
      ? [
          (todo
            ? "Use todowrite for multi-step work or a requested checklist. Send the full list on each change; mark an item completed only after verifying its result."
            : "For multi-step work or a requested checklist, keep the checklist in your response.") +
            " If the user asks only for a checklist, list the proposed items as pending and stop; do not start implementation. Skip tracking for simple questions unless requested.",
        ]
      : []),
    ...(tracksWork || todo || !/todo/i.test(text)
      ? []
      : [
          "There is no todo tool in this request and nothing tracks todos for you. Where the workflow says to create, update or complete todos, keep them as a short checklist in your response.",
        ]),
  ]
  return text + "\n\n" + contract.join("\n")
}

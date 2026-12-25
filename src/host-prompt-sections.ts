// Sections of the upstream orchestration prompts that describe OmO runtime features this
// host does not have: category-keyed dispatch, the boulder completion hook, the todo
// continuation hook and the /ulw-execute notepad scaffold. Word swaps cannot make those
// sections true, so each is replaced as a unit, keyed on its upstream heading or tag.
// Input is the pinned 5.1.101 role text and 5.1.193 model frame before call translation (original-prompts/README.md).

import { atlasAlone } from "./host-prompt-atlas-alone"

/** `executors` are the eligible children that can change files; an inventory that leaves it out does not know. */
interface Inventory {
  tools: readonly string[]
  agents: readonly string[]
  skills: readonly string[]
  executors?: readonly string[]
}

const fence = "```"

/**
 * The children implementation work can go to, the preferred one first. Empty when the request
 * is known to offer none. An inventory that does not know keeps the placeholder it always had.
 */
export function implementers(inventory: Inventory): readonly string[] {
  const able =
    inventory.executors ??
    (inventory.agents.includes("sisyphus-junior") ? ["sisyphus-junior"] : ["<registered child>"])
  return able.includes("sisyphus-junior") ? ["sisyphus-junior"] : able
}
const named = (ids: readonly string[]) => ids.map(id => "`" + id + "`").join(" or ")

function delegationSection(inventory: Inventory): string {
  if (!inventory.tools.includes("subagent")) {
    return "### Implementation Work\n\nNo child dispatch is available in this request. Do the work yourself with the tools you have.\n\n"
  }
  const able = implementers(inventory)
  if (!able.length) {
    return "### Implementation Work\n\nNo child agent in this request can change files. Do the implementation yourself with the tools you have. A question for a specialist can still go to the matching specialist agent.\n\n"
  }
  const executor = able[0]
  return [
    "### Delegating Implementation Work",
    "",
    "Hand bounded implementation work to " +
      named(able) +
      " and a specialist question to the matching specialist agent. Each child runs on the model configured for its agent; there is no category to select.",
    "",
    "State in the child prompt what the task needs: the kind of expertise (for example visual and frontend work, hard architecture or logic, a trivial single-file change) and the registered skills the child should load. A task with any visual-design component (UI, UX, CSS, layout, animation, design systems) must say so explicitly.",
    "",
    fence + "typescript",
    'subagent {"agent":"' +
      executor +
      '","description":"<short assignment>","prompt":"<6-section prompt naming the expertise and skills>"}',
    fence,
    "",
    "",
  ].join("\n")
}

/** The category block is one builder output: four `###` sections from the system heading to the domain table. */
function replaceCategoryDispatch(source: string, replacement: string): string {
  const start = source.search(/^### Category \+ Skills Delegation System[^\n]*$/m)
  if (start < 0) return source
  const last = source.indexOf("\n### Category Domain Matching", start)
  const from = (last < 0 ? start : last + 1) + 4
  const next = /^#{1,3} /m.exec(source.slice(from))
  return source.slice(0, start) + replacement + (next ? source.slice(from + next.index) : "")
}

// The upstream section tells a role to send fixes and failed verifications back into the session
// of the child that did the work. With children that cannot change files there is no such
// child: what remains true is that a follow-up question can continue a session.
const consultContinuity = [
  "### Session Continuity",
  "",
  "Every subagent call returns a continuation session ID (`ses_...`). To put a follow-up question to the same agent, pass that ID as `sessionID` instead of starting a new session: the agent keeps what it has read and concluded.",
  "",
  "None of the agents you can call in this request can change files. A fix, a failed verification or unfinished work never goes back to one of them: do that work yourself.",
  "",
  "",
].join("\n")

const localFixes = [
  "### Local Fixes",
  "",
  "No child agent is available in this request. Perform implementation, fixes, and verification yourself with the tools available here. Do not claim child work or a child review.",
  "",
  "",
].join("\n")

const localResults = [
  "### Local Inspection Results",
  "",
  "Use local inspection results directly. There are no child task IDs in this request; continue with the next local step when the evidence is available.",
  "",
  "",
].join("\n")

const undelegated =
  "Atlas normally hands every plan task to a child agent, and this request cannot dispatch one. Where a step below says to delegate, dispatch or fan out, carry out that step yourself, in plan order, and hold your own work to the same verification. Say once in your report that delegation was unavailable."

// Strip the pinned roles' dispatch sections, not the local search stops, verification or recovery steps beside them.
export function adaptNoChildPrimaryWorkflow(source: string): string {
  return source
    .replace(
      /^### Tool & Agent Selection:[\s\S]*?(?=^### Search Stop Conditions)/m,
      [
        "### Local Tool Selection",
        "",
        "Use the available search and read tools. Parallelize independent work and verify the evidence locally.",
        "",
        "- Parallelize independent file reads and searches - don't read files one at a time",
        "- After any file edit, briefly restate what changed, where, and what validation follows",
        "- Prefer tools over internal knowledge whenever you need specific data (files, configs, patterns)",
        "",
        "",
      ].join("\n"),
    )
    .replace(/^### Delegation Table:[\s\S]*?(?=^### Local Fixes)/m, "")
    .replace(
      /^\*\*Delegation Check \(MANDATORY[^\n]*\n[\s\S]*?^\*\*Default Bias: DELEGATE[^\n]*$/m,
      "**Local execution:** Identify relevant skills and tools, then carry out the work yourself.",
    )
    .replace(
      /^\*\*Operating Mode\*\*:[^\n]*/m,
      "**Operating Mode**: Work locally with the tools available in this request.",
    )
    .replace("Work, delegate, verify, ship.", "Work, verify, ship.")
    .replace(
      "Delegating specialized work to the right subagents",
      "Using the right tools for specialized work",
    )
    .replaceAll("explore/librarian → synthesize", "inspect evidence → synthesize")
    .replaceAll("plan → delegate or execute", "plan → execute locally")
    .replaceAll("plan → delegate", "plan → execute locally")
    .replace(/Delegation tool available: [^.]+\./, "Complete independent tracks locally.")
    .replace(
      /A subagent is for a track [^\n]*?returned evidence\./,
      "Complete independent tracks locally.",
    )
    .replace(
      /^.*Need context\? Fire explore\/librarian[^\n]*$/m,
      "- Need context? Inspect the available evidence before making changes.",
    )
    .replace(
      /Fire explore \(1-3\) \+ tools in parallel/g,
      "use the available local tools in parallel",
    )
    .replace(/, explore agents\)/g, ")")
    .replace(
      /^2\. Explore agents:[^\n]*\n3\. Librarian agents:[^\n]*$/m,
      "2. Search related code locally.\n3. Check the relevant documentation with available tools.",
    )
    .replace(
      /^1\. \*\*EXPLORE\*\*: Fire[^\n]*$/m,
      "1. **EXPLORE**: Read and search for the relevant evidence.",
    )
    .replace(
      /^3\. \*\*DECIDE\*\*: [^\n]*MUST delegate$/m,
      "3. **DECIDE**: Choose the smallest change that meets the requirement.",
    )
    .replace(
      "Surgical changes yourself, or exhaustive context in delegation prompts",
      "Make the planned changes locally",
    )
    .replace(
      /^4\. \*\*CONSULT\*\* Oracle[^\n]*\n5\. If Oracle cannot resolve[^\n]*$/m,
      "4. Re-evaluate the evidence; if still blocked, ask the user.",
    )
    .replace("then consult Oracle", "then report the blocker")
    .replace("DOCUMENT what you tried → CONSULT Oracle", "DOCUMENT what you tried")
    .replace("If Oracle fails → ASK USER", "If still blocked → ASK USER")
    .replace(
      /^### Before Delivering Final Answer:\n- If Oracle is running:[^\n]*\n- Use the host-delivered result;[^\n]*\n/m,
      "",
    )
    .replace(
      /^- (?:\*\*Delegation\*\* → Agent result|Delivering final answer before collecting Oracle|\*\*(?:Background Tasks|Delegation Duplication|Oracle)\*\*:|\*\*Search\*\*: Firing agents|.the host-delivered child result \(do not poll or cancel\). - \*\*Never\.\*\* Always cancel individually)[^\n]*\n/gm,
      "",
    )
}

function atlasDelegation(source: string, inventory: Inventory): string {
  if (!inventory.tools.includes("subagent")) {
    // From the heading to the category block the section only explains how to dispatch.
    return source.replace(
      /(^<delegation_system>\n## [^\n]*\n)[\s\S]*?(?=^### Category \+ Skills Delegation System)/m,
      (_, open: string) => open + "\n" + undelegated + "\n\n",
    )
  }
  const able = implementers(inventory)
  const executor = able.at(0) ?? "<registered child>"
  const intro = [
    "Use the native subagent tool with a registered agent. Bounded implementation work goes to " +
      named(able.length ? able : [executor]) +
      "; a question for a specialist goes to that specialist.",
    "",
    fence + "typescript",
    'subagent {"agent":"' +
      executor +
      '","description":"<short assignment>","prompt":"<6-section prompt>"}',
    'subagent {"agent":"<specialist>","description":"<short assignment>","prompt":"<6-section prompt>"}',
    fence,
    "",
    "",
  ].join("\n")
  return (
    source
      .replace(
        /(^<delegation_system>\n## [^\n]*\n)[\s\S]*?(?=^##### Option B: Use AGENT directly)/m,
        (_, open: string) => open + "\n" + intro,
      )
      .replace(/^##### Option B: Use AGENT directly[^\n]*$/m, "##### Specialist agents")
      // The matrix repeats the list above; the skill-selection steps point at the category block.
      .replace(/^##### Decision Matrix\n[\s\S]*?(?=^### Category \+ Skills Delegation System)/m, "")
  )
}

const completion = [
  "<completion_response>",
  "## When Every Plan Task Is Checked",
  "",
  "Nothing in this host signals plan completion or records task timing. When every top-level checkbox in the plan is `- [x]` and the Final Verification Wave reviewers have all approved, print:",
  "",
  fence,
  "ORCHESTRATION COMPLETE",
  "",
  "PLAN: {plan-name}",
  "TASKS COMPLETED: {N}/{N}",
  "FINAL WAVE: F1 [...] | F2 [...] | F3 [...] | F4 [...]",
  fence,
  "</completion_response>",
].join("\n")

export function adaptOrchestrationSections(
  source: string,
  inventory: Inventory,
  role?: string,
): string {
  const child = inventory.tools.includes("subagent")
  const todoTool = inventory.tools.includes("todowrite")
  // Atlas with no child that can implement gets a body of its own, with the children it can
  // still call named as agents to consult. The section rewrite below is the fallback for a
  // source that does not have the upstream role body.
  const alone = !child || implementers(inventory).length === 0
  const roleBody =
    role !== "atlas"
      ? source
      : (alone && atlasAlone(source, child ? inventory.agents : [])) ||
        atlasDelegation(source, inventory)
  const dispatched = replaceCategoryDispatch(roleBody, delegationSection(inventory))
  // Whether work can be handed to a child at all: a child that can only read takes questions.
  const implementing = child && implementers(inventory).length > 0
  // Up to the next heading or tag; the section's own code fence holds neither.
  const continuity = implementing
    ? dispatched
    : dispatched.replace(
        /^### Session Continuity[^\n]*\n[\s\S]*?(?=^#{1,3} |^<\/?[A-Za-z_]+>$)/m,
        child ? consultContinuity : localFixes,
      )
  const structured = child
    ? continuity
    : continuity.replace(
        /^### Background Result Collection[^\n]*\n[\s\S]*?(?=^#{1,3} |^<\/?[A-Za-z_]+>$)/m,
        localResults,
      )
  const text = structured
    .replace(
      /^<boulder_completion_response>\n[\s\S]*?^<\/boulder_completion_response>$/m,
      completion,
    )
    .replace(/Check boulder state/g, "Check plan progress")
    // The planner's handoff names a slash command this plugin does not register.
    .replace(
      / \(e\.g\. `\/ulw-execute`\)/g,
      " (for example a session with Atlas or Sisyphus that is given the plan path)",
    )
    .replace(/^## Step 2: Notepad \(auto-scaffolded\)$/m, "## Step 2: Notepad")
    .replace(
      /^`\/ulw-execute` creates (`\.omo\/notepads\/\{plan-name\}\/`) with these files automatically:$/m,
      "Nothing scaffolds the notepad in this host. Before the first delegation create $1 with these files:",
    )
    .replace(
      /^If the directory is missing \(e\.g\. plan predates auto-scaffold\), create it with `mkdir -p`\. /m,
      "",
    )
    // No hook watches todos here; keep the instruction, drop the claim.
    .replace(
      /^(\s*- )KEEP IN MIND: YOUR TODO CREATION WOULD BE TRACKED BY HOOK\([^\n]*?\), BUT IF NOT USER REQUESTED YOU TO WORK, NEVER START WORK\.$/m,
      "$1IF THE USER DID NOT ASK YOU TO WORK, NEVER START WORK.",
    )
    .replace(
      /^(\s*2\. )If not, is there a [^\n]*category best describes this task\?[^\n]*$/m,
      implementing
        ? "$1If not, can a bounded assignment to a registered child cover it? Which expertise and skills should that assignment name?"
        : "$1If not, which tools and skills does the work need?",
    )
    .replace(
      /REALLY, REALLY, THERE IS NO APPROPRIATE CATEGORIES TO WORK WITH\?/g,
      "REALLY, REALLY, IS THERE NO SUITABLE AGENT TO HAND IT TO?",
    )
    // The upstream line ends in a dispatch call; without a child to hand work to the whole line goes.
    .replace(
      implementing
        ? /^(\s*2\. )If not, what [^\n]*category \+ skills to equip\?/m
        : /^(\s*2\. )If not, what [^\n]*category \+ skills to equip\?[^\n]*$/m,
      implementing
        ? "$1If not, which expertise and skills should a child assignment name?"
        : "$1If not, which tools and skills does the work need?",
    )
    .replace(
      /either a category or a specialized agent\. They are mutually exclusive\./g,
      "a registered agent.",
    )
    .replace(/\bcategory choice\b/g, "agent choice")
    .replace(
      /Use the category, agent, and skills that match the work/g,
      "Use the agent and skills that match the work",
    )
    .replace(
      /Delegation Table row, category, agent, or skill domain/g,
      "Delegation Table row, agent, or skill domain",
    )
    .replace(/choose the matching category or subagent/g, "choose the matching subagent")
    .replace(/INCLUDE in `?load_skills=\[\.\.\.\]`?/g, "name it in the child prompt")
  if (todoTool) return text
  return text.replace(/USING TODO TOOLS/g, "USING YOUR TASK CHECKLIST")
}

/** Adapt native model-frame sections whose upstream defaults assume monitor, child dispatch, shell, or code edits. */
export function adaptModelFrame(source: string, inventory: Inventory): string {
  const has = (id: string) => inventory.tools.includes(id)
  const child = has("subagent")
  const shell = has("bash") || has("shell")
  const canEditCode = has("patch") || has("apply_patch") || has("edit") || has("write")
  const planOnly = !canEditCode && has("omo_plan_write")
  const delegatedExecutors = !canEditCode && !planOnly && child ? implementers(inventory) : []
  let out = source
  if (!has("monitor")) {
    const asyncReplacement =
      !shell && !child
        ? ""
        : "\n## Asynchronous Work\n\n" +
          [
            shell && child
              ? "Background shell commands and subagent calls return handles and deliver their results when complete; keep working on independent steps in the meantime."
              : shell
                ? "Background shell commands return handles and deliver their results when complete; keep working on independent local steps in the meantime."
                : "Subagent calls run asynchronously and deliver their results when complete; keep working on independent local inspection in the meantime.",
            "Block only on a fast call that decides your immediate next call or on an approval-gated action. End your turn only when the next step depends on a pending result that will wake you; do not poll in loops.",
          ].join(" ")
    out = out
      .replace(/\n## Asynchronous Work\n\n[\s\S]*?(?=\n## )/, asyncReplacement)
      .replace(/subscribe to its result, and keep working/g, "and keep working")
      .replace(/\btool\.monitor\([^)\n]*\)|`(?:tool\.)?monitor`/g, "host async completion delivery")
  }
  if (!child) {
    out = out
      .replace(
        /, and a follow-up on delegated work is yours to take back\. A subagent is for a track [^\n]*?returned evidence\./g,
        ". Complete independent tracks locally with the tools in this request.",
      )
      .replace(
        /A subagent is for a track [^\n]*?returned evidence\./g,
        "Complete independent tracks locally.",
      )
      .replace(
        / When a delegation tool is available, hand out only sizeable independent tracks whose parallel run finishes the task sooner, such as a wide multi-file investigation, and keep working while they run; do work you can finish in a handful of tool calls yourself, never use subagents to verify your own work, and use one subagent rather than several when one can complete the track\./g,
        "",
      )
      .replace(
        /\n\nSpawn the subagents for a fan-out across items or files in the same turn, not one at a time\./g,
        "",
      )
  }
  if (!canEditCode) {
    out = out
      .replace(
        /Everything else - "implement", "fix", and equally "can you", "help me", "I want to" - is an instruction to do the work at exactly the asked scope\./g,
        planOnly
          ? 'Planning asks - including "implement", "fix", "can you", "help me", and "I want to" - are instructions to research and write the requested plan within your planning-only scope; never edit source files.'
          : delegatedExecutors.length > 0
            ? 'Everything else - "implement", "fix", and equally "can you", "help me", "I want to" - is an instruction to carry out the work at the asked scope by delegating file changes to ' +
              named(delegatedExecutors) +
              " and verifying with your offered tools; never edit files directly."
            : "All requests are answered within your read-only scope by inspecting evidence and reporting, with no file edits.",
      )
      .replace(
        /"Can you", "help me", and "I want to" are instructions to do the work\./g,
        planOnly
          ? '"Can you", "help me", and "I want to" are instructions to carry out your planning workflow; never edit source files.'
          : delegatedExecutors.length > 0
            ? '"Can you", "help me", and "I want to" are instructions to carry out the work by delegating file changes to ' +
              named(delegatedExecutors) +
              " and verifying with your offered tools, without editing files directly."
            : '"Can you", "help me", and "I want to" are answered within your read-only scope by inspecting and reporting, with no edits.',
      )
      .replace(
        /If the message you are about to end on is a plan, a suggested next step, a request for a routine decision, or an offer to continue, and the goal still needs that work, do it instead\./g,
        planOnly
          ? "When the plan is ready and approved, write it via omo_plan_write and stop; never begin implementation."
          : delegatedExecutors.length > 0
            ? "If the message you are about to end on is a suggested next step, a request for a routine decision, or an offer to continue, and the goal still needs that work, delegate or verify it instead."
            : "If the message you are about to end on is a suggested next step or an offer to continue, and the investigation still needs more reading, finish the read-only inspection first.",
      )
  }
  if (!shell) {
    out = out.replace(
      / Once commits are authorized, land one per verified increment in the log's convention, each buildable and green on its own\./g,
      "",
    )
  }
  if (!has("eval")) {
    if (has("execute")) {
      out = out
        .replace(
          /Writing code is your superpower\. A step is solved by writing one `eval` cell that does the work, not by a parade of one-off tool calls:[\s\S]*?Never fill missing parameters with placeholders\./g,
          [
            "Issue independent direct session tool calls (reads, searches, listings, diagnostics) together in one parallel wave; bias toward breadth when context is thin, since an extra read costs almost nothing while a stale assumption costs the turn. Use `execute` for `# Code Mode` catalog tools on `tools` (for example `await tools.<namespace>.<name>(...)` or tools found via `search(...)`) and `fetch`: script control flow in one `execute` call, fire independent catalog calls together with `Promise.allSettled([...])`, and reduce in the script to the facts the decision needs while keeping every failed or missing item verbatim.",
            "",
            "Sort each step before acting: normal session tools (`read`, `grep`, `glob`, file edits, `shell`) are called directly, never inside `execute`; any call whose input is a result you have not seen yet, a file edit, a deploy, an approval, or a destructive command runs ONE ACTION AT A TIME, each observed and compared against intended state before the next. When the result must be SEEN rather than read - a page, an image, a layout - make one change, render it, look, then make the next. Never fill missing parameters with placeholders.",
          ].join("\n"),
        )
        .replace(
          /Sort each multi-call step: independent reads\/searches\/symbol lookups\/probes -> ONE `eval` cell via `parallel\(thunks\)`\. Edits([^.]*), side effects, approvals -> one at a time, observe each\./g,
          "Sort each multi-call step: send independent direct read/search/symbol calls together in one response, and batch independent Code Mode `tools.*` or `fetch` lookups in ONE `execute` script via `Promise.allSettled([...])`. Edits$1, side effects, approvals -> one at a time, observe each.",
        )
        .replace(
          /Sort a multi-call step before you write it: independent reads, searches, symbol lookups, and probes go into ONE `eval` cell via `parallel\(thunks\)`( - an extra read-only call in that wave is nearly free, a stale assumption costs the turn -|,) while edits([^.]*), side-effecting commands, deploys, and approvals run one at a time, each observed before the next\./g,
          "Sort a multi-call step before you write it: send independent direct reads, searches, and symbol lookups together in one response, and batch independent Code Mode `tools.*` or `fetch` calls in ONE `execute` script via `Promise.allSettled([...])`$1 while edits$2, side-effecting commands, deploys, and approvals run one at a time, each observed before the next.",
        )
        .replace(
          /Sort a multi-call step before you write it: put independent reads, searches, symbol lookups, and probes into one `eval` cell with `parallel\(thunks\)`, and run edits([^.]*), side-effecting commands, deploys, and approvals one at a time, looking at each result before the next\./g,
          "Sort a multi-call step before you write it: send independent direct reads, searches, and symbol lookups together in one response, batch independent Code Mode `tools.*` or `fetch` calls in one `execute` script with `Promise.allSettled([...])`, and run edits$1, side-effecting commands, deploys, and approvals one at a time, looking at each result before the next.",
        )
        .replace(
          /Direct tool call only (?:for [^\n]+? or )?when one call suffices, result decides next call, semantic judgment sits between calls, or action needs approval\./g,
          "Call normal session tools directly (only `# Code Mode` catalog `tools.*`, `search`, and `fetch` run inside `execute`); skip `execute` when one call suffices, result decides next call, semantic judgment sits between calls, or action needs approval.",
        )
        .replace(
          /Call a tool directly only (?:for [^\n]+? or )?when one call is enough, the result decides the next call, semantic judgment sits between calls, or the action needs approval\./g,
          "Call normal session tools directly (only `# Code Mode` catalog `tools.*`, `search`, and `fetch` run inside `execute`); skip `execute` when one call is enough, the result decides the next call, semantic judgment sits between calls, or the action needs approval.",
        )
        .replace(
          /Use a direct tool call (?:for [^\n]+? or )?when one call is enough, when each result decides the next call, or when the action needs approval - then stop deliberating and make it\./g,
          "Call normal session tools directly (only `# Code Mode` catalog `tools.*`, `search`, and `fetch` run inside `execute`), and skip `execute` when one call is enough, when each result decides the next call, or when the action needs approval - then stop deliberating and make it.",
        )
        .replace(
          /When `eval` is available, its Tool Guidelines are binding for multi-call work: the independent reads, searches, symbol lookups, and probes a step already knows it needs go into one cell together, and a turn spent on a single read or search while the others are already known is a defect\./g,
          "Send independent direct reads, searches, and symbol lookups together in one response, and when `execute` is available batch independent `# Code Mode` `tools.*` or `fetch` calls in one `execute` script via `Promise.allSettled([...])`; spending a turn on a single lookup while other independent lookups are already known is a defect.",
        )
        .replace(
          /When a code-execution tool is available, batch the independent reads, searches, symbol lookups, and commands of a step in one cell: enumerate them first, dispatch them together with the runtime's parallel helper, and inspect every result;/g,
          "When `execute` is available, batch independent `# Code Mode` `tools.*` and `fetch` calls of a step in one `execute` script via `Promise.allSettled([...])` (while issuing independent direct session tool calls together in one response), and inspect every result;",
        )
        .replace(
          /Batch a step's independent reads, searches, symbol lookups, and probes in one `eval` js cell and inspect every result\./g,
          "Send a step's independent direct reads, searches, and symbol lookups together in one response, batch independent `# Code Mode` `tools.*` or `fetch` probes in one `execute` js script via `Promise.allSettled([...])`, and inspect every result.",
        )
    } else {
      out = out
        .replace(
          /When `eval` is available, its Tool Guidelines are binding for multi-call work: the independent reads, searches, symbol lookups, and probes a step already knows it needs go into one cell together, and a turn spent on a single read or search while the others are already known is a defect\./g,
          "Send independent direct reads, searches, and symbol lookups together in one response; spending a turn on a single lookup while other independent lookups are already known is a defect.",
        )
        .replace(
          /When a code-execution tool is available, batch the independent reads, searches, symbol lookups, and commands of a step in one cell: enumerate them first, dispatch them together with the runtime's parallel helper, and inspect every result;/g,
          "Batch independent direct reads, searches, and symbol lookups of a step in one response and inspect every result;",
        )
    }
  }
  return out
}

/** ast-grep ships as an OmO skill with a Python helper; here only a locally installed `sg` can serve. */
export function adaptStructuralSearch(text: string, inventory: Inventory): string {
  if (inventory.skills.includes("ast-grep")) return text
  return text
    .replace(
      /use the `ast-grep` skill helper \(`python3 scripts\/ast_grep_helper\.py search`\) when loaded, or ask the caller to load it/g,
      "use `sg` (ast-grep) when it is installed, otherwise report that structural search is unavailable",
    )
    .replace(
      /ast-grep skill: Load the ast-grep skill for structural code search\/rewrite\. Use (`sg --pattern[^`\n]*`) or `python3 scripts\/ast_grep_helper\.py search`\./g,
      "Structural search/rewrite: use $1 when ast-grep is installed.",
    )
    .replace(/ast-grep skill: Use for/g, "`sg` (ast-grep), when installed: use for")
    .replace(/`ast-grep` skill (?:\/ `sg` CLI|helper)/g, "`sg` CLI (ast-grep, when installed)")
}

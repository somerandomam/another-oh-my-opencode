# Version History

This plugin versions releases in lockstep with the targeted OpenCode 2 release (`package.json` `"version"` matches the pinned `@opencode/*` SDK version). Each release maintains runtime compatibility across the stated OpenCode 2 host range.

## 2.6.7 (2026-12-25)

Supported OpenCode host range: `2.4.4-2.6.7`

- **OpenCode 2.6.7 SDK and versioning alignment**:
  - Updated `@opencode/plugin`, `@opencode/client`, and `@opencode/theme` to `2.6.7` (`@opentui/core` and `@opentui/solid` at `0.9.18`).
  - Switched the plugin package version (`package.json` and staged `dist/opencode-plugin/package.json`) to track the targeted OpenCode version (`2.6.7`), enforced by `bun run gate:deps`.
  - Verified OpenCode 2.6.7 `#persistent` model variant switching and clearing through `omo.presets`.
- **Frontier model prompt presets (`oh-my-opencode@5.1.193` frames + `5.1.101` roles)**:
  - Updated `script/generate-upstream-prompts.mjs` to deterministically extract `src/original-prompts/native.generated.js` from `oh-my-opencode@5.1.193` while preserving byte-exact `src/original-prompts/roles.generated.js` extraction from `oh-my-opencode@5.1.101` (retaining separate `explore` and `librarian` roles and omitting OpenCode 1 `<omo-model-core>` wrapper tags).
  - Added dedicated `gpt-6.3` (including standalone `hephaestus` framing and refusal-rule deduplication) and `claude-opus-5-6` model presets.
  - Ported targeted upstream prompt refinements: batching `todowrite` updates with work calls in the same turn (`gpt-6.2`, `deepseek-v4-1-flash`), full-region single-call file reads (`gpt-5.6`, `gpt-6-astra`), rule-table core upgrade for base `gpt-6-astra`, and outcome-based `Multi-step planning prerequisite` criteria for non-Claude Sisyphus.
- **OpenCode 2.6.5-2.6.7 model routing and ID canonicalization**:
  - Added routing in `src/original-prompts/index.ts` for `gemini-helium`, `gemini-4-hydrogen`, `gemini-4-neon`, and `gemini-4-carbon` (to `gemini-4-argon` with restored `Model` metadata and true display labels), `claude-sonnet-5-6` (to `claude-sonnet-5-5`), and `gpt-6.1-terra`, `gpt-6-cyber`, and bare `gpt-6` / `gpt-6.2` / `gpt-6.3`.
  - Canonicalized space-separated and nested-slash model IDs (such as `"GPT 6.3 Astra"`, `"gpt-6.3-astra/fast"`, and `"openrouter/openai/gpt-6.3-astra"`) prior to `hephaestus` and `oracle` / `momus` / `atlas` variant selection while preserving the exact caller ID in `Model:` metadata.
- **OpenCode 2 Code Mode (`execute`) and host-prompt adaptations**:
  - Rewrote Senpi `eval`-cell directives across Gemini, Claude, Kimi, GLM, and GPT frames in `src/host-prompt-sections.ts` and `src/host-prompt-adapter.ts` to match OpenCode 2's `# Code Mode` runtime (`tools.*`, `search(...)`, `fetch`, and `Promise.allSettled([...])` inside `execute`; direct parallel calls for normal session tools), eliminating `parallel(thunks)`, `tool.<name>`, and residual `` `eval` `` leaks (including when `execute` is absent).
  - Stripped `<Anti_Duplication>` blocks across all requests without `subagent` (fixing 49 lines of contradictory delegation prose on `sisyphus-junior`), adapted unquoted `todowrite` references in rule-table presets, and removed `monitor` subscription wording when `monitor` is absent.

## 2.6.4 (2026-12-18)

Supported OpenCode host range: `2.4.4-2.6.4` (git tag `opencode-2.6.4`)

- **OpenCode 2.6.4 SDK and Promise/Effect dual-host support**:
  - Updated `@opencode/plugin`, `@opencode/client`, and `@opencode/theme` to `2.6.4` and `@opentui/core` / `@opentui/solid` to `0.9.18`.
  - Unified `NotFoundError` and `SessionNotFoundError` tag handling across `src/preset-receipts.ts` and `src/preset-cleanup.ts` so session cleanup and migration behave identically on OpenCode `2.6+` Promise plugins and `2.4.x-2.5.x` Effect hosts.
- **Leaf subagent cross-session guardrails**:
  - Denied `opencode_session_create` and `opencode_session_prompt` alongside `subagent` on `sisyphus-junior` (`src/agents.ts`) so leaf executors cannot spawn or prompt cross-sessions through OpenCode `2.6+` session tools or Code Mode `tools.opencode.session.*`.
- **Cancellation-safe atomic plan writing (`omo_plan_write`)**:
  - Propagated `Tool.Call.signal` cancellation in `src/host-prompt-plan-write.ts`.
  - Installed a `SIGTERM` handler in the isolated `/usr/bin/python3` writer (plus a Node cleanup backstop) so cancelling before `os.replace` unlinks `.plan-*.md` temporary files reliably, while late cancellation after `os.replace` awaits child completion and resolves as committed rather than reporting a false error.
- **Parallel catalog loading, depth-2+ presets, and TUI task filtering**:
  - Parallelized `ctx.agent.list` and `ctx.skill.list` in `src/host-prompt.ts` while deferring `skill.list` error propagation until confirming the agent's system prompt was not overridden by user configuration.
  - Shared multi-level (`depth-2+`) root-session ancestry traversal (`resolvePresetRootSession`) across `src/presets.ts` and `src/preset-receipts.ts`.
  - Filtered `experimental.job.updated` and `ctx.data.job.list` in `src/tui-tasks.ts` to `kind === "subagent"` and deduplicated progress-only updates to avoid TUI store churn.

## 2.5.1 (2026-12-12)

Supported OpenCode host range: `2.4.4-2.5.1`

- **OpenCode 2.5.1 SDK adaptation**:
  - Updated `@opencode/plugin`, `@opencode/client`, and `@opencode/theme` to `2.5.1` (`@opentui/core` and `@opentui/solid` at `0.9.15`) across `package.json`, `bun.lock`, static dependency gates, fixtures, and documentation while preserving compatibility with OpenCode `2.4.4-2.4.6`.
- **Initial GPT-6.3 Astra prompt routing**:
  - Routed `GPT-6.3 Astra` model IDs (`gpt-6.3-astra`, `-fast`, `gpt-6-3-astra`, `gpt-63-astra`) in `src/original-prompts/index.ts` to the standalone `gpt-6.2` prompt frame and GPT-6 specialist variants (`hephaestus`, `oracle`, `momus`, `atlas`), preserving the caller's actual model identity in `Model:` metadata until an upstream release shipped a dedicated `gpt-6.3` preset.

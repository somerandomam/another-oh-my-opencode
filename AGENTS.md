# another-oh-my-opencode: OmO plugin for OpenCode 2

This repository holds one thing: the OmO plugin for OpenCode 2. It is built against `@opencode/plugin@2.6.7` and `@opencode/client@2.6.7` and run against OpenCode 2.4.4-2.6.7.

It started from a community port of `code-yeongyu/oh-my-openagent` 5.1.4 to OpenCode 2; [`README.md`](README.md) names the source. The monorepo that surrounded the port (the OpenCode 1 plugin, the Codex and Senpi adapters, the core packages, the CLI, the website, their CI) was removed on 2026-12-10 and exists only in git history. For behavior and options read `README.md` first.

## STOP. QA IS MANDATORY. EVERY TIME A CHANGE REACHES OPENCODE.

**"It typechecks" is NOT QA. "`bun run test` is green" is NOT QA.** A change to an agent, a prompt, a tool, a hook, a preset, an RPC, the sidebar, the build or anything else the host loads MUST be driven through the real OpenCode 2 binary with the built plugin, and the evidence MUST be written to disk. There is no "too small to skip".

1. **ISOLATE EVERYTHING.** Any QA that spawns OpenCode runs in a throwaway sandbox: `XDG_DATA_HOME`, `XDG_CONFIG_HOME`, `XDG_STATE_HOME`, `XDG_CACHE_HOME` and `OPENCODE_CONFIG_DIR` point at temp dirs, and every other `OPENCODE_*` variable is unset. NEVER run QA against a real profile and NEVER overwrite a deployed plugin copy. PROVE isolation: the real profile's database and config are unchanged before and after.
2. **DRIVE THE REAL SURFACE.** Load the build with `plugins: ["file://<path>/dist/opencode-plugin"]` in the sandbox `opencode.json`, start `opencode serve`, and assert behavior through the server API and the plugin RPCs. A local mock model that logs request bodies shows what a role was sent: its system prompt and its tools.
3. **USE tmux FOR THE TUI.** tmux proves that the TUI boots, renders the sidebar and accepts a key. Real behavior is asserted through the server.
4. **COMPARE WITH THE PREVIOUS BUILD** when the change is meant to keep behavior: same sandbox, same requests, both builds.

### EVIDENCE: write it under `.omo/evidence/` (local, NEVER committed) or it DID NOT HAPPEN

Write every QA artifact to `.omo/evidence/<YYYYMMDD>-<short-slug>/`, one folder per change. `.omo/` is gitignored: never `git add -f` an evidence file and never invent another capture root. What reaches the reviewer is the QA and Evidence section of the pull request: the four items below, the decisive sanitized excerpt of each capture, and one `sha256sum <artifact>` line per local evidence file.

- **WHAT WAS TESTED:** the command or action, the surface driven, the behavior it was meant to prove.
- **WHAT WAS OBSERVED:** the before and after or the new behavior, the isolation proof, the artifact path.
- **WHY IT IS ENOUGH:** how the evidence covers the intended behavior and the remaining regression risk.
- **WHAT WAS OMITTED:** redact or summarize secret-bearing logs, env dumps, tokens and auth headers.

**NO EVIDENCE FILE == NO QA == NO COMMIT == NO PUSH.**

## MANDATORY CHANGE-EXECUTION PROTOCOL

Every user-ordered patch to this repository follows these steps, in order.

1. **EXPLORE.** Read the real files, trace the call paths and measure the blast radius before editing. Never patch from memory.
2. **MAKE A PLAN.** Write the full plan to `.omo/plans/` before the first edit: every file, every change, the verification for each.
3. **ADD TODOS IN DETAIL.** One todo per edit-plus-verification unit. "Implement feature" is not a todo.
4. **MAKE A NEW WORKTREE.** All implementation happens in a fresh, task-owned git worktree and branch. Never edit the main checkout in place.
5. **MAKE A PR AND WORK UNTIL IT GETS MERGED.** Fix review findings, re-run QA, resolve conflicts. An unmerged PR is unfinished work.
6. **VERIFY WITH EVIDENCE.** Reproduce first, then prove the result on the real surface. "It should work" is not evidence.
7. **KEEP THE TODO LIST CURRENT.** In progress the moment a step begins, done the moment it finishes.

Merge with a merge commit. Never squash-merge or rebase-merge, never bypass a red check, and never make a check pass by skipping, weakening or deleting a test.

## STRUCTURE

```
src/
├── index.ts                    # server entry: registers every feature, then the `omo` status RPC
├── tui-entry.ts                # TUI entry
├── agents.ts                   # the eleven roles: modes, colors, tool allowlists
├── host-prompt.ts              # renders a role's prompt for each context, compaction and generate request
├── host-prompt-adapter.ts      # rewrites OmO 5.x tool calls for the native tools a request offers
├── host-prompt-sections.ts     # replaces the sections that describe machinery this host does not have
├── host-prompt-research.ts     # Librarian without git and gh; Multimodal Looker's media instructions
├── host-prompt-atlas-alone.ts  # Atlas's prompt when no child can change files
├── host-prompt-plan-write.ts   # `omo_plan_write`, the planner's only write tool
├── original-prompts/           # upstream role prompts (generated) with their licenses
├── planning-skill.ts           # the `ulw-plan` skill, loaded from planning-skill/SKILL.md
├── skills.ts  tools.ts  mcp.ts # skill registration, diagnostic RPCs, optional builtin MCP servers
├── presets.ts                  # session presets, server side (`omo.presets` RPC)
├── preset-receipts.ts  preset-cleanup.ts  preset-request-id.ts
├── tui.ts                      # the OmO sidebar section
├── tui-presets.ts  tui-history.ts  tui-tasks.ts
└── *.test.ts                   # unit tests, next to the code they cover
script/
├── build.ts                       # bundles both entries, emits declarations, stages dist/opencode-plugin
├── generate-upstream-prompts.mjs  # regenerates src/original-prompts/*.generated.js
└── gate-*.sh  gate-*.ps1          # static gates, with gate-fixtures/ to try them on
```

## COMMANDS

```bash
bun install --frozen-lockfile --ignore-scripts
bun run build             # dist/opencode-plugin, the directory OpenCode loads
bun run test              # unit tests in src/
bun run typecheck         # tsc --noEmit over src/ and script/ (test files are not typechecked)
bun run format            # Biome formatter; `bun run format:check` only reports
bun run gate:v1-imports   # no @opencode-ai/* (OpenCode 1 SDK) imports
bun run gate:any          # no `: any`
bun run gate:deps         # plugin version and every @opencode/* dependency pinned to exactly 2.6.7
```

## COMPATIBILITY SURFACE

These names are stored in user configs, sessions and plugin storage. Renaming one is a behavior change that needs a migration, never a cleanup.

- Plugin ids `oh-my-openagent` and `oh-my-openagent:tui`; the build output path `dist/opencode-plugin`.
- RPC ids `omo`, `omo.tools`, `omo.skill`, `omo.mcp`, `omo.presets`; the `omo.preset` command (`/preset`); the tool `omo_plan_write`; the skill `ulw-plan`.
- Storage keys: `preset:`, `preset-applied:`, `preset-applied-child:`, `preset-revision:`, `preset-requests:`, `preset-receipt:`, `preset-meta:child-applied-index-v1`, and the `picker:` prefix of preset request ids. The prefix marks ids that have a durable receipt: an id without it, in a session whose older request history is full, may have been evicted from that history and is never reported as withdrawn.
- Not part of this surface: the TUI's `ctx.storage.memory` keys (`task-events`, `sidebar-disclosure`). That store lives in the TUI process and is gone when it exits.
- Plugin options `readOnlyTools`, `builtinMcps`, `sidebar`; the file `omo-model-presets.json`.
- Agent ids: `sisyphus`, `hephaestus`, `atlas`, `prometheus`, `oracle`, `librarian`, `explore`, `multimodal-looker`, `metis`, `momus`, `sisyphus-junior`.

## GENERATED FILES

`src/original-prompts/roles.generated.js` (from `oh-my-opencode@5.1.101`) and `native.generated.js` (from `oh-my-opencode@5.1.193`) are extracted from the released npm tarballs by `script/generate-upstream-prompts.mjs`. Never edit or reformat them by hand; [`src/original-prompts/README.md`](src/original-prompts/README.md) has the reproduction steps. Keep the license and notice files next to them: the build ships them in `dist/opencode-plugin/notices/`.

## CONVENTIONS

- **Runtime:** Bun only. Never npm, yarn or pnpm.
- **TypeScript:** strict mode, ESNext, bundler module resolution, `bun-types`.
- **Versioning:** `package.json` `"version"` tracks the targeted OpenCode release (`2.6.7`), and [`VERSION.md`](VERSION.md) records notable changes for each OpenCode adaptation release.
- **Dependencies:** `@opencode/*` pinned exactly. The host provides `@opencode/*` and `@opentui/*` at runtime, so the build keeps them external.
- **Tests:** `bun:test`, co-located `*.test.ts`, given/when/then: `#given` / `#when` / `#then` prefixes or `// given`, `// when`, `// then` comments.
- **Files:** kebab-case names; no catch-all files (`utils.ts`, `helpers.ts`, `service.ts`).
- **Formatting:** Biome, configured in `biome.json`: two spaces, double quotes, no semicolons, 100 columns. It formats code and JSON only. Markdown (prompts, licenses, notices) and the generated prompt files are excluded and must stay that way.

## ANTI-PATTERNS (BLOCKING)

- Never `as any`, `@ts-ignore`, `@ts-expect-error`; never suppress a lint or type error.
- Never commit unless explicitly requested.
- Never delete or weaken a failing test to get a green run. Fix the code.
- Never empty catch blocks.
- Never Arrange-Act-Assert comments in tests.
- Never emojis in code or comments unless the user asks.
- Never em dashes, en dashes or AI filler ("simply", "obviously", "clearly", "moreover", "furthermore") in generated content.
- **Prompt and prose contract tests are forbidden.** Never assert the wording, headings, order or length of an authored prompt, `SKILL.md` or markdown instruction. Test machine-consumed fields, tool names, byte equality between real artifacts, or observable runtime behavior.

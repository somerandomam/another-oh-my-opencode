# another-oh-my-opencode

OmO plugin for OpenCode 2.4.4-2.6.7, based on [fazulfi/omo-v2](https://github.com/fazulfi/omo-v2/tree/port/v2). Which is a fork of [code-yeongyu/oh-my-openagent](https://github.com/code-yeongyu/oh-my-openagent) (base d1317056, v5.1.4)

## What it provides

- The eleven OmO roles as native OpenCode 2 agents: Sisyphus, Hephaestus, Atlas and Prometheus as primary agents; Oracle, Librarian, Explore, Multimodal Looker, Metis, Momus and Sisyphus-Junior as subagents. Their role prompts come from oh-my-opencode 5.1.101 and their per-model frames from oh-my-opencode 5.1.193, selected per model and adapted to the tools and agents each request actually offers.
- Delegation through the native `subagent` tool. Child results arrive asynchronously from the host. Atlas exists to hand plan tasks to children that implement them. In a request that gives it no such child, because the `subagent` tool is not offered (for example when the agent's permissions deny it) or reaches only agents that cannot change files, such as Oracle, Atlas gets a prompt for carrying out the plan itself, the same for every model, instead of its orchestration prompt; the read-only agents it can still call are named there as agents to consult. That prompt forbids looking for a reviewer by other means, such as another agent started from the shell: a Final Verification Wave gate that demands a review independent of the author, with nobody to give it, stays open and is reported, and the plan is not declared complete. Whether a child can change files is read from its permission rules the way OpenCode reads them (the `edit` action); example calls in a prompt go to the same child its text names for implementation, which is Sisyphus-Junior only when Junior can change files. When no child can, Sisyphus and Hephaestus are told to implement themselves, and the parts of their prompts about handing work or fixes to a child are reduced to follow-up questions.
- Prometheus as a closed planning agent with one write tool, `omo_plan_write`, limited to `.omo/plans/*.md` and `.omo/drafts/*.md`, plus the `ulw-plan` skill.
- Session presets that map roles to models.
- An OmO sidebar section with the active preset and the models of participating agents.

Not ported from the OpenCode 1 plugin: categories and category models (delegated work goes to Sisyphus-Junior on its configured model), OmO's own todo tools and automatic continuation hook, comment-checker, rules-injector, the ultrawork keyword detector, hashline edit, team mode, and every skill except `ulw-plan`. To keep an agent working until an objective is met, use the host's own `/goal` command.

## Install

From the repository root, using Bun 1.3.14:

```sh
bun install --frozen-lockfile --ignore-scripts
bun run build
```

Add the absolute path to the built plugin directory to the `plugins` list in your OpenCode config, keeping any existing entries:

```json
{ "plugins": ["file:///absolute/path/to/dist/opencode-plugin"] }
```

Restart OpenCode 2 to load the plugin. Sisyphus becomes the default agent; set `default_agent` in the OpenCode config to choose another one. Anything you set under `agents.<id>` in that config (model, system, permissions, `disabled`) is applied after the plugin and wins.

### Options

Pass server options in `opencode.json` using the object form of a `plugins` entry:

```json
{ "plugins": [{ "package": "file:///absolute/path/to/dist/opencode-plugin", "options": { "readOnlyTools": ["codegraph_codegraph_explore"] } }] }
```

| Option | Default | Effect |
|---|---|---|
| `readOnlyTools` | `[]` | Extra tool names, or `*` patterns such as `docs_*`, allowed for the closed research roles: Oracle, Librarian, Explore, Metis and Momus. Meant for the read-only tools of your MCP servers; a bare `*` is ignored. |
| `builtinMcps` | `false` | `true` registers `websearch`, `context7` and `grep_app` when the host config does not already define servers with those names, and `lsp` when `OMO_LSP_DAEMON_CLI` points to the daemon CLI. |

The research roles have a closed allowlist: `read`, `glob`, `grep`, `lsp`, the `codegraph` MCP tools, and for Librarian also web fetch, web search, `context7` and grep.app. Tools of other MCP servers are available to them only through `readOnlyTools` or your own `agents.<id>.permissions`.

The OmO sidebar section is visible by default. To hide only that section, keep the plugin in `opencode.json` and add or update its entry in the local TUI config, `$XDG_CONFIG_HOME/opencode/cli.json` (normally `~/.config/opencode/cli.json`):

```json
{ "plugins": [{ "package": "file:///absolute/path/to/dist/opencode-plugin", "options": { "sidebar": false } }] }
```

Restart the TUI. The native Todo is unaffected, and `/preset` stays available.

### Session checklist

To enable OpenCode 2's native **Todo** checklist, merge this setting into `opencode.json` (not the plugin options), keep any other `experimental` settings, and restart OpenCode 2:

```json
{ "experimental": { "todo": true } }
```

The checklist appears in the sidebar when the agent writes a list for the current session. Starting a command or a subagent does not add an item. Completed items stay checked, even when the whole list is done.

### Plan files

`omo_plan_write` writes through `/usr/bin/python3` when it is available, because that path can pin every directory component while writing. On Windows, or where the system Python cannot run, a portable Node writer with the same checks is used: `.omo` and the plan folder must be real directories and the destination an ordinary file. The Node writer checks paths instead of holding directory handles, so unlike the Python path it cannot rule out another process swapping a directory while the file is being written.

## Session presets

Open **Preset** in the sidebar or type **`/preset`** in a parent session. Selecting a preset changes the current session's selected model immediately. In a session that names no agent, the preset is applied for the agent OpenCode runs by default. The next prompt uses it, and new or resumed native subagents inherit the preset's model for their own role. This does not restart a request already in flight or change other conversations.

A preset gives each role its model by default: the first time a role runs in a session after you select the preset, it gets the preset's model and keeps it for the messages that follow. If you pick another model yourself, in the parent or in a subagent session, your pick is used for that role from then on, including after you switch to another agent and come back. One case to know: a session holds a single model, so a model you pick for an agent right after returning to it is not recognized as a pick when it is exactly the model the previous agent ran with. The agent then runs on its own model; pick the model again after that message and it stays. Selecting a preset again (the same one counts) starts over with the preset's models. Choose **Session defaults (clear preset)** in the same dialog to stop the preset; the session returns to the model it had before the first preset. For a session that never had a model selected, that is the model OpenCode would have used: the agent's configured model, otherwise the host default.

OpenCode's prompt keeps its own model selection for each agent of a session and sends it with every message. After you switch to an agent, the prompt shows OpenCode's default for it until the first message, which already runs on the preset's model. A model the prompt holds on its own, such as one you picked and have not sent yet, stays selected when you select or clear a preset. The picker tells you when that happens; pick a model in the prompt to change it. When a role first gets its preset model, the conversation can show the model switching back and forth once: the plugin repeats the prompt's selection so that the prompt follows the session afterwards.

If `omo-model-presets.json` cannot be read or parsed (broken JSON, missing read permission), an active preset keeps working from the role map saved with the conversation, and the dialog offers only **Session defaults (clear preset)** until the file is fixed. Clearing works in that state and is reported as cleared. When a selection or a clearing fails or its answer does not arrive, the picker asks OpenCode what became of that very request and says so: applied, cleared, not changed, or that it could not find out. It tells its own request apart from changes another client made to the same session in the meantime and names those separately. A request that had not reached OpenCode when the picker asked, for example after a timeout, is withdrawn by that question and cannot take effect later, even after other selections or a restart. This also works in sessions upgraded from the older eight-request history. A genuinely unknown outcome from that older history is not reported as a confirmed change or withdrawal. Deleting a session removes its preset and receipts; on startup or after reconnecting, the plugin also cleans up sessions whose deletion it missed. Archiving a session keeps its preset. The sidebar shows the newest state it has seen: an answer that arrives after a later change does not bring the older preset back.

Define named role maps in `omo-model-presets.json` in the OpenCode user config directory (`OPENCODE_CONFIG_DIR`, otherwise `$XDG_CONFIG_HOME/opencode` or `~/.config/opencode`). For example, using models already available in your host:

```json
{
  "agentsByPreset": {
    "fast": {
      "sisyphus": { "model": "openai/gpt-6.2-astra-fast#high" },
      "oracle":   { "model": "openai/gpt-6.2-sol-fast#medium" }
    }
  }
}
```

Keys are agent IDs; values use `provider/model` or `provider/model#variant`. Include each primary agent from which you want to apply the preset. An unmapped role is not overridden: it runs on the model the session holds, and a turn with it does not change the models of the roles the preset names. OpenCode validates the configured models and variants before switching, and the dialog shows the reason when a preset is refused. Sessions without an explicit selection keep host defaults. The selected role map is saved with the conversation; after editing the file, select the preset again to apply the new map.

## Development

```sh
bun run test        # unit tests, next to the sources in src/
bun run typecheck   # server and TUI sources
bun run format      # Biome; format:check only reports
bun run gate:v1-imports && bun run gate:any && bun run gate:deps   # static gates
```

All of them need nothing but the install above. The sources live in `src/`: `index.ts` is the server entry and `tui-entry.ts` the TUI entry. `bun run build` bundles both and stages the loadable package in `dist/opencode-plugin`.

[Version history](VERSION.md) · [License](LICENSE.md) · [Third-party notices](THIRD-PARTY-NOTICES.md)

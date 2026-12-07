# another-oh-my-opencode

OmO plugin for OpenCode 2.4.4 and 2.4.5, based on [fazulfi/omo-v2](https://github.com/fazulfi/omo-v2/tree/port/v2).

## Install

From the repository root, using Bun 1.3.14:

```sh
bun install --frozen-lockfile --ignore-scripts
bun run build:v2
```

Add the absolute path to the built plugin directory to the `plugins` list in your OpenCode config, keeping any existing entries:

```json
{ "plugins": ["file:///absolute/path/to/dist/opencode-plugin"] }
```

## Run

Restart OpenCode 2 to load the plugin.

### Session presets

Open **Preset** in the sidebar or type **`/preset`** in a parent session. Selecting a preset changes the current session's selected model immediately. The next prompt uses it, and new or resumed native subagents inherit the preset's model for their own role. This does not restart a request already in flight or change other conversations.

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

Keys are agent IDs; values use `provider/model` or `provider/model#variant`. Include each primary agent from which you want to apply the preset. An unmapped role is not overridden. OpenCode validates the configured models and variants before switching. Sessions without an explicit selection keep host defaults. The selected role map is saved with the conversation; after editing the file, select the preset again to apply the new map.

[License](LICENSE.md) · [Third-party notices](THIRD-PARTY-NOTICES.md)

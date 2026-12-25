# OmO prompt source (modified for the OpenCode 2 host)

The role definitions and specialist prompts (`roles.generated.js`) come from the
released **oh-my-opencode 5.1.101** npm tarball, git revision
`f266518aa656bc0cd2ba5bf1bcfa2a673f36d94e`, tarball SHA-256
`44586d390ec28e46b7ba1173b3def99a9d75505845b91a025e55464edfd4c7e3` (preserving
the separate `explore` and `librarian` roles of this plugin's compatibility
surface). The per-model native prompt frames (`native.generated.js`) come from
the released **oh-my-opencode 5.1.193** npm tarball, git revision
`21e2dc7adf4efdd850f4c27708a1d06ffd78ac16`, tarball SHA-256
`0e7ac0a858e8b34ac49273e4103f9daf4d50e6c8f4713f5c84b54709029c760d`.

The generator verifies the SHA-256 of each compiled `dist/index.js` entry before
executing it. It extracts only role texts, selected prompt renderers, specialist
metadata, and the model-catalog exceptions required for preset lookup. It omits
the OpenCode 1 `<omo-model-core>` static-string frame cache, plugin/service
discovery, session management, and permission management.

To reproduce from the repository root with its installed dependencies:

```sh
tmp=$(mktemp -d)
mkdir -p "$tmp/101" "$tmp/193"
npm pack --ignore-scripts --pack-destination "$tmp" oh-my-opencode@5.1.101 oh-my-opencode@5.1.193
tar -xzf "$tmp/oh-my-opencode-5.1.101.tgz" -C "$tmp/101"
tar -xzf "$tmp/oh-my-opencode-5.1.193.tgz" -C "$tmp/193"
bun script/generate-upstream-prompts.mjs "$tmp/101/package" "$tmp/193/package"
```

Passing either unpacked package directory on its own regenerates its respective
output (`roles.generated.js` for `5.1.101`, `native.generated.js` for `5.1.193`).

The three raw-text specialists stay unframed. Standalone Hephaestus presets
(`gpt-6.2` and `gpt-6.3`) do not append the legacy Hephaestus role body, and
unsupported models return no Hephaestus prompt. OpenCode 2.6.7 model IDs without
direct upstream preset regexes (`gemini-helium`, `gemini-4-hydrogen`,
`gemini-4-neon`, `gemini-4-carbon`, `claude-sonnet-5-6`, `gpt-6.1-terra`,
`gpt-6-cyber`, and bare `gpt-6` / `gpt-6.2` / `gpt-6.3`) are routed in
`index.ts` to their matching family preset while preserving each model's true
provider, ID, and display label. The Librarian's date and native core
workstation facts come from the runtime. Explicit category lists describe the
categories of this host, and skills provided as names use upstream's user-skill
display.

At request time `host-prompt-adapter.ts` and `host-prompt-sections.ts` adapt the
rendered text to the host. Calls to OmO 5.x tools are rewritten for the native
tools on offer, and the sections that describe category dispatch, the boulder
completion hook, the todo continuation hook, `<Anti_Duplication>` when child
dispatch is absent, and the `/ulw-execute` notepad scaffold are replaced or
omitted because this host does not have them.

License: See the original package's [terms](UPSTREAM-LICENSE.md) and
[notices](UPSTREAM-THIRD-PARTY-NOTICES.md); [Senpi notice](SENPI-NOTICE.md)
covers the native Senpi preset code. Keep notices alongside derivative copies.

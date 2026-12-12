# OmO prompt source (modified for the OpenCode 2 host)

The source of truth is the released **oh-my-opencode 5.1.101** npm tarball,
git revision `f266518aa656bc0cd2ba5bf1bcfa2a673f36d94e`, tarball SHA-256
`44586d390ec28e46b7ba1173b3def99a9d75505845b91a025e55464edfd4c7e3`.
The generator rejects changes to its compiled entry before executing it. The
build only extracts role texts, selected prompt renderers, specialist metadata,
and the model-catalog exceptions required for preset lookup. It does not ship
the old OpenCode plugin/service discovery, session or permission manager.

To reproduce from the repository root with its installed dependencies, Bun 1.3.14:

```sh
tmp=$(mktemp -d)
npm pack --ignore-scripts --pack-destination "$tmp" oh-my-opencode@5.1.101
tar -xzf "$tmp/oh-my-opencode-5.1.101.tgz" -C "$tmp"
bun script/generate-upstream-prompts.mjs "$tmp/package"
```

The three raw-text
specialists stay unframed. GPT-6.2 (and GPT-6.3 Astra, routed to the `gpt-6.2`
preset in `index.ts` until an upstream release ships `gpt-6.3`) standalone
Hephaestus does not append its legacy role, and unsupported models return no
Hephaestus prompt. The
Librarian's date and native core workstation facts come from the runtime.
Environment injection done by the original plugin *outside* its role factory
is not part of this renderer. Explicit category lists describe the categories
of this host, and skills provided as names use upstream's user-skill display.

At request time `host-prompt-adapter.ts` and `host-prompt-sections.ts` adapt the
rendered text to the host. Calls to OmO 5.x tools are rewritten for the native
tools on offer, and the sections that describe category dispatch, the boulder
completion hook, the todo continuation hook and the `/ulw-execute` notepad
scaffold are replaced, because this host has none of them.

License: See the original package's [terms](UPSTREAM-LICENSE.md) and
[notices](UPSTREAM-THIRD-PARTY-NOTICES.md); [Senpi notice](SENPI-NOTICE.md)
covers the native Senpi preset code. Keep notices alongside derivative copies.

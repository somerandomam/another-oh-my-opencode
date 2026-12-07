# another-oh-my-opencode

OmO plugin for OpenCode 2.4.4 and 2.4.5, based on [fazulfi/omo-v2, branch `port/v2`](https://github.com/fazulfi/omo-v2/tree/port/v2). The client and plugin SDKs are pinned to 2.4.4.

Build with Bun 1.3.14:

```sh
bun install --frozen-lockfile --ignore-scripts
bun run build:v2
```

Add the absolute path of the built directory to your OpenCode configuration, alongside any existing plugins:

```json
{ "plugins": ["file:///absolute/path/to/dist/opencode-plugin"] }
```

Restart OpenCode. The runtime plugin ID is `oh-my-openagent`. The host manages subagent sessions, native search tools and navigation; models and MCP servers are configured in OpenCode. No separate launcher or profile installer is required.

[License](LICENSE.md) · [Third-party notices](THIRD-PARTY-NOTICES.md)

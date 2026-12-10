# Third Party Notices

This file lists the third-party material this repository redistributes: code bundled into the built plugin (`dist/opencode-plugin`) and upstream text checked in under `src/`.

The modules the host provides at runtime (`@opencode/plugin`, `@opencode/client`, `@opentui/core`, `@opentui/solid`) are not bundled and are not redistributed here. To audit the list, run `bun run build` and read the module path comments in `dist/index.js` and `dist/tui-entry.js`.

## Bundled dependencies

### zod@4.6.5
- License: MIT, from `node_modules/zod/LICENSE`.
- Copyright: Copyright (c) 2025 Colin McDonnell.
- Upstream URL: https://zod.dev
- Where-bundled: `dist/index.js`, the server entry.

## Upstream sources

### oh-my-opencode@5.1.101
- What: the role prompts and prompt renderers in `src/original-prompts/*.generated.js`, and the `ulw-plan` workflow in `src/planning-skill/SKILL.md`.
- License and notices: `src/original-prompts/UPSTREAM-LICENSE.md` and `src/original-prompts/UPSTREAM-THIRD-PARTY-NOTICES.md`, copied from the upstream package. `src/original-prompts/README.md` describes the modifications.
- Upstream URL: https://github.com/code-yeongyu/oh-my-openagent
- Where-bundled: `dist/index.js`. The license, the notices and the description of the modifications ship in `dist/opencode-plugin/notices/`.

### @code-yeongyu/senpi@2026.12.6
- What: modified portions of the prompt-presets bundle, in `src/original-prompts/native.generated.js`.
- License: MIT. `src/original-prompts/SENPI-NOTICE.md` holds the attribution and the license text.
- Upstream URL: https://github.com/code-yeongyu/senpi
- Where-bundled: `dist/index.js`. The notice ships in `dist/opencode-plugin/notices/`.

import { copyFile, mkdir, writeFile } from "node:fs/promises"

const dist = new URL("../dist/", import.meta.url)
const payload = new URL("opencode-plugin/", dist)
await mkdir(payload, { recursive: true })

// No workspace dependencies, installers or lifecycle hooks. OpenCode supplies its SDK
// and the shared renderer; all other runtime imports are bundled at build time.
const manifest = {
  name: "another-oh-my-opencode",
  private: true,
  type: "module",
  exports: { ".": "./index.js", "./server": "./index.js", "./tui": "./tui-entry.js" },
}
for (const name of ["index.js", "tui-entry.js"]) {
  await copyFile(new URL(name, dist), new URL(name, payload))
}
await writeFile(new URL("package.json", payload), JSON.stringify(manifest, null, 2) + "\n")

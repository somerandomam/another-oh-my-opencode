import { copyFile, mkdir, mkdtemp, rename, rm, writeFile } from "node:fs/promises"
import { join } from "node:path"
import { fileURLToPath } from "node:url"

const dist = fileURLToPath(new URL("../dist/", import.meta.url))
const v2 = new URL("../packages/omo-opencode/src/v2/", import.meta.url)
const target = join(dist, "opencode-plugin")
const staging = await mkdtemp(join(dist, ".opencode-plugin-"))

// Build an exact, relocatable inventory; a deleted resource cannot survive a rebuild.
try {
  const manifest = {
    name: "another-oh-my-opencode",
    private: true,
    type: "module",
    exports: { ".": "./index.js", "./server": "./index.js", "./tui": "./tui-entry.js" },
  }
  for (const name of ["index.js", "tui-entry.js"]) {
    await copyFile(join(dist, name), join(staging, name))
  }
  for (const root of [dist, staging]) {
    await mkdir(join(root, "planning-skill"), { recursive: true })
    await copyFile(new URL("planning-skill/SKILL.md", v2), join(root, "planning-skill/SKILL.md"))
  }
  await mkdir(join(staging, "notices"))
  for (const name of ["UPSTREAM-LICENSE.md", "UPSTREAM-THIRD-PARTY-NOTICES.md", "SENPI-NOTICE.md"]) {
    await copyFile(new URL("original-prompts/" + name, v2), join(staging, "notices", name))
  }
  await copyFile(new URL("original-prompts/README.md", v2), join(staging, "notices", "UPSTREAM-MODIFICATIONS.md"))
  await writeFile(join(staging, "package.json"), JSON.stringify(manifest, null, 2) + "\n")
  await rm(target, { recursive: true, force: true })
  await rename(staging, target)
} finally {
  await rm(staging, { recursive: true, force: true })
}

#!/usr/bin/env bun
// Builds the plugin: bundles both entries into dist/, emits type declarations, then stages
// the relocatable package OpenCode loads from dist/opencode-plugin.
import { copyFile, mkdir, mkdtemp, readFile, rename, rm, writeFile } from "node:fs/promises"
import { join } from "node:path"
import { fileURLToPath } from "node:url"

const root = fileURLToPath(new URL("../", import.meta.url))
const dist = join(root, "dist")
const source = new URL("../src/", import.meta.url)
const target = join(dist, "opencode-plugin")

// The host provides its own SDK and the TUI renderer at runtime, so they stay out of the bundles.
const hostModules = ["@opencode/plugin", "@opencode/plugin/tui", "@opencode/client"]
const tuiModules = ["@opentui/core", "@opentui/solid"]

async function run(label: string, args: string[]): Promise<void> {
  const child = Bun.spawn([process.execPath, ...args], {
    cwd: root,
    stdout: "inherit",
    stderr: "inherit",
  })
  const code = await child.exited
  if (code !== 0) throw new Error(`build: ${label} failed with exit code ${code}`)
}

function bundle(entry: string, external: readonly string[]): Promise<void> {
  const flags = ["--outdir", "dist", "--target", "bun", "--format", "esm"]
  return run(entry, ["build", entry, ...flags, ...external.flatMap(name => ["--external", name])])
}

// Stages into a temporary directory and swaps it in, so the inventory is exact: a resource
// removed from the source cannot survive a rebuild.
async function stage(): Promise<void> {
  const staging = await mkdtemp(join(dist, ".opencode-plugin-"))
  try {
    const pkg = JSON.parse(await readFile(new URL("../package.json", import.meta.url), "utf8")) as {
      version: string
    }
    const manifest = {
      name: "another-oh-my-opencode",
      version: pkg.version,
      private: true,
      type: "module",
      exports: { ".": "./index.js", "./server": "./index.js", "./tui": "./tui-entry.js" },
    }
    for (const name of ["index.js", "tui-entry.js"]) {
      await copyFile(join(dist, name), join(staging, name))
    }
    for (const base of [dist, staging]) {
      await mkdir(join(base, "planning-skill"), { recursive: true })
      await copyFile(
        new URL("planning-skill/SKILL.md", source),
        join(base, "planning-skill/SKILL.md"),
      )
    }
    await mkdir(join(staging, "notices"))
    for (const name of [
      "UPSTREAM-LICENSE.md",
      "UPSTREAM-THIRD-PARTY-NOTICES.md",
      "SENPI-NOTICE.md",
    ]) {
      await copyFile(new URL("original-prompts/" + name, source), join(staging, "notices", name))
    }
    await copyFile(
      new URL("original-prompts/README.md", source),
      join(staging, "notices", "UPSTREAM-MODIFICATIONS.md"),
    )
    await writeFile(join(staging, "package.json"), JSON.stringify(manifest, null, 2) + "\n")
    await rm(target, { recursive: true, force: true })
    await rename(staging, target)
  } finally {
    await rm(staging, { recursive: true, force: true })
  }
}

try {
  await mkdir(dist, { recursive: true })
  await Promise.all([
    bundle("src/index.ts", hostModules),
    bundle("src/tui-entry.ts", [...tuiModules, ...hostModules]),
  ])
  await run("declarations", ["x", "tsc", "-p", "tsconfig.build.json"])
  await stage()
  process.stdout.write("build: dist/opencode-plugin is ready\n")
} catch (error) {
  process.stdout.write(`build: FAILED: ${error instanceof Error ? error.message : String(error)}\n`)
  process.exit(1)
}

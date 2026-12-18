import { afterAll, describe, expect, test } from "bun:test"
import {
  existsSync,
  linkSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { writePlan } from "./host-prompt-plan-write"

const base = mkdtempSync(join(tmpdir(), "omo-plan-write-"))
afterAll(() => rmSync(base, { recursive: true, force: true }))
let counter = 0
function project(): string {
  const directory = join(base, "project-" + String(++counter))
  mkdirSync(directory)
  return directory
}
const posix = process.platform !== "win32"
// The system interpreter is the primary writer on POSIX; `null` and a missing binary both select the portable one.
const writers = [
  ...(posix ? [{ name: "system python", options: {} }] : []),
  { name: "portable", options: { python: null } },
  {
    name: "portable after a missing interpreter",
    options: { python: join(base, "no-such-python") },
  },
]

for (const writer of writers) {
  describe(`writePlan with the ${writer.name} writer`, () => {
    test("#given a fresh project #when a plan is written twice #then the file holds the last content and no temp file remains", async () => {
      // given
      const directory = project()

      // when
      await writePlan(directory, { path: ".omo/plans/a.md", content: "# first" }, writer.options)
      const path = await writePlan(
        directory,
        { path: ".omo/plans/a.md", content: "# second ✓" },
        writer.options,
      )

      // then
      expect(path).toBe(".omo/plans/a.md")
      expect(readFileSync(join(directory, ".omo/plans/a.md"), "utf8")).toBe("# second ✓")
      expect(readdirSync(join(directory, ".omo/plans"))).toEqual(["a.md"])
    })

    test("#given .omo is a link to another directory #when a plan is written #then it is refused and nothing lands outside", async () => {
      // given
      const directory = project()
      const outside = join(base, "outside-" + String(counter))
      mkdirSync(outside)
      symlinkSync(outside, join(directory, ".omo"), "junction")

      // when
      const write = writePlan(directory, { path: ".omo/plans/a.md", content: "x" }, writer.options)

      // then
      await expect(write).rejects.toThrow()
      expect(existsSync(join(outside, "plans"))).toBe(false)
    })

    test("#given the plans directory is a link #when a plan is written #then it is refused and nothing lands outside", async () => {
      // given
      const directory = project()
      const outside = join(base, "outside-" + String(counter))
      mkdirSync(outside)
      mkdirSync(join(directory, ".omo"))
      symlinkSync(outside, join(directory, ".omo/plans"), "junction")

      // when
      const write = writePlan(directory, { path: ".omo/plans/a.md", content: "x" }, writer.options)

      // then
      await expect(write).rejects.toThrow()
      expect(readdirSync(outside)).toEqual([])
    })

    test("#given the destination is a hard link to another file #when a plan is written #then the other file is untouched", async () => {
      // given
      const directory = project()
      const victim = join(base, "victim-" + String(counter))
      writeFileSync(victim, "victim")
      mkdirSync(join(directory, ".omo/plans"), { recursive: true })
      linkSync(victim, join(directory, ".omo/plans/a.md"))

      // when
      const write = writePlan(directory, { path: ".omo/plans/a.md", content: "x" }, writer.options)

      // then
      await expect(write).rejects.toThrow()
      expect(readFileSync(victim, "utf8")).toBe("victim")
    })

    test.skipIf(!posix)(
      "#given the destination is a symlink to another file #when a plan is written #then the other file is untouched",
      async () => {
        // given
        const directory = project()
        const victim = join(base, "victim-" + String(counter))
        writeFileSync(victim, "victim")
        mkdirSync(join(directory, ".omo/plans"), { recursive: true })
        symlinkSync(victim, join(directory, ".omo/plans/a.md"))

        // when
        const write = writePlan(
          directory,
          { path: ".omo/plans/a.md", content: "x" },
          writer.options,
        )

        // then
        await expect(write).rejects.toThrow()
        expect(readFileSync(victim, "utf8")).toBe("victim")
      },
    )

    test("#given paths outside the plan folders #when a plan is written #then the input is rejected before any write", async () => {
      // given
      const directory = project()

      // when
      const attempts = [
        ".omo/plans/../../escape.md",
        ".omo/plans/sub/a.md",
        ".omo/other/a.md",
        "/tmp/a.md",
        ".omo/plans/.hidden.md",
      ].map(path => writePlan(directory, { path, content: "x" }, writer.options))

      // then
      for (const attempt of attempts) await expect(attempt).rejects.toThrow()
      expect(existsSync(join(directory, ".omo"))).toBe(false)
    })
  })
}

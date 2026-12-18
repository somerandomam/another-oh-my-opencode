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
import { chmodSync } from "node:fs"
import { planTool, registerPlanWriter, writePlan } from "./host-prompt-plan-write"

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

    test("#given an already-aborted signal #when a plan is written #then it rejects without creating .omo", async () => {
      // given
      const directory = project()
      const controller = new AbortController()
      controller.abort(new Error("user interrupted turn"))

      // when
      const write = writePlan(
        directory,
        { path: ".omo/plans/a.md", content: "# aborted" },
        { ...writer.options, signal: controller.signal },
      )

      // then
      await expect(write).rejects.toThrow("user interrupted turn")
      expect(existsSync(join(directory, ".omo"))).toBe(false)
    })
  })
}

describe("cooperative cancellation in registerPlanWriter", () => {
  test.skipIf(!posix)(
    "#given real Python has created .plan-*.md on disk before os.replace #when call.signal aborts with SIGTERM #then it rejects, preserves the existing file, and leaves no .plan-*.md temp file",
    async () => {
      // given
      const directory = project()
      mkdirSync(join(directory, ".omo/plans"), { recursive: true })
      writeFileSync(join(directory, ".omo/plans/a.md"), "old")
      const readyFile = join(base, "ready-midwrite-" + String(counter))
      const instrumentedPython = join(base, "python-midwrite-" + String(counter))
      writeFileSync(
        instrumentedPython,
        [
          "#!/usr/bin/python3 -IS",
          "import os, sys, time",
          "idx = sys.argv.index('-c')",
          "code = sys.argv[idx + 1]",
          "sys.argv = ['-c', *sys.argv[idx + 2:]]",
          "orig_fdopen = os.fdopen",
          "def slow_fdopen(*args, **kwargs):",
          "    handle = orig_fdopen(*args, **kwargs)",
          "    orig_write = handle.write",
          "    def slow_write(data):",
          "        res = orig_write(data)",
          "        handle.flush()",
          `        open(${JSON.stringify(readyFile)}, 'w').close()`,
          "        time.sleep(30)",
          "        return res",
          "    handle.write = slow_write",
          "    return handle",
          "os.fdopen = slow_fdopen",
          "exec(compile(code, '<writeAt>', 'exec'), {'__name__': '__main__'})",
          "",
        ].join("\n"),
      )
      chmodSync(instrumentedPython, 0o755)
      const controller = new AbortController()

      // when
      const write = writePlan(
        directory,
        { path: ".omo/plans/a.md", content: "# new 8b" },
        { python: instrumentedPython, signal: controller.signal },
      )
      const deadline = Date.now() + 3000
      while (!existsSync(readyFile)) {
        if (Date.now() > deadline) throw new Error("instrumented Python did not reach write phase")
        await new Promise(resolve => setTimeout(resolve, 10))
      }
      expect(readdirSync(join(directory, ".omo/plans")).some(f => f.startsWith(".plan-"))).toBe(
        true,
      )
      controller.abort(new Error("stopped mid-write"))

      // then
      await expect(write).rejects.toThrow("stopped mid-write")
      expect(readFileSync(join(directory, ".omo/plans/a.md"), "utf8")).toBe("old")
      expect(readdirSync(join(directory, ".omo/plans"))).toEqual(["a.md"])
    },
  )

  test.skipIf(!posix)(
    "#given real Python has already completed os.replace on disk #when call.signal aborts before process close #then writePlan resolves instead of reporting a false failure",
    async () => {
      // given
      const directory = project()
      mkdirSync(join(directory, ".omo/plans"), { recursive: true })
      writeFileSync(join(directory, ".omo/plans/a.md"), "old")
      const committedFile = join(base, "committed-postreplace-" + String(counter))
      const instrumentedPython = join(base, "python-postreplace-" + String(counter))
      writeFileSync(
        instrumentedPython,
        [
          "#!/usr/bin/python3 -IS",
          "import os, sys, time",
          "idx = sys.argv.index('-c')",
          "code = sys.argv[idx + 1]",
          "sys.argv = ['-c', *sys.argv[idx + 2:]]",
          "orig_replace = os.replace",
          "def pause_after_replace(*args, **kwargs):",
          "    res = orig_replace(*args, **kwargs)",
          `    open(${JSON.stringify(committedFile)}, 'w').close()`,
          "    time.sleep(0.25)",
          "    return res",
          "os.replace = pause_after_replace",
          "exec(compile(code, '<writeAt>', 'exec'), {'__name__': '__main__'})",
          "",
        ].join("\n"),
      )
      chmodSync(instrumentedPython, 0o755)
      const controller = new AbortController()

      // when
      const write = writePlan(
        directory,
        { path: ".omo/plans/a.md", content: "# new 8b" },
        { python: instrumentedPython, signal: controller.signal },
      )
      const deadline = Date.now() + 3000
      while (!existsSync(committedFile)) {
        if (Date.now() > deadline) throw new Error("instrumented Python did not reach os.replace")
        await new Promise(resolve => setTimeout(resolve, 10))
      }
      expect(readFileSync(join(directory, ".omo/plans/a.md"), "utf8")).toBe("# new 8b")
      controller.abort(new Error("stop"))

      // then
      await expect(write).resolves.toBe(".omo/plans/a.md")
      expect(readFileSync(join(directory, ".omo/plans/a.md"), "utf8")).toBe("# new 8b")
      expect(readdirSync(join(directory, ".omo/plans"))).toEqual(["a.md"])
    },
  )

  test.skipIf(!posix)(
    "#given direct /usr/bin/python3 writes raced against abort timers #when cancellation fires at varying offsets #then resolved vs rejected always matches on-disk content and no temp file survives",
    async () => {
      // given
      const directory = project()
      mkdirSync(join(directory, ".omo/plans"), { recursive: true })

      // when / then
      for (let i = 0; i < 12; i++) {
        const before = `old-${i}`
        const after = `# updated-${i}-content`
        writeFileSync(join(directory, ".omo/plans/a.md"), before)
        const controller = new AbortController()
        const timer = setTimeout(() => controller.abort(new Error("race-stop")), i * 3)
        try {
          const result = await writePlan(
            directory,
            { path: ".omo/plans/a.md", content: after },
            { signal: controller.signal },
          )
          expect(result).toBe(".omo/plans/a.md")
          expect(readFileSync(join(directory, ".omo/plans/a.md"), "utf8")).toBe(after)
        } catch (error) {
          expect(error instanceof Error ? error.message : String(error)).toBe("race-stop")
          expect(readFileSync(join(directory, ".omo/plans/a.md"), "utf8")).toBe(before)
        } finally {
          clearTimeout(timer)
        }
        expect(readdirSync(join(directory, ".omo/plans"))).toEqual(["a.md"])
      }
    },
  )

  test("#given call.signal aborts while permission is pending #when omo_plan_write executes #then no file is written after permission resolves", async () => {
    // given
    const directory = project()
    const controller = new AbortController()
    let registeredExecute:
      | ((
          input: { path: string; content: string },
          call: { agent: string; sessionID: string; signal: AbortSignal },
        ) => Promise<{ content: string }>)
      | undefined
    const ctx = {
      location: { directory },
      permission: {
        assert: async () => {
          controller.abort(new Error("cancelled during permission prompt"))
        },
      },
      tool: {
        transform: async (
          callback: (editor: {
            get: (id: string) => undefined
            add: (tool: { name: string; execute: NonNullable<typeof registeredExecute> }) => void
          }) => void,
        ) => {
          callback({
            get: () => undefined,
            add: tool => {
              if (tool.name === planTool) registeredExecute = tool.execute
            },
          })
          return { dispose: async () => {} }
        },
      },
    }
    const dispose = await Reflect.apply(registerPlanWriter, undefined, [ctx])

    try {
      // when
      const call = registeredExecute?.(
        { path: ".omo/plans/a.md", content: "# blocked" },
        { agent: "prometheus", sessionID: "ses_1", signal: controller.signal },
      )

      // then
      await expect(call).rejects.toThrow("cancelled during permission prompt")
      expect(existsSync(join(directory, ".omo"))).toBe(false)
    } finally {
      await dispose()
    }
  })
})

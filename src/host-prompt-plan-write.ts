import { spawn } from "node:child_process"
import { randomBytes } from "node:crypto"
import { constants } from "node:fs"
import { lstat, mkdir, open, realpath, rename, rm } from "node:fs/promises"
import { join } from "node:path"
import { z } from "zod"
import type { Plugin } from "@opencode/plugin"

export const planTool = "omo_plan_write"
const planInput = z
  .object({
    path: z.string().regex(/^\.omo\/(plans|drafts)\/[a-zA-Z0-9][a-zA-Z0-9_-]{0,127}\.md$/),
    content: z.string().min(1).max(512_000),
  })
  .strict()

const systemPython = "/usr/bin/python3"
const refused = (detail: string) => new Error("Plan write refused: " + detail)

function abortError(signal: AbortSignal): unknown {
  return signal.reason ?? new Error("Plan write aborted")
}

function throwIfAborted(signal?: AbortSignal): void {
  if (signal?.aborted) throw abortError(signal)
}

// Node does not expose openat/renameat. Use the system Python in isolated mode,
// with the project pinned as cwd, no shell, no executable input and no PYTHONPATH.
const writeAt = String.raw`
import os, sys, stat, signal
_, folder, name, temp, expected = sys.argv
aborted = False
replacing = False
committed = False
def on_term(_signum, _frame):
    global aborted
    aborted = True
    if not replacing and not committed:
        raise SystemExit(130)
signal.signal(signal.SIGTERM, on_term)
flags = os.O_DIRECTORY | os.O_NOFOLLOW | os.O_RDONLY
fd = os.open('.', flags)
try:
    for component in ('.omo', folder):
        if aborted:
            raise SystemExit(130)
        try: os.mkdir(component, mode=0o700, dir_fd=fd)
        except FileExistsError: pass
        child = os.open(component, flags, dir_fd=fd)
        os.close(fd)
        fd = child
    try:
        old = os.stat(name, dir_fd=fd, follow_symlinks=False)
        if not stat.S_ISREG(old.st_mode) or old.st_nlink != 1:
            raise ValueError("destination must be an ordinary, unlinked Markdown file")
    except FileNotFoundError: pass
    if aborted:
        raise SystemExit(130)
    file = os.open(temp, os.O_WRONLY | os.O_CREAT | os.O_EXCL | os.O_NOFOLLOW, 0o600, dir_fd=fd)
    owned = True
    try:
        written = 0
        with os.fdopen(file, 'wb') as output:
            owned = False
            while True:
                if aborted:
                    raise SystemExit(130)
                chunk = sys.stdin.buffer.read(65536)
                if not chunk:
                    break
                output.write(chunk)
                written += len(chunk)
        if aborted:
            raise SystemExit(130)
        if written != int(expected):
            raise ValueError("incomplete plan payload")
        replacing = True
        os.replace(temp, name, src_dir_fd=fd, dst_dir_fd=fd)
        committed = True
        replacing = False
        sys.stdout.write('ok')
        sys.stdout.flush()
    finally:
        if owned:
            os.close(file)
        if not committed:
            try: os.unlink(temp, dir_fd=fd)
            except FileNotFoundError: pass
finally:
    os.close(fd)
`

async function cleanupAbortedTemp(directory: string, folder: string, temp: string): Promise<void> {
  try {
    const root = await realpath(directory)
    const omo = join(root, ".omo")
    const dir = join(omo, folder)
    if (!(await lstat(omo)).isDirectory() || !(await lstat(dir)).isDirectory()) return
    if ((await realpath(dir)) !== dir) return
    const candidate = join(dir, temp)
    const info = await lstat(candidate)
    if (info.isFile() && info.nlink === 1) await rm(candidate, { force: true })
  } catch (error) {
    if (!(error instanceof Error && "code" in error && error.code === "ENOENT")) {
      // Best-effort cleanup when the directory tree was not created or is inaccessible.
      return
    }
  }
}

/** Resolves false when this interpreter cannot run at all, so the caller can use the portable writer. */
function writeWithPython(
  python: string,
  directory: string,
  folder: string,
  name: string,
  content: string,
  signal?: AbortSignal,
): Promise<boolean> {
  return new Promise<boolean>((resolve, reject) => {
    if (signal?.aborted) {
      reject(abortError(signal))
      return
    }
    const temp = ".plan-" + randomBytes(16).toString("hex") + ".md"
    const expected = String(Buffer.byteLength(content, "utf8"))
    const proc = spawn(python, ["-IS", "-c", writeAt, folder, name, temp, expected], {
      cwd: directory,
      env: {},
      stdio: ["pipe", "pipe", "pipe"],
      timeout: 10000,
    })
    let settled = false
    let killTimer: ReturnType<typeof setTimeout> | undefined
    const onAbort = () => {
      proc.kill("SIGTERM")
      killTimer ??= setTimeout(() => {
        proc.kill("SIGKILL")
      }, 2000)
      killTimer.unref()
    }
    const finish = (outcome: () => void) => {
      if (settled) return
      settled = true
      if (killTimer !== undefined) clearTimeout(killTimer)
      signal?.removeEventListener("abort", onAbort)
      outcome()
    }
    signal?.addEventListener("abort", onAbort, { once: true })
    let stdout = ""
    let diagnostic = ""
    proc.stdout.setEncoding("utf8").on("data", chunk => {
      stdout += chunk
    })
    proc.stderr.setEncoding("utf8").on("data", chunk => {
      diagnostic += chunk
    })
    // A missing interpreter and a missing project directory both surface as ENOENT here;
    // the portable writer names the directory when that is the cause.
    proc.once("error", error => {
      if (signal?.aborted) return finish(() => reject(abortError(signal)))
      if ("code" in error && (error.code === "ENOENT" || error.code === "EACCES"))
        finish(() => resolve(false))
      else finish(() => reject(error))
    })
    proc.once("close", code => {
      // If os.replace already committed on disk before cancellation or exit, report success.
      if (code === 0 || stdout === "ok") return finish(() => resolve(true))
      void cleanupAbortedTemp(directory, folder, temp).finally(() => {
        if (signal?.aborted) return finish(() => reject(abortError(signal)))
        // macOS ships a stub that only asks to install the developer tools.
        if (/xcode-select|developer tools/i.test(diagnostic)) return finish(() => resolve(false))
        finish(() =>
          reject(
            refused(
              diagnostic.trim().split("\n").at(-1) ?? "the writer exited with " + String(code),
            ),
          ),
        )
      })
    })
    // Without an interpreter the pipe closes under the write; the close handler reports it.
    proc.stdin.on("error", () => {})
    proc.stdin.end(content, "utf8")
  })
}

/**
 * Writer for hosts without the system Python (Windows, minimal images). Node cannot open
 * relative to a directory handle, so this checks and then uses paths: every component must
 * be a real directory and the destination an ordinary file. Weaker against a concurrent
 * swap than the dir_fd writer above, which stays the first choice where it can run.
 */
async function writePortable(
  directory: string,
  folder: string,
  name: string,
  content: string,
  signal?: AbortSignal,
): Promise<void> {
  throwIfAborted(signal)
  const root = await realpath(directory)
  let parent = root
  for (const component of [".omo", folder]) {
    throwIfAborted(signal)
    parent = join(parent, component)
    try {
      await mkdir(parent, { mode: 0o700 })
    } catch (error) {
      if (!(error instanceof Error && "code" in error && error.code === "EEXIST")) throw error
    }
    if (!(await lstat(parent)).isDirectory()) throw refused(component + " must be a real directory")
  }
  if ((await realpath(parent)) !== parent)
    throw refused("the plan directory resolves outside the project")
  const target = join(parent, name)
  try {
    const old = await lstat(target)
    if (!old.isFile() || old.nlink !== 1)
      throw refused("destination must be an ordinary, unlinked Markdown file")
  } catch (error) {
    if (!(error instanceof Error && "code" in error && error.code === "ENOENT")) throw error
  }
  throwIfAborted(signal)
  const temp = join(parent, ".plan-" + randomBytes(16).toString("hex") + ".md")
  const handle = await open(
    temp,
    constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL | (constants.O_NOFOLLOW ?? 0),
    0o600,
  )
  try {
    try {
      await handle.writeFile(content, { encoding: "utf8", signal })
    } finally {
      await handle.close()
    }
    throwIfAborted(signal)
    await rename(temp, target)
  } catch (error) {
    await rm(temp, { force: true })
    if (signal?.aborted) throw abortError(signal)
    throw error
  }
}

/** `python: null` skips the interpreter; tests use it to exercise the portable writer. */
export async function writePlan(
  directory: string,
  raw: unknown,
  options: { python?: string | null; signal?: AbortSignal } = {},
): Promise<string> {
  const { path, content } = planInput.parse(raw)
  throwIfAborted(options.signal)
  const [, folder, name] = path.split("/")
  const python =
    options.python === undefined
      ? process.platform === "win32"
        ? null
        : systemPython
      : options.python
  if (
    python === null ||
    !(await writeWithPython(python, directory, folder, name, content, options.signal))
  ) {
    await writePortable(directory, folder, name, content, options.signal)
  }
  return path
}

export async function registerPlanWriter(ctx: Plugin.Context) {
  const registration = await ctx.tool.transform(editor => {
    if (editor.get(planTool)) throw new Error("Reserved tool already registered: " + planTool)
    editor.add({
      name: planTool,
      input: planInput,
      options: { codemode: false },
      description:
        "Save a complete Markdown plan or draft to .omo/plans/<slug>.md or .omo/drafts/<slug>.md.",
      async execute(input, call) {
        if (call.agent !== "prometheus")
          throw new Error("Only Prometheus can write a plan with this tool")
        const { path } = planInput.parse(input)
        const signal = call.signal
        throwIfAborted(signal)
        await ctx.permission.assert({
          sessionID: call.sessionID,
          agent: call.agent,
          action: planTool,
          resources: [path],
        })
        throwIfAborted(signal)
        return { content: await writePlan(ctx.location.directory, input, { signal }) }
      },
    })
  })
  return () => registration.dispose()
}

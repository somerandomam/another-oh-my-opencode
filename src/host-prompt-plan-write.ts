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

// Node does not expose openat/renameat. Use the system Python in isolated mode,
// with the project pinned as cwd, no shell, no executable input and no PYTHONPATH.
const writeAt = String.raw`
import os, sys, stat, secrets
_, folder, name = sys.argv
flags = os.O_DIRECTORY | os.O_NOFOLLOW | os.O_RDONLY
fd = os.open('.', flags)
for component in ('.omo', folder):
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
temp = '.plan-' + secrets.token_hex(16) + '.md'
file = os.open(temp, os.O_WRONLY | os.O_CREAT | os.O_EXCL | os.O_NOFOLLOW, 0o600, dir_fd=fd)
try:
    with os.fdopen(file, 'wb') as output:
        output.write(sys.stdin.buffer.read())
    os.replace(temp, name, src_dir_fd=fd, dst_dir_fd=fd)
finally:
    try: os.unlink(temp, dir_fd=fd)
    except FileNotFoundError: pass
    os.close(fd)
`

/** Resolves false when this interpreter cannot run at all, so the caller can use the portable writer. */
function writeWithPython(
  python: string,
  directory: string,
  folder: string,
  name: string,
  content: string,
): Promise<boolean> {
  return new Promise<boolean>((resolve, reject) => {
    const proc = spawn(python, ["-IS", "-c", writeAt, folder, name], {
      cwd: directory,
      env: {},
      stdio: ["pipe", "ignore", "pipe"],
      timeout: 10000,
    })
    let diagnostic = ""
    proc.stderr.setEncoding("utf8").on("data", chunk => {
      diagnostic += chunk
    })
    // A missing interpreter and a missing project directory both surface as ENOENT here;
    // the portable writer names the directory when that is the cause.
    proc.once("error", error => {
      if ("code" in error && (error.code === "ENOENT" || error.code === "EACCES")) resolve(false)
      else reject(error)
    })
    proc.once("close", code => {
      if (code === 0) return resolve(true)
      // macOS ships a stub that only asks to install the developer tools.
      if (/xcode-select|developer tools/i.test(diagnostic)) return resolve(false)
      reject(
        refused(diagnostic.trim().split("\n").at(-1) ?? "the writer exited with " + String(code)),
      )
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
): Promise<void> {
  const root = await realpath(directory)
  let parent = root
  for (const component of [".omo", folder]) {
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
  const temp = join(parent, ".plan-" + randomBytes(16).toString("hex") + ".md")
  const handle = await open(
    temp,
    constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL | (constants.O_NOFOLLOW ?? 0),
    0o600,
  )
  try {
    try {
      await handle.writeFile(content, "utf8")
    } finally {
      await handle.close()
    }
    await rename(temp, target)
  } catch (error) {
    await rm(temp, { force: true })
    throw error
  }
}

/** `python: null` skips the interpreter; tests use it to exercise the portable writer. */
export async function writePlan(
  directory: string,
  raw: unknown,
  options: { python?: string | null } = {},
): Promise<string> {
  const { path, content } = planInput.parse(raw)
  const [, folder, name] = path.split("/")
  const python =
    options.python === undefined
      ? process.platform === "win32"
        ? null
        : systemPython
      : options.python
  if (python === null || !(await writeWithPython(python, directory, folder, name, content))) {
    await writePortable(directory, folder, name, content)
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
        await ctx.permission.assert({
          sessionID: call.sessionID,
          agent: call.agent,
          action: planTool,
          resources: [path],
        })
        return { content: await writePlan(ctx.location.directory, input) }
      },
    })
  })
  return () => registration.dispose()
}

import { spawn } from "node:child_process"
import { z } from "zod"
import type { Plugin } from "@opencode/plugin"

export const planTool = "omo_plan_write"
const planInput = z.object({
  path: z.string().regex(/^\.omo\/(plans|drafts)\/[a-zA-Z0-9][a-zA-Z0-9_-]{0,127}\.md$/),
  content: z.string().min(1).max(512_000),
}).strict()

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

export async function writePlan(directory: string, raw: unknown): Promise<string> {
  const { path, content } = planInput.parse(raw)
  const [, folder, name] = path.split("/")
  const proc = spawn("/usr/bin/python3", ["-IS", "-c", writeAt, folder, name], {
    cwd: directory, env: {}, stdio: ["pipe", "ignore", "pipe"], timeout: 10000,
  })
  let diagnostic = ""
  proc.stderr.setEncoding("utf8").on("data", chunk => { diagnostic += chunk })
  await new Promise<void>((resolve, reject) => {
    proc.once("error", reject)
    proc.once("close", code => code === 0 ? resolve() : reject(new Error("Plan write refused: " + diagnostic.trim())))
    proc.stdin.on("error", reject)
    proc.stdin.end(content, "utf8")
  })
  return path
}

export async function registerPlanWriter(ctx: Plugin.Context) {
  const registration = await ctx.tool.transform(editor => {
    if (editor.get(planTool)) throw new Error("Reserved tool already registered: " + planTool)
    editor.add({
      name: planTool, input: planInput, options: { codemode: false },
      description: "Save a complete Markdown plan or draft to .omo/plans/<slug>.md or .omo/drafts/<slug>.md.",
      async execute(input, call) {
        if (call.agent !== "prometheus") throw new Error("Only Prometheus can write a plan with this tool")
        const { path } = planInput.parse(input)
        await ctx.permission.assert({ sessionID: call.sessionID, agent: call.agent, action: planTool, resources: [path] })
        return { content: await writePlan(ctx.location.directory, input) }
      },
    })
  })
  return () => registration.dispose()
}

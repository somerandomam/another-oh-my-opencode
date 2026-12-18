import type { JobInfo } from "@opencode/client"
import type { Plugin } from "@opencode/plugin/tui"

type SubagentJob = Extract<JobInfo, { kind: "subagent" }>

export interface SidebarJob {
  id: string
  session: string
  status: JobInfo["status"]
  title: string
  time: number
  target?: { agent: string; sessionID: string }
}

function taskRow(job: SubagentJob): SidebarJob {
  const label = job.description || job.agent
  return {
    id: job.id,
    session: job.sessionID,
    status: job.status,
    title: label.replace(/[\x00-\x1f\x7f]/g, " ").trim(),
    time: job.time.completed ?? job.time.started,
    target: { agent: job.agent, sessionID: job.childSessionID },
  }
}

function sameSidebarJob(a: SidebarJob, b: SidebarJob): boolean {
  return (
    a.id === b.id &&
    a.session === b.session &&
    a.status === b.status &&
    a.title === b.title &&
    a.time === b.time &&
    a.target?.agent === b.target?.agent &&
    a.target?.sessionID === b.target?.sessionID
  )
}

export function sidebarTasks(ctx: Plugin.Context) {
  // The native list contains running jobs only. Keep recent subagent transitions in
  // TUI memory so a child job doesn't disappear the moment the host removes it.
  const [state, mutate] = ctx.storage.memory<{ events: SidebarJob[] }>("task-events", {
    initial: { events: [] },
  })
  const dispose = ctx.data.on("experimental.job.updated", ({ data: { info } }) => {
    if (info.kind !== "subagent") return
    const next = taskRow(info)
    const existing = state.events.find(t => t.id === next.id)
    if (existing && sameSidebarJob(existing, next)) return
    mutate(draft => {
      draft.events = [next, ...draft.events.filter(t => t.id !== next.id)].slice(0, 64)
    })
  })
  function list(session: string) {
    const rows = new Map<string, SidebarJob>()
    for (const job of ctx.data.job.list(session)) {
      if (job.kind === "subagent" && job.sessionID === session) rows.set(job.id, taskRow(job))
    }
    for (const event of state.events) {
      if (event.session === session) rows.set(event.id, event)
    }
    return [...rows.values()].sort(
      (a, b) => Number(b.status === "running") - Number(a.status === "running") || b.time - a.time,
    )
  }
  return { list, dispose }
}

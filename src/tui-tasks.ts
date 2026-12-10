import type { JobInfo } from "@opencode/client"
import type { Plugin } from "@opencode/plugin/tui"

function taskRow(job: JobInfo) {
  const label = job.kind === "subagent" ? job.description || job.agent : job.title || job.kind
  return {
    id: job.id,
    session: job.sessionID,
    status: job.status,
    title: label.replace(/[\x00-\x1f\x7f]/g, " ").trim(),
    time: job.time.completed ?? job.time.started,
    target:
      job.kind === "subagent" ? { agent: job.agent, sessionID: job.childSessionID } : undefined,
  }
}

export type SidebarJob = ReturnType<typeof taskRow>

export function sidebarTasks(ctx: Plugin.Context) {
  // The native list contains running jobs only. Keep recent transitions in TUI
  // memory so a job doesn't disappear the moment the host removes it.
  const [state, mutate] = ctx.storage.memory<{ events: SidebarJob[] }>("task-events-v2", {
    initial: { events: [] },
  })
  const dispose = ctx.data.on("experimental.job.updated", ({ data: { info } }) => {
    mutate(draft => {
      draft.events = [taskRow(info), ...draft.events.filter(t => t.id !== info.id)].slice(0, 64)
    })
  })
  function list(session: string) {
    const rows = new Map<string, SidebarJob>()
    for (const job of ctx.data.job.list(session)) {
      if (job.sessionID === session) rows.set(job.id, taskRow(job))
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

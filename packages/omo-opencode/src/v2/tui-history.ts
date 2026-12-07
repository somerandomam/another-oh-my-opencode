import type { JobInfo, SessionMessageInfo } from "@opencode/client"
import type { Plugin } from "@opencode/plugin/tui"
import type { SidebarJob } from "./tui-tasks"

interface Child {
  id: string
  agent: string
  title: string
  status: JobInfo["status"] | "history"
  time: number
}

/** OpenCode stores the conversations; only build a view of this parent's children. */
export function childHistory(sessions: Plugin.Context["data"]["session"], parent: string, messages: readonly SessionMessageInfo[], jobs: readonly SidebarJob[]) {
  const byID = new Map<string, Child>()
  function add(child: Child) {
    const previous = byID.get(child.id)
    if (!previous || child.time >= previous.time) byID.set(child.id, child)
  }
  for (const id of sessions.family(parent)) {
    const child = sessions.get(id)
    if (child?.parentID !== parent || !child.agent || child.fork || child.time.archived) continue
    const status = child.outcome === "succeeded" ? "completed" : child.outcome === "failed" ? "error"
      : child.outcome === "interrupted" ? "cancelled" : "history"
    add({ id, agent: child.agent, title: child.title || child.agent, time: child.time.updated, status })
  }
  // The visible family's cache need not contain every older child. A durable
  // completion notice also identifies its conversation, without parsing chat text.
  for (const m of messages) {
    if (m.type !== "synthetic" || m.metadata?.source !== "subagent") continue
    const { childID, agent, state } = m.metadata
    if (typeof childID !== "string" || typeof agent !== "string") continue
    const child = sessions.get(childID)
    if (child && (child.parentID !== parent || child.fork || child.time.archived)) continue
    const status = state === "completed" || state === "cancelled" || state === "error" ? state : "history"
    add({ id: childID, agent: child?.agent ?? agent, title: child?.title || m.description || agent, time: m.time.created, status })
  }
  for (const job of jobs) {
    if (job.session !== parent || !job.target) continue
    const { sessionID: id, agent } = job.target
    const item = { id, agent, title: job.title, time: job.time, status: job.status }
    const child = sessions.get(id)
    if (child && (child.parentID !== parent || child.fork || child.time.archived)) continue
    // A reused conversation can have several jobs. A live job wins over its previous turns.
    if (job.status === "running") byID.set(id, item)
    else if (byID.get(id)?.status !== "running") add(item)
  }
  return [...byID.values()].sort((a, b) => Number(b.status === "running") - Number(a.status === "running") || b.time - a.time)
}

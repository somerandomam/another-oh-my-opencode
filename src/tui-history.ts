import type { JobInfo } from "@opencode/client"
import type { SidebarJob } from "./tui-tasks"

// Only the fields this view reads, so it depends on the host's shapes no more than it must.
interface ChildSession {
  readonly parentID?: string
  readonly agent?: string
  readonly fork?: unknown
  readonly title?: string
  readonly outcome?: string
  readonly time: { readonly updated: number; readonly archived?: number }
}
interface SessionLookup {
  family(id: string): readonly string[]
  get(id: string): ChildSession | undefined
}
interface HistoryMessage {
  readonly type: string
  readonly metadata?: Readonly<Record<string, unknown>>
  readonly description?: string
  readonly time: { readonly created: number }
}

interface Child {
  id: string
  agent: string
  title: string
  status: JobInfo["status"] | "history"
  time: number
}

/**
 * Jobs and completion notices name a child by display name ("Multimodal Looker"), sessions by
 * id ("multimodal-looker"). Resolve either to one lower-case catalog id so a role is one row.
 */
export function agentKey(
  catalog: readonly { readonly id: string; readonly name?: string }[],
  label: string,
): string {
  const wanted = label.toLowerCase()
  const match =
    catalog.find(agent => agent.id.toLowerCase() === wanted) ??
    catalog.find(agent => agent.name?.toLowerCase() === wanted)
  return (match?.id ?? label).toLowerCase()
}

/** OpenCode stores the conversations; only build a view of this parent's children. */
export function childHistory(
  sessions: SessionLookup,
  parent: string,
  messages: readonly HistoryMessage[],
  jobs: readonly SidebarJob[],
) {
  const byID = new Map<string, Child>()
  function add(child: Child) {
    const previous = byID.get(child.id)
    if (!previous || child.time >= previous.time) byID.set(child.id, child)
  }
  for (const id of sessions.family(parent)) {
    const child = sessions.get(id)
    if (child?.parentID !== parent || !child.agent || child.fork || child.time.archived) continue
    const status =
      child.outcome === "succeeded"
        ? "completed"
        : child.outcome === "failed"
          ? "error"
          : child.outcome === "interrupted"
            ? "cancelled"
            : "history"
    add({
      id,
      agent: child.agent,
      title: child.title || child.agent,
      time: child.time.updated,
      status,
    })
  }
  // The visible family's cache need not contain every older child. A durable
  // completion notice also identifies its conversation, without parsing chat text.
  for (const m of messages) {
    if (m.type !== "synthetic" || m.metadata?.source !== "subagent") continue
    const { childID, agent, state } = m.metadata
    if (typeof childID !== "string" || typeof agent !== "string") continue
    const child = sessions.get(childID)
    if (child && (child.parentID !== parent || child.fork || child.time.archived)) continue
    const status =
      state === "completed" || state === "cancelled" || state === "error" ? state : "history"
    add({
      id: childID,
      agent: child?.agent ?? agent,
      title: child?.title || m.description || agent,
      time: m.time.created,
      status,
    })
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
  return [...byID.values()].sort(
    (a, b) => Number(b.status === "running") - Number(a.status === "running") || b.time - a.time,
  )
}

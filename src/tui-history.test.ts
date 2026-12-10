import { describe, expect, test } from "bun:test"
import { agentKey, childHistory } from "./tui-history"

const catalog = [
  { id: "multimodal-looker", name: "Multimodal Looker" },
  { id: "oracle", name: "Oracle" },
]

function lookup(
  sessions: Record<
    string,
    {
      parentID?: string
      agent?: string
      title?: string
      outcome?: string
      fork?: unknown
      time: { updated: number; archived?: number }
    }
  >,
) {
  return { family: () => Object.keys(sessions), get: (id: string) => sessions[id] }
}

describe("agentKey", () => {
  test("#given an id, a display name and an unknown label #when resolved #then each maps to one lower-case key", () => {
    expect(agentKey(catalog, "multimodal-looker")).toBe("multimodal-looker")
    expect(agentKey(catalog, "Multimodal Looker")).toBe("multimodal-looker")
    expect(agentKey(catalog, "Oracle")).toBe("oracle")
    expect(agentKey(catalog, "Custom Agent")).toBe("custom agent")
  })
})

describe("childHistory", () => {
  test("#given children of several parents #when the view is built #then only this parent's live children are listed", () => {
    // given
    const sessions = lookup({
      a: {
        parentID: "root",
        agent: "oracle",
        title: "Review",
        outcome: "succeeded",
        time: { updated: 5 },
      },
      b: { parentID: "other", agent: "oracle", time: { updated: 6 } },
      c: { parentID: "root", agent: "explore", time: { updated: 7, archived: 8 } },
      d: { parentID: "root", agent: "explore", fork: {}, time: { updated: 9 } },
    })

    // when
    const children = childHistory(sessions, "root", [], [])

    // then
    expect(children).toEqual([
      { id: "a", agent: "oracle", title: "Review", time: 5, status: "completed" },
    ])
  })

  test("#given a completion notice for a child outside the cache #when the view is built #then the notice supplies the child", () => {
    // given
    const messages = [
      {
        type: "synthetic",
        metadata: { source: "subagent", childID: "old", agent: "Oracle", state: "error" },
        description: "Check auth",
        time: { created: 3 },
      },
      {
        type: "synthetic",
        metadata: { source: "other", childID: "x", agent: "y" },
        time: { created: 4 },
      },
      { type: "assistant", time: { created: 5 } },
    ]

    // when
    const children = childHistory(lookup({}), "root", messages, [])

    // then
    expect(children).toEqual([
      { id: "old", agent: "Oracle", title: "Check auth", time: 3, status: "error" },
    ])
  })

  test("#given a finished child that is running again #when the view is built #then the running job wins and sorts first", () => {
    // given
    const sessions = lookup({
      a: {
        parentID: "root",
        agent: "oracle",
        title: "Review",
        outcome: "succeeded",
        time: { updated: 50 },
      },
      z: {
        parentID: "root",
        agent: "explore",
        title: "Search",
        outcome: "succeeded",
        time: { updated: 90 },
      },
    })
    const jobs = [
      {
        id: "job1",
        session: "root",
        status: "running" as const,
        title: "Review again",
        time: 10,
        target: { agent: "Oracle", sessionID: "a" },
      },
    ]

    // when
    const children = childHistory(sessions, "root", [], jobs)

    // then
    expect(children.map(child => [child.id, child.status, child.title])).toEqual([
      ["a", "running", "Review again"],
      ["z", "completed", "Search"],
    ])
  })
})

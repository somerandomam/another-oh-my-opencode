import { describe, expect, test } from "bun:test"
import type { JobInfo } from "@opencode/client"
import { type SidebarJob, sidebarTasks } from "./tui-tasks"

function makeTaskHarness(live: JobInfo[] = []) {
  let mutations = 0
  let handler: ((event: { data: { info: JobInfo } }) => void) | undefined
  const store: { events: SidebarJob[] } = { events: [] }
  const ctx = {
    storage: {
      memory: () =>
        [
          store,
          (fn: (draft: typeof store) => void) => {
            mutations++
            fn(store)
          },
        ] as const,
    },
    data: {
      on: (type: string, fn: NonNullable<typeof handler>) => {
        if (type === "experimental.job.updated") handler = fn
        return () => {
          handler = undefined
        }
      },
      job: {
        list: () => live,
      },
    },
  }
  const tasks = Reflect.apply(sidebarTasks, undefined, [ctx]) as ReturnType<typeof sidebarTasks>
  return {
    tasks,
    store,
    emit: (info: JobInfo) => handler?.({ data: { info } }),
    getMutations: () => mutations,
  }
}

describe("sidebarTasks", () => {
  test("#given shell, codemode, image and video job events #when over 64 non-subagent updates arrive #then subagent history is untouched and no store mutations fire", () => {
    // given
    const harness = makeTaskHarness([
      {
        kind: "shell",
        id: "sh_live",
        sessionID: "ses_root",
        status: "running",
        time: { started: 10 },
        shellID: "pty_1",
        command: "bun test",
      },
    ])
    harness.emit({
      kind: "subagent",
      id: "sub_1",
      sessionID: "ses_root",
      childSessionID: "ses_child_1",
      agent: "oracle",
      description: "Audit\narchitecture",
      status: "completed",
      time: { started: 1, completed: 5 },
    })
    expect(harness.getMutations()).toBe(1)

    // when
    for (let i = 0; i < 80; i++) {
      harness.emit({
        kind: "codemode",
        id: `cm_${i}`,
        sessionID: "ses_root",
        status: "completed",
        time: { started: 10 + i, completed: 11 + i },
      })
      harness.emit({
        kind: "image",
        id: `img_${i}`,
        sessionID: "ses_root",
        status: "running",
        time: { started: 10 + i },
        path: "/tmp/out.png",
        model: "openai/gpt-image",
      })
      harness.emit({
        kind: "video",
        id: `vid_${i}`,
        sessionID: "ses_root",
        status: "running",
        time: { started: 10 + i },
        path: "/tmp/out.mp4",
      })
    }

    // then
    expect(harness.getMutations()).toBe(1)
    expect(harness.tasks.list("ses_root")).toEqual([
      {
        id: "sub_1",
        session: "ses_root",
        status: "completed",
        title: "Audit architecture",
        time: 5,
        target: { agent: "oracle", sessionID: "ses_child_1" },
      },
    ])
  })

  test("#given repeated JobProgress updates on a running subagent #when sidebar fields are unchanged #then redundant mutations are skipped until completion", () => {
    // given
    const harness = makeTaskHarness()
    const baseJob: Extract<JobInfo, { kind: "subagent" }> = {
      kind: "subagent",
      id: "sub_2",
      sessionID: "ses_root",
      childSessionID: "ses_child_2",
      agent: "sisyphus-junior",
      description: "Implement fix",
      status: "running",
      time: { started: 100 },
    }

    // when
    harness.emit(baseJob)
    harness.emit({ ...baseJob, progress: { message: "step 1" } })
    harness.emit({ ...baseJob, progress: { message: "step 2", progress: 50, total: 100 } })
    expect(harness.getMutations()).toBe(1)

    harness.emit({
      ...baseJob,
      status: "completed",
      time: { started: 100, completed: 250 },
    })

    // then
    expect(harness.getMutations()).toBe(2)
    expect(harness.tasks.list("ses_root")[0]?.status).toBe("completed")
    expect(harness.tasks.list("ses_root")[0]?.time).toBe(250)
  })
})

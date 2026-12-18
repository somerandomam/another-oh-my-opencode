import { describe, expect, test } from "bun:test"
import { Agent } from "@opencode/plugin"
import { readOnlyExtras, registerAgents } from "./agents"
import type { AgentEditor } from "@opencode/plugin/promise/agent"

async function registeredLookerDescription(version: string): Promise<string | undefined> {
  let description: string | undefined
  const noopRegistration = { dispose: async () => {} }
  const ctx = {
    app: { version },
    options: {},
    agent: {
      transform: async (
        callback: (editor: Pick<AgentEditor, "get" | "update" | "default">) => void,
      ) => {
        callback({
          get: () => undefined,
          update: (id, change) => {
            if (id !== "multimodal-looker") return
            const agent: NonNullable<ReturnType<AgentEditor["get"]>> = {
              id: Agent.ID.make(id),
              name: Agent.Name.make(id),
              mode: "all",
              hidden: false,
              request: { settings: {}, headers: {}, body: {} },
              permissions: [],
            }
            change(agent)
            description = agent.description
          },
          default: () => {},
        })
        return noopRegistration
      },
    },
    permission: { hook: async () => noopRegistration },
    tool: { hook: async () => noopRegistration },
    session: { hook: async () => noopRegistration },
  }
  const cleanup = await Reflect.apply(registerAgents, undefined, [ctx])
  await cleanup()
  return description
}

describe("readOnlyExtras", () => {
  test("#given the readOnlyTools option #when it mixes valid names with junk #then only distinct tool names remain", () => {
    // given
    const options = {
      readOnlyTools: ["docs_search", " docs_search ", "codegraph_*", "*", "", 7, null],
    }

    // when
    const extras = readOnlyExtras(options)

    // then
    expect(extras).toEqual(["docs_search", "codegraph_*"])
  })

  test("#given no option or a non-list value #when extras are read #then the allowlist is not extended", () => {
    expect(readOnlyExtras({})).toEqual([])
    expect(readOnlyExtras({ readOnlyTools: "docs_search" })).toEqual([])
  })
})

describe("registerAgents", () => {
  test("only hosts with native audio/video reads advertise them for multimodal-looker", async () => {
    const old = await registeredLookerDescription("2.4.5")
    expect(old).toMatch(/images/i)
    expect(old).not.toMatch(/audio|video/i)
    const current = await registeredLookerDescription("2.4.6")
    expect(current).toMatch(/audio/i)
    expect(current).toMatch(/video/i)
    const latest = await registeredLookerDescription("2.5.1")
    expect(latest).toMatch(/audio/i)
    expect(latest).toMatch(/video/i)
  })
})

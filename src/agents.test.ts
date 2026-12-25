import { describe, expect, test } from "bun:test"
import { Agent } from "@opencode/plugin"
import { readOnlyExtras, registerAgents } from "./agents"
import type { AgentEditor } from "@opencode/plugin/promise/agent"

type RegisteredAgent = NonNullable<ReturnType<AgentEditor["get"]>>

async function registeredAgents(version: string): Promise<Map<string, RegisteredAgent>> {
  const catalog = new Map<string, RegisteredAgent>()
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
            const agent: RegisteredAgent = {
              id: Agent.ID.make(id),
              name: Agent.Name.make(id),
              mode: "all",
              hidden: false,
              request: { settings: {}, headers: {}, body: {} },
              permissions: [],
            }
            change(agent)
            catalog.set(id, agent)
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
  return catalog
}

async function registeredLookerDescription(version: string): Promise<string | undefined> {
  return (await registeredAgents(version)).get("multimodal-looker")?.description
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
    const current264 = await registeredLookerDescription("2.6.4")
    expect(current264).toMatch(/audio/i)
    expect(current264).toMatch(/video/i)
    const current267 = await registeredLookerDescription("2.6.7")
    expect(current267).toMatch(/audio/i)
    expect(current267).toMatch(/video/i)
  })

  test("#given OpenCode 2.6+ cross-session tools #when agents are registered #then sisyphus-junior denies subagent and cross-session delegation while primary sisyphus keeps host defaults", async () => {
    // given / when
    const catalog = await registeredAgents("2.6.7")
    const junior = catalog.get("sisyphus-junior")
    const sisyphus = catalog.get("sisyphus")

    // then
    expect(junior?.permissions).toEqual([
      { action: "subagent", resource: "*", effect: "deny" },
      { action: "opencode_session_create", resource: "*", effect: "deny" },
      { action: "opencode_session_prompt", resource: "*", effect: "deny" },
    ])
    expect(sisyphus?.permissions).toEqual([])
  })
})

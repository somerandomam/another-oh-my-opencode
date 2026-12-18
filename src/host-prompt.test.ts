import { describe, expect, test } from "bun:test"
import { changesFiles, eligibleChildren, marker, registerRolePrompts } from "./host-prompt"

const catalog = [
  { id: "sisyphus", hidden: false, mode: "primary" },
  { id: "sisyphus-junior", hidden: false, mode: "subagent" },
  { id: "oracle", hidden: false, mode: "subagent" },
  { id: "explore", hidden: false, mode: "subagent" },
  { id: "summary", hidden: true, mode: "subagent" },
]

describe("eligibleChildren", () => {
  test("#given a description that lists children #when one is absent #then only the advertised ones are eligible", () => {
    // given
    const description =
      "Spawns an agent.\n\nAvailable subagents:\n- oracle: Read-only advisor.\n- unknown: Not in the catalog."

    // when
    const children = eligibleChildren(description, catalog)

    // then
    expect(children).toEqual(["oracle"])
  })

  test("#given the description the host leaves when no child is eligible #when children are resolved #then the catalog does not widen the result", () => {
    // given
    const descriptions = [
      "Spawns an agent in a child session to work on the specified task.",
      "Spawns an agent.\n\nAvailable subagents: none",
      "Ask the oracle or explore the code yourself.",
    ]

    for (const description of descriptions) {
      // when
      const children = eligibleChildren(description, catalog)

      // then
      expect(children).toEqual([])
    }
  })

  test("#given list items with other bullet or emphasis markup #when children are resolved #then the IDs heading an item are eligible", () => {
    // given
    const description =
      "Agents you may call:\n* **oracle** - Read-only advisor.\n1. `explore` (fast search)\n- primary sisyphus is listed second: not a head\n- summary: hidden in the catalog"

    // when
    const children = eligibleChildren(description, catalog)

    // then
    expect(children).toEqual(["oracle", "explore"])
  })

  test("#given an ID that is the prefix of another #when only the longer one is listed #then the shorter one is not eligible", () => {
    // given
    const prefixed = [{ id: "sisyphus", hidden: false, mode: "all" }, ...catalog.slice(1)]

    // when
    const children = eligibleChildren(
      "Available subagents:\n- sisyphus-junior: Focused executor.",
      prefixed,
    )

    // then
    expect(children).toEqual(["sisyphus-junior"])
  })

  test("#given a request without the subagent tool #when children are resolved #then none are eligible", () => {
    // when
    const children = eligibleChildren(undefined, catalog)

    // then
    expect(children).toEqual([])
  })
})

describe("changesFiles", () => {
  const allow = { action: "*", resource: "*", effect: "allow" }
  const deny = { action: "*", resource: "*", effect: "deny" }

  test("#given a general-purpose agent #when its rules are read #then it can change files", () => {
    expect(changesFiles([allow])).toBe(true)
    expect(changesFiles([])).toBe(true)
    expect(changesFiles(undefined)).toBe(true)
  })

  test("#given a closed role with a blanket deny and an allowlist of read tools #when its rules are read #then it cannot change files", () => {
    expect(
      changesFiles([
        allow,
        deny,
        { action: "read", resource: "*", effect: "allow" },
        { action: "grep", resource: "*", effect: "allow" },
      ]),
    ).toBe(false)
  })

  test("#given an agent whose edit action is denied by name or by pattern #when its rules are read #then it cannot change files", () => {
    expect(changesFiles([allow, { action: "edit", resource: "*", effect: "deny" }])).toBe(false)
    expect(changesFiles([allow, { action: "ed*", resource: "*", effect: "deny" }])).toBe(false)
  })

  test("#given a deny that a later rule lifts #when its rules are read #then it can change files", () => {
    expect(changesFiles([deny, { action: "edit", resource: "*", effect: "allow" }])).toBe(true)
  })

  test("#given edits denied for some paths only #when its rules are read #then it can change files", () => {
    expect(changesFiles([allow, { action: "edit", resource: "secrets/**", effect: "deny" }])).toBe(
      true,
    )
  })

  test("#given a deny for another action #when its rules are read #then it can change files", () => {
    expect(changesFiles([allow, { action: "subagent", resource: "*", effect: "deny" }])).toBe(true)
  })
})

describe("registerRolePrompts", () => {
  test("#given a role request carrying the OmO marker #when context hook runs #then agent and skill catalogs are fetched concurrently", async () => {
    // given
    const events: string[] = []
    const agentGate = Promise.withResolvers<void>()
    const skillGate = Promise.withResolvers<void>()
    let contextHook:
      | ((request: {
          agent: string
          model: { providerID: string; id: string }
          system: { text: string }[]
          tools: Record<string, { description: string }>
        }) => Promise<void>)
      | undefined
    const noopRegistration = { dispose: async () => {} }
    const ctx = {
      location: { directory: "/proj" },
      agent: {
        list: async () => {
          events.push("agent:start")
          await agentGate.promise
          events.push("agent:end")
          return {
            data: [{ id: "oracle", hidden: false, mode: "subagent", system: marker("oracle") }],
          }
        },
      },
      skill: {
        list: async () => {
          events.push("skill:start")
          await skillGate.promise
          events.push("skill:end")
          return { data: [] }
        },
      },
      permission: { hook: async () => noopRegistration },
      tool: { hook: async () => noopRegistration },
      session: {
        hook: async (name: string, fn: NonNullable<typeof contextHook>) => {
          if (name === "context") contextHook = fn
          return noopRegistration
        },
      },
    }
    const dispose = await Reflect.apply(registerRolePrompts, undefined, [ctx, ["read"], true])

    try {
      // when
      const request = {
        agent: "oracle",
        model: { providerID: "openai", id: "gpt-6.3-astra" },
        system: [{ text: marker("oracle") }],
        tools: { read: { description: "Read file" } },
      }
      const pending = contextHook?.(request)
      await Promise.resolve()

      // then
      expect(events).toEqual(["agent:start", "skill:start"])
      agentGate.resolve()
      skillGate.resolve()
      await pending
      expect(request.system[0]?.text).not.toContain(marker("oracle"))
    } finally {
      await dispose()
    }
  })

  test("#given an overridden agent prompt that still mentions the OmO marker #when parallel skill.list rejects #then context hook leaves the prompt untouched without throwing", async () => {
    // given
    let contextHook:
      | ((request: {
          agent: string
          model: { providerID: string; id: string }
          system: { text: string }[]
          tools: Record<string, { description: string }>
        }) => Promise<void>)
      | undefined
    const noopRegistration = { dispose: async () => {} }
    const overriddenSystem = "Custom user prompt referencing " + marker("oracle")
    const ctx = {
      location: { directory: "/proj" },
      agent: {
        list: async () => ({
          data: [{ id: "oracle", hidden: false, mode: "subagent", system: overriddenSystem }],
        }),
      },
      skill: {
        list: async () => {
          throw new Error("broken skill directory")
        },
      },
      permission: { hook: async () => noopRegistration },
      tool: { hook: async () => noopRegistration },
      session: {
        hook: async (name: string, fn: NonNullable<typeof contextHook>) => {
          if (name === "context") contextHook = fn
          return noopRegistration
        },
      },
    }
    const dispose = await Reflect.apply(registerRolePrompts, undefined, [ctx, ["read"], true])

    try {
      // when
      const request = {
        agent: "oracle",
        model: { providerID: "openai", id: "gpt-6.3-astra" },
        system: [{ text: overriddenSystem }],
        tools: { read: { description: "Read file" } },
      }
      await contextHook?.(request)

      // then
      expect(request.system[0]?.text).toBe(overriddenSystem)
    } finally {
      await dispose()
    }
  })

  test("#given a non-overridden OmO role prompt #when parallel skill.list rejects #then context hook propagates the skill catalog error", async () => {
    // given
    let contextHook:
      | ((request: {
          agent: string
          model: { providerID: string; id: string }
          system: { text: string }[]
          tools: Record<string, { description: string }>
        }) => Promise<void>)
      | undefined
    const noopRegistration = { dispose: async () => {} }
    const ctx = {
      location: { directory: "/proj" },
      agent: {
        list: async () => ({
          data: [{ id: "oracle", hidden: false, mode: "subagent", system: marker("oracle") }],
        }),
      },
      skill: {
        list: async () => {
          throw new Error("broken skill directory")
        },
      },
      permission: { hook: async () => noopRegistration },
      tool: { hook: async () => noopRegistration },
      session: {
        hook: async (name: string, fn: NonNullable<typeof contextHook>) => {
          if (name === "context") contextHook = fn
          return noopRegistration
        },
      },
    }
    const dispose = await Reflect.apply(registerRolePrompts, undefined, [ctx, ["read"], true])

    try {
      // when
      const request = {
        agent: "oracle",
        model: { providerID: "openai", id: "gpt-6.3-astra" },
        system: [{ text: marker("oracle") }],
        tools: { read: { description: "Read file" } },
      }

      // then
      await expect(contextHook?.(request)).rejects.toThrow("broken skill directory")
    } finally {
      await dispose()
    }
  })
})

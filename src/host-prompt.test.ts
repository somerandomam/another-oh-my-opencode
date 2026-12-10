import { describe, expect, test } from "bun:test"
import { changesFiles, eligibleChildren } from "./host-prompt"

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

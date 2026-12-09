import { describe, expect, test } from "bun:test"
import { readOnlyExtras } from "./agents"

describe("readOnlyExtras", () => {
  test("#given the readOnlyTools option #when it mixes valid names with junk #then only distinct tool names remain", () => {
    // given
    const options = { readOnlyTools: ["docs_search", " docs_search ", "codegraph_*", "*", "", 7, null] }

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

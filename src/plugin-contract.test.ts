import { describe, expect, it } from "bun:test"

/**
 * Plugin contract: the server entry default-exports a definition the host can load,
 * `Plugin.define({ id: "oh-my-openagent", setup })`. Only the shape is asserted here.
 */

const ENTRY = "./index"

describe("plugin contract", () => {
  it("index.ts exports a default plugin definition with id 'oh-my-openagent'", async () => {
    const mod = (await import(ENTRY)) as { default: unknown }
    const def = mod.default as { id?: string; setup?: unknown } | null
    expect(def).toBeDefined()
    expect(def?.id).toBe("oh-my-openagent")
    expect(typeof def?.setup).toBe("function")
  })

  it("plugin definition carries no server or tui keys", async () => {
    const mod = (await import(ENTRY)) as { default: unknown }
    const def = mod.default as Record<string, unknown> | null
    expect(def?.server).toBeUndefined()
    expect(def?.tui).toBeUndefined()
  })
})

import { afterEach, describe, expect, spyOn, test } from "bun:test"
import { chmod, mkdir, mkdtemp, rm, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import {
  defaultAgent,
  parsePresetConfig,
  PresetRejection,
  presetSwitch,
  readApplied,
  readPresetConfig,
  sameApplied,
  sameModel,
  registerPresets,
  selectable,
} from "./presets"
import type { Applied, ModelRef } from "./presets"
import { registerPresetCleanup } from "./preset-cleanup"
import { presetRequestID } from "./preset-request-id"

const gpt = { providerID: "openai", id: "gpt" }
const claude = { providerID: "anthropic", id: "claude", variant: "high" }
const other = { providerID: "local", id: "hand-picked" }
const models = { sisyphus: claude, oracle: gpt }

describe("parsePresetConfig", () => {
  test("#given a presets file #when model strings carry a variant and a nested id #then they become model refs", () => {
    // given
    const source = JSON.stringify({
      sourcePreset: "ignored",
      agentsByPreset: {
        fast: {
          sisyphus: { model: "openai/gpt#high" },
          oracle: { model: "openrouter/anthropic/claude" },
        },
      },
    })

    // when
    const presets = parsePresetConfig(source)

    // then
    expect(presets).toEqual({
      fast: {
        sisyphus: { providerID: "openai", id: "gpt", variant: "high" },
        oracle: { providerID: "openrouter", id: "anthropic/claude" },
      },
    })
  })

  test("#given broken input #when it is parsed #then the user gets a rejection, not an internal failure", () => {
    for (const source of [
      "{",
      JSON.stringify({ presets: {} }),
      JSON.stringify({ agentsByPreset: { fast: { sisyphus: { model: "no-provider" } } } }),
    ]) {
      // when
      const parse = () => parsePresetConfig(source)

      // then
      expect(parse).toThrow(PresetRejection)
    }
  })
})

describe("sameModel", () => {
  test("#given the host's default variant #when compared with an unset variant #then they are the same model", () => {
    expect(sameModel({ ...gpt, variant: "default" }, gpt)).toBe(true)
    expect(sameModel({ ...gpt, variant: "high" }, gpt)).toBe(false)
    expect(sameModel(undefined, gpt)).toBe(false)
  })

  test("#given a model without a variant #when it is prepared for switching #then the host's default variant is named explicitly", () => {
    // A client that merges the selected model into the previous one would otherwise keep the old variant.
    expect(selectable(gpt)).toEqual({ ...gpt, variant: "default" })
    expect(selectable({ ...gpt, variant: "default" })).toEqual({ ...gpt, variant: "default" })
    expect(selectable(claude)).toEqual(claude)
  })
})

describe("presetSwitch", () => {
  const record = (roles: Applied["roles"], last: Applied["last"]): Applied => ({
    name: "fast",
    stamp: "s1",
    roles,
    ...(last ? { last } : {}),
  })
  const decide = (
    agent: string | undefined,
    current: ModelRef | undefined,
    applied: Applied | undefined,
    stamp = "s1",
  ) => presetSwitch({ preset: "fast", stamp, agent, models, current, applied })

  test("#given a session the preset has not touched #when its model differs #then the preset model is applied and recorded for the role", () => {
    // when
    const decision = decide("sisyphus", gpt, undefined)

    // then
    expect(decision).toEqual({
      model: claude,
      switch: true,
      applied: {
        name: "fast",
        stamp: "s1",
        roles: { sisyphus: { preset: claude, model: claude } },
        last: { agent: "sisyphus", model: claude },
      },
    })
  })

  test("#given a session already on the preset model #when it is first seen #then it is recorded without a switch", () => {
    // when
    const decision = decide("sisyphus", claude, undefined)

    // then
    expect(decision?.switch).toBe(false)
    expect(decision?.applied.roles.sisyphus).toEqual({ preset: claude, model: claude })
  })

  test("#given the preset was applied for this role #when the user picks another model #then the choice is kept and remembered for the role", () => {
    // given
    const applied = record(
      { sisyphus: { preset: claude, model: claude } },
      { agent: "sisyphus", model: claude },
    )

    // when
    const decision = decide("sisyphus", gpt, applied)

    // then
    expect(decision?.switch).toBe(false)
    expect(decision?.model).toEqual(gpt)
    expect(decision?.applied.roles.sisyphus).toEqual({ preset: claude, model: gpt })
  })

  test("#given the preset was applied for one role #when the session switches to a role not seen yet #then that role's model is applied and the first role is remembered", () => {
    // given
    const applied = record(
      { sisyphus: { preset: claude, model: other } },
      { agent: "sisyphus", model: other },
    )

    // when
    const decision = decide("oracle", other, applied)

    // then
    expect(decision?.model).toEqual(gpt)
    expect(decision?.switch).toBe(true)
    expect(decision?.applied.roles).toEqual({
      sisyphus: { preset: claude, model: other },
      oracle: { preset: gpt, model: gpt },
    })
    expect(decision?.applied.last).toEqual({ agent: "oracle", model: gpt })
  })

  test("#given a hand-picked model for a role #when the session returns to it and the client already selected that model #then the preset is not applied again", () => {
    // given
    const applied = record(
      { sisyphus: { preset: claude, model: other }, oracle: { preset: gpt, model: gpt } },
      { agent: "oracle", model: gpt },
    )

    // when
    const decision = decide("sisyphus", other, applied)

    // then
    expect(decision?.switch).toBe(false)
    expect(decision?.model).toEqual(other)
  })

  test("#given a client that keeps no model per role #when the session returns to a role with the other role's model #then the role gets back the model it last ran with", () => {
    // given
    const handPicked = record(
      { sisyphus: { preset: claude, model: other }, oracle: { preset: gpt, model: gpt } },
      { agent: "oracle", model: gpt },
    )
    const untouched = record(
      { sisyphus: { preset: claude, model: claude }, oracle: { preset: gpt, model: gpt } },
      { agent: "oracle", model: gpt },
    )

    // when
    const kept = decide("sisyphus", gpt, handPicked)
    const preset = decide("sisyphus", gpt, untouched)

    // then
    expect(kept).toMatchObject({ model: other, switch: true })
    expect(preset).toMatchObject({ model: claude, switch: true })
  })

  test("#given a model chosen for the returning role that differs from the other role's #when the session prompts #then it is kept", () => {
    // given
    const applied = record(
      { sisyphus: { preset: claude, model: claude }, oracle: { preset: gpt, model: gpt } },
      { agent: "oracle", model: gpt },
    )

    // when
    const decision = decide("sisyphus", other, applied)

    // then
    expect(decision).toMatchObject({ model: other, switch: false })
  })

  test("#given a client that announced its own model for a new role after a model with a variant #when the preset replaces it #then that model is announced again with its default variant", () => {
    // given
    const afterVariant = record(
      { sisyphus: { preset: claude, model: claude } },
      { agent: "sisyphus", model: claude },
    )
    const afterPlain = record(
      { sisyphus: { preset: claude, model: other } },
      { agent: "sisyphus", model: other },
    )

    // when
    const merged = decide("oracle", other, afterVariant)
    const named = decide("oracle", { ...other, variant: "low" }, afterVariant)
    const untouched = decide("oracle", claude, afterVariant)
    const plain = decide("oracle", gpt, afterPlain)

    // then
    expect(merged).toMatchObject({ model: gpt, switch: true, confirm: other })
    expect(named?.confirm).toBeUndefined()
    expect(untouched?.confirm).toBeUndefined()
    expect(plain?.confirm).toBeUndefined()
  })

  test("#given another preset or a remapped model #when the session prompts #then the preset is applied again", () => {
    // given
    const applied = record(
      { sisyphus: { preset: claude, model: claude } },
      { agent: "sisyphus", model: claude },
    )

    // when
    const renamed = presetSwitch({
      preset: "slow",
      stamp: "s1",
      agent: "sisyphus",
      models,
      current: gpt,
      applied,
    })
    const remapped = presetSwitch({
      preset: "fast",
      stamp: "s1",
      agent: "sisyphus",
      models: { sisyphus: gpt },
      current: claude,
      applied,
    })

    // then
    expect(renamed).toMatchObject({ model: claude, switch: true })
    expect(renamed?.applied.name).toBe("slow")
    expect(remapped).toMatchObject({ model: gpt, switch: true })
  })

  test("#given hand-picked models after a preset #when the same preset is selected again #then every role starts over with the preset model", () => {
    // given
    const applied = record(
      { sisyphus: { preset: claude, model: other }, oracle: { preset: gpt, model: other } },
      { agent: "sisyphus", model: other },
    )

    // when
    const reselected = decide("sisyphus", other, applied, "s2")

    // then
    expect(reselected).toMatchObject({ model: claude, switch: true })
    expect(reselected?.applied).toEqual({
      name: "fast",
      stamp: "s2",
      roles: { sisyphus: { preset: claude, model: claude } },
      last: { agent: "sisyphus", model: claude },
    })
  })

  test("#given a record stored before roles were tracked #when the session prompts #then a hand-picked model is still kept", () => {
    // given
    const stamped = readApplied({ name: "fast", agent: "sisyphus", model: claude, stamp: "s1" })
    const unstamped = readApplied({ name: "fast", agent: "sisyphus", model: claude })

    // when
    const afterStamped = decide("sisyphus", gpt, stamped)
    const afterUnstamped = presetSwitch({
      preset: "fast",
      stamp: undefined,
      agent: "sisyphus",
      models,
      current: gpt,
      applied: unstamped,
    })

    // then
    expect(afterStamped).toMatchObject({ model: gpt, switch: false })
    expect(afterUnstamped).toMatchObject({ model: gpt, switch: false })
    expect(readApplied({ name: "fast" })).toBeUndefined()
  })

  test("#given a role the preset does not map #when the session prompts #then its model is left alone and the visit is recorded", () => {
    // given
    const before = record(
      { sisyphus: { preset: claude, model: claude } },
      { agent: "sisyphus", model: claude },
    )

    // when
    const decision = decide("atlas", gpt, before)

    // then
    expect(decision).toMatchObject({ model: gpt, switch: false })
    expect(decision?.confirm).toBeUndefined()
    expect(decision?.applied.roles).toEqual({ sisyphus: { preset: claude, model: claude } })
    expect(decision?.applied.last).toEqual({ agent: "atlas", model: gpt })
  })

  test("#given a hand-picked model for a mapped role #when the session visits an unmapped role with another model and returns #then the mapped role gets its pick back", () => {
    // given
    const picked = decide(
      "sisyphus",
      other,
      record({ sisyphus: { preset: claude, model: claude } }, { agent: "sisyphus", model: claude }),
    )
    const visit = decide("atlas", gpt, picked?.applied)

    // when
    const back = decide("sisyphus", gpt, visit?.applied)
    const again = decide("sisyphus", other, back?.applied)

    // then
    expect(back).toMatchObject({ model: other, switch: true })
    expect(again).toMatchObject({ model: other, switch: false })
  })

  test("#given a mapped role on its preset model #when the session visits an unmapped role with another model and returns #then the preset model is restored", () => {
    // given
    const visit = decide(
      "atlas",
      gpt,
      record({ sisyphus: { preset: claude, model: claude } }, { agent: "sisyphus", model: claude }),
    )

    // when
    const back = decide("sisyphus", gpt, visit?.applied)

    // then
    expect(back).toMatchObject({ model: claude, switch: true })
  })

  test("#given nothing to act on #when the session prompts #then no decision is made", () => {
    expect(decide("atlas", undefined, undefined)).toBeUndefined()
    expect(decide(undefined, gpt, undefined)).toBeUndefined()
  })
})

describe("defaultAgent", () => {
  test("#given the host's agent list #when the session names no agent #then the first entry is the agent the host runs", () => {
    // given
    const listed = [
      { id: "sisyphus", mode: "primary", hidden: false },
      { id: "build", mode: "primary", hidden: false },
      { id: "oracle", mode: "subagent", hidden: false },
    ]

    // then
    expect(defaultAgent(listed)).toBe("sisyphus")
  })

  test("#given a list the host did not head with a default #when the session names no agent #then there is no agent to apply a preset for", () => {
    expect(
      defaultAgent([
        { id: "oracle", mode: "subagent", hidden: false },
        { id: "sisyphus", mode: "primary", hidden: false },
      ]),
    ).toBeUndefined()
    expect(defaultAgent([{ id: "summary", mode: "primary", hidden: true }])).toBeUndefined()
    expect(defaultAgent([])).toBeUndefined()
  })
})

describe("readPresetConfig", () => {
  const folders: string[] = []
  const folder = async () => {
    const created = await mkdtemp(join(tmpdir(), "omo-presets-"))
    folders.push(created)
    return created
  }
  afterEach(async () => {
    for (const created of folders.splice(0)) await rm(created, { recursive: true, force: true })
  })

  test("#given no presets file #when it is read #then there are no presets", async () => {
    expect(await readPresetConfig(join(await folder(), "omo-model-presets.json"))).toEqual({})
  })

  test("#given a presets file #when it is read #then its presets are returned", async () => {
    // given
    const path = join(await folder(), "omo-model-presets.json")
    await writeFile(
      path,
      JSON.stringify({ agentsByPreset: { fast: { sisyphus: { model: "openai/gpt#high" } } } }),
    )

    // then
    expect(await readPresetConfig(path)).toEqual({
      fast: { sisyphus: { providerID: "openai", id: "gpt", variant: "high" } },
    })
  })

  test("#given something at the path that cannot be read as a file #when it is read #then the user gets a rejection, not an internal failure", async () => {
    // given
    const path = join(await folder(), "omo-model-presets.json")
    await mkdir(path)

    // then
    await expect(readPresetConfig(path)).rejects.toBeInstanceOf(PresetRejection)
  })

  // Read permission is not enforced for a superuser, and Windows has no such mode bit.
  test.skipIf(process.platform === "win32" || process.getuid?.() === 0)(
    "#given a presets file without read permission #when it is read #then the user gets a rejection, not an internal failure",
    async () => {
      // given
      const path = join(await folder(), "omo-model-presets.json")
      await writeFile(path, "{}")
      await chmod(path, 0o000)

      // then
      await expect(readPresetConfig(path)).rejects.toBeInstanceOf(PresetRejection)
    },
  )
})

describe("sameApplied", () => {
  test("#given a stored record #when the next record differs only by the host's default variant #then it is not written again", () => {
    // given
    const stored: Applied = {
      name: "fast",
      stamp: "s1",
      roles: { sisyphus: { preset: claude, model: gpt } },
      last: { agent: "sisyphus", model: gpt },
    }
    const next: Applied = {
      name: "fast",
      stamp: "s1",
      roles: { sisyphus: { preset: claude, model: { ...gpt, variant: "default" } } },
      last: { agent: "sisyphus", model: { ...gpt, variant: "default" } },
    }

    // then
    expect(sameApplied(stored, next)).toBe(true)
    expect(sameApplied(stored, { ...next, last: { agent: "oracle", model: gpt } })).toBe(false)
    expect(
      sameApplied(stored, {
        ...next,
        roles: { ...next.roles, oracle: { preset: gpt, model: gpt } },
      }),
    ).toBe(false)
    expect(sameApplied(undefined, next)).toBe(false)
  })
})

describe("preset request receipts", () => {
  type Method = "apply" | "clear" | "outcome" | "list"
  type State = {
    selected: string | null
    revision?: number
    stamp?: string
    outcome?: { result: string; message?: string }
  }
  type Handler = (
    input: { sessionID: string; name: string; request?: string },
    call: { error: (code: string, message: string) => never },
  ) => Promise<State>
  const folders: string[] = []
  afterEach(async () => {
    for (const folder of folders.splice(0)) await rm(folder, { recursive: true, force: true })
  })

  type ServerOptions = {
    listError?: Error
    switchModel?: (model: ModelRef) => Promise<void>
    switchMutatesBeforeError?: boolean
    sessionLocation?: string
    pluginLocation?: string
    agentless?: boolean
    onSessionGet?: (sessionID: string) => void | Promise<void>
    onStorageGet?: (key: string) => void | Promise<void>
    onStorageSet?: (key: string, value: unknown) => void | Promise<void>
  }
  async function server(data = new Map<string, unknown>(), options: ServerOptions = {}) {
    const folder = await mkdtemp(join(tmpdir(), "omo-receipts-"))
    folders.push(folder)
    await writeFile(
      join(folder, "omo-model-presets.json"),
      JSON.stringify({ agentsByPreset: { fast: { oracle: { model: "openai/gpt" } } } }),
    )
    let methods: Record<Method, Handler>
    let onPrompt: ((input: { sessionID: string }) => Promise<void>) | undefined
    const locations: { domain: string; directory?: string }[] = []
    const storage = {
      get: async (key: string) => {
        await options.onStorageGet?.(key)
        return data.get(key)
      },
      set: async (key: string, value: unknown) => {
        await options.onStorageSet?.(key, value)
        data.set(key, value)
      },
      remove: async (key: string) => {
        data.delete(key)
      },
      scan: async ({
        prefix,
        after,
        limit = 100,
      }: {
        prefix: string
        after?: string
        limit?: number
      }) => {
        const page = [...data.keys()]
          .filter(key => key.startsWith(prefix) && (!after || key > after))
          .sort()
        const entries = page.slice(0, limit).map(key => ({ key, value: data.get(key) }))
        return { entries, next: page.length > limit ? entries.at(-1)?.key : undefined }
      },
    }
    const disposable = { dispose: async () => {} }
    let nativeModel: ModelRef | undefined = options.agentless ? undefined : other
    const ctx = {
      ...(options.pluginLocation ? { location: { directory: options.pluginLocation } } : {}),
      storage,
      rpc: {
        register: async (_schema: unknown, handlers: typeof methods) => {
          methods = handlers
          return { ...disposable, events: { emit: async () => {} } }
        },
      },
      agent: {
        list: async (input?: { location?: { directory: string } }) => {
          locations.push({ domain: "agent.list", directory: input?.location?.directory })
          return { data: [{ id: "oracle", mode: "primary", hidden: false }] }
        },
      },
      session: {
        get: async ({ sessionID }: { sessionID: string }) => {
          await options.onSessionGet?.(sessionID)
          return {
            id: sessionID,
            ...(sessionID.startsWith("child-") ? { parentID: "one" } : {}),
            ...(sessionID.startsWith("grandchild-") ? { parentID: "child-1" } : {}),
            ...(options.agentless ? {} : { agent: "oracle" }),
            ...(options.sessionLocation
              ? { location: { directory: options.sessionLocation } }
              : {}),
            model: nativeModel,
          }
        },
        context: async () => [],
        hook: async (_name: string, fn: (input: { sessionID: string }) => Promise<void>) => {
          onPrompt = fn
          return disposable
        },
        switchModel: async ({ model }: { model: ModelRef }) => {
          if (options.switchMutatesBeforeError) nativeModel = model
          if (options.switchModel) return options.switchModel(model)
          nativeModel = model
        },
      },
      model: {
        list: async (input?: { location?: { directory: string } }) => {
          locations.push({ domain: "model.list", directory: input?.location?.directory })
          if (options.listError) throw options.listError
          return {
            data: [
              { ...gpt, enabled: true, variants: [] },
              { ...other, enabled: true, variants: [] },
            ],
          }
        },
        default: async (input?: { location?: { directory: string } }) => {
          locations.push({ domain: "model.default", directory: input?.location?.directory })
          return { data: other }
        },
      },
    }
    const start = async () => {
      const before = process.env.OPENCODE_CONFIG_DIR
      process.env.OPENCODE_CONFIG_DIR = folder
      try {
        // The fixture supplies only the host domains used by these RPCs.
        return await registerPresets(ctx as unknown as Parameters<typeof registerPresets>[0])
      } finally {
        if (before === undefined) delete process.env.OPENCODE_CONFIG_DIR
        else process.env.OPENCODE_CONFIG_DIR = before
      }
    }
    let dispose = await start()
    const call = (method: Method, request?: string, sessionID = "one", name = "fast") =>
      methods[method](
        { sessionID, name, request },
        {
          error: (_code, message) => {
            throw new PresetRejection(message)
          },
        },
      )
    const prompt = async (sessionID = "one") => {
      await onPrompt?.({ sessionID })
    }
    return {
      data,
      storage,
      call,
      prompt,
      locations,
      restart: async () => {
        await dispose()
        dispose = await start()
      },
    }
  }

  test("withdrawals still block a late apply and clear after twelve other operations and a restart", async () => {
    const { call, restart } = await server()
    for (const id of ["late-apply", "late-clear"])
      expect((await call("outcome", id)).outcome?.result).toBe("withdrawn")
    for (let n = 0; n < 12; n++) await call("apply", "other" + n)
    const held = await call("list")
    await restart()
    await expect(call("clear", "late-clear")).rejects.toThrow("withdrawn")
    await expect(call("apply", "late-apply")).rejects.toThrow("withdrawn")
    expect(await call("list")).toEqual(held)
    expect((await call("outcome", "late-clear")).outcome?.result).toBe("withdrawn")
    expect((await call("apply", "late-apply", "two")).selected).toBe("fast")
  })

  test("lost done and refused answers stay definitive; repeat deliveries cannot change a newer selection", async () => {
    const { call, restart } = await server()
    await call("apply", "original")
    await call("clear", "cleared")
    await expect(call("apply", "bad", "one", "missing")).rejects.toThrow("Unknown preset: missing")
    for (let n = 0; n < 12; n++) await call("apply", "new" + n)
    await restart()
    const held = await call("list")
    for (const id of ["original", "cleared"])
      expect((await call("outcome", id)).outcome?.result).toBe("done")
    expect((await call("outcome", "bad")).outcome).toEqual({
      result: "refused",
      message: "Unknown preset: missing",
    })
    await call("clear", "cleared")
    await call("apply", "original")
    await expect(call("apply", "bad")).rejects.toThrow("Unknown preset: missing")
    expect(await call("list")).toEqual(held)
  })
  test("a failed claim prevents the change; a failed final write leaves the result unknown without allowing replay", async () => {
    const { call, storage, restart } = await server()
    const set = storage.set
    storage.set = async () => {
      throw new Error("offline")
    }
    await expect(call("apply", "unclaimed")).rejects.toThrow("offline")
    expect((await call("list")).selected).toBeNull()
    expect((await call("outcome", "unclaimed")).outcome).toBeUndefined()

    // Fail the second write to the same receipt, not the separate writes for session state.
    const written = new Set<string>()
    storage.set = async (key, value) => {
      if (written.has(key)) throw new Error("receipt could not be finalized")
      written.add(key)
      await set(key, value)
    }
    expect((await call("apply", "uncertain")).selected).toBe("fast")
    storage.set = set
    await restart()
    expect((await call("outcome", "uncertain")).outcome).toBeUndefined()
    await call("clear")
    await expect(call("apply", "uncertain")).rejects.toThrow("unknown")
    expect((await call("list")).selected).toBeNull()
  })

  test("a withdrawal being saved by one registration wins over a late delivery in another", async () => {
    const a = await server()
    const b = await server(a.data)
    const storing = Promise.withResolvers<void>()
    const release = Promise.withResolvers<void>()
    const save = a.storage.set
    a.storage.set = async (key, value) => {
      storing.resolve()
      await release.promise
      await save(key, value)
    }
    const withdrawal = a.call("outcome", "late")
    await storing.promise
    const delivery = b.call("apply", "late")
    // Let the second registration process the RPC while the withdrawal write is paused.
    await new Promise<void>(resolve => setImmediate(resolve))
    release.resolve()
    expect((await withdrawal).outcome?.result).toBe("withdrawn")
    await expect(delivery).rejects.toThrow("withdrawn")
    expect((await b.call("list")).selected).toBeNull()
  })

  test("a lost write acknowledgement is not a confirmed refusal and cannot be replayed", async () => {
    const { storage, call, restart } = await server()
    const save = storage.set
    storage.set = async (key, value) => {
      await save(key, value)
      if (key === "preset:one") throw new Error("write acknowledgement lost")
    }
    await expect(call("apply", "ambiguous")).rejects.toThrow("acknowledgement lost")
    storage.set = save
    await restart()
    expect((await call("list")).selected).toBe("fast")
    expect((await call("outcome", "ambiguous")).outcome).toBeUndefined()
    await call("clear")
    await expect(call("apply", "ambiguous")).rejects.toThrow("unknown")
    expect((await call("list")).selected).toBeNull()
  })

  test("deleting one session removes its migrated and new receipts, not another session's history", async () => {
    const { call, data, storage } = await server()
    const old = [{ id: "previous", result: "withdrawn" }]
    for (const id of ["one", "two"]) {
      data.set("preset-requests:" + id, old)
      await call("outcome", "new", id)
    }
    const beforeDelete = data.size
    const consumed = Promise.withResolvers<void>()
    const cleanup = registerPresetCleanup({
      session: {
        async get({ sessionID }: { sessionID: string }) {
          return { id: sessionID }
        },
      },
      event: {
        async *subscribe() {
          yield { type: "session.deleted", data: { sessionID: "one" } }
          consumed.resolve()
        },
      },
      storage: {
        ...storage,
        async scan({ prefix }: { prefix: string }) {
          return {
            entries: [...data.keys()]
              .filter(key => key.startsWith(prefix))
              .map(key => ({ key, value: data.get(key) })),
          }
        },
      },
    } as unknown as Parameters<typeof registerPresetCleanup>[0])
    await consumed.promise
    await cleanup()
    expect(data.size).toBe(beforeDelete - 2)
    expect(data.has("preset-requests:one")).toBe(false)
    expect((await call("outcome", "previous", "two")).outcome?.result).toBe("withdrawn")
    await expect(call("apply", "new", "two")).rejects.toThrow("withdrawn")
  })

  test("fresh picker IDs withdraw despite a full legacy ring, while malformed entries do not hide valid siblings", async () => {
    const { data, call } = await server()
    const oldCustomID = presetRequestID()
    data.set("preset-requests:one", [
      { id: "known", result: "refused", message: "old refusal" },
      { id: "broken", result: "not-an-outcome" },
      { id: oldCustomID, result: "done" },
      ...Array.from({ length: 5 }, (_, i) => ({ id: "old" + i, result: "failed" })),
    ])
    const fresh = presetRequestID()
    expect((await call("outcome", oldCustomID)).outcome?.result).toBe("done")
    expect((await call("outcome", "known")).outcome?.result).toBe("refused")
    await expect(call("apply", "broken")).rejects.toThrow("unknown")
    expect((await call("outcome", fresh)).outcome?.result).toBe("withdrawn")
    await expect(call("apply", fresh)).rejects.toThrow("withdrawn")
    data.set("preset-requests:one", "unreadable legacy value")
    expect((await call("outcome", "maybe-forgotten")).outcome).toBeUndefined()
    expect((await call("apply", presetRequestID())).selected).toBe("fast")
    expect((await call("clear", presetRequestID())).selected).toBeNull()
  })

  test("handler failures classify preflight, verified rollback, and ambiguous operations", async () => {
    const preflight = await server(new Map(), { listError: new Error("model list offline") })
    await expect(preflight.call("apply", "preflight")).rejects.toThrow("model list offline")
    expect((await preflight.call("outcome", "preflight")).outcome?.result).toBe("failed")
    expect(preflight.data.has("preset:one")).toBe(false)

    const rolledBack = await server(new Map(), {
      switchModel: async () => {
        throw new Error("switch refused")
      },
    })
    await expect(rolledBack.call("apply", "rollback")).rejects.toThrow("switch refused")
    expect((await rolledBack.call("outcome", "rollback")).outcome?.result).toBe("failed")
    expect(rolledBack.data.has("preset:one")).toBe(false)

    const ambiguous = await server(new Map(), {
      switchMutatesBeforeError: true,
      switchModel: async () => {
        throw new Error("switch acknowledgement lost")
      },
    })
    await expect(ambiguous.call("apply", "ambiguous")).rejects.toThrow(
      "switch acknowledgement lost",
    )
    expect((await ambiguous.call("outcome", "ambiguous")).outcome).toBeUndefined()
  })

  test("clear removal failures distinguish an untouched remove from remove-then-throw", async () => {
    const before = await server()
    await before.call("apply", "before-clear")
    const originalRemove = before.storage.remove
    before.storage.remove = async (key: string) => {
      throw new Error("remove refused")
    }
    await expect(before.call("clear", "clear-before")).rejects.toThrow("remove refused")
    expect((await before.call("outcome", "clear-before")).outcome?.result).toBe("failed")
    before.storage.remove = originalRemove

    const after = await server()
    await after.call("apply", "after-clear")
    after.storage.remove = async (key: string) => {
      after.data.delete(key)
      throw new Error("remove acknowledgement lost")
    }
    await expect(after.call("clear", "clear-after")).rejects.toThrow("remove acknowledgement lost")
    expect((await after.call("outcome", "clear-after")).outcome).toBeUndefined()
  })

  test("known legacy outcomes stay authoritative, while a possibly evicted request cannot be declared withdrawn", async () => {
    const { call, data } = await server()
    data.set("preset-requests:one", [
      { id: "old-done", result: "done" },
      { id: "old-stop", result: "withdrawn" },
      ...Array.from({ length: 6 }, (_, i) => ({ id: "old" + i, result: "failed" })),
    ])
    const held = await call("apply")
    for (let n = 0; n < 10; n++) await call("outcome", "absent" + n)
    expect((await call("outcome", "old-done")).outcome?.result).toBe("done")
    await call("clear", "old-done")
    await expect(call("clear", "old-stop")).rejects.toThrow("withdrawn")
    expect((await call("outcome", "old1")).outcome?.result).toBe("failed")
    expect((await call("outcome", "absent0")).outcome).toBeUndefined()
    await expect(call("clear", "absent0")).rejects.toThrow("unknown")
    expect(await call("list")).toEqual(held)
  })

  test("#given a session in a worktree location #when a preset is applied #then agent and model queries target that session's directory", async () => {
    // given
    const { call, prompt, locations } = await server(new Map(), {
      sessionLocation: "/worktrees/feature-a",
      pluginLocation: "/repo/main",
      agentless: true,
    })

    // when
    await call("apply", "loc-1")
    await prompt("one")

    // then
    expect(locations.length).toBeGreaterThanOrEqual(4)
    expect(locations.every(entry => entry.directory === "/worktrees/feature-a")).toBe(true)
  })

  test("#given malformed preset binding or receipt records in storage #when session hooks and RPCs run #then the session remains usable and clear recovers cleanly", async () => {
    // given
    const { call, prompt, data } = await server()
    data.set("preset:one", { corrupted: true })
    data.set('preset-receipt:"one":"corrupt-receipt"', { result: "invalid-state" })

    // when / then
    await expect(prompt("one")).resolves.toBeUndefined()
    expect((await call("list")).selected).toBeNull()
    expect((await call("outcome", "corrupt-receipt")).outcome).toBeUndefined()
    await expect(call("apply", "corrupt-receipt")).rejects.toThrow("unknown")

    const cleared = await call("clear", "recover-clear")
    expect(cleared.selected).toBeNull()
    expect(cleared.revision).toBe(1)
    expect(data.has("preset:one")).toBe(false)
    expect((await call("apply", "recover-apply")).selected).toBe("fast")
  })

  test("#given subagent child sessions that recorded applied preset state #when the parent clears the preset #then child preset-applied records are removed too", async () => {
    // given
    const { call, prompt, data } = await server()
    await call("apply", "parent-apply")
    await prompt("child-1")
    await prompt("child-2")
    expect(data.has("preset-applied:child-1")).toBe(true)
    expect(data.has("preset-applied:child-2")).toBe(true)

    // when
    await call("clear", "parent-clear")

    // then
    expect(data.has("preset-applied:one")).toBe(false)
    expect(data.has("preset-applied:child-1")).toBe(false)
    expect(data.has("preset-applied:child-2")).toBe(false)
    expect(data.has('preset-applied-child:"one":"child-1"')).toBe(false)
    expect(data.has('preset-applied-child:"one":"child-2"')).toBe(false)
  })

  test("#given an in-flight child prompt hook #when session.deleted arrives for that child #then cleanup serializes after the prompt write and leaves no orphaned child key", async () => {
    // given
    const switching = Promise.withResolvers<void>()
    const finishSwitch = Promise.withResolvers<void>()
    let interceptChild = false
    const { call, prompt, data, storage } = await server(new Map(), {
      switchModel: async () => {
        if (!interceptChild) return
        switching.resolve()
        await finishSwitch.promise
      },
    })
    await call("apply", "parent-apply")
    interceptChild = true
    const inFlightPrompt = prompt("child-race")
    await switching.promise

    const delivered = Promise.withResolvers<void>()
    const stopCleanup = registerPresetCleanup({
      session: {
        async get({ sessionID }: { sessionID: string }) {
          return { id: sessionID }
        },
      },
      event: {
        async *subscribe({ signal }: { signal: AbortSignal }) {
          yield { type: "session.deleted" as const, data: { sessionID: "child-race" } }
          delivered.resolve()
          await new Promise<void>(resolve =>
            signal.addEventListener("abort", () => resolve(), { once: true }),
          )
        },
      },
      storage,
    } as unknown as Parameters<typeof registerPresetCleanup>[0])

    // when: let cleanup start waiting on child-race lock while prompt is still inside switchModel
    await new Promise(resolve => setTimeout(resolve, 10))
    finishSwitch.resolve()
    await inFlightPrompt
    await delivered.promise
    await stopCleanup()

    // then
    expect(data.has("preset-applied:child-race")).toBe(false)
    expect(data.has('preset-applied-child:"one":"child-race"')).toBe(false)
  })

  test("#given a malformed previous preset binding in storage #when apply fails in switchModel #then the malformed record is restored, list stays null, and the next prompt does not apply the failed preset", async () => {
    // given
    let switchCalls = 0
    const { call, prompt, data } = await server(new Map([["preset:one", { corrupt: true }]]), {
      switchModel: async () => {
        switchCalls++
        if (switchCalls === 1) throw new Error("switch refused")
      },
    })

    // when
    await expect(call("apply", "failed-over-corrupt")).rejects.toThrow("switch refused")
    const listed = await call("list")
    const outcome = await call("outcome", "failed-over-corrupt")
    await prompt("one")

    // then
    expect(data.get("preset:one")).toEqual({ corrupt: true })
    expect(listed.selected).toBeNull()
    expect(listed.revision).toBe(0)
    expect(outcome.outcome?.result).toBe("failed")
    expect(switchCalls).toBe(1)
  })

  test("#given child preset-applied records written before the child index existed #when the current plugin starts and clears the parent preset #then legacy child records are migrated once and removed", async () => {
    // given: pre-populate storage with both HEAD (root without index) and pre-HEAD (no root, no index) child records
    const legacy = new Map<string, unknown>([
      ["preset:one", { name: "fast", models: { oracle: gpt }, stamp: "s1" }],
      [
        "preset-applied:one",
        {
          name: "fast",
          stamp: "s1",
          roles: { oracle: { preset: gpt, model: gpt } },
          last: { agent: "oracle", model: gpt },
        },
      ],
      [
        "preset-applied:child-head",
        {
          name: "fast",
          stamp: "s1",
          root: "one",
          roles: { oracle: { preset: gpt, model: gpt } },
          last: { agent: "oracle", model: gpt },
        },
      ],
      [
        "preset-applied:child-pre-head",
        {
          name: "fast",
          stamp: "s1",
          roles: { oracle: { preset: gpt, model: gpt } },
          last: { agent: "oracle", model: gpt },
        },
      ],
    ])
    const s = await server(legacy)
    expect(s.data.get('preset-applied-child:"one":"child-head"')).toBe(1)
    expect(s.data.get('preset-applied-child:"one":"child-pre-head"')).toBe(1)

    // when: re-prompting with the same model and clearing the parent preset
    let appliedScans = 0
    const origScan = s.storage.scan
    s.storage.scan = async input => {
      if (input.prefix === "preset-applied:") appliedScans++
      return origScan(input)
    }
    await s.prompt("child-head")
    await s.call("clear", "clear-migrated")
    await s.restart()

    // then
    expect(s.data.has("preset-applied:one")).toBe(false)
    expect(s.data.has("preset-applied:child-head")).toBe(false)
    expect(s.data.has("preset-applied:child-pre-head")).toBe(false)
    expect(s.data.has('preset-applied-child:"one":"child-head"')).toBe(false)
    expect(s.data.has('preset-applied-child:"one":"child-pre-head"')).toBe(false)
    expect(appliedScans).toBe(0)
  })

  test("#given a session with a hand-picked model #when startup migration sees Session.NotFoundError for a different sessionID #then preset-applied is preserved and the manual pick stays", async () => {
    // given
    const warn = spyOn(console, "warn").mockImplementation(() => {})
    let throwMismatch = true
    const switched: ModelRef[] = []
    const initial = new Map<string, unknown>([
      ["preset:one", { name: "fast", models: { oracle: gpt }, stamp: "s1" }],
      [
        "preset-applied:one",
        {
          name: "fast",
          stamp: "s1",
          roles: { oracle: { preset: gpt, model: other } },
          last: { agent: "oracle", model: other },
        },
      ],
    ])
    try {
      const s = await server(initial, {
        onSessionGet: sessionID => {
          if (throwMismatch && sessionID === "one") {
            throwMismatch = false
            throw { _tag: "Session.NotFoundError", sessionID: "different-session" }
          }
        },
        switchModel: async model => {
          switched.push(model)
        },
      })

      // when
      await s.prompt("one")

      // then
      expect(s.data.has("preset-applied:one")).toBe(true)
      expect(switched).toEqual([])
    } finally {
      warn.mockRestore()
    }
  })

  test("#given startup migration that failed to write child index keys #when storage recovers before clear #then clear refuses while broken, retries migration on recovery, and removes child records", async () => {
    // given
    const warn = spyOn(console, "warn").mockImplementation(() => {})
    let failIndexWrite = true
    const initial = new Map<string, unknown>([
      ["preset:one", { name: "fast", models: { oracle: gpt }, stamp: "s1" }],
      [
        "preset-applied:one",
        {
          name: "fast",
          stamp: "s1",
          roles: { oracle: { preset: gpt, model: gpt } },
          last: { agent: "oracle", model: gpt },
        },
      ],
      [
        "preset-applied:child-1",
        {
          name: "fast",
          stamp: "s1",
          root: "one",
          roles: { oracle: { preset: gpt, model: gpt } },
          last: { agent: "oracle", model: gpt },
        },
      ],
    ])
    try {
      const s = await server(initial, {
        onStorageSet: key => {
          if (failIndexWrite && key.startsWith("preset-applied-child:"))
            throw new Error("index write failed")
        },
      })
      const stopCleanup = registerPresetCleanup({
        session: {
          async get({ sessionID }: { sessionID: string }) {
            return { id: sessionID, ...(sessionID === "child-1" ? { parentID: "one" } : {}) }
          },
        },
        event: {
          async *subscribe({ signal }: { signal: AbortSignal }) {
            await new Promise<void>(resolve =>
              signal.addEventListener("abort", () => resolve(), { once: true }),
            )
          },
        },
        storage: s.storage,
      } as unknown as Parameters<typeof registerPresetCleanup>[0])
      await new Promise(resolve => setTimeout(resolve, 15))
      await stopCleanup()

      // when: index write is still broken -> clear must NOT report cleared over an incomplete index
      await expect(s.call("clear", "clear-while-broken")).rejects.toThrow("index write failed")
      expect((await s.call("list")).selected).toBe("fast")
      expect(s.data.has("preset-applied:child-1")).toBe(true)

      // when: storage recovers -> clear retries migration first and removes both parent and child records
      failIndexWrite = false
      const cleared = await s.call("clear", "clear-after-recovery")
      await s.restart()

      // then
      expect(cleared.selected).toBeNull()
      expect(s.data.has("preset:one")).toBe(false)
      expect(s.data.has("preset-applied:one")).toBe(false)
      expect(s.data.has("preset-applied:child-1")).toBe(false)
      expect(s.data.has('preset-applied-child:"one":"child-1"')).toBe(false)
    } finally {
      warn.mockRestore()
    }
  })

  test("#given a transient marker read failure at startup #when two concurrent clear RPCs run for sessions A and B #then neither session deadlocks and both families are cleared", async () => {
    // given
    const warn = spyOn(console, "warn").mockImplementation(() => {})
    let failMarkerRead = true
    const initial = new Map<string, unknown>([
      ["preset:a", { name: "fast", models: { oracle: gpt }, stamp: "sa" }],
      [
        "preset-applied:a",
        { name: "fast", stamp: "sa", roles: { oracle: { preset: gpt, model: gpt } } },
      ],
      [
        "preset-applied:sub-a",
        { name: "fast", stamp: "sa", root: "a", roles: { oracle: { preset: gpt, model: gpt } } },
      ],
      ["preset:b", { name: "fast", models: { oracle: gpt }, stamp: "sb" }],
      [
        "preset-applied:b",
        { name: "fast", stamp: "sb", roles: { oracle: { preset: gpt, model: gpt } } },
      ],
      [
        "preset-applied:sub-b",
        { name: "fast", stamp: "sb", root: "b", roles: { oracle: { preset: gpt, model: gpt } } },
      ],
    ])
    try {
      const s = await server(initial, {
        onStorageGet: async key => {
          if (failMarkerRead && key === "preset-meta:child-applied-index-v1")
            throw new Error("transient read error")
          // Yield to interleave concurrent clear(A) and clear(B)
          await new Promise(resolve => setImmediate(resolve))
        },
      })
      failMarkerRead = false

      // when
      const [clearedA, clearedB] = await Promise.race([
        Promise.all([s.call("clear", "clear-a", "a"), s.call("clear", "clear-b", "b")]),
        new Promise<never>((_, reject) =>
          setTimeout(() => reject(new Error("concurrent clear deadlocked")), 1000),
        ),
      ])
      const [listA, listB, listC] = await Promise.all([
        s.call("list", undefined, "a"),
        s.call("list", undefined, "b"),
        s.call("list", undefined, "c"),
      ])

      // then
      expect(clearedA.selected).toBeNull()
      expect(clearedB.selected).toBeNull()
      expect(listA.selected).toBeNull()
      expect(listB.selected).toBeNull()
      expect(listC.selected).toBeNull()
      expect(s.data.has("preset-applied:sub-a")).toBe(false)
      expect(s.data.has("preset-applied:sub-b")).toBe(false)
    } finally {
      warn.mockRestore()
    }
  })

  test("#given a depth-2 subagent hierarchy (root -> child -> grandchild) in OpenCode 2.6+ #when root applies a preset, grandchild prompts, and root clears #then grandchild inherits root preset and cleans up with the family", async () => {
    // given
    const switched: ModelRef[] = []
    const s = await server(new Map(), {
      switchModel: async model => {
        switched.push(model)
      },
    })

    // when
    await s.call("apply", "apply-root", "one", "fast")
    expect((await s.call("list", undefined, "grandchild-1")).selected).toBe("fast")
    await expect(s.call("apply", "apply-grandchild", "grandchild-1", "fast")).rejects.toThrow(
      "Select a preset from the parent session",
    )
    await s.prompt("grandchild-1")

    // then
    expect(s.data.has("preset-applied:grandchild-1")).toBe(true)
    expect(s.data.get('preset-applied-child:"one":"grandchild-1"')).toBe(1)
    expect(switched.at(-1)).toEqual({ ...gpt, variant: "default" })

    await s.call("clear", "clear-root", "one")
    expect(s.data.has("preset-applied:grandchild-1")).toBe(false)
    expect(s.data.has('preset-applied-child:"one":"grandchild-1"')).toBe(false)
  })
})

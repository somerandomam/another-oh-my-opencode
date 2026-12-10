import { describe, expect, test } from "bun:test"
import { afterFailedChange, moved, presetPicker, supersedes } from "./tui-presets"

describe("afterFailedChange", () => {
  test("#given a request the server finished #when its kept outcome says done #then this client changed the preset", () => {
    expect(afterFailedChange({ outcome: { result: "done" } })).toBe("changed")
  })

  test("#given a request the server refused, failed or withdrew #when it is judged #then this client did not change the preset", () => {
    expect(afterFailedChange({ outcome: { result: "refused", message: "no model" } })).toBe(
      "unchanged",
    )
    expect(afterFailedChange({ outcome: { result: "failed" } })).toBe("unchanged")
    // Asked about before it arrived: the server refuses it from then on.
    expect(afterFailedChange({ outcome: { result: "withdrawn" } })).toBe("unchanged")
  })

  test("#given an answer without an outcome for the request #when it is judged #then the outcome is unknown, the request may still be on its way", () => {
    expect(afterFailedChange({})).toBe("unknown")
  })

  test("#given a failed request #when the server cannot be asked #then the outcome is unknown", () => {
    expect(afterFailedChange(undefined)).toBe("unknown")
  })
})

describe("supersedes", () => {
  test("#given a newer state on display #when an answer with an older revision arrives #then it does not replace what is shown", () => {
    expect(supersedes(5, 6)).toBe(false)
  })

  test("#given a state on display #when a state with the same or a later revision arrives #then it is shown", () => {
    expect(supersedes(6, 6)).toBe(true)
    expect(supersedes(7, 6)).toBe(true)
  })

  test("#given nothing on display yet or a server that does not number its states #when a state arrives #then it is shown", () => {
    expect(supersedes(3, undefined)).toBe(true)
    expect(supersedes(undefined, 6)).toBe(true)
    expect(supersedes(undefined, undefined)).toBe(true)
  })
})

describe("moved", () => {
  test("#given two states of a session #when the preset name or the selection stamp differs #then the session moved", () => {
    expect(moved({ selected: "base", stamp: "s1" }, { selected: "base", stamp: "s1" })).toBe(false)
    expect(moved({ selected: "base", stamp: "s1" }, { selected: "base", stamp: "s2" })).toBe(true)
    expect(moved({ selected: "base", stamp: "s1" }, { selected: null })).toBe(true)
    expect(moved({ selected: null }, { selected: null })).toBe(false)
  })
})

describe("presetPicker", () => {
  type Listener = (event: { details: { type: string; data: Record<string, unknown> } }) => void
  function makeHarness(
    options: {
      sessions?: Record<
        string,
        { id: string; parentID?: string; fork?: boolean; location?: { directory: string } }
      >
      onRpc?: (
        method: string,
        input: { sessionID: string; name?: string; request?: string },
      ) => Promise<unknown>
      onDialog?: (options: { title: string; value: string }[]) => Promise<string | undefined>
    } = {},
  ) {
    let listener: Listener | undefined
    const toasts: { message: string; variant: string }[] = []
    const rpcCalls: { method: string; sessionID: string }[] = []
    let dialogCalls = 0
    let mutations = 0
    const store: { session: string; value?: unknown; error?: string; busy: boolean } = {
      session: "",
      busy: false,
    }
    const sessions = options.sessions ?? { s1: { id: "s1", location: { directory: "/proj" } } }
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
        listen: (fn: Listener) => {
          listener = fn
          return () => {
            listener = undefined
          }
        },
        session: {
          root: (id: string) => sessions[id]?.parentID ?? id,
          get: (id: string) => sessions[id],
          sync: async () => {},
        },
      },
      client: {
        session: {
          get: async ({ sessionID }: { sessionID: string }) => {
            const found = sessions[sessionID]
            if (!found) throw new Error("missing session " + sessionID)
            return found
          },
        },
        rpc: {
          call: async ({
            method,
            input,
          }: {
            method: string
            input: { sessionID: string; name?: string; request?: string }
          }) => {
            rpcCalls.push({ method, sessionID: input.sessionID })
            const output = options.onRpc
              ? await options.onRpc(method, input)
              : {
                  names: ["fast", "deep"],
                  selected: method === "apply" ? (input.name ?? null) : null,
                  revision: 1,
                }
            return { output }
          },
        },
      },
      ui: {
        router: { current: () => ({ type: "session" as const, sessionID: "s1" }) },
        model: { current: () => undefined },
        toast: {
          show: (toast: { message: string; variant: string }) => {
            toasts.push(toast)
          },
        },
        dialog: {
          select: async ({ options: items }: { options: { title: string; value: string }[] }) => {
            dialogCalls++
            return options.onDialog ? options.onDialog(items) : items[0]?.value
          },
        },
        slot: () => () => {},
      },
      keymap: { layer: () => {} },
    }
    const picker = presetPicker(ctx as unknown as Parameters<typeof presetPicker>[0])
    const emitChanged = (data: Record<string, unknown>) =>
      listener?.({ details: { type: "rpc.omo.presets.changed", data } })
    return {
      picker,
      store,
      toasts,
      rpcCalls,
      emitChanged,
      getDialogCalls: () => dialogCalls,
      getMutations: () => mutations,
    }
  }

  test("#given an earlier event superseded by a newer RPC state #when a stale apply response finishes #then the toast uses the newest state instead of the stale event", async () => {
    // given
    const applyGate = Promise.withResolvers<unknown>()
    let listCount = 0
    const h = makeHarness({
      onRpc: async method => {
        if (method === "list") {
          listCount++
          return listCount === 1
            ? { names: ["fast", "deep"], selected: null, revision: 1 }
            : { names: ["fast", "deep"], selected: "fast", stamp: "st-3", revision: 3 }
        }
        if (method === "apply") return applyGate.promise
        return { names: ["fast", "deep"], selected: null, revision: 1 }
      },
      onDialog: async () => {
        const pending = Promise.resolve("fast")
        return pending
      },
    })

    // when
    const opening = h.picker.open("s1")
    await new Promise(resolve => setTimeout(resolve, 10))
    // Event at rev 2 sets "deep", then a newer RPC state at rev 3 sets "fast" again before rev-2 apply resolves.
    h.emitChanged({ sessionID: "s1", selected: "deep", stamp: "st-2", revision: 2 })
    // Simulate a newer state arriving at rev 3 via a refreshed list triggered after a problem clear:
    ;(h.store as { value?: { problem?: string } }).value = {
      ...(h.store.value as object),
      problem: "stale",
    }
    h.emitChanged({ sessionID: "s1", selected: "fast", stamp: "st-3", revision: 3 })
    await new Promise(resolve => setTimeout(resolve, 10))
    applyGate.resolve({ names: ["fast", "deep"], selected: "fast", stamp: "st-2", revision: 2 })
    await opening

    // then
    expect(h.toasts.at(-1)).toEqual({ message: "Preset fast applied", variant: "success" })
    h.picker.dispose()
  })

  test("#given a previously broken presets file while a preset was active #when the file is fixed and another client clears the preset #then stale problem does not leave the row unavailable", async () => {
    // given
    let fixed = false
    const h = makeHarness({
      onRpc: async () =>
        fixed
          ? { names: ["fast"], selected: null, revision: 2 }
          : {
              names: [],
              selected: "fast",
              problem: "omo-model-presets.json is not valid JSON",
              stamp: "s1",
              revision: 1,
            },
    })
    h.picker.select("s1")
    await new Promise(resolve => setTimeout(resolve, 10))
    expect(h.store.error).toBeUndefined()

    // when
    fixed = true
    h.emitChanged({ sessionID: "s1", selected: null, revision: 2 })
    await new Promise(resolve => setTimeout(resolve, 10))

    // then
    expect(h.store.error).toBeUndefined()
    expect(h.store.value).toMatchObject({ names: ["fast"], selected: null, revision: 2 })
    h.picker.dispose()
  })

  test("#given sidebar view rendering and sidebar-disabled /preset #when view and open run #then view does not mutate synchronously, open sends one list RPC, and another session is not blocked by busy", async () => {
    // given
    const holdDialogA = Promise.withResolvers<string | undefined>()
    const h = makeHarness({
      sessions: {
        a: { id: "a", location: { directory: "/proj" } },
        b: { id: "b", location: { directory: "/proj" } },
      },
      onDialog: ({ 0: first }) =>
        h.store.session === "a" ? holdDialogA.promise : Promise.resolve(first?.value),
      onRpc: async (method, input) => ({
        names: ["fast"],
        selected: method === "apply" ? (input.name ?? null) : null,
        revision: 1,
      }),
    })

    // when: view("a") runs inside a reactive getter
    const beforeMutations = h.getMutations()
    const snapshot = h.picker.view("a")
    const syncMutations = h.getMutations() - beforeMutations
    const syncRpcCount = h.rpcCalls.length

    // then: zero synchronous store mutations or RPCs during getter evaluation
    expect(snapshot).toEqual({ busy: false, error: undefined, value: undefined })
    expect(syncMutations).toBe(0)
    expect(syncRpcCount).toBe(0)

    await new Promise(resolve => setTimeout(resolve, 10))
    expect(h.rpcCalls.filter(c => c.sessionID === "a" && c.method === "list")).toHaveLength(1)

    // when: session "a" opens dialog and stays busy, then user runs /preset in session "b"
    const openA = h.picker.open("a")
    await new Promise(resolve => setTimeout(resolve, 10))
    expect(h.store.busy).toBe(true)

    await h.picker.open("b")
    // then: session "b" was not blocked and issued exactly one list RPC before apply
    expect(h.rpcCalls.filter(c => c.sessionID === "b").map(c => c.method)).toEqual([
      "list",
      "apply",
    ])
    expect(h.toasts.at(-1)).toEqual({ message: "Preset fast applied", variant: "success" })

    holdDialogA.resolve(undefined)
    await openA
    h.picker.dispose()
  })

  test("#given a subagent child session #when /preset or the sidebar row opens the picker #then it warns immediately without opening the dialog", async () => {
    // given
    const h = makeHarness({
      sessions: {
        parent: { id: "parent", location: { directory: "/proj" } },
        child: { id: "child", parentID: "parent", location: { directory: "/proj" } },
      },
    })

    // when
    await h.picker.open("child")

    // then
    expect(h.getDialogCalls()).toBe(0)
    expect(h.rpcCalls).toHaveLength(0)
    expect(h.toasts).toEqual([
      { message: "Select a preset from the parent session", variant: "warning" },
    ])
    h.picker.dispose()
  })

  test("#given open('a') waiting on session.get #when the user switches to session 'b' before session.get resolves #then open('a') neither opens a dialog nor sends apply", async () => {
    // given
    const getAGate = Promise.withResolvers<{ id: string; location: { directory: string } }>()
    let currentRoute = "a"
    let dialogCalls = 0
    const rpcCalls: { method: string; sessionID: string }[] = []
    const store: { session: string; value?: unknown; error?: string; busy: boolean } = {
      session: "",
      busy: false,
    }
    const sessions: Record<string, { id: string; location: { directory: string } }> = {
      a: { id: "a", location: { directory: "/proj" } },
      b: { id: "b", location: { directory: "/proj" } },
    }
    const picker = presetPicker({
      storage: { memory: () => [store, (fn: (draft: typeof store) => void) => fn(store)] as const },
      data: {
        listen: () => () => {},
        session: {
          root: (id: string) => id,
          get: (id: string) => sessions[id],
          sync: async () => {},
        },
      },
      client: {
        session: {
          get: ({ sessionID }: { sessionID: string }) =>
            sessionID === "a" ? getAGate.promise : Promise.resolve(sessions[sessionID]),
        },
        rpc: {
          call: async ({
            method,
            input,
          }: {
            method: string
            input: { sessionID: string; name?: string }
          }) => {
            rpcCalls.push({ method, sessionID: input.sessionID })
            return {
              output: {
                names: ["fast"],
                selected: method === "apply" ? (input.name ?? null) : null,
                revision: 1,
              },
            }
          },
        },
      },
      ui: {
        router: { current: () => ({ type: "session" as const, sessionID: currentRoute }) },
        model: { current: () => undefined },
        toast: { show: () => {} },
        dialog: {
          select: async ({ options: items }: { options: { value: string }[] }) => {
            dialogCalls++
            return items[0]?.value
          },
        },
        slot: () => () => {},
      },
      keymap: { layer: () => {} },
    } as unknown as Parameters<typeof presetPicker>[0])

    // when
    const pendingOpenA = picker.open("a")
    currentRoute = "b"
    picker.select("b")
    await new Promise(resolve => setTimeout(resolve, 10))
    getAGate.resolve(sessions.a)
    await pendingOpenA

    // then
    expect(dialogCalls).toBe(0)
    expect(rpcCalls.filter(c => c.sessionID === "a")).toEqual([])
    expect(store.session).toBe("b")
    picker.dispose()
  })

  test("#given an invalid presets file while a preset is active #when another client clears the preset and the follow-up list fails #then the catalog problem stays visible as unavailable", async () => {
    // given
    let failList = false
    const h = makeHarness({
      onRpc: async () => {
        if (failList) throw new Error("temporary network failure")
        return {
          names: [],
          selected: "fast",
          problem: "omo-model-presets.json is not valid JSON",
          stamp: "s1",
          revision: 1,
        }
      },
    })
    h.picker.select("s1")
    await new Promise(resolve => setTimeout(resolve, 10))
    expect(h.store.error).toBeUndefined()

    // when
    failList = true
    h.emitChanged({ sessionID: "s1", selected: null, revision: 2 })
    await new Promise(resolve => setTimeout(resolve, 10))

    // then
    expect(h.store.error).toBe("omo-model-presets.json is not valid JSON")
    expect(h.picker.view("s1").error).toBe("omo-model-presets.json is not valid JSON")
    h.picker.dispose()
  })

  test("#given a newer list response with invalid JSON already shown #when a delayed older list response with a valid catalog arrives #then the older list does not clear the catalog error", async () => {
    // given
    const delayedSecondRevision = Promise.withResolvers<Record<string, unknown>>()
    let listCalls = 0
    const h = makeHarness({
      onRpc: async () => {
        listCalls++
        if (listCalls === 1) {
          return {
            names: [],
            selected: "fast",
            problem: "omo-model-presets.json is not valid JSON",
            stamp: "s1",
            revision: 1,
          }
        }
        if (listCalls === 2) return delayedSecondRevision.promise
        return {
          names: [],
          selected: null,
          problem: "omo-model-presets.json is not valid JSON",
          revision: 3,
        }
      },
    })
    h.picker.select("s1")
    await new Promise(resolve => setTimeout(resolve, 10))

    // when: rev 2 starts a delayed valid list, rev 3 arrives and resolves first with invalid JSON, then rev 2 resolves late
    h.emitChanged({ sessionID: "s1", selected: "fast", stamp: "s2", revision: 2 })
    h.emitChanged({ sessionID: "s1", selected: null, revision: 3 })
    await new Promise(resolve => setTimeout(resolve, 15))
    expect(h.store.error).toBe("omo-model-presets.json is not valid JSON")

    delayedSecondRevision.resolve({ names: ["fast"], selected: "fast", stamp: "s2", revision: 2 })
    await new Promise(resolve => setTimeout(resolve, 15))

    // then
    expect(h.store.value?.revision).toBe(3)
    expect(h.store.value?.problem).toBe("omo-model-presets.json is not valid JSON")
    expect(h.store.error).toBe("omo-model-presets.json is not valid JSON")
    h.picker.dispose()
  })
})

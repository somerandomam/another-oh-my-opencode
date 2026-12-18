import { describe, expect, spyOn, test } from "bun:test"
import { registerPresetCleanup, retryPause } from "./preset-cleanup"

type Deleted = { type: "session.deleted"; data: { sessionID: string } }
const deleted = (id: string): Deleted => ({ type: "session.deleted", data: { sessionID: id } })
const receipt = (id: string, request: string) =>
  `preset-receipt:${JSON.stringify(id)}:${JSON.stringify(request)}`
const untilAborted = (signal: AbortSignal) =>
  signal.aborted
    ? Promise.resolve()
    : new Promise<void>(resolve =>
        signal.addEventListener("abort", () => resolve(), { once: true }),
      )

function fixture(
  initial: string[],
  get: (id: string) => Promise<unknown>,
  subscribe: (signal: AbortSignal) => AsyncIterable<Deleted>,
  scanFails = () => false,
) {
  const keys = new Set(initial)
  const empty = Promise.withResolvers<void>()
  const ctx = {
    event: { subscribe: ({ signal }: { signal: AbortSignal }) => subscribe(signal) },
    session: { get: ({ sessionID }: { sessionID: string }) => get(sessionID) },
    storage: {
      async remove(key: string) {
        keys.delete(key)
        if (!keys.size) empty.resolve()
      },
      async scan({ prefix, after, limit }: { prefix: string; after?: string; limit: number }) {
        if (scanFails()) throw new Error("fixture: storage scan failed")
        const page = [...keys].filter(k => k.startsWith(prefix) && (!after || k > after)).sort()
        const entries = page.slice(0, limit).map(key => ({ key }))
        return { entries, next: page.length > limit ? entries.at(-1)?.key : undefined }
      },
    },
  }
  return {
    keys,
    empty: empty.promise,
    start: () =>
      registerPresetCleanup(ctx as unknown as Parameters<typeof registerPresetCleanup>[0]),
  }
}

for (const end of ["error", "EOF"]) {
  test(`cleanup resumes after ${end} during the first sweep and observes a later deletion`, async () => {
    const id = "later",
      started = Promise.withResolvers<void>(),
      failed = Promise.withResolvers<void>()
    let attempts = 0
    const f = fixture(
      [receipt(id, "one")],
      async () => {
        started.resolve()
        await failed.promise
        return { id }
      },
      async function* (signal) {
        if (++attempts === 1) {
          await started.promise
          failed.resolve()
          if (end === "error") throw new Error("fixture: subscription disconnected")
          return
        }
        yield deleted(id)
        await untilAborted(signal)
      },
    )
    const stop = f.start()
    try {
      await f.empty
      expect(attempts).toBe(2)
    } finally {
      await stop()
    }
  })
}

test("startup reclaims all pages and bindings of a deleted session; ambiguous lookups do not authorize deletion", async () => {
  const stale = [
    ...Array.from({ length: 121 }, (_, i) => receipt("gone", "r" + i)),
    ...["preset:", "preset-applied:", "preset-revision:", "preset-requests:"].map(p => p + "gone"),
  ]
  const keep = [
    "preset:archived",
    "preset:foreign",
    "preset:transient",
    "preset:mismatch",
    'preset-receipt:"bad\\q":"orphan"',
  ]
  const seen = new Set<string>()
  const f = fixture(
    [...stale, ...keep],
    async id => {
      seen.add(id)
      if (id === "gone" || id === "mismatch")
        throw { _tag: "Session.NotFoundError", sessionID: id === "gone" ? id : "not-this-session" }
      if (id === "transient") throw new Error("temporarily unavailable")
      return { id, archived: id === "archived" }
    },
    async function* (signal) {
      await untilAborted(signal)
    },
  )
  const stop = f.start()
  try {
    await new Promise<void>((resolve, reject) => {
      const deadline = Date.now() + 2000
      const check = () => {
        if (seen.size === 5 && stale.every(key => !f.keys.has(key))) resolve()
        else if (Date.now() > deadline) reject(new Error("orphan sweep did not finish"))
        else setTimeout(check, 5)
      }
      check()
    })
    expect([...f.keys].sort()).toEqual(keep.sort())
  } finally {
    await stop()
  }
})

describe("preset cleanup retries", () => {
  test("#given an event stream that fails as soon as it is opened #when a deleted session still has stored keys #then the sweep removes them anyway", async () => {
    // given
    const warn = spyOn(console, "warn").mockImplementation(() => {})
    const f = fixture(
      [receipt("gone", "r1"), "preset:gone", "preset-revision:gone"],
      async id => {
        throw { _tag: "Session.NotFoundError", sessionID: id }
      },
      async function* () {
        throw new Error("fixture: no event stream")
      },
    )
    // when
    const stop = f.start()
    try {
      const emptied = await Promise.race([
        f.empty.then(() => true),
        new Promise<boolean>(resolve => setTimeout(() => resolve(false), 1500)),
      ])
      // then
      expect(emptied).toBe(true)
    } finally {
      await stop()
      warn.mockRestore()
    }
  })

  test("#given a storage scan that fails once while the event stream stays open #when the plugin keeps running #then the sweep is tried again and removes the deleted session's keys", async () => {
    // given
    const warn = spyOn(console, "warn").mockImplementation(() => {})
    let scans = 0,
      subscriptions = 0
    const f = fixture(
      [receipt("gone", "r1"), "preset:gone"],
      async id => {
        throw { _tag: "Session.NotFoundError", sessionID: id }
      },
      async function* (signal) {
        subscriptions++
        await untilAborted(signal)
      },
      () => ++scans === 1,
    )
    // when
    const stop = f.start()
    try {
      const emptied = await Promise.race([
        f.empty.then(() => true),
        new Promise<boolean>(resolve => setTimeout(() => resolve(false), 1500)),
      ])
      // then
      expect(emptied).toBe(true)
      expect(subscriptions).toBe(2)
    } finally {
      await stop()
      warn.mockRestore()
    }
  })

  test("#given a stream that delivers one deletion and ends at once, every time #when one second passes #then the subscriptions thin out instead of repeating ten times a second", async () => {
    // given
    let subscriptions = 0
    const f = fixture(
      [],
      async id => ({ id }),
      async function* () {
        subscriptions++
        yield deleted("any")
      },
    )
    // when
    const stop = f.start()
    await new Promise(resolve => setTimeout(resolve, 1000))
    await stop()
    // then
    expect(subscriptions).toBeGreaterThanOrEqual(2)
    expect(subscriptions).toBeLessThanOrEqual(5)
  })

  test("#given streams that keep ending early #when the pause before each new subscription is computed #then it doubles from a tenth of a second up to one minute", () => {
    // given
    const pauses: number[] = []
    let last: number | undefined
    // when
    for (let attempt = 0; attempt < 12; attempt++) pauses.push((last = retryPause(last, 5)))
    // then
    expect(pauses).toEqual([
      100, 200, 400, 800, 1600, 3200, 6400, 12800, 25600, 51200, 60000, 60000,
    ])
  })

  test("#given a pause that has grown to one minute #when a stream then holds for a minute before it ends #then the next pause is short again", () => {
    // given
    const grown = 60_000
    // when
    const afterHeld = retryPause(grown, 60_000)
    const afterShort = retryPause(grown, 59_999)
    // then
    expect(afterHeld).toBe(100)
    expect(afterShort).toBe(60_000)
  })

  test("#given a session lookup that fails transiently once while the event stream stays open #when the retry sweep runs #then the deleted session's keys are reclaimed", async () => {
    // given
    const warn = spyOn(console, "warn").mockImplementation(() => {})
    let lookups = 0
    const f = fixture(
      [receipt("flaky", "r1"), "preset:flaky"],
      async id => {
        if (++lookups === 1) throw new Error("temporary lookup timeout")
        throw { _tag: "Session.NotFoundError", sessionID: id }
      },
      async function* (signal) {
        await untilAborted(signal)
      },
    )
    // when
    const stop = f.start()
    try {
      const emptied = await Promise.race([
        f.empty.then(() => true),
        new Promise<boolean>(resolve => setTimeout(() => resolve(false), 1500)),
      ])
      // then
      expect(emptied).toBe(true)
      expect(lookups).toBe(2)
    } finally {
      await stop()
      warn.mockRestore()
    }
  })

  test("#given a parent session with child preset-applied records #when the parent is deleted #then its child preset-applied records are removed too", async () => {
    // given
    const data = new Map<string, unknown>([
      ["preset:parent", { name: "fast", models: {} }],
      ["preset-applied:parent", { name: "fast", roles: {} }],
      ["preset-applied:child-a", { name: "fast", root: "parent", roles: {} }],
      ['preset-applied-child:"parent":"child-a"', 1],
      ["preset-applied:other-child", { name: "fast", root: "other-parent", roles: {} }],
      ['preset-applied-child:"other-parent":"other-child"', 1],
    ])
    const done = Promise.withResolvers<void>()
    const stop = registerPresetCleanup({
      event: {
        async *subscribe({ signal }: { signal: AbortSignal }) {
          yield deleted("parent")
          done.resolve()
          await untilAborted(signal)
        },
      },
      session: {
        async get({ sessionID }: { sessionID: string }) {
          return { id: sessionID }
        },
      },
      storage: {
        async get(key: string) {
          return data.get(key)
        },
        async remove(key: string) {
          data.delete(key)
        },
        async scan({
          prefix,
          after,
          limit = 100,
        }: {
          prefix: string
          after?: string
          limit?: number
        }) {
          const page = [...data.keys()]
            .filter(k => k.startsWith(prefix) && (!after || k > after))
            .sort()
          const entries = page.slice(0, limit).map(key => ({ key, value: data.get(key) }))
          return { entries, next: page.length > limit ? entries.at(-1)?.key : undefined }
        },
      },
    } as unknown as Parameters<typeof registerPresetCleanup>[0])

    // when
    try {
      await done.promise
      await new Promise(resolve => setTimeout(resolve, 20))
      // then
      expect([...data.keys()].sort()).toEqual(
        ["preset-applied:other-child", 'preset-applied-child:"other-parent":"other-child"'].sort(),
      )
    } finally {
      await stop()
    }
  })

  test("#given 1000 preset-applied records in storage #when 50 unrelated sessions are deleted #then live deletion never scans preset-applied records of other sessions", async () => {
    // given
    const data = new Map<string, unknown>()
    for (let i = 0; i < 1000; i++) {
      data.set(`preset-applied:active-${i}`, { name: "fast", roles: {} })
    }
    const startupDone = Promise.withResolvers<void>()
    const eventsDone = Promise.withResolvers<void>()
    let liveEntriesRead = 0
    let liveAppliedScans = 0
    let inLivePhase = false
    const stop = registerPresetCleanup({
      event: {
        async *subscribe({ signal }: { signal: AbortSignal }) {
          await startupDone.promise
          inLivePhase = true
          for (let i = 0; i < 50; i++) yield deleted(`unrelated-${i}`)
          eventsDone.resolve()
          await untilAborted(signal)
        },
      },
      session: {
        async get({ sessionID }: { sessionID: string }) {
          return { id: sessionID }
        },
      },
      storage: {
        async get(key: string) {
          return data.get(key)
        },
        async remove(key: string) {
          data.delete(key)
        },
        async scan({
          prefix,
          after,
          limit = 100,
        }: {
          prefix: string
          after?: string
          limit?: number
        }) {
          if (inLivePhase && prefix === "preset-applied:") liveAppliedScans++
          const page = [...data.keys()]
            .filter(k => k.startsWith(prefix) && (!after || k > after))
            .sort()
          const entries = page.slice(0, limit).map(key => ({ key, value: data.get(key) }))
          if (inLivePhase) liveEntriesRead += entries.length
          if (!inLivePhase && prefix === "preset-applied-child:") startupDone.resolve()
          return { entries, next: page.length > limit ? entries.at(-1)?.key : undefined }
        },
      },
    } as unknown as Parameters<typeof registerPresetCleanup>[0])

    // when
    try {
      await eventsDone.promise
      await new Promise(resolve => setTimeout(resolve, 20))

      // then
      expect(liveAppliedScans).toBe(0)
      expect(liveEntriesRead).toBe(0)
      expect(data.size).toBe(1000)
    } finally {
      await stop()
    }
  })

  test("#given OpenCode 2.6+ SessionNotFoundError from the Promise adapter #when catchUp sweeps deleted and mismatched sessions #then only matching deleted sessions are reclaimed", async () => {
    // given
    const seen = new Set<string>()
    const f = fixture(
      [receipt("gone-264", "r1"), "preset:gone-264", "preset:mismatch-264"],
      async id => {
        seen.add(id)
        throw Object.assign(new Error(`Session not found: ${id}`), {
          _tag: "SessionNotFoundError" as const,
          sessionID: id === "gone-264" ? id : "other-session",
        })
      },
      async function* (signal) {
        await untilAborted(signal)
      },
    )

    // when
    const stop = f.start()
    try {
      await new Promise<void>((resolve, reject) => {
        const deadline = Date.now() + 2000
        const check = () => {
          if (
            seen.size === 2 &&
            !f.keys.has("preset:gone-264") &&
            !f.keys.has(receipt("gone-264", "r1"))
          )
            resolve()
          else if (Date.now() > deadline) reject(new Error("2.6+ sweep did not finish"))
          else setTimeout(check, 5)
        }
        check()
      })

      // then
      expect([...f.keys]).toEqual(["preset:mismatch-264"])
    } finally {
      await stop()
    }
  })
})

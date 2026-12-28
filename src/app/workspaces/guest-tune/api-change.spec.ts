import { describe, expect, it } from "vitest"
import { ResourceStatus } from "../../core/models/workspace.model"
import { ApiSettings, apiSettings, changeTitle, nextIdea, rolloutOf } from "./api-change"

const pod = (name: string, ready = true): ResourceStatus => ({
  workspace: "guest-cosmic-taco",
  kind: "Pod",
  name,
  synced: true,
  ready,
})
const full: ApiSettings = {
  replicas: 1,
  withCache: true,
  withSql: true,
  withNoSql: true,
  withStorage: true,
}

describe("apiSettings", () => {
  it("reads what the file says", () => {
    expect(
      apiSettings({
        replicas: 3,
        cache: { enabled: true },
        sqlRef: { name: "x" },
        nosqlRef: { name: "x" },
        objectStorageRefs: [{ name: "x" }],
      }),
    ).toEqual({ ...full, replicas: 3 })
    expect(apiSettings({})).toEqual({
      replicas: 1,
      withCache: false,
      withSql: false,
      withNoSql: false,
      withStorage: false,
    })
  })
})

describe("rolloutOf", () => {
  it("keeps the running copy when scaling up", () => {
    const change = { from: full, to: { ...full, replicas: 3 }, oldPods: ["a"] }
    expect(rolloutOf(change, [pod("a")])).toEqual({ ready: 1, want: 3, done: false })
    expect(rolloutOf(change, [pod("a"), pod("b"), pod("c", false)]).ready).toBe(2)
    expect(rolloutOf(change, [pod("a"), pod("b"), pod("c")]).done).toBe(true)
  })

  it("waits for the spare copies to stop when scaling down", () => {
    const change = { from: { ...full, replicas: 3 }, to: full, oldPods: ["a", "b", "c"] }
    expect(rolloutOf(change, [pod("a"), pod("b", false)]).done).toBe(false)
    expect(rolloutOf(change, [pod("a")]).done).toBe(true)
  })

  it("counts only new pods when a connection changes", () => {
    const change = { from: full, to: { ...full, withCache: false }, oldPods: ["a"] }
    expect(rolloutOf(change, [pod("a")])).toEqual({ ready: 0, want: 1, done: false })
    expect(rolloutOf(change, [pod("a"), pod("b")]).done).toBe(false)
    expect(rolloutOf(change, [pod("b")]).done).toBe(true)
  })
})

describe("nextIdea", () => {
  it("offers three changes, then stops", () => {
    expect(nextIdea({ ...full, withSql: false })).toMatchObject({ key: "withSql", value: true })
    expect(nextIdea(full)).toMatchObject({ key: "replicas", value: 3 })
    expect(nextIdea({ ...full, replicas: 3 })).toMatchObject({ key: "withCache", value: false })
    expect(nextIdea({ ...full, replicas: 3, withCache: false })).toBeNull()
  })
})

describe("changeTitle", () => {
  it("names the change, then how long it took", () => {
    const noSql = { ...full, withSql: false }
    expect(changeTitle(noSql, full, null)).toBe("Adding the SQL database")
    expect(changeTitle(noSql, full, 31)).toBe("SQL database added in 31s.")
    expect(changeTitle(full, noSql, 20)).toBe("SQL database removed in 20s.")
    expect(changeTitle(full, { ...full, replicas: 3 }, 12)).toBe("3 copies running in 12s.")
    expect(changeTitle(full, { ...noSql, replicas: 3 }, 12)).toBe("Changes live in 12s.")
  })
})

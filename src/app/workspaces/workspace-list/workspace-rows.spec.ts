import { describe, expect, it } from "vitest"
import { ResourceStatus } from "../../core/models/workspace.model"
import { timeAgo, workspaceRows } from "./workspace-rows"

const now = Date.parse("2026-01-10T12:00:00Z")
const status = (workspace: string, kind: string, more: Partial<ResourceStatus> = {}) => ({
  workspace,
  kind,
  name: workspace,
  synced: true,
  ready: true,
  changedAt: "2026-01-09T12:00:00Z",
  ...more,
})
const rows = (...statuses: ResourceStatus[]) =>
  workspaceRows(
    [...new Set(statuses.map((s) => s.workspace))].map((name) => ({ name, isGuest: false })),
    statuses,
    now,
    true,
  )

describe("workspaceRows", () => {
  it("puts broken workspaces first, then the latest change", () => {
    const list = rows(
      status("foo", "Spa"),
      status("bar", "Spa", { changedAt: "2026-01-10T11:00:00Z" }),
      status("baz", "Api", { ready: false, message: "Unready resources: deployment" }),
    )
    expect(list.map((r) => r.name)).toEqual(["baz", "bar", "foo"])
    expect(list[0].problem).toBe("baz is waiting for deployment")
  })

  it("keeps problems from visitors", () => {
    const list = workspaceRows(
      ["foo", "bar"].map((name) => ({ name, isGuest: false })),
      [
        status("foo", "Api", { synced: false, message: "no" }),
        status("bar", "Spa", { changedAt: "2026-01-10T11:00:00Z" }),
      ],
      now,
      false,
    )
    expect(list.map((r) => [r.name, r.problem])).toEqual([
      ["bar", undefined],
      ["foo", undefined],
    ])
  })

  it("reads a fresh change that isn't ready yet as deploying", () => {
    const [row] = rows(status("foo", "Api", { ready: false, changedAt: "2026-01-10T11:58:00Z" }))
    expect(row.deploying).toBe(true)
    expect(row.problem).toBeUndefined()
  })

  it("calls a change the platform refused broken straight away", () => {
    const [row] = rows(
      status("foo", "Api", { synced: false, message: "no", changedAt: "2026-01-10T11:59:00Z" }),
    )
    expect(row.problem).toBe("foo can't update: no")
  })

  it("counts a Graph API and the API under it once", () => {
    const [row] = rows(status("foo", "GraphApi"), status("foo", "Api"))
    expect(row.kinds).toEqual([{ kind: "GraphApi", count: 1 }])
  })

  it("prefers the public website address", () => {
    const [row] = rows(
      status("foo", "Api", { host: "foo-api.local.lab" }),
      status("foo", "Spa", { host: "foo.example.com" }),
    )
    expect(row.host).toBe("foo.example.com")
  })

  it("still lists a workspace with no status yet", () => {
    expect(workspaceRows([{ name: "foo", isGuest: false }], [], now, true)).toHaveLength(1)
  })
})

describe("timeAgo", () => {
  it.each([
    [30_000, "Just now"],
    [5 * 60_000, "5 min ago"],
    [60 * 60_000, "1 hour ago"],
    [30 * 60 * 60_000, "Yesterday"],
    [72 * 60 * 60_000, "3 days ago"],
  ])("%i ms", (age, text) => expect(timeAgo(now - age, now)).toBe(text))
})

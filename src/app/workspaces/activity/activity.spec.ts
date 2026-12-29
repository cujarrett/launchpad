import { describe, expect, it } from "vitest"
import { ResourceStatus } from "../../core/models/workspace.model"
import { activityOf } from "./activity"

const NOW = Date.parse("2026-01-02T03:00:30Z")
const status = (rest: Partial<ResourceStatus>) =>
  ({
    workspace: "guest-foo",
    kind: "Api",
    name: "foo-api",
    synced: true,
    ready: false,
    ...rest,
  }) as ResourceStatus
const texts = (prev: ResourceStatus | undefined, next: ResourceStatus, live = true) =>
  activityOf(prev, next, live, NOW).map((a) => a.text)

describe("activityOf", () => {
  const applied = status({ changedAt: "2026-01-02T03:00:05Z" })

  it("follows a resource from Git to ready, on the cluster's own times", () => {
    expect(texts(undefined, applied)).toEqual(["Applied from Git"])
    const made = { ...applied, composed: ["ServiceAccount", "Secret"] }
    expect(texts(applied, made)).toEqual(["SPIFFE identity issued"])
    const ready = { ...made, ready: true, readyAt: "2026-01-02T03:00:26Z" }
    expect(activityOf(made, ready, true, NOW)).toEqual([
      { source: "foo-api", at: Date.parse("2026-01-02T03:00:26Z"), text: "Ready" },
    ])
    expect(texts(ready, ready)).toEqual([])
    expect(texts(ready, { ...ready, ready: false })).toEqual([])
  })

  it("follows a copy as it starts, gets its bindings and stops", () => {
    const wait = (completed: boolean) => [
      { name: "wait-for-sql-binding", binding: "sql", completed: true },
      { name: "wait-for-cache-binding", binding: "cache", completed },
    ]
    const pod = status({ kind: "Pod", name: "foo-api-1", initContainers: wait(false) })
    const wired = { ...pod, initContainers: wait(true) }
    expect(texts(undefined, pod)).toEqual(["Copy started"])
    expect(texts(pod, wired)).toEqual(["Service bindings delivered: SQL, Cache"])
    expect(texts(wired, { ...wired, ready: true })).toEqual(["Copy ready"])
    expect(texts(wired, { ...pod, deleted: true, initContainers: [] })).toEqual(["Copy stopped"])
  })

  it("claims no time it didn't see when a page opens late", () => {
    const late = {
      ...applied,
      composed: ["Deployment"],
      ready: true,
      readyAt: "2026-01-02T03:00:26Z",
    }
    expect(texts(undefined, late, false)).toEqual(["Applied from Git", "Ready"])
    expect(texts(undefined, status({ kind: "Pod", ready: true }), false)).toEqual([])
  })
})

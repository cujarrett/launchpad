import { TestBed } from "@angular/core/testing"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import { Resource, ResourceStatus, statusKey } from "../../core/models/workspace.model"
import { guestPlan } from "../guest-create/guest-create"
import { RolloutStory, waitingNames } from "./rollout-story"

describe("waitingNames", () => {
  it("lists each part Crossplane names", () => {
    expect(waitingNames("Unready resources: deployment")).toEqual(["deployment"])
    expect(waitingNames("Unready resources: a and b")).toEqual(["a", "b"])
    expect(waitingNames("Unready resources: a, b, and c")).toEqual(["a", "b", "c"])
  })

  it("says nothing when the message leaves parts out", () => {
    expect(waitingNames("Unready resources: a, b, c, and 2 more")).toBeNull()
    expect(waitingNames("")).toBeNull()
    expect(waitingNames(undefined)).toBeNull()
  })
})

describe("RolloutStory", () => {
  const W = "guest-foo"
  const START = Date.parse("2026-01-02T03:00:00Z")
  const at = (s: number) => new Date(START + s * 1000).toISOString()

  beforeEach(() => {
    vi.useFakeTimers()
    vi.setSystemTime(START)
  })
  afterEach(() => vi.useRealTimers())

  const status = (kind: string, name: string, rest: Partial<ResourceStatus>) => ({
    [statusKey(kind, name)]: {
      workspace: W,
      kind,
      name,
      synced: true,
      ready: false,
      changedAt: at(5),
      ...rest,
    } as ResourceStatus,
  })
  const mount = (resources: Resource[]) => {
    const f = TestBed.createComponent(RolloutStory)
    const set = (inputs: Record<string, unknown>) => {
      for (const [k, v] of Object.entries(inputs)) f.componentRef.setInput(k, v)
      f.detectChanges()
    }
    set({ resources, statusMap: {} })
    const text = (css: string) =>
      (f.nativeElement as HTMLElement).querySelector(css)?.textContent?.trim()
    return {
      set,
      build: () => f.componentInstance.build(),
      title: () => text("h2"),
      count: () => text(".count"),
      clock: () => text(".clock"),
      wait: (s: number) => {
        vi.advanceTimersByTime(s * 1000)
        f.detectChanges()
      },
    }
  }
  const api = (rest: Partial<ResourceStatus> = {}) =>
    status("Api", "foo-api", { composed: ["ServiceAccount", "Sidecar", "HTTPRoute"], ...rest })

  it("draws every box from the plan, before the files exist", () => {
    const s = mount(guestPlan("Api", W))
    expect(Object.keys(s.build().boxes)).toHaveLength(6)
    expect(s.build().boxes["foo-sql"]).toMatchObject({ step: "Waiting for Git", started: false })
    s.set({ saved: true })
    expect(s.build().boxes["foo-sql"]?.step).toBe("Applying")
  })

  it("counts every object the platform makes, beside one running clock", () => {
    const s = mount(guestPlan("Api", W))
    expect(s.clock()).toBe("")
    s.wait(3)
    s.set({ statusMap: api(), elapsed: "9s" })
    s.wait(0)
    expect(s.count()).toBe("3")
    expect(s.clock()).toBe("9s")
    s.set({ statusMap: { ...api(), ...status("NoSql", "foo-nosql", { composed: ["AWS Table"] }) } })
    s.wait(30)
    expect(s.count()).toBe("4")
  })

  it("names what finished, then what the build waits on", () => {
    const s = mount(guestPlan("Api", W))
    s.wait(0)
    expect(s.title()).toBe("Writing your setup to Git")
    s.wait(4)
    s.set({ saved: true })
    s.wait(0)
    expect(s.title()).toBe("Sending it to Kubernetes")
    s.wait(3)
    s.set({ statusMap: { ...api(), ...status("ObjectStorage", "foo-store", { ready: true }) } })
    s.wait(0)
    expect(s.title()).toBe("Your cloud storage is ready")
    s.wait(3)
    expect(s.title()).toBe("Starting your website")
    s.wait(60)
    expect(s.title()).toBe("Starting your website")
  })

  it("holds a headline when boxes finish close together, then tells the newest", () => {
    const s = mount(guestPlan("Api", W))
    s.set({ saved: true, statusMap: api() })
    s.wait(10)
    const store = status("ObjectStorage", "foo-store", { ready: true })
    const spa = status("Spa", "foo-spa", { ready: true })
    const sql = status("Sql", "foo-sql", { ready: true })
    s.set({ statusMap: { ...api(), ...store } })
    s.wait(1)
    s.set({ statusMap: { ...api(), ...store, ...spa } })
    s.wait(1)
    s.set({ statusMap: { ...api(), ...store, ...spa, ...sql } })
    s.wait(0)
    expect(s.title()).toBe("Your cloud storage is ready")
    s.wait(1)
    expect(s.title()).toBe("Your PostgreSQL database is ready")
  })

  it("does not announce boxes that were ready before the page opened", () => {
    const s = mount(guestPlan("Api", W))
    s.set({
      saved: true,
      statusMap: { ...api(), ...status("ObjectStorage", "foo-store", { ready: true }) },
    })
    s.wait(3)
    expect(s.title()).toBe("Starting your website")
  })

  it("shows the full count at once when the page opens late", () => {
    const s = mount(guestPlan("Api", W))
    s.set({ statusMap: api() })
    s.wait(0)
    expect(s.count()).toBe("3")
  })

  it("says what the objects in each box do, and counts them", () => {
    const s = mount(guestPlan("Api", W))
    s.set({ statusMap: api({ composed: ["Sidecar", "Deployment", "ServiceEntry", "NewKind"] }) })
    expect(s.build().boxes["foo-api"]?.made).toMatchObject([
      { label: "Deployment", count: 1 },
      { label: "NewKind", count: 1 },
      { label: "Service mesh", count: 2 },
    ])
    expect(s.build().boxes["foo-sql"]?.made).toEqual([])
  })

  it("wires the API only once its stores and binding files are ready", () => {
    const s = mount(guestPlan("Api", W))
    const stores = (ready: boolean) => ({
      ...api(),
      ...status("Sql", "foo-sql", { ready }),
      ...status("NoSql", "foo-nosql", { ready: true }),
      ...status("ObjectStorage", "foo-store", { ready: true }),
    })
    const pod = (completed: boolean) => ({
      pod: { initContainers: ["sql", "nosql"].map((binding) => ({ binding, completed })) },
    })
    s.set({ statusMap: stores(false), podStatusMap: pod(true) })
    expect(s.build().wired).toBe(false)
    s.set({ statusMap: stores(true), podStatusMap: pod(false) })
    expect(s.build().wired).toBe(false)
    expect(s.build().boxes["foo-api"]?.step).toBe("Service bindings")
    s.set({ podStatusMap: pod(true) })
    expect(s.build().wired).toBe(true)
    expect(s.build().boxes["foo-api"]?.step).toBe("Deployment")
  })

  // Read from a live sandbox. Crossplane sends no message until the deployment exists.
  it("follows Entra through a workflow rollout that sends no message", () => {
    const s = mount(guestPlan("WorkflowSpace", W))
    const base = ["EntraApp", "EntraGrant", "ServiceAccount", "PeerAuthentication"]
    const step = (...more: string[]) => {
      s.set({
        statusMap: {
          ...api({ composed: [...base, ...more] }),
          ...status("WorkflowSpace", "foo-workflow-space", { ready: true }),
        },
      })
      return s.build().boxes["foo-api"]?.step
    }
    expect(step("Service")).toBe("Microsoft sign-in")
    const tiles = () => s.build().boxes["foo-api"]?.made.map((t) => t.label)
    expect(tiles()).not.toContain("Deployment")
    expect(step("Deployment")).toBe("Deployment")
  })
})

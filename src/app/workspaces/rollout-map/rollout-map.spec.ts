import { TestBed } from "@angular/core/testing"
import { describe, expect, it, vi } from "vitest"
import { Resource, ResourceStatus, statusKey } from "../../core/models/workspace.model"
import { RolloutMap, waitingNames } from "./rollout-map"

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

describe("RolloutMap", () => {
  const W = "guest-foo"
  const resource = (kind: string, name: string) =>
    ({ kind, name, namespace: W, spec: {} }) as Resource
  const status = (kind: string, name: string, rest: Partial<ResourceStatus>) => ({
    [statusKey(kind, name)]: {
      workspace: W,
      kind,
      name,
      synced: true,
      ready: false,
      ...rest,
    } as ResourceStatus,
  })
  const mount = (inputs: Record<string, unknown>) => {
    const f = TestBed.createComponent(RolloutMap)
    for (const [k, v] of Object.entries({ resources: [], statusMap: {}, ...inputs }))
      f.componentRef.setInput(k, v)
    f.detectChanges()
    return f.nativeElement as HTMLElement
  }
  const count = (el: HTMLElement, css: string) => el.querySelectorAll(css).length

  it("draws every line from the plan, before the files exist", () => {
    const el = mount({ plan: ["Website", "API", "SQL database"] })
    expect(count(el, ".station .name")).toBe(6)
  })

  const ready = (el: HTMLElement) =>
    [...el.querySelectorAll(".stop.ready text")].map((t) => t.textContent)
  const api = status("Api", "api", {
    composed: ["Deployment", "ServiceAccount", "Sidecar", "HTTPRoute", "AWS Role"],
    message: "Unready resources: deployment and binding-secret-nosql",
  })

  it("turns each stop green on its own", () => {
    const el = mount({ resources: [resource("Api", "api")], statusMap: api })
    expect(ready(el)).toEqual(["SPIFFE identity", "Service mesh mTLS", "Public URL"])
    expect(el.querySelector(".stop.next text")?.textContent).toBe("Deployment")
    expect(el.querySelector(".fact strong")?.textContent).toBe("API, SPIFFE identity:")
  })

  it("keeps each fact up for its full time while stops turn green around it", () => {
    vi.useFakeTimers()
    try {
      const f = TestBed.createComponent(RolloutMap)
      const told = () => f.nativeElement.querySelector(".fact strong")?.textContent
      const show = (composed: string[]) => {
        f.componentRef.setInput("statusMap", status("Api", "api", { composed }))
        f.detectChanges()
      }
      f.componentRef.setInput("resources", [resource("Api", "api")])
      show(["ServiceAccount"])
      expect(told()).toBe("API, SPIFFE identity:")
      vi.advanceTimersByTime(3000)
      show(["ServiceAccount", "Sidecar"])
      show(["ServiceAccount", "Sidecar", "HTTPRoute"])
      vi.advanceTimersByTime(2900)
      f.detectChanges()
      expect(told()).toBe("API, SPIFFE identity:")
      vi.advanceTimersByTime(200)
      f.detectChanges()
      expect(told()).toBe("API, Public URL:")
      // One dot on the map is ringed, and it is the one in the text.
      const ringed = [...f.nativeElement.querySelectorAll(".stop.told text")]
      expect(ringed.map((t) => t.textContent)).toEqual(["Public URL"])
      f.destroy()
    } finally {
      vi.useRealTimers()
    }
  })

  // Read from a live sandbox. Crossplane sends no message until the deployment exists.
  it("follows Entra through a workflow rollout that sends no message", () => {
    const base = ["Entra Application", "Entra Principal", "ServiceAccount", "PeerAuthentication"]
    const at = (...more: string[]) =>
      mount({
        resources: [resource("Api", "api"), resource("WorkflowSpace", "space")],
        statusMap: {
          ...status("Api", "api", { composed: [...base, ...more] }),
          ...status("WorkflowSpace", "space", { ready: true, composed: ["TemporalNamespace"] }),
        },
      }).querySelector(".stop.next text")?.textContent
    expect(at()).toBe("Entra app")
    expect(at("Entra RoleAssignment")).toBe("Temporal access")
    expect(at("Entra RoleAssignment", "Deployment")).toBe("Deployment")
  })

  it("takes the website to Live without waiting for the API", () => {
    const el = mount({
      resources: [resource("Spa", "web"), resource("Api", "api")],
      statusMap: { ...api, ...status("Spa", "web", { ready: true }) },
    })
    expect(count(el, ".leave.ready")).toBe(1)
  })

  it("leads with the clock while it builds", () => {
    const el = mount({ plan: ["API"], elapsed: "14s" })
    expect(el.querySelector("h2")?.textContent?.replace(/\s+/g, " ").trim()).toBe("Going live 14s")
  })

  it("lists a box's steps when clicked, and closes on a second click", () => {
    const f = TestBed.createComponent(RolloutMap)
    f.componentRef.setInput("resources", [resource("Api", "api")])
    f.componentRef.setInput("statusMap", api)
    f.detectChanges()
    const el = f.nativeElement as HTMLElement
    const click = () => {
      el.querySelector(".kind")!.dispatchEvent(new Event("click"))
      f.detectChanges()
    }
    click()
    expect(count(el, ".steps li.ready")).toBe(3)
    expect(el.querySelector(".steps li.next strong")?.textContent).toBe("Deployment")
    click()
    expect(count(el, ".steps")).toBe(0)
  })

  it("clears the map once live", () => {
    const el = mount({ resources: [resource("Api", "api")], statusMap: api, done: true })
    expect(el.textContent?.trim()).toBe("")
    expect(el.querySelector("svg")).toBeNull()
  })

  it("joins a store to the API, and binds once the store and its files are ready", () => {
    const resources = [resource("Api", "api"), resource("NoSql", "table")]
    const pod = (completed: boolean) => ({
      pod: { initContainers: [{ binding: "nosql", completed }] },
    })
    const at = (storeReady: boolean, completed: boolean) =>
      mount({
        resources,
        statusMap: {
          ...api,
          ...status("NoSql", "table", { ready: storeReady, composed: ["AWS Table"] }),
        },
        podStatusMap: pod(completed),
      })
    expect(count(at(false, true), ".leave.ready")).toBe(0)
    expect(ready(at(false, true))).not.toContain("Service binding")
    expect(count(at(true, false), ".leave.ready")).toBe(1)
    expect(ready(at(true, false))).not.toContain("Service binding")
    expect(ready(at(true, true))).toContain("Service binding")
    expect(ready(at(true, true))).not.toContain("Deployment")
  })
})

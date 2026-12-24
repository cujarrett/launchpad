import { TestBed } from "@angular/core/testing"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import { ResourceStatus } from "../../core/models/workspace.model"
import { TryWorkflow } from "./try-workflow"

const pod = (name: string) => ({ kind: "Pod", name, ready: true }) as ResourceStatus

const order = (step: string, plainCharged: boolean) => ({
  workflow: {
    steps: ["charge", "pack", "ship", "email"].map((name) => ({
      name,
      status: name === step ? "running" : "waiting",
      worker: name === step ? "api-1" : "",
    })),
    handoffs: 0,
    done: false,
  },
  plain: { worker: "api-1", steps: ["done", "running", "waiting", "waiting"], stuck: false },
  payments: { attempts: 1, charges: 1, plainCharged },
  events: null,
})

describe("TryWorkflow", () => {
  beforeEach(() => vi.useFakeTimers())
  afterEach(() => {
    vi.useRealTimers()
    vi.unstubAllGlobals()
  })

  it("crashes the worker by itself, once, after the card is charged", async () => {
    let view = order("charge", false)
    let unplugStatus = 409
    const unplugs: string[] = []
    vi.stubGlobal("fetch", async (url: string) => {
      if (url.endsWith("/unplug")) {
        unplugs.push(url)
        return new Response(null, { status: unplugStatus })
      }
      return Response.json(url.endsWith("/orders") ? { id: "order-1" } : view)
    })
    const f = TestBed.createComponent(TryWorkflow)
    f.componentRef.setInput("host", "demo.test")
    f.componentRef.setInput("apiName", "api")
    f.componentRef.setInput("podStatusMap", { a: pod("api-1"), b: pod("api-2") })
    f.detectChanges()

    await f.componentInstance.placeOrder()
    await vi.advanceTimersByTimeAsync(1500)
    expect(unplugs).toHaveLength(0)

    // A refused crash is tried again on the next poll.
    view = order("pack", true)
    await vi.advanceTimersByTimeAsync(1000)
    expect(unplugs).toHaveLength(1)
    unplugStatus = 202
    await vi.advanceTimersByTimeAsync(3000)
    expect(unplugs).toHaveLength(2)
    f.destroy()
  })
})

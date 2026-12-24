import { TestBed } from "@angular/core/testing"
import { of, throwError } from "rxjs"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import { WorkspaceService } from "../../core/services/workspace.service"
import { TryApp } from "./try-app"

async function runWith(response: () => Response) {
  vi.stubGlobal("fetch", async () => response())
  const f = TestBed.createComponent(TryApp)
  f.componentRef.setInput("appHost", "demo1.test")
  f.componentRef.setInput("apiHost", "demo1-api.test")
  f.componentRef.setInput("elapsed", "31s")
  await f.componentInstance.run()
  f.detectChanges()
  return f.nativeElement as HTMLElement
}

function baseline(answer: () => unknown) {
  TestBed.overrideProvider(WorkspaceService, { useValue: { getGuestBaseline: answer } })
}

describe("TryApp", () => {
  beforeEach(() => baseline(() => of({ Cache: 5 })))
  afterEach(() => vi.unstubAllGlobals())

  it("opens the app from the first screen, and starts the live numbers", () => {
    vi.stubGlobal("fetch", async () => Response.json({ integrations: [] }))
    const f = TestBed.createComponent(TryApp)
    f.componentRef.setInput("appHost", "demo1.test")
    f.componentRef.setInput("apiHost", "demo1-api.test")
    f.detectChanges()
    const link = (f.nativeElement as HTMLElement).querySelector("a")!
    expect(link.getAttribute("href")).toBe("https://demo1.test")
    link.addEventListener("click", (e) => e.preventDefault())
    link.click()
    f.detectChanges()
    expect(f.nativeElement.querySelector(".idle")).toBeNull()
  })

  it("leads with the slowest round trip", async () => {
    const el = await runWith(() =>
      Response.json({
        integrations: [
          { name: "SQL Database", status: "ok", detail: "wrote row, 3 total (9ms)" },
          {
            name: "Object Storage",
            status: "ok",
            detail: "wrote, read, and deleted object (140ms)",
          },
        ],
      }),
    )
    expect(el.querySelector("h2")?.textContent).toBe("Your app went live in 31s.")
    expect(el.querySelector(".lead")?.textContent).toBe(
      "Two data stores. Written and read back in 140 ms.",
    )
    expect(el.querySelector("a")?.getAttribute("href")).toBe("https://demo1.test")
  })

  it("does not claim a win when a store is still starting or the API is down", async () => {
    const starting = await runWith(() =>
      Response.json({ integrations: [{ name: "Cache", status: "starting" }] }),
    )
    expect(starting.querySelector(".lead")?.textContent).toContain("Almost ready")
    const down = await runWith(() => new Response(null, { status: 503 }))
    expect(down.querySelector(".lead")?.textContent).toContain("No answer yet")
  })

  it("refreshes by itself, with no button left to press", async () => {
    vi.useFakeTimers()
    let ms = 140
    const el = await runWith(() =>
      Response.json({ integrations: [{ name: "Cache", status: "ok", detail: `visit (${ms}ms)` }] }),
    )
    expect(el.querySelector("button")).toBeNull()
    expect(el.querySelector("path:not(.usual)")?.getAttribute("d")?.split("L")).toHaveLength(2)
    ms = 90
    await vi.advanceTimersByTimeAsync(5000)
    TestBed.tick()
    expect(el.querySelector(".lead")?.textContent).toBe(
      "One data store. Written and read back in 90 ms.",
    )
    expect(el.querySelector("path:not(.usual)")?.getAttribute("d")?.split("L")).toHaveLength(3)
    vi.useRealTimers()
  })

  it("compares each store with the platform, and works without a baseline", async () => {
    const cache = () =>
      Response.json({ integrations: [{ name: "Cache", status: "ok", detail: "visit (3ms)" }] })
    const el = await runWith(cache)
    expect([...el.querySelectorAll("small span")].map((e) => e.textContent)).toEqual([
      "Platform 5 ms",
      "▼ 2 ms faster",
    ])
    expect(el.querySelector(".usual")).not.toBeNull()

    TestBed.resetTestingModule()
    baseline(() => throwError(() => new Error("503")))
    const without = await runWith(cache)
    expect(without.querySelector("small")).toBeNull()
    expect(without.querySelector("strong")?.textContent).toBe("3 ms")
    expect(without.querySelector("svg")).not.toBeNull()
  })
})

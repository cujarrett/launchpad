import { TestBed } from "@angular/core/testing"
import { Subject } from "rxjs"
import { describe, expect, it } from "vitest"
import { WorkspaceService } from "../../core/services/workspace.service"
import { GuestTune } from "./guest-tune"

describe("GuestTune", () => {
  it("suggests the next change only once the last one has finished", () => {
    const save = new Subject<void>()
    TestBed.configureTestingModule({
      providers: [{ provide: WorkspaceService, useValue: { patchGuestApi: () => save } }],
    })
    const f = TestBed.createComponent(GuestTune)
    const el = f.nativeElement as HTMLElement
    const idea = () => el.querySelector(".idea")?.textContent
    const highlighted = () => el.querySelectorAll(".sandbox-btn").length
    f.componentRef.setInput("workspace", "guest-demo")
    f.componentRef.setInput("api", { name: "demo", kind: "Api", spec: { sqlRef: "db" } })
    f.componentRef.setInput("kind", "Api")
    f.componentRef.setInput("applied", async () => {})
    f.detectChanges()
    expect(idea()).toBe("Run 3 copies now.")
    expect(highlighted()).toBe(1)

    el.querySelectorAll<HTMLButtonElement>(".choices button")[2].click()
    f.detectChanges()
    el.querySelector<HTMLButtonElement>(".apply")!.click()
    f.detectChanges()
    expect(idea()).toBe("")

    f.componentRef.setInput("rolling", true)
    f.componentRef.setInput("api", {
      name: "demo",
      kind: "Api",
      spec: { sqlRef: "db", replicas: 3, cache: { enabled: true } },
    })
    f.detectChanges()
    expect(idea()).toBe("")
    expect(highlighted()).toBe(0)
  })

  it("brings the suggestion back when the rollout ends", () => {
    TestBed.configureTestingModule({
      providers: [{ provide: WorkspaceService, useValue: {} }],
    })
    const f = TestBed.createComponent(GuestTune)
    const el = f.nativeElement as HTMLElement
    f.componentRef.setInput("workspace", "guest-demo")
    f.componentRef.setInput("api", { name: "demo", kind: "Api", spec: { sqlRef: "db" } })
    f.componentRef.setInput("kind", "Api")
    f.componentRef.setInput("applied", async () => {})
    f.componentRef.setInput("rolling", true)
    f.detectChanges()
    expect(el.querySelector(".sandbox-btn")).toBeNull()

    f.componentRef.setInput("rolling", false)
    f.detectChanges()
    expect(el.querySelector(".idea")?.textContent).toBe("Run 3 copies now.")
    expect(el.querySelectorAll(".sandbox-btn").length).toBe(1)
  })
})

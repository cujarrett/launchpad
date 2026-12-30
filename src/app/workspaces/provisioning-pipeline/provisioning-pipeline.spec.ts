import { TestBed } from "@angular/core/testing"
import { describe, expect, it, vi } from "vitest"
import { Resource, ResourceStatus, statusKey } from "../../core/models/workspace.model"
import { WorkspaceService } from "../../core/services/workspace.service"
import { ProvisioningPipeline } from "./provisioning-pipeline"

describe("ProvisioningPipeline", () => {
  it("shows the real build time to a tab that comes back minutes later", () => {
    const recordGuestPhase = vi.fn()
    TestBed.overrideProvider(WorkspaceService, { useValue: { recordGuestPhase } })
    const clicked = Date.now() - 5 * 60_000
    const at = (s: number) => new Date(clicked + s * 1000).toISOString()
    const status = (kind: string, readyAt: string) => ({
      [statusKey(kind, "foo")]: { kind, name: "foo", synced: true, ready: true, readyAt },
    })
    const f = TestBed.createComponent(ProvisioningPipeline)
    const set = (inputs: Record<string, unknown>) => {
      for (const [k, v] of Object.entries(inputs)) f.componentRef.setInput(k, v)
      f.detectChanges()
    }
    set({
      workspace: "guest-foo",
      allPreviewsReady: true,
      resources: ["Sql", "Api"].map((kind) => ({ name: "foo", kind, spec: {} }) as Resource),
      statusMap: { ...status("Sql", at(22)), ...status("Api", at(31)) } as Record<
        string,
        ResourceStatus
      >,
    })
    // The start is not known yet, so no time shows and nothing is recorded.
    expect(f.componentInstance.totalDuration()).toBeNull()
    expect(recordGuestPhase).not.toHaveBeenCalled()

    set({ minPhaseTime: clicked, initialPhaseTimes: { "0": at(0) } })
    expect(f.componentInstance.totalDuration()).toBe("31s")
    expect(recordGuestPhase).toHaveBeenCalledOnce()
  })

  it("saves a finish the server already knew, so a later change can't move it", () => {
    const recordGuestPhase = vi.fn()
    TestBed.overrideProvider(WorkspaceService, { useValue: { recordGuestPhase } })
    const clicked = Date.now() - 3 * 60_000
    const at = (s: number) => new Date(clicked + s * 1000).toISOString()
    const f = TestBed.createComponent(ProvisioningPipeline)
    for (const [k, v] of Object.entries({
      workspace: "guest-foo",
      allPreviewsReady: false,
      resources: [],
      statusMap: {},
      minPhaseTime: clicked,
      initialPhaseTimes: { "0": at(0) },
      initialDoneTime: at(31),
    }))
      f.componentRef.setInput(k, v)
    f.detectChanges()

    expect(f.componentInstance.totalDuration()).toBe("31s")
    expect(recordGuestPhase).toHaveBeenCalledExactlyOnceWith("guest-foo", "", true)
  })
})

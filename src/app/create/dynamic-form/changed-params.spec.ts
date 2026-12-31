import { TestBed } from "@angular/core/testing"
import { of } from "rxjs"
import { describe, expect, it, vi } from "vitest"
import { parseSchema } from "../../core/models/field.model"
import { SchemaService } from "../../core/services/schema.service"
import { WorkspaceService } from "../../core/services/workspace.service"
import { changedParams, DynamicForm } from "./dynamic-form"

describe("changedParams", () => {
  it("sends only what differs, and null for what was cleared", () => {
    expect(
      changedParams({ size: "sm", replicas: 1, host: "a" }, { size: "sm", replicas: 2 }, {}, []),
    ).toEqual({ replicas: 2, host: null })
  })

  it("points a binding at the backend its database runs on", () => {
    const sql = {
      name: "foo",
      kind: "Sql" as const,
      namespace: "",
      spec: { backend: "public-cloud" },
    }
    expect(changedParams({}, { sqlRef: "foo" }, {}, [sql])).toEqual({
      sqlRef: { name: "foo", backend: "public-cloud" },
    })
  })

  it("keeps the other buckets when the first one changes", () => {
    const original = { objectStorageRefs: [{ name: "a" }, { name: "b" }] }
    expect(
      changedParams({ objectStorageRefs: "a" }, { objectStorageRefs: "c" }, original, []),
    ).toEqual({ objectStorageRefs: [{ name: "c" }, { name: "b" }] })
  })
})

describe("DynamicForm editing", () => {
  const fields = parseSchema({
    required: ["image"],
    properties: {
      image: { type: "string" },
      replicas: { type: "integer", default: 1, minimum: 1, maximum: 5, editable: true },
      port: { type: "integer", default: 1, minimum: 1, editable: true },
      size: { type: "string", enum: ["sm", "md"], default: "sm", editable: true },
      callsClusterApi: { type: "boolean", default: false },
      workflowSpaceRef: { type: "object", required: ["name"], properties: { name: {} } },
    },
  })

  async function open(spec: Record<string, unknown>, editable = true) {
    const editResource = vi.fn(() => of(undefined))
    TestBed.configureTestingModule({
      providers: [
        {
          provide: SchemaService,
          useValue: {
            getFields: () => of(editable ? fields : fields.map((f) => ({ ...f, editable: false }))),
          },
        },
        { provide: WorkspaceService, useValue: { getResources: () => of([]), editResource } },
      ],
    })
    const f = TestBed.createComponent(DynamicForm)
    f.componentRef.setInput("workspace", "foo")
    f.componentRef.setInput("kind", "Api")
    f.componentRef.setInput("mode", "edit")
    f.componentRef.setInput("resourceName", "foo-api")
    f.componentRef.setInput("initialValues", spec)
    const el = f.nativeElement as HTMLElement
    await vi.waitFor(() => {
      f.detectChanges()
      expect(el.querySelector("form")).not.toBeNull()
    })
    const save = () =>
      [...el.querySelectorAll("button")].find((b) => b.textContent?.trim() === "Save")
    return { f, el, save, editResource }
  }

  it("offers a short range as a list, and saves the pick as a number", async () => {
    const { f, el, save, editResource } = await open({ image: "bar", replicas: 1 })
    const list = [...el.querySelectorAll("select")].find((x) => x.options.length === 5)!
    expect([...list.options].map((o) => o.text.trim())).toEqual(["1", "2", "3", "4", "5"])
    list.selectedIndex = 2
    list.dispatchEvent(new Event("change"))
    f.detectChanges()
    save()!.click()
    expect(editResource).toHaveBeenCalledWith("foo", "foo-api", { replicas: 3 })
  })

  it("waits for a change, then saves that change alone", async () => {
    const { f, el, save, editResource } = await open({ image: "bar", provides: [{ name: "baz" }] })
    expect(save()!.disabled).toBe(true)
    el.querySelector<HTMLButtonElement>('[aria-label="Increase Port"]')!.click()
    f.detectChanges()
    expect(save()!.disabled).toBe(false)
    save()!.click()
    await f.whenStable()
    expect(editResource).toHaveBeenCalledWith("foo", "foo-api", { port: 2 })
  })

  it("stays open after a save, and sends only the next change", async () => {
    const { f, el, save, editResource } = await open({ image: "bar" })
    const increase = () => {
      el.querySelector<HTMLButtonElement>('[aria-label="Increase Port"]')!.click()
      f.detectChanges()
    }
    increase()
    save()!.click()
    await f.whenStable()
    f.detectChanges()
    expect(save()!.disabled).toBe(true)
    const list = [...el.querySelectorAll("select")].find((x) => x.options.length === 5)!
    list.selectedIndex = 2
    list.dispatchEvent(new Event("change"))
    f.detectChanges()
    save()!.click()
    expect(editResource).toHaveBeenLastCalledWith("foo", "foo-api", { replicas: 3 })
  })

  it("offers no Save when the API accepts no changes", async () => {
    const { save } = await open({ image: "bar" }, false)
    expect(save()).toBeUndefined()
  })
})

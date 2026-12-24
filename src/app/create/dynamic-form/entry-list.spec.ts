import { TestBed } from "@angular/core/testing"
import { describe, expect, it } from "vitest"
import { parseSchema } from "../../core/models/field.model"
import { entriesValid, EntryList } from "./entry-list"

const text = { type: "string", pattern: "^[a-z.-]+$" }
const caller = { type: "object", required: ["app"], properties: { app: text } }
const [consumes, provides] = parseSchema({
  properties: {
    consumes: {
      type: "array",
      items: {
        type: "object",
        properties: { app: text, namespace: text, host: text, address: text },
      },
    },
    provides: {
      type: "array",
      items: {
        type: "object",
        required: ["name", "callers"],
        properties: { name: text, callers: { type: "array", items: caller } },
      },
    },
  },
}).map((f) => f.children!)

describe("entriesValid", () => {
  it("wants one destination per outgoing call", () => {
    expect(entriesValid(consumes, [{ host: "api.example.com" }])).toBe(true)
    expect(entriesValid(consumes, [{ app: "foo", namespace: "bar" }])).toBe(true)
    expect(entriesValid(consumes, [{ app: "foo" }])).toBe(false)
    expect(entriesValid(consumes, [{ host: "foo.com", address: "a" }])).toBe(false)
    expect(entriesValid(consumes, [{}])).toBe(false)
  })

  it("checks required settings and patterns, down into nested lists", () => {
    expect(entriesValid(provides, [{ name: "foo", callers: [] }])).toBe(true)
    expect(entriesValid(provides, [{ name: "foo" }])).toBe(false)
    expect(entriesValid(provides, [{ name: "foo", callers: [{ app: "BAR" }] }])).toBe(false)
  })
})

describe("EntryList", () => {
  it("changes one setting and leaves the other entries alone", () => {
    const f = TestBed.createComponent(EntryList)
    const value = [{ host: "foo.com" }, { host: "bar.com" }]
    f.componentRef.setInput("fields", consumes)
    f.componentRef.setInput("value", value)
    f.detectChanges()
    let out: unknown[] = []
    f.componentInstance.changed.subscribe((v) => (out = v))
    const box = f.nativeElement.querySelectorAll("input")[1] as HTMLInputElement
    box.value = "baz.com"
    box.dispatchEvent(new Event("input"))
    expect(out).toEqual([{ host: "foo.com" }, { host: "baz.com" }])
    expect(out[0]).toBe(value[0])
  })
})

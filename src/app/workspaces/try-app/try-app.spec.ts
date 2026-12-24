import { TestBed } from "@angular/core/testing"
import { describe, expect, it } from "vitest"
import { TryApp } from "./try-app"

describe("TryApp", () => {
  it("says how long the build took, and links to the app", () => {
    const f = TestBed.createComponent(TryApp)
    f.componentRef.setInput("appHost", "demo1.test")
    f.detectChanges()
    const el = f.nativeElement as HTMLElement
    expect(el.querySelector("h2")?.textContent).toBe("Your app is live.")
    expect(el.querySelector("a")?.getAttribute("href")).toBe("https://demo1.test")

    f.componentRef.setInput("elapsed", "31s")
    f.detectChanges()
    expect(el.querySelector("h2")?.textContent).toBe("Your app went live in 31s.")
  })
})

import { Component } from "@angular/core"
import { TestBed } from "@angular/core/testing"
import { provideRouter, Router } from "@angular/router"
import { routes } from "./app.routes"

@Component({ template: "" })
class Page {}

describe("routes", () => {
  it.each([
    ["/workspaces/guest-cosmic-llama", "/workspaces/guest-cosmic-llama"],
    ["/workspaces/..%2F..%2Fguest%2Fworkspaces", "/"],
    ["/workspaces/a%3Fb", "/"],
  ])("opens %s as %s", async (link, opened) => {
    TestBed.configureTestingModule({
      providers: [
        // Only the matching is under test, so every page is empty.
        provideRouter(
          routes.map((r) => (r.loadComponent ? { ...r, loadComponent: () => Page } : r)),
        ),
      ],
    })
    const router = TestBed.inject(Router)
    await router.navigateByUrl(link)
    expect(router.url).toBe(opened)
  })
})

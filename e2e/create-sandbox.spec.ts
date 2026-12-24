import { test, expect } from "@playwright/test"

// End-to-end smoke test for the guest sandbox flow: Try the Sandbox, pick the
// app demo, and confirm every resource card renders without a manual refresh.
// Hits the real backend and creates a real, short-lived guest sandbox.
// Needs either `npm run start:prod-api` running or launchpad-api port-forwarded
// to localhost:8080 (see playwright.config.ts).
test("building the app demo renders every card without a refresh", async ({ page }) => {
  await page.goto("/")

  await page.getByRole("button", { name: /Try the Sandbox/i }).click()

  // The picker opens on the home page. Picking a demo creates the sandbox and starts the build.
  await expect(page.getByText(/what do you want to try/i)).toBeVisible()
  await page.getByRole("button", { name: /App with real data/i }).click()

  await page.waitForURL(/\/workspaces\/guest-/, { timeout: 10_000 })

  // The regression this guards against: resources arrive server-side but the
  // page never renders them, leaving "No resources yet" until a hard refresh.
  // The map draws idle stations from the plan, so only a station that has started
  // building proves the page received that resource.
  for (const name of ["Website", "API", "SQL database", "NoSQL database", "Object storage"]) {
    await expect(
      page.locator(".station:not(.idle) .name").getByText(name, { exact: true }),
    ).toBeVisible({ timeout: 30_000 })
  }

  await expect(page.getByText(/no resources yet/i)).not.toBeVisible()
  // The picker coming back would invite a second build of everything.
  await expect(page.getByText(/what do you want to try/i)).not.toBeVisible()
})

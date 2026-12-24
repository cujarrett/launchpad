import { HttpClient, provideHttpClient, withInterceptors } from "@angular/common/http"
import { HttpTestingController, provideHttpClientTesting } from "@angular/common/http/testing"
import { TestBed } from "@angular/core/testing"
import { MsalService } from "@azure/msal-angular"
import { firstValueFrom } from "rxjs"
import { authInterceptor } from "./auth.interceptor"

const tick = () => new Promise((resolve) => setTimeout(resolve))

describe("authInterceptor", () => {
  let redirects: number
  let tokenFails: boolean

  beforeEach(() => {
    redirects = 0
    tokenFails = false
    const instance = {
      getActiveAccount: () => ({ username: "owner" }),
      getAllAccounts: () => [],
      acquireTokenSilent: async () => {
        if (tokenFails) throw new Error("no token")
        return { accessToken: "abc" }
      },
      acquireTokenRedirect: async () => void redirects++,
    }
    TestBed.configureTestingModule({
      providers: [
        provideHttpClient(withInterceptors([authInterceptor])),
        provideHttpClientTesting(),
        { provide: MsalService, useValue: { instance } },
      ],
    })
  })

  it("hands a refused write to the caller instead of signing in again", async () => {
    const result = firstValueFrom(TestBed.inject(HttpClient).post("/api/x", {})).catch((e) => e)
    await tick()
    const call = TestBed.inject(HttpTestingController).expectOne("/api/x")
    expect(call.request.headers.get("Authorization")).toBe("Bearer abc")
    call.flush("no", { status: 403, statusText: "Forbidden" })
    expect((await result).status).toBe(403)
    expect(redirects).toBe(0)
  })

  it("signs in again when a write has no token", async () => {
    tokenFails = true
    TestBed.inject(HttpClient).post("/api/x", {}).subscribe()
    await tick()
    TestBed.inject(HttpTestingController).expectNone("/api/x")
    expect(redirects).toBe(1)
  })
})

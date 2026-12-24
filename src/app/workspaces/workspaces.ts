import {
  ChangeDetectionStrategy,
  Component,
  computed,
  inject,
  OnDestroy,
  OnInit,
  signal,
} from "@angular/core"
import { Router, RouterLink } from "@angular/router"
import { FormsModule } from "@angular/forms"
import { firstValueFrom } from "rxjs"
import { WorkspaceService } from "../core/services/workspace.service"
import { httpErrorMessage } from "../core/http-error"
import { RoleService } from "../core/services/role.service"
import { Workspace } from "../core/models/workspace.model"
import { SandboxMap } from "../sandbox-map/sandbox-map"
import { GuestCreate } from "./guest-create/guest-create"
import { ResourceKind } from "../core/models/workspace.model"
import { WorkspaceList } from "./workspace-list/workspace-list"

const GUEST_MAX = 5

const GUEST_WORDS_1 = [
  "atomic",
  "banana",
  "blazing",
  "chrome",
  "cosmic",
  "disco",
  "electric",
  "frozen",
  "fuzzy",
  "golden",
  "haunted",
  "jazzy",
  "laser",
  "magic",
  "midnight",
  "neon",
  "phantom",
  "quantum",
  "rubber",
  "shadow",
  "silver",
  "turbo",
  "velvet",
]

const GUEST_WORDS_2 = [
  "anvil",
  "burrito",
  "cactus",
  "cannon",
  "factory",
  "hamster",
  "jelly",
  "llama",
  "napkin",
  "penguin",
  "pickle",
  "pirate",
  "pretzel",
  "rocket",
  "spatula",
  "taco",
  "toaster",
  "tornado",
  "volcano",
  "waffle",
  "wizard",
]

function pickRandom<T>(arr: T[]): T {
  return arr[Math.floor(Math.random() * arr.length)]
}

// Max combined word length keeps generated Kubernetes resource names within AWS (64 char)
// and Kubernetes (63 char) limits. The tightest constraint is the init container name:
// wait-for-object-storage-{w1}-{w2}-store-binding (48 fixed chars → w1+w2 <= 15).
const GUEST_NAME_MAX_WORD_LENGTH = 15

// pickGuestName avoids both full-name collisions (used) and reusing a word
// that's already part of another active sandbox's name (excludeWords1/2) -
// two sandboxes named e.g. "silver-turtle" and "blue-turtle" are confusingly
// similar even though the full names differ. Falls back to the unfiltered
// word lists if excluding active words would leave nothing to pick from.
function pickGuestName(
  used: Set<string>,
  excludeWords1: Set<string> = new Set(),
  excludeWords2: Set<string> = new Set(),
): string {
  const filtered1 = GUEST_WORDS_1.filter((w) => !excludeWords1.has(w))
  const filtered2 = GUEST_WORDS_2.filter((w) => !excludeWords2.has(w))
  const words1 = filtered1.length ? filtered1 : GUEST_WORDS_1
  const words2 = filtered2.length ? filtered2 : GUEST_WORDS_2
  for (let i = 0; i < 100; i++) {
    const w1 = pickRandom(words1)
    const w2 = pickRandom(words2)
    if (!used.has(`${w1}-${w2}`) && w1.length + w2.length <= GUEST_NAME_MAX_WORD_LENGTH)
      return `${w1}-${w2}`
  }
  // Fallback: filter to valid-length pairs and pick from those
  const validPairs = words1.flatMap((w1) =>
    words2
      .filter((w2) => w1.length + w2.length <= GUEST_NAME_MAX_WORD_LENGTH)
      .map((w2) => `${w1}-${w2}`),
  )
  return pickRandom(validPairs.filter((n) => !used.has(n)) || validPairs)
}

@Component({
  selector: "app-workspaces",
  imports: [RouterLink, FormsModule, SandboxMap, GuestCreate, WorkspaceList],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <div class="page">
      @if (showPicker()) {
        <app-guest-create
          (picked)="launchGuestWorkspace($event)"
          (cancelled)="pickingDemo.set(false)"
        />
      } @else if (!roleService.isContributor()) {
        <div class="sandbox-cta">
          <p class="sandbox-hero">
            You declare what you want.<span>The platform puts it in the air.</span>
          </p>
          @if (guestCount() >= guestMax) {
            <p class="muted" style="font-size:0.85rem">{{ sandboxFullMessage() }}</p>
            <a class="how-btn" routerLink="/how-it-works">How it works</a>
          } @else {
            <div class="cta-actions">
              <button class="sandbox-btn" (click)="pickingDemo.set(true)">Try the sandbox</button>
              <a class="how-btn" routerLink="/how-it-works">How it works</a>
            </div>
            <p class="sandbox-tagline">Real infrastructure. Powered by Kubernetes and AWS.</p>
            @if (createGuestError()) {
              <p class="field-error">{{ createGuestError() }}</p>
            }
          }
        </div>
      }

      @if (roleService.isContributor()) {
        <div class="page-header">
          <h1>Workspaces</h1>
          <div class="tools">
            <a class="how-link" routerLink="/how-it-works">How it works</a>
            <input
              #findInput
              type="search"
              placeholder="Find a workspace"
              aria-label="Find a workspace"
              (input)="find.set(findInput.value)"
            />
            @if (!creatingWorkspace()) {
              <button (click)="creatingWorkspace.set(true)">New workspace</button>
            }
          </div>
        </div>
      }

      @if (creatingWorkspace()) {
        <form class="create-panel" (ngSubmit)="submitNewWorkspace()">
          <label>
            Workspace name
            <input
              #nameInput
              type="text"
              [value]="newWorkspaceName()"
              (input)="newWorkspaceName.set(nameInput.value)"
              placeholder="my-workspace"
              pattern="[a-z0-9][-a-z0-9]*[a-z0-9]|[a-z0-9]"
              required
              autofocus
            />
          </label>
          @if (createWorkspaceError()) {
            <p class="field-error">{{ createWorkspaceError() }}</p>
          }
          <div class="form-actions">
            <button type="submit" [disabled]="savingWorkspace() || !newWorkspaceName()">
              {{ savingWorkspace() ? "Creating…" : "Create" }}
            </button>
            <button type="button" class="secondary" (click)="cancelNewWorkspace()">Cancel</button>
          </div>
        </form>
      }

      @if (showPicker()) {
        <!-- The picker stands alone so the demo choice gets full attention. -->
      } @else if (loading()) {
        <p class="muted">Loading...</p>
      } @else if (error()) {
        <p class="field-error">{{ error() }}</p>
      } @else if (myWorkspaces().length === 0 && guestWorkspaces().length === 0) {
        <p class="muted">No workspaces found.</p>
      } @else {
        @if (guestWorkspaces().length > 0) {
          <section [class.last]="roleService.isContributor()">
            <p class="section-label">
              Active sandboxes · {{ slotsRemaining() }} of {{ guestMax }} free
            </p>
            <div class="card-grid">
              @for (workspace of guestWorkspaces(); track workspace.name) {
                <a
                  class="workspace-tile guest-tile"
                  [class.expired]="!!workspace.expiresAt && isExpired(workspace.expiresAt)"
                  [routerLink]="['/workspaces', workspace.name]"
                >
                  <span class="guest-name">{{ workspace.name.replace("guest-", "") }}</span>
                  @if (workspace.expiresAt) {
                    <span class="guest-ttl" [class.expiring]="isExpiringSoon(workspace.expiresAt)">
                      {{ countdown(workspace.expiresAt) }}
                    </span>
                  }
                </a>
              }
            </div>
          </section>
        }
        @if (myWorkspaces().length > 0) {
          @if (!roleService.isContributor() || guestWorkspaces().length > 0) {
            <p class="section-label">Matt's workspaces</p>
          }
          <app-workspace-list
            [workspaces]="myWorkspaces()"
            [find]="find()"
            [limit]="roleService.isContributor() ? 0 : visitorLimit"
            [showProblems]="roleService.isContributor()"
          />
        }
      }
    </div>
    @if (!roleService.isContributor()) {
      <app-sandbox-map />
    }
  `,
  styles: [
    `
      /* A column lets the map sit at the bottom of the page, just above the footer. */
      :host {
        display: flex;
        flex-direction: column;
      }
      /* The whole page, footer included, fits a 14 inch MacBook Pro without scrolling. */
      .page {
        display: flex;
        flex-direction: column;
        width: 100%;
        max-width: 1080px;
        padding-block: 1rem 0.75rem;
      }
      /* The owner's own workspaces come before visitors' sandboxes. */
      .last {
        order: 1;
      }
      .page-header {
        margin-bottom: 1rem;
      }
      .tools {
        display: flex;
        flex-wrap: wrap;
        align-items: center;
        gap: 0.75rem;
      }
      .tools input {
        flex: 1;
        width: 14rem;
      }

      /* Every sandbox slot fits on one row. */
      .card-grid {
        grid-template-columns: repeat(auto-fill, minmax(min(190px, 100%), 1fr));
        gap: 0.5rem;
      }
      .workspace-tile {
        padding: 0.6rem 0.9rem;
      }

      .guest-tile {
        position: relative;
        display: flex;
        align-items: baseline;
        gap: 0.6rem;
      }
      .guest-name {
        min-width: 0;
        overflow: hidden;
        text-overflow: ellipsis;
        white-space: nowrap;
      }
      /* Teardown lags expiry by a minute or two and the slot stays taken until it
         finishes, so an expired tile reads as on its way out rather than broken. */
      .guest-tile.expired {
        opacity: 0.5;
      }
      .section-label {
        font-size: 0.7rem;
        text-transform: uppercase;
        letter-spacing: 0.08em;
        opacity: 0.55;
        font-weight: 600;
        margin: 1rem 0 0.5rem;
      }
      .guest-ttl {
        flex: none;
        margin-left: auto;
        font-size: 0.75rem;
        font-variant-numeric: tabular-nums;
        opacity: 0.75;
      }
      .guest-ttl.expiring {
        color: #f59e0b;
        font-weight: 600;
      }
      .expired .guest-ttl {
        color: inherit;
        font-weight: inherit;
      }
      .sandbox-cta {
        display: flex;
        flex-direction: column;
        align-items: center;
        gap: 0.75rem;
        padding: 0.25rem 0 1rem;
        border-bottom: 1px solid rgba(255, 255, 255, 0.06);
        text-align: center;
      }
      .sandbox-hero {
        margin: 0;
        font-size: clamp(1.4rem, 3.4vw, 2.15rem);
        font-weight: 600;
        line-height: 1.25;
        letter-spacing: -0.02em;
        color: var(--color-text);
      }
      .sandbox-hero span {
        display: block;
        color: var(--color-text-muted);
      }
      /* No fill, and a gradient border that keeps running. mattjarrett.dev has the same button. */
      .sandbox-btn {
        position: relative;
        padding: 0.8rem 2.25rem;
        border: 2px solid transparent;
        background: transparent;
        background-clip: padding-box;
        color: #e2e8f0;
        font-size: 1.05rem;
        font-weight: 700;
        transition: color 0.2s;
      }

      .sandbox-btn::before {
        content: "";
        position: absolute;
        inset: -2px;
        padding: 2px;
        border-radius: inherit;
        background: linear-gradient(90deg, #7c3aed, #a78bfa, #38bdf8, #7c3aed);
        background-size: 300% 100%;
        -webkit-mask:
          linear-gradient(#fff 0 0) content-box,
          linear-gradient(#fff 0 0);
        -webkit-mask-composite: xor;
        mask:
          linear-gradient(#fff 0 0) content-box,
          linear-gradient(#fff 0 0);
        mask-composite: exclude;
        animation: border-run 2.8s linear infinite;
        transition:
          inset 0.2s,
          padding 0.2s;
      }

      .sandbox-btn:hover {
        background: transparent;
        color: #c4b5fd;
      }

      .sandbox-btn:hover::before {
        inset: -4px;
        padding: 4px;
      }

      @keyframes border-run {
        from {
          background-position: 0% 50%;
        }
        to {
          background-position: 300% 50%;
        }
      }

      @media (prefers-reduced-motion: reduce) {
        .sandbox-btn::before {
          animation: none;
        }
      }
      .cta-actions {
        display: flex;
        flex-wrap: wrap;
        justify-content: center;
        gap: 0.75rem;
      }
      .how-btn {
        display: inline-flex;
        align-items: center;
        font-size: 1.05rem;
        font-weight: 600;
        padding: 0.8rem 1.75rem;
        border: 2px solid var(--color-border);
        border-radius: var(--radius-sm);
        color: var(--color-text-muted);
        transition:
          color 0.2s,
          border-color 0.2s;
      }
      /* The map is 1250 units wide and unreadable at phone width, so the way in
         is hidden there rather than leading to a page nobody can use. */
      @media (max-width: 767px) {
        .how-btn,
        .how-link {
          display: none;
        }
      }
      .how-btn:hover {
        color: var(--color-text);
        border-color: var(--color-text-muted);
        text-decoration: none;
      }
      .sandbox-tagline {
        font-size: 0.88rem;
        opacity: 0.65;
        margin: 0;
        max-width: 560px;
        line-height: 1.55;
      }
    `,
  ],
})
export class Workspaces implements OnInit, OnDestroy {
  private readonly workspaceService = inject(WorkspaceService)
  private readonly router = inject(Router)
  protected readonly roleService = inject(RoleService)

  protected readonly workspaces = signal<Workspace[]>([])
  protected readonly myWorkspaces = computed(() => this.workspaces().filter((w) => !w.isGuest))
  // Leaves room for the sandbox, which is what a visitor came for.
  protected readonly visitorLimit = 5
  protected readonly find = signal("")
  protected readonly guestWorkspaces = computed(() =>
    this.workspaces()
      .filter((w) => w.isGuest)
      .sort((a, b) => {
        const at = a.expiresAt ? new Date(a.expiresAt).getTime() : 0
        const bt = b.expiresAt ? new Date(b.expiresAt).getTime() : 0
        return bt - at
      }),
  )
  protected readonly loading = signal(true)
  protected readonly error = signal<string | null>(null)

  // Contributor workspace creation
  protected readonly creatingWorkspace = signal(false)
  protected readonly newWorkspaceName = signal("")
  protected readonly savingWorkspace = signal(false)
  protected readonly createWorkspaceError = signal<string | null>(null)

  // Guest workspace creation. The sandbox is made only once a demo is picked.
  protected readonly pickingDemo = signal(false)
  protected readonly showPicker = computed(
    () =>
      !this.roleService.isContributor() && this.pickingDemo() && this.guestCount() < this.guestMax,
  )
  protected readonly createGuestError = signal<string | null>(null)

  // Tick signal drives countdown re-renders without zone dependency.
  private readonly tick = signal(0)
  private tickInterval?: ReturnType<typeof setInterval>
  private refreshInterval?: ReturnType<typeof setInterval>

  protected readonly guestMax = GUEST_MAX
  // An expired sandbox frees its slot seconds later, so it no longer counts.
  protected readonly guestCount = computed(
    () =>
      this.workspaces().filter((w) => w.isGuest && !(w.expiresAt && this.isExpired(w.expiresAt)))
        .length,
  )
  protected readonly slotsRemaining = computed(() => this.guestMax - this.guestCount())
  protected readonly sandboxFullMessage = computed(() => {
    return `All ${this.guestMax} sandbox slots are in use. Try again in a few minutes.`
  })

  async ngOnInit() {
    this.tickInterval = setInterval(() => this.tick.set(this.tick() + 1), 1000)
    try {
      this.workspaces.set(await firstValueFrom(this.workspaceService.getWorkspaces()))
    } catch {
      this.error.set("Could not load workspaces - check API connectivity and reload.")
    } finally {
      this.loading.set(false)
    }
    // Set by a sandbox create that failed after leaving this page.
    const guestError: unknown = history.state?.guestError
    if (typeof guestError === "string") this.createGuestError.set(guestError)
    // Set by the button on an ended sandbox, which leads straight to the demos.
    if (history.state?.pickDemo) this.pickingDemo.set(true)

    // Sandboxes started in other tabs or by other visitors show up without a reload.
    this.refreshInterval = setInterval(() => this.refresh(), 30_000)
    document.addEventListener("visibilitychange", this.onVisible)
  }

  ngOnDestroy() {
    clearInterval(this.tickInterval)
    clearInterval(this.refreshInterval)
    document.removeEventListener("visibilitychange", this.onVisible)
  }

  private readonly onVisible = () => {
    if (document.visibilityState === "visible") this.refresh()
  }

  // A failed refresh keeps the list already on screen.
  private async refresh() {
    try {
      this.workspaces.set(await firstValueFrom(this.workspaceService.getWorkspaces()))
    } catch {}
  }

  protected countdown(expiresAt: string): string {
    this.tick() // reactive dependency - re-runs every tick
    const remaining = new Date(expiresAt).getTime() - Date.now()
    if (remaining <= 0) return "Cleaning up"
    const m = Math.floor(remaining / 60_000)
    const s = Math.floor((remaining % 60_000) / 1000)
    return `${m}:${s.toString().padStart(2, "0")}`
  }

  protected isExpired(expiresAt: string): boolean {
    this.tick()
    return new Date(expiresAt).getTime() <= Date.now()
  }

  protected isExpiringSoon(expiresAt: string): boolean {
    this.tick()
    return new Date(expiresAt).getTime() - Date.now() < 120_000
  }

  // ── Contributor workspace ──────────────────────────────

  cancelNewWorkspace() {
    this.creatingWorkspace.set(false)
    this.newWorkspaceName.set("")
    this.createWorkspaceError.set(null)
  }

  async submitNewWorkspace() {
    const name = this.newWorkspaceName().trim()
    if (!name) return
    this.savingWorkspace.set(true)
    this.createWorkspaceError.set(null)
    try {
      await firstValueFrom(this.workspaceService.createWorkspace(name))
      const updated = await firstValueFrom(this.workspaceService.getWorkspaces())
      this.workspaces.set(updated)
      this.cancelNewWorkspace()
    } catch (err: unknown) {
      this.createWorkspaceError.set(httpErrorMessage(err, "Failed to create workspace"))
    } finally {
      this.savingWorkspace.set(false)
    }
  }

  // ── Guest workspace ────────────────────────────────────

  private activeGuestWords(): { full: Set<string>; word1s: Set<string>; word2s: Set<string> } {
    const names = this.workspaces()
      .filter((w) => w.isGuest)
      .map((w) => w.name.replace("guest-", ""))
    const word1s = new Set<string>()
    const word2s = new Set<string>()
    for (const n of names) {
      const [w1, w2] = n.split("-")
      if (w1) word1s.add(w1)
      if (w2) word2s.add(w2)
    }
    return { full: new Set(names), word1s, word2s }
  }

  // The sandbox page makes the create call, so it can show the rollout straight away.
  async launchGuestWorkspace(kind: ResourceKind) {
    const { full, word1s, word2s } = this.activeGuestWords()
    const name = pickGuestName(full, word1s, word2s)
    await this.router.navigate(["/workspaces", `guest-${name}`], {
      state: { newGuest: { name, kind } },
    })
  }
}

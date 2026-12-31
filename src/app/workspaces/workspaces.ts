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
import { GUEST_TTL_MS, Workspace } from "../core/models/workspace.model"
import { SandboxMap } from "../sandbox-map/sandbox-map"
import { GuestCreate } from "./guest-create/guest-create"
import { ResourceKind } from "../core/models/workspace.model"
import { WorkspaceList } from "./workspace-list/workspace-list"

const GUEST_MAX = 12
const MY_SANDBOXES_KEY = "launchpad:my-sandboxes"
// demo-spa links here to start the workflow demo in one click.
// Crawlers drop the part after #, so they never start one.
const WORKFLOW_DEMO_HASH = "#workflow-demo"

function readMySandboxes(): Record<string, number> {
  try {
    const stored: Record<string, number> = JSON.parse(
      localStorage.getItem(MY_SANDBOXES_KEY) ?? "{}",
    )
    const oldest = Date.now() - GUEST_TTL_MS - 5 * 60_000
    return Object.fromEntries(Object.entries(stored).filter(([, at]) => at > oldest))
  } catch {
    return {}
  }
}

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
    <div
      class="page"
      [class.narrow]="!roleService.isContributor() && !showPicker()"
      [class.roomy]="guestWorkspaces().length <= 4"
    >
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
              <button class="sandbox-btn" (click)="openPicker()">Launch a demo</button>
              <a class="how-btn" routerLink="/how-it-works">How it works</a>
            </div>
            <p class="sandbox-tagline">
              Launch a real app on a live Kubernetes cluster. It is yours for 10 minutes. No
              sign-up.
            </p>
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
              @if (hasMine()) {
                · yours is blue
              }
            </p>
            <div class="card-grid">
              @for (workspace of guestWorkspaces(); track workspace.name) {
                <a
                  class="workspace-tile guest-tile"
                  [class.expired]="!!workspace.expiresAt && isExpired(workspace.expiresAt)"
                  [class.mine]="isMine(workspace.name)"
                  [routerLink]="['/workspaces', workspace.name]"
                >
                  <span class="guest-name">{{ workspace.name.replace("guest-", "") }}</span>
                  @if (workspace.expiresAt) {
                    <span class="guest-ttl" [class.expiring]="isExpiringSoon(workspace.expiresAt)">
                      {{ countdown(workspace.expiresAt) }}
                    </span>
                    <span
                      class="guest-bar"
                      [style.width.%]="percentLeft(workspace.expiresAt)"
                    ></span>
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
    @if (!roleService.isContributor() && !showPicker()) {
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
        max-width: 72rem;
        padding-block: 1rem 0.75rem;
      }
      /* Visitors get a 48rem column, so each name sits close to its icons. */
      .page.narrow {
        max-width: calc(48rem + 3rem);
      }
      /* Four sandboxes per row, so all twelve fill three rows. */
      @media (min-width: 768px) {
        .narrow .guest-tile {
          gap: 0.35rem;
          padding-inline: 0.6rem;
          font-size: 0.85rem;
        }
        .narrow section .card-grid {
          grid-template-columns: repeat(4, 1fr);
        }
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

      /* Twelve sandboxes make three rows of four for the owner,
         or six rows of two on a phone. */
      .card-grid {
        grid-template-columns: repeat(auto-fill, minmax(min(15rem, 100%), 1fr));
        gap: 0.5rem;
      }
      .workspace-tile {
        padding: 0.45rem 0.9rem;
      }
      @media (max-width: 480px) {
        .page {
          padding-top: 0.5rem;
        }
        .card-grid {
          grid-template-columns: 1fr 1fr;
        }
        .workspace-tile {
          padding-inline: 0.6rem;
          font-size: 0.85rem;
        }
        .guest-tile {
          gap: 0.35rem;
        }
      }

      .guest-tile {
        position: relative;
        display: flex;
        align-items: baseline;
        gap: 0.6rem;
        overflow: hidden;
      }
      /* The sandbox this browser launched is the one solid blue tile. */
      .guest-tile.mine,
      .guest-tile.mine:hover {
        background: var(--color-accent);
        border-color: var(--color-accent);
        color: var(--color-on-accent);
      }
      /* Shrinks from full width to nothing over the sandbox's ten minutes. */
      .guest-bar {
        position: absolute;
        left: 0;
        bottom: 0;
        height: 3px;
        background: var(--color-line);
        transition: width 1s linear;
      }
      .mine .guest-bar {
        background: var(--color-on-accent);
      }
      .expiring ~ .guest-bar {
        background: var(--color-warning);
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
        margin: 0.75rem 0 0.4rem;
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
      .expired .guest-ttl,
      .mine .guest-ttl {
        color: inherit;
        opacity: 1;
      }
      .expired .guest-ttl {
        font-weight: inherit;
      }
      .mine .expiring ~ .guest-bar {
        background: var(--color-on-accent);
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
        border-radius: 999px;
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
        max-width: 37.33rem;
        line-height: 1.55;
      }
      /* Laptops: up to one row of sandboxes leaves room for wider gaps.
         More rows use that room, so the page still fits without scrolling. */
      @media (min-width: 768px) and (max-width: 1900px) and (min-height: 820px) {
        .narrow.roomy {
          padding-top: 2rem;
        }
        .roomy .sandbox-cta {
          gap: 1.25rem;
          padding-bottom: 1.75rem;
        }
        .narrow.roomy .section-label {
          margin-top: 1.25rem;
        }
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
  // A phone shows one row fewer, so the map fits on the first screen.
  protected readonly visitorLimit = window.innerWidth < 768 ? 3 : 4
  protected readonly find = signal("")
  protected readonly guestWorkspaces = computed(() =>
    this.workspaces()
      .filter((w) => w.isGuest)
      .sort((a, b) => {
        // Your own sandbox comes first, then the newest.
        const mine = Number(this.isMine(b.name)) - Number(this.isMine(a.name))
        const at = a.expiresAt ? new Date(a.expiresAt).getTime() : 0
        const bt = b.expiresAt ? new Date(b.expiresAt).getTime() : 0
        return mine || bt - at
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
    const ends = this.workspaces()
      .filter((w) => w.isGuest && w.expiresAt && !this.isExpired(w.expiresAt))
      .map((w) => w.expiresAt!)
      .sort()
    const next = ends.length ? ` The next one opens in about ${this.countdown(ends[0])}.` : ""
    return `All ${this.guestMax} sandbox slots are in use.${next}`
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
    if (history.state?.pickDemo) this.openPicker()
    // With every slot taken, the visitor stays here and reads when the next one opens.
    if (location.hash === WORKFLOW_DEMO_HASH && !this.error() && this.slotsRemaining() > 0) {
      await this.launchGuestWorkspace("WorkflowSpace", true)
      return
    }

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

  protected percentLeft(expiresAt: string): number {
    this.tick()
    const remaining = new Date(expiresAt).getTime() - Date.now()
    return Math.max(0, Math.min(100, (remaining / GUEST_TTL_MS) * 100))
  }

  protected readonly hasMine = computed(() => this.workspaces().some((w) => this.isMine(w.name)))

  protected isMine(name: string): boolean {
    return name in this.mySandboxes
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

  // Sandboxes this browser launched, by name and launch time.
  // Names get reused, so an entry lasts only as long as a sandbox can.
  private readonly mySandboxes = readMySandboxes()

  private rememberSandbox(name: string) {
    try {
      localStorage.setItem(
        MY_SANDBOXES_KEY,
        JSON.stringify({ ...this.mySandboxes, [name]: Date.now() }),
      )
    } catch {}
  }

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

  private freshGuestName(): string {
    const { full, word1s, word2s } = this.activeGuestWords()
    return pickGuestName(full, word1s, word2s)
  }

  protected openPicker() {
    this.pickingDemo.set(true)
  }

  // The sandbox page makes the create call, so it can show the rollout straight away.
  // A launch from a link replaces that link in the history, so Back never launches again.
  async launchGuestWorkspace(kind: ResourceKind, fromLink = false) {
    const name = this.freshGuestName()
    this.rememberSandbox(`guest-${name}`)
    await this.router.navigate(["/workspaces", `guest-${name}`], {
      state: { newGuest: { name, kind } },
      replaceUrl: fromLink,
    })
  }
}

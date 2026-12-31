import {
  ElementRef,
  Injector,
  afterNextRender,
  ChangeDetectionStrategy,
  Component,
  computed,
  effect,
  inject,
  OnDestroy,
  OnInit,
  signal,
  untracked,
  viewChild,
} from "@angular/core"
import { HttpErrorResponse } from "@angular/common/http"
import { toSignal } from "@angular/core/rxjs-interop"
import { ActivatedRoute, Router, RouterLink } from "@angular/router"
import { firstValueFrom, Subscription } from "rxjs"
import { KindIcon } from "../../core/kind-icon/kind-icon"
import { WorkspaceService } from "../../core/services/workspace.service"
import { httpErrorMessage } from "../../core/http-error"
import { RoleService } from "../../core/services/role.service"
import {
  GUEST_TTL_MS,
  Resource,
  ResourceKind,
  ResourceStatus,
  RESOURCE_KIND_LABELS,
  RESOURCE_KIND_TYPES,
  statusKey,
} from "../../core/models/workspace.model"
import { ResourceCard } from "../resource-card/resource-card"
import { LaunchpadMark } from "../../core/launchpad-mark"
import { CreateResource } from "../../create/create-resource"
import { WorkspaceArch } from "../workspace-arch/workspace-arch"
import { guestHost, guestPlan } from "../guest-create/guest-create"
import {
  ApiChange,
  ApiSettings,
  apiSettings,
  changeTitle,
  nextIdea,
  rolloutOf,
} from "../guest-tune/api-change"
import { ProvisioningPipeline } from "../provisioning-pipeline/provisioning-pipeline"
import { RolloutStory } from "../rollout-story/rollout-story"
import { Activity, activityOf } from "../activity/activity"
import { News, TryApp } from "../try-app/try-app"
import { TryWorkflow } from "../try-workflow/try-workflow"
import { SseService } from "../../core/services/sse.service"
import { environment } from "../../../environments/environment"

// Enough for an API's whole start, from Git to ready.
const MAX_ACTIVITY = 12
// The current statuses arrive together, right after a connection opens.
const REPLAY_MS = 2000

const PLATFORM_KINDS: ResourceKind[] = [
  "Spa",
  "Api",
  "Sql",
  "NoSql",
  "ObjectStorage",
  "Topic",
  "Subscription",
  "Wordpress",
]

const PLATFORM_KIND_DESC: Record<ResourceKind, string> = {
  Api: "Backend service with HTTPS and metrics.",
  Spa: "Website that runs in the browser.",
  Sql: "Tables and queries for an API.",
  NoSql: "Fast lookups by key.",
  ObjectStorage: "Files, images and backups.",
  Cache: "In-memory cache cluster.",
  Topic: "Where an API publishes messages.",
  Subscription: "Delivers a topic's messages to an API.",
  Wordpress: "WordPress site with its own database.",
  GraphApi: "API whose schema joins a federated graph.",
  FederatedGraph: "One GraphQL endpoint joining every subgraph.",
  WorkflowSpace: "Steps that finish even when a worker dies. Runs on Temporal.",
  ManagedSecret: "A secret value an API reads as a file. Never stored in the cluster.",
}

@Component({
  selector: "app-workspace-detail",
  host: {
    "(document:keydown.escape)": "expandedResource.set(null)",
    "(document:pointerdown)": "pressedOn = $event.target",
    "(document:click)": "closeFromOutside()",
  },
  imports: [
    KindIcon,
    LaunchpadMark,
    ResourceCard,
    CreateResource,
    WorkspaceArch,
    ProvisioningPipeline,
    RolloutStory,
    TryApp,
    TryWorkflow,
    RouterLink,
  ],
  changeDetection: ChangeDetectionStrategy.OnPush,
  // allPreviewsReady: true once every Api/Spa with a host has confirmed /healthz
  template: `
    <div
      class="page"
      [class.sandbox-page]="isGuest()"
      [class.with-panel]="expandedResource() !== null"
    >
      @if (isGuest() && isExpired()) {
        <div class="sandbox-ended">
          <app-launchpad-mark [animate]="true" />
          <h2>This Launchpad demo has expired.</h2>
          <p>Demos last 10 minutes, then Launchpad cleans them up.</p>
          <a class="sandbox-btn" routerLink="/" [state]="{ pickDemo: true }">Launch another demo</a>
        </div>
      } @else {
        <div class="page-header">
          <div class="page-title-group">
            @if (!isGuest()) {
              <a class="breadcrumb" routerLink="/">Workspaces</a>
              <span class="breadcrumb-sep">›</span>
            }
            @if (isGuest()) {
              <h1>
                {{ guestAddress()[0] }}<span class="domain">.{{ guestAddress()[1] }}</span>
              </h1>
            } @else {
              <h1>{{ name() }}</h1>
            }
          </div>
          <div class="page-header-actions">
            @if (isGuest() && !pipelineActive() && resources().length) {
              <a class="files" [href]="filesUrl()" target="_blank" rel="noopener noreferrer"
                >{{ resources().length }} files in Git</a
              >
            }
            @if (isGuest() && guestExpiresAt()) {
              <span class="countdown" [class.expiring]="isExpiringSoon()"
                >Launchpad deletes this in <strong>{{ guestCountdown() }}</strong></span
              >
            }
            @if (!creating()) {
              @if (roleService.isContributor()) {
                @if (!loading() && resources().length === 0) {
                  @if (!confirmDelete()) {
                    <button class="danger" (click)="confirmDelete.set(true)">
                      Delete workspace
                    </button>
                  } @else {
                    <button
                      class="secondary"
                      (click)="confirmDelete.set(false); deleteWorkspaceError.set(null)"
                    >
                      Cancel
                    </button>
                    <button
                      class="danger"
                      [disabled]="deletingWorkspace()"
                      (click)="doDeleteWorkspace()"
                    >
                      {{ deletingWorkspace() ? "Deleting…" : "Confirm delete" }}
                    </button>
                  }
                  @if (deleteWorkspaceError()) {
                    <span class="field-error" style="align-self:center">{{
                      deleteWorkspaceError()
                    }}</span>
                  }
                }
                <button (click)="startCreate()">Add resource</button>
              }
            }
          </div>
        </div>

        @if (saved()) {
          <p class="saved" role="status">Saved. {{ saved() }} is rolling out.</p>
        }
        @if (creating()) {
          <div class="create-panel">
            @if (!selectedKind()) {
              <div class="create-top">
                <h2>What do you want to add?</h2>
                <button type="button" class="secondary" (click)="cancelCreate()">Cancel</button>
              </div>
              <div class="kind-grid">
                @for (k of platformKinds; track k) {
                  <button class="kind-card" type="button" (click)="selectedKind.set(k)">
                    <span class="kind-tile" [class]="'type-' + kindTypes[k]"
                      ><app-kind-icon [kind]="k"
                    /></span>
                    <span class="kind-name">{{ labels[k] }}</span>
                    <span class="kind-desc">{{ kindDesc[k] }}</span>
                  </button>
                }
              </div>
            } @else {
              <app-create-resource
                [workspace]="name()"
                [kind]="selectedKind()!"
                (created)="onCreated()"
                (cancelled)="cancelCreate()"
              />
            }
          </div>
        }

        <!-- One headline above one map. While a sandbox builds, the headline explains what the
           platform is doing. Once live, the demo takes its place and the map stays. -->
        <div class="story">
          <!-- Outside the loading gate, so it stays mounted across resource refreshes.
           It keeps the clock for the rollout and draws nothing itself. It comes first, because
           everything below reads it. -->
          @if (isGuest()) {
            <app-provisioning-pipeline
              [workspace]="name()"
              [initialPhaseTimes]="guestPhaseTimes()"
              [initialDoneTime]="guestDoneAt()"
              [minPhaseTime]="guestMinPhaseTime()"
              [resources]="resources()"
              [statusMap]="statusMap()"
              [podStatusMap]="podStatusMap()"
              [allPreviewsReady]="allPreviewsReady()"
              [commitPlan]="commitPlan()"
            />
          }
          @if (pipelineActive() && shown().length) {
            <app-rollout-story
              [resources]="shown()"
              [statusMap]="statusMap()"
              [podStatusMap]="podStatusMap()"
              [stages]="pipeline()?.stages() ?? []"
              [elapsed]="pipeline()?.totalDuration() ?? null"
            />
          }
          <!-- The demo appears once the sandbox is ready, and is then the thing to do.
               It comes first here too, so the keyboard reaches it before the map. -->
          @if (isGuest() && liveApp(); as host) {
            <app-try-app
              [appHost]="host"
              [elapsed]="pipeline()?.totalDuration() ?? null"
              [news]="news()"
              (opened)="suggestChange()"
            />
          }
          @if (isGuest() && workflowDemo(); as demo) {
            <app-try-workflow
              [host]="demo.host"
              [apiName]="demo.apiName"
              [elapsed]="pipeline()?.totalDuration() ?? null"
              [podStatusMap]="podStatusMap()"
            />
          }
          <div class="cards" [class.sandbox]="isGuest()">
            @if (loading()) {
              <p class="muted">Loading...</p>
            } @else if (loadError()) {
              <p class="field-error">
                Still waiting on your workspace - this is taking longer than usual.
                <button type="button" (click)="retryLoadResources()">Retry</button>
              </p>
            } @else {
              @if (shown().length) {
                <app-workspace-arch
                  [resources]="shown()"
                  [build]="story()?.build() ?? null"
                  [statusMap]="statusMap()"
                  [workspace]="name()"
                  [serving]="servingApi()"
                  [open]="expandedResource()"
                  (picked)="pick($event)"
                />
                <p class="map-hint">
                  @if (pipelineActive()) {
                    {{ pipeline()?.waiting() || progress() }}
                  } @else {
                    Pick a box to
                    {{ roleService.isContributor() || tunableApi() ? "change" : "see" }} its
                    settings.
                  }
                </p>
              }
              <!-- Each one draws only while its settings are open. All stay mounted, because
                   their health checks tell the page when the app is up. -->
              @for (resource of resources(); track resource.name) {
                <app-resource-card
                  [resource]="resource"
                  [workspace]="name()"
                  [status]="statusMap()[statusKey(resource.kind, resource.name)] ?? null"
                  [activity]="activityFor(resource)"
                  [serving]="resource.kind === 'Api' && resource.name === servingApi()"
                  [expanded]="expandedResource() === resource.name"
                  [canEdit]="roleService.isContributor()"
                  [tunableApi]="tunableApi()"
                  (toggled)="
                    expandedResource.set(
                      expandedResource() === resource.name ? null : resource.name
                    )
                  "
                  (deleted)="handleDelete($event)"
                  (saved)="onSaved(resource.name)"
                  (tuned)="onTuned($event)"
                  (createKind)="startCreateForKind($event)"
                  (previewReady)="handlePreviewReady($event)"
                />
              } @empty {
                @if (!creating() && commitPlan().length === 0) {
                  <p class="muted">No resources yet.</p>
                }
              }
            }
          </div>
        </div>
      }
    </div>
  `,
  styles: [
    `
      .sandbox-ended {
        display: grid;
        place-content: center;
        justify-items: center;
        min-height: 60vh;
        text-align: center;
        --mark-size: clamp(7rem, 20vw, 10rem);
      }
      .sandbox-ended h2 {
        margin: 1.5rem 0 0;
        font-size: clamp(1.8rem, 4vw, 2.75rem);
        text-wrap: balance;
        letter-spacing: -0.02em;
      }
      .sandbox-ended p {
        margin: 0.75rem 0 2rem;
        font-size: 1.1rem;
        color: var(--color-text-muted);
      }
      .domain {
        color: var(--color-text-muted);
        font-weight: 400;
      }
      .files {
        margin-right: 0.5rem;
        text-decoration: underline;
        text-underline-offset: 2px;
      }
      .files,
      .countdown {
        align-self: center;
        color: var(--color-text-muted);
        font-variant-numeric: tabular-nums;
        white-space: nowrap;
      }
      /* A finger needs more height than the words take. */
      @media (max-width: 480px) {
        .files {
          margin-block: -0.9rem;
          padding-block: 0.9rem;
        }
      }
      .countdown.expiring {
        color: #fcd34d;
      }
      .create-panel {
        padding: 1.5rem;
      }
      @media (max-width: 480px) {
        .create-panel {
          padding: 0.5rem;
        }
      }
      .create-top {
        display: flex;
        align-items: center;
        justify-content: space-between;
        gap: 1rem;
        margin-bottom: 1rem;
      }
      .kind-grid {
        display: grid;
        grid-template-columns: repeat(4, minmax(0, 1fr));
        gap: 0.75rem;
      }
      .kind-card {
        display: grid;
        grid-template-columns: auto minmax(0, 1fr);
        align-content: center;
        column-gap: 0.9rem;
        padding: 0.9rem;
        background: var(--color-bg);
        border-color: var(--color-border);
        color: var(--color-text);
        text-align: left;
      }
      .kind-card:focus-visible {
        outline: 2px solid var(--color-text);
        outline-offset: 2px;
      }
      /* A phone keeps hover on whatever lands under the last tap, so this is for a mouse only. */
      @media (hover: hover) {
        .kind-card:hover {
          background: var(--color-lift);
          border-color: var(--color-text-muted);
        }
      }
      .kind-tile {
        grid-row: span 2;
        align-self: center;
        display: grid;
        place-items: center;
        width: 2.75rem;
        height: 2.75rem;
        border-radius: var(--radius-sm);
        background: var(--tile);
        color: var(--tile-text);
        font-size: 1.4rem;
      }
      .kind-name {
        font-size: 1rem;
        line-height: 1.4;
      }
      .kind-desc {
        font-size: 0.8125rem;
        font-weight: 400;
        line-height: 1.35;
        color: var(--color-text-muted);
      }
      @media (max-width: 1100px) {
        .kind-grid {
          grid-template-columns: repeat(2, minmax(0, 1fr));
        }
      }
      /* One row each, short enough that all eight fit on the first phone screen. */
      @media (max-width: 600px) {
        .kind-grid {
          grid-template-columns: minmax(0, 1fr);
          gap: 0.3rem;
        }
        .kind-card {
          padding: 0.25rem 0.6rem;
        }
        .kind-tile {
          width: 2.25rem;
          height: 2.25rem;
          font-size: 1.15rem;
        }
      }
      .story {
        display: flex;
        flex-direction: column;
      }
      app-workspace-arch {
        display: block;
        margin-bottom: 2rem;
      }
      app-try-app,
      app-try-workflow {
        display: block;
      }
      app-try-workflow {
        margin-bottom: 0.75rem;
      }
      /* A finished sandbox fits one laptop screen, footer included. */
      .sandbox app-workspace-arch {
        margin-bottom: 0;
      }
      .sandbox .map-hint {
        margin-top: -0.25rem;
      }
      .map-hint {
        margin: -1rem 0 0;
        font-size: 0.9rem;
        text-align: center;
        color: var(--color-text-muted);
        font-variant-numeric: tabular-nums;
      }
      /* The map is the page, so it gets the width of a laptop. */
      .page {
        max-width: 96rem;
      }
      .sandbox-page {
        max-width: 78.67rem;
        padding-block: 1.1rem 0.5rem;
      }
      .page-header {
        margin-bottom: 1rem;
      }
      .saved {
        margin-bottom: 1rem;
        padding: 0.6rem 1rem;
        background: var(--color-surface-alt);
        box-shadow: inset 3px 0 var(--color-accent);
      }
    `,
  ],
})
export class WorkspaceDetail implements OnInit, OnDestroy {
  private readonly injector = inject(Injector)
  private readonly host = inject<ElementRef<HTMLElement>>(ElementRef)
  private readonly route = inject(ActivatedRoute)
  protected readonly pipeline = viewChild(ProvisioningPipeline)
  protected readonly story = viewChild(RolloutStory)
  private readonly router = inject(Router)
  private readonly workspaceService = inject(WorkspaceService)
  private readonly sseService = inject(SseService)
  protected readonly roleService = inject(RoleService)
  private sseSub?: Subscription
  private readonly seenReady = new Set<string>()
  private tickInterval?: ReturnType<typeof setInterval>

  protected readonly name = signal("")
  protected readonly filesUrl = computed(
    () => `https://github.com/cujarrett/homelab-workspaces/tree/main/${this.name()}`,
  )
  protected readonly guestExpiresAt = signal<string | null>(null)
  // Workspace's actual createdAt, derived from expiresAt (createdAt + guestTTL). Passed to
  // provisioning-pipeline so it can discard any phase timestamp (from localStorage or a stale
  // server read) that claims to predate the workspace's own creation.
  protected readonly guestMinPhaseTime = computed<number | null>(() => {
    const expiresAt = this.guestExpiresAt()
    if (!expiresAt) return null
    const ms = new Date(expiresAt).getTime()
    return isNaN(ms) ? null : ms - GUEST_TTL_MS
  })
  protected readonly guestPhaseTimes = signal<Record<string, string>>({})
  protected readonly guestDoneAt = signal<string | null>(null)
  private readonly guestMetaTried = signal(false)
  // Its cleanup workflow finished, so the sandbox no longer exists. A deleted sandbox
  // has no expiry left to read, so this is the only way the page can tell.
  protected readonly guestGone = signal(false)
  protected readonly resources = signal<Resource[]>([])
  protected readonly loading = signal(true)
  protected readonly creating = signal(false)
  protected readonly loadError = signal(false)
  protected readonly selectedKind = signal<ResourceKind | null>(null)
  protected readonly statusMap = signal<Partial<Record<string, ResourceStatus>>>({})
  protected readonly podStatusMap = signal<Partial<Record<string, ResourceStatus>>>({})
  // Collected from the status stream while this page is open. Newest first.
  private readonly activity = signal<Activity[]>([])
  protected activityFor({ kind, name }: Resource): Activity[] {
    return this.activity()
      .filter((a) => a.source === name || (kind === "Api" && a.source.startsWith(`${name}-`)))
      .slice(0, MAX_ACTIVITY)
  }
  // A connection starts by replaying the current state, which is not news.
  private replayUntil = 0
  private recordActivity(prev: ResourceStatus | undefined, next: ResourceStatus) {
    const live = Date.now() > this.replayUntil
    this.addActivity(activityOf(prev, next, live))
  }
  private addActivity(found: Activity[]) {
    const known = (a: Activity) =>
      this.activity().some((b) => b.at === a.at && b.text === a.text && b.source === a.source)
    const fresh = found.filter((a) => !known(a))
    if (fresh.length)
      this.activity.update((all) => [...fresh.reverse(), ...all].sort((a, b) => b.at - a.at))
  }
  protected readonly commitPlan = signal<Resource[]>([])
  // Kept after the commit, because GitHub can list only some of the new files at first.
  private readonly planned = signal<Resource[]>([])
  // What the map draws. It keeps the plan's order, so no box moves as the files arrive.
  protected readonly shown = computed(() => {
    const made = this.resources()
    const planned = this.planned()
    const building = this.pipelineActive()
    return [
      ...planned.flatMap((p) => made.find((r) => r.name === p.name) ?? (building ? p : [])),
      ...made.filter((r) => !planned.some((p) => p.name === r.name)),
    ]
  })
  protected readonly progress = computed(() => {
    const boxes = Object.values(this.story()?.build().boxes ?? {})
    const time = this.pipeline()?.totalDuration()
    const ready = `${boxes.filter((b) => b?.ready).length} of ${boxes.length} ready.`
    return time ? `Going live: ${time} so far, ${ready}` : ready
  })
  protected readonly expandedResource = signal<string | null>(null)
  // The resource just saved, so the page can say so.
  protected readonly saved = signal("")
  protected readonly confirmDelete = signal(false)
  protected readonly deletingWorkspace = signal(false)
  protected readonly deleteWorkspaceError = signal<string | null>(null)
  private readonly tick = signal(0)
  private readonly confirmedPreviewSet = signal<ReadonlySet<string>>(new Set())
  protected readonly allPreviewsReady = computed(() => {
    const previewable = this.resources().filter(
      (r) => (r.kind === "Api" || r.kind === "Spa") && r.spec["host"],
    )
    if (previewable.length === 0) return true
    const confirmed = this.confirmedPreviewSet()
    return previewable.every((r) => confirmed.has(r.name))
  })

  private readonly rolloutRunning = computed(() => {
    if (this.commitPlan().length > 0) return true
    const resources = this.resources()
    if (resources.length === 0) return false
    const statusMap = this.statusMap()
    if (!resources.every((r) => statusMap[statusKey(r.kind, r.name)]?.ready)) return true
    const pods = Object.values(this.podStatusMap())
    if (pods.some((p) => p?.initContainers?.some((ic) => !ic.completed))) return true
    return !this.allPreviewsReady()
  })

  // True once the sandbox has finished its first rollout. Later changes, such as a new
  // database or a worker restarting, show on the live page.
  private readonly settled = signal(false)
  private readonly recordSettled = effect(() => {
    if (this.resources().length === 0) return
    // A sandbox that finished before this page loaded starts settled, so a refresh doesn't replay the rollout.
    if (this.guestDoneAt() || !this.rolloutRunning()) this.settled.set(true)
  })

  // Only a sandbox plays its rollout. Any other workspace keeps its map, and the
  // box that is changing says so.
  protected readonly pipelineActive = computed(() => {
    if (!this.isGuest()) return false
    if (this.commitPlan().length > 0) return true
    // Until the first read of the sandbox's saved finish time, a refresh can't tell
    // a finished sandbox from one mid-rollout.
    if (!this.guestMetaTried()) return false
    return !this.settled() && this.rolloutRunning()
  })

  // The app can answer a moment before its last resource reports ready.
  // Waiting for both means the page never says live beside an unfinished rollout.
  private readonly readyToTry = computed(
    () => !this.pipelineActive() && (!this.isGuest() || this.guestMetaTried()),
  )

  // The payoff of a sandbox. Shown once the readiness probe passes.
  // WorkflowSpace sandboxes show their demo panel instead.
  protected readonly liveApp = computed(() => {
    const resources = this.resources()
    if (!this.readyToTry() || resources.some((r) => r.kind === "WorkflowSpace")) return null
    const host = (kind: string) =>
      resources.find((r) => r.kind === kind)?.spec["host"] as string | undefined
    return host("Spa") ?? host("Api") ?? null
  })

  // The API a guest can change once their app is live. The workflow demo's API stays as built.
  protected readonly tunableApi = computed(() => {
    if (!this.isGuest() || this.pipelineActive() || !this.liveApp()) return null
    return this.resources().find((r) => r.kind === "Api") ?? null
  })
  private readonly apiPods = computed(() => {
    const api = this.tunableApi()
    return Object.values(this.podStatusMap()).filter(
      (p): p is ResourceStatus => !!api && !!p && p.name.startsWith(`${api.name}-`),
    )
  })
  // A rollout keeps old copies answering until new ones are ready, so the app is up.
  protected readonly servingApi = computed(() =>
    this.apiPods().some((p) => p.ready) ? (this.tunableApi()?.name ?? null) : null,
  )
  private readonly change = signal<(ApiChange & { at: number }) | null>(null)
  protected readonly changeSeconds = signal<number | null>(null)
  // demo-spa links here as #change, for a guest who wants to add a store.
  private readonly fragment = toSignal(this.route.fragment)
  private readonly openFromLink = effect(() => {
    const api = this.tunableApi()
    if (!api || this.fragment() !== "change") return
    untracked(() => this.openSettings(api))
    // Cleared, so the same link works again.
    void this.router.navigate([], { replaceUrl: true })
  })

  protected readonly rollout = computed(() => {
    const change = this.change()
    if (!change) return null
    // Once finished it stays finished, so a later blip is not a new rollout.
    if (this.changeSeconds() !== null) {
      return { ready: change.to.replicas, want: change.to.replicas, done: true }
    }
    return rolloutOf(change, this.apiPods())
  })
  private readonly stopClock = effect(() => {
    const change = this.change()
    if (!change || !this.rollout()?.done || untracked(this.changeSeconds) !== null) return
    this.changeSeconds.set(Math.max(1, Math.round((Date.now() - change.at) / 1000)))
  })

  protected readonly news = computed<News | null>(() => {
    const change = this.change()
    const rollout = this.rollout()
    if (!change || !rollout) return null
    const { from, to } = change
    const title = changeTitle(from, to, this.changeSeconds())
    if (rollout.done) return { title, text: "Go and see the change.", done: true }
    const copies = `${rollout.ready} of ${rollout.want} ${rollout.want === 1 ? "copy" : "copies"} ready.`
    return { title, text: `${copies} Your app stays up.`, done: false }
  })

  // A WorkflowSpace sandbox's Api runs the demo.
  protected readonly workflowDemo = computed(() => {
    const resources = this.resources()
    if (!resources.some((r) => r.kind === "WorkflowSpace")) return null
    const api = resources.find((r) => r.kind === "Api" && typeof r.spec["host"] === "string")
    // Waits for the readiness probe, so the workers are serving before the panel appears.
    if (!api || !this.readyToTry()) return null
    return { host: api.spec["host"] as string, apiName: api.name }
  })

  // The sandbox's public address, split so the visitor's own name stands out.
  protected readonly guestAddress = computed(() => {
    const workflow =
      this.commitPlan().some((r) => r.kind === "WorkflowSpace") ||
      this.resources().some((r) => r.kind === "WorkflowSpace")
    const host = guestHost(this.name().replace("guest-", ""), workflow ? "WorkflowSpace" : "Api")
    return host.split(/\.(.*)/)
  })

  readonly platformKinds = PLATFORM_KINDS
  readonly labels = RESOURCE_KIND_LABELS
  protected readonly kindTypes = RESOURCE_KIND_TYPES
  readonly kindDesc = PLATFORM_KIND_DESC
  protected readonly statusKey = statusKey

  protected isGuest(): boolean {
    return this.name().startsWith("guest-")
  }

  protected guestCountdown(): string {
    this.tick()
    const expiresAt = this.guestExpiresAt()
    if (!expiresAt) return "?"
    const remaining = new Date(expiresAt).getTime() - Date.now()
    if (remaining <= 0) return "Expired"
    const m = Math.floor(remaining / 60_000)
    const s = Math.floor((remaining % 60_000) / 1000)
    return `${m}:${s.toString().padStart(2, "0")}`
  }

  protected isExpired(): boolean {
    this.tick()
    if (this.guestGone()) return true
    const expiresAt = this.guestExpiresAt()
    if (!expiresAt) return false
    return new Date(expiresAt).getTime() - Date.now() <= 0
  }

  protected isExpiringSoon(): boolean {
    this.tick()
    const expiresAt = this.guestExpiresAt()
    if (!expiresAt) return false
    const remaining = new Date(expiresAt).getTime() - Date.now()
    return remaining > 0 && remaining < 120_000
  }

  async ngOnInit() {
    const workspaceName = this.route.snapshot.paramMap.get("name") ?? ""
    // demo-spa's links aim at this name, so they come back to this tab.
    window.name = "launchpad"
    this.name.set(workspaceName)

    // Set by the home page's demo picker. This page makes the create call.
    // history.state outlives the page load, so clear it once read, or a reload creates again.
    const newGuest = (history.state as { newGuest?: { name: string; kind: ResourceKind } } | null)
      ?.newGuest
    if (newGuest) history.replaceState({ ...history.state, newGuest: undefined }, "")
    const fresh = !!newGuest

    if (this.isGuest()) {
      this.tickInterval = setInterval(() => this.tick.set(this.tick() + 1), 1000)
      // Optimistic expiry - off by the create round trip until the server's value lands.
      if (fresh) this.guestExpiresAt.set(new Date(Date.now() + GUEST_TTL_MS).toISOString())
      // Not awaited - the countdown must never gate rendering.
      void this.loadGuestMeta(workspaceName)
      if (!fresh) {
        this.workspaceService.getGuestCleanup(workspaceName).subscribe({
          next: (c) => this.guestGone.set(c.status === "completed"),
          error: () => {},
        })
      }
    }

    if (newGuest) {
      this.resources.set([])
      this.suppressLoadingIndicator = true
      this.loading.set(false)
      const plan = guestPlan(newGuest.kind, workspaceName)
      this.planned.set(plan)
      this.commitPlan.set(plan)
      void this.createGuest(newGuest.name, newGuest.kind)
    }

    // Start SSE independently - don't block on resource loading.
    // A pod that stopped while the page was offline is never mentioned again, so its list starts over.
    const forgetPods = () => {
      this.replayUntil = Date.now() + REPLAY_MS
      this.podStatusMap.set({})
    }
    this.sseSub = this.sseService
      .watchStatus(`${environment.apiUrl}/status/watch`, forgetPods)
      .subscribe({
        next: (s) => {
          if (s.workspace !== workspaceName) return
          if (s.kind === "Pod") {
            this.recordActivity(this.podStatusMap()[s.name], s)
            this.podStatusMap.update((m) => {
              const { [s.name]: _gone, ...rest } = m
              return s.deleted ? rest : { ...m, [s.name]: s }
            })
            return
          }
          const key = statusKey(s.kind, s.name)
          const prev = this.statusMap()[key]
          this.recordActivity(prev, s)
          // Crossplane can flip Ready several times in a second as it builds. A box that was
          // ready stays ready until the sandbox is live, so it never flashes back a step.
          if (prev?.ready && !s.ready && this.pipelineActive())
            s = { ...s, ready: true, readyAt: prev.readyAt }
          if (s.ready) this.seenReady.add(key)
          // Suppress ERROR until the resource has been seen ready at least once -
          // avoids the jarring ERROR flash on initial SSE connect during Crossplane sync.
          const status = !s.synced && !this.seenReady.has(key) ? { ...s, synced: true } : s
          this.statusMap.update((m) => ({ ...m, [key]: status }))
        },
        error: (e) => console.error("[WorkspaceDetail] SSE error", e),
      })

    // A new sandbox loads its resources once its create call returns.
    if (newGuest) return
    try {
      await this.loadResources()
    } catch (e) {
      console.error("[WorkspaceDetail] loadResources failed", e)
      this.loading.set(false)
      this.loadError.set(true)
    }
  }

  protected retryLoadResources() {
    this.loadError.set(false)
    this.loading.set(true)
    this.loadResources().catch((e) => {
      console.error("[WorkspaceDetail] loadResources retry failed", e)
      this.loading.set(false)
      this.loadError.set(true)
    })
  }

  ngOnDestroy() {
    this.destroyed = true
    this.sseSub?.unsubscribe()
    clearInterval(this.tickInterval)
  }

  // Expiry and phase times come from /workspaces. A just-launched workspace isn't in
  // that response yet, and one miss leaves the countdown on '?' for good - so keep asking.
  private async loadGuestMeta(workspaceName: string) {
    for (let attempt = 0; attempt < 6 && !this.destroyed; attempt++) {
      try {
        const workspaces = await firstValueFrom(this.workspaceService.getWorkspaces())
        const ws = workspaces.find((w) => w.name === workspaceName)
        if (ws) {
          if (ws.expiresAt) this.guestExpiresAt.set(ws.expiresAt)
          if (ws.phaseTimes) this.guestPhaseTimes.set(ws.phaseTimes)
          if (ws.doneAt) this.guestDoneAt.set(ws.doneAt)
          return
        }
      } catch {
        // Non-fatal - countdown falls back to the optimistic expiry, or '?'.
      } finally {
        this.guestMetaTried.set(true)
      }
      // The API caches /workspaces, so retrying sooner just re-reads the same stale miss.
      await new Promise((resolve) => setTimeout(resolve, 3000))
    }
  }

  startCreateForKind(kind: ResourceKind) {
    this.selectedKind.set(kind)
    this.creating.set(true)
    this.expandedResource.set(null)
  }

  startCreate() {
    this.selectedKind.set(null)
    this.creating.set(true)
  }

  cancelCreate() {
    this.creating.set(false)
    this.selectedKind.set(null)
  }

  private async createGuest(name: string, kind: ResourceKind) {
    try {
      await firstValueFrom(this.workspaceService.createGuestWorkspace(name, kind))
    } catch (err: unknown) {
      const guestError =
        err instanceof HttpErrorResponse && err.status === 409
          ? "That sandbox name was just taken. Please try again."
          : httpErrorMessage(err, "Failed to create sandbox workspace")
      await this.router.navigate(["/"], { state: { guestError } })
      return
    }
    await this.onCreated()
  }

  async onCreated() {
    this.cancelCreate()
    // The rollout reads an empty sandbox with no plan as a failed commit, and resets its clock.
    // So the plan stays open until the files show up.
    await this.loadResources(true).catch(() => {})
    if (this.resources().length > 0) this.commitPlan.set([])
    // GitHub Contents API can return a stale directory listing right after
    // sequential commits (e.g. Sql + Api). Reload once after a short delay
    // to catch any propagation lag.
    setTimeout(async () => {
      try {
        await this.loadResources(true)
      } finally {
        this.commitPlan.set([])
      }
    }, 1500)
  }

  async onSaved(name: string) {
    this.expandedResource.set(null)
    this.saved.set(name)
    setTimeout(() => this.saved.set(""), 8000)
    await this.loadResources()
  }

  // Where the press began decides, so dragging out of a text field keeps the panel open.
  // A map box or the app link opens a panel itself.
  protected pressedOn: EventTarget | null = null
  protected closeFromOutside() {
    const keep = "app-resource-card, .arch-node[role=button], app-try-app a"
    if (this.pressedOn instanceof Element && !this.pressedOn.closest(keep)) {
      this.expandedResource.set(null)
    }
    this.pressedOn = null
  }

  protected openSettings(resource: Resource) {
    this.expandedResource.set(resource.name)
    // The next Tab lands inside the panel.
    afterNextRender(
      () => this.host.nativeElement.querySelector<HTMLElement>(".resource-card")?.focus(),
      { injector: this.injector },
    )
  }

  // The app opens in its own tab. When the guest comes back, the settings are open
  // with something to try.
  protected suggestChange() {
    const api = this.tunableApi()
    if (api && this.rollout()?.done !== false && nextIdea(apiSettings(api.spec)))
      this.openSettings(api)
  }

  protected pick(name: string) {
    const resource = this.resources().find((r) => r.name === name)
    if (resource) this.openSettings(resource)
  }

  async onTuned({ from, to }: { from: ApiSettings; to: ApiSettings }) {
    this.expandedResource.set(null)
    this.changeSeconds.set(null)
    const source = this.tunableApi()?.name
    if (source) this.addActivity([{ source, at: Date.now(), text: changeTitle(from, to, null) }])
    this.change.set({ from, to, oldPods: this.apiPods().map((p) => p.name), at: Date.now() })
    // On a phone the news is above the map, so the page moves up to it.
    const news = this.host.nativeElement.querySelector<HTMLElement>("app-try-app .stage")
    news?.focus({ preventScroll: true })
    news?.scrollIntoView({ block: "nearest" })
    await this.loadResources().catch(() => {})
  }

  async handleDelete(name: string) {
    await firstValueFrom(this.workspaceService.deleteResource(this.name(), name))
    await this.loadResources()
  }

  handlePreviewReady(name: string) {
    this.confirmedPreviewSet.update((s) => new Set([...s, name]))
  }

  private initialLoadDone = false
  private suppressLoadingIndicator = false
  private destroyed = false

  async loadResources(suppressAutoCreate = false) {
    // Only show the loading indicator on the very first load - subsequent
    // refreshes (after create/delete) update resources silently so the pipeline
    // component isn't destroyed and recreated on every commit.
    if (!this.initialLoadDone && !this.suppressLoadingIndicator) this.loading.set(true)

    // On the very first load, the workspace's namespace.yaml/guest.yaml may not
    // have landed in Git yet - the list page now navigates here without waiting
    // for that request to finish. GitHub's API is occasionally slow enough that
    // a short retry window isn't always enough, so retry generously (up to
    // ~25s) rather than surfacing a hard error - and stay in the loading state
    // the whole time so it never looks like a silent failure requiring a
    // manual refresh.
    const attempts = this.initialLoadDone ? 1 : 25
    let resources: Resource[] | undefined
    let lastErr: unknown
    for (let i = 0; i < attempts; i++) {
      try {
        resources = await firstValueFrom(this.workspaceService.getResources(this.name()))
        break
      } catch (e) {
        lastErr = e
        // The commit normally lands within ~2s - poll fast for that, then drip.
        if (i < attempts - 1)
          await new Promise((resolve) => setTimeout(resolve, i < 6 ? 300 : 1000))
      }
    }
    if (resources === undefined) throw lastErr

    this.resources.set(resources)
    if (!suppressAutoCreate && resources.length === 0 && !this.isGuest()) this.creating.set(true)
    this.initialLoadDone = true
    this.loading.set(false)
    this.loadError.set(false)
  }

  async doDeleteWorkspace() {
    this.deletingWorkspace.set(true)
    this.deleteWorkspaceError.set(null)
    try {
      await firstValueFrom(this.workspaceService.deleteWorkspace(this.name()))
      await this.router.navigate(["/"])
    } catch (err: unknown) {
      this.deleteWorkspaceError.set(httpErrorMessage(err, "Failed to delete workspace"))
    } finally {
      this.deletingWorkspace.set(false)
    }
  }
}

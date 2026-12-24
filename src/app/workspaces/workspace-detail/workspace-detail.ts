import {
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
import { ActivatedRoute, Router, RouterLink } from "@angular/router"
import { firstValueFrom, Subscription } from "rxjs"
import { KindIcon } from "../../core/kind-icon/kind-icon"
import { WorkspaceService } from "../../core/services/workspace.service"
import { httpErrorMessage } from "../../core/http-error"
import { RoleService } from "../../core/services/role.service"
import {
  Resource,
  ResourceKind,
  ResourceStatus,
  RESOURCE_KIND_LABELS,
  statusKey,
} from "../../core/models/workspace.model"
import { ResourceCard } from "../resource-card/resource-card"
import { CreateResource } from "../../create/create-resource"
import { WorkspaceArch } from "../workspace-arch/workspace-arch"
import { guestCommitPlan } from "../guest-create/guest-create"
import { ProvisioningPipeline } from "../provisioning-pipeline/provisioning-pipeline"
import { RolloutMap } from "../rollout-map/rollout-map"
import { TryApp } from "../try-app/try-app"
import { TryWorkflow } from "../try-workflow/try-workflow"
import { SseService } from "../../core/services/sse.service"
import { environment } from "../../../environments/environment"

// Must match guestTTL in launchpad-api's guest.go - used only to derive the workspace's
// createdAt from its expiresAt for the provisioning-pipeline's stale-data bound check.
const GUEST_TTL_MS = 10 * 60 * 1000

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
  Api: "REST API with HTTPS, metrics, and optional service bindings.",
  Spa: "Static frontend app served over HTTPS.",
  Sql: "Relational database with automatic service binding.",
  NoSql: "NoSQL key-value store. Fast lookups, flexible schemas.",
  ObjectStorage: "Object storage for files, assets, and blobs.",
  Cache: "In-memory cache cluster.",
  Topic: "Async messaging topic with JetStream.",
  Subscription: "Durable message subscription wired to a topic.",
  Wordpress: "Managed WordPress site with MariaDB.",
  GraphApi: "API whose schema joins a federated graph.",
  FederatedGraph: "One GraphQL endpoint joining every subgraph.",
  WorkflowSpace: "Steps that finish even when a worker dies. Runs on Temporal.",
  ManagedSecret: "A secret value an API reads as a file. Never stored in the cluster.",
}

@Component({
  selector: "app-workspace-detail",
  host: { "(document:keydown.escape)": "expandedResource.set(null)" },
  imports: [
    KindIcon,
    ResourceCard,
    CreateResource,
    WorkspaceArch,
    ProvisioningPipeline,
    RolloutMap,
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
          <h2>That's your 10 minutes</h2>
          <p>Launchpad cleans up everything you built.</p>
          <a class="start-new" routerLink="/" [state]="{ pickDemo: true }">Try another demo</a>
        </div>
      } @else {
        <div class="page-header">
          <div class="page-title-group">
            @if (!isGuest()) {
              <a class="breadcrumb" routerLink="/">Workspaces</a>
              <span class="breadcrumb-sep">›</span>
            }
            <h1>{{ name() }}</h1>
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
              <h3 class="create-heading">Choose a resource type</h3>
              <div class="kind-grid">
                @for (k of platformKinds; track k) {
                  <button class="kind-card" type="button" (click)="selectedKind.set(k)">
                    <app-kind-icon class="kind-icon" [kind]="k" />
                    <span class="kind-name">{{ labels[k] }}</span>
                    <span class="kind-desc">{{ kindDesc[k] }}</span>
                  </button>
                }
              </div>
              <div class="form-actions">
                <button type="button" class="secondary" (click)="cancelCreate()">Cancel</button>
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

        <!-- Ready: the live link and demo lead, above the cards, so phones see them first.
           Done: the rollout steps move to the bottom as a receipt.
           CSS order moves them without remounting. -->
        <div class="story">
          <!-- A sandbox builds with the map on top. Once live, the diagram takes its place
               under the headline. -->
          <div
            class="cards"
            [class.sandbox]="isGuest()"
            [class.after-map]="isGuest() && pipelineActive()"
          >
            @if (loading()) {
              <p class="muted">Loading...</p>
            } @else if (loadError()) {
              <p class="field-error">
                Still waiting on your workspace - this is taking longer than usual.
                <button type="button" (click)="retryLoadResources()">Retry</button>
              </p>
            } @else {
              @if (!pipelineActive()) {
                <app-workspace-arch
                  [resources]="resources()"
                  [statusMap]="statusMap()"
                  [workspace]="name()"
                  [open]="expandedResource()"
                  (picked)="expandedResource.set($event)"
                />
                <p class="map-hint">
                  Pick a box to {{ roleService.isContributor() ? "change" : "see" }} its settings.
                </p>
              }
              <!-- Always rendered so resource-card health polling drives allPreviewsReady. -->
              <div>
                <div class="card-grid" [class.on-map]="!pipelineActive()">
                  @for (resource of sortedResources(); track resource.name) {
                    <app-resource-card
                      [resource]="resource"
                      [workspace]="name()"
                      [status]="statusMap()[statusKey(resource.kind, resource.name)] ?? null"
                      [expanded]="expandedResource() === resource.name"
                      [canEdit]="roleService.isContributor()"
                      [canEditConnections]="isGuest() && resource.kind === 'Api'"
                      (toggled)="
                        expandedResource.set(
                          expandedResource() === resource.name ? null : resource.name
                        )
                      "
                      (deleted)="handleDelete($event)"
                      (saved)="onSaved(resource.name)"
                      (createKind)="startCreateForKind($event)"
                      (previewReady)="handlePreviewReady($event)"
                    />
                  } @empty {
                    @if (!creating() && commitPlan().length === 0) {
                      <p class="muted">No resources yet.</p>
                    }
                  }
                </div>
              </div>
            }
          </div>
          <!-- Outside the loading gate, so it stays mounted across resource refreshes.
           It keeps the clock. A sandbox draws the map from it instead of the list. -->
          <div [hidden]="isGuest() || !pipelineActive()" [style.order]="3">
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
              [settled]="!pipelineActive()"
            />
          </div>
          <!-- The demo appears once the sandbox is ready, and is then the thing to do. -->
          @if (isGuest() && liveApp(); as app) {
            <app-try-app
              [appHost]="app.host"
              [apiHost]="app.apiHost"
              [elapsed]="pipeline()?.totalDuration() ?? null"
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
          @if (isGuest() && (resources().length > 0 || commitPlan().length > 0)) {
            <app-rollout-map
              [resources]="resources()"
              [statusMap]="statusMap()"
              [podStatusMap]="podStatusMap()"
              [plan]="commitPlan()"
              [done]="!pipelineActive() && resources().length > 0"
              [elapsed]="pipeline()?.totalDuration() ?? null"
              [stages]="pipeline()?.stages() ?? []"
              [eta]="pipeline()?.totalEta() ?? ''"
              [waiting]="pipeline()?.waiting() ?? ''"
            />
          }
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
      }
      .sandbox-ended h2 {
        margin: 0;
        font-size: clamp(1.8rem, 4vw, 2.6rem);
        letter-spacing: -0.02em;
      }
      .sandbox-ended p {
        margin: 0.75rem 0 2rem;
        font-size: 1.1rem;
        color: var(--color-text-muted);
      }
      .start-new {
        display: inline-block;
        padding: 0.9rem 2.25rem;
        font-size: 1.1rem;
        font-weight: 700;
        border-radius: 999px;
        background: var(--color-accent);
        color: var(--color-on-accent);
      }
      .start-new:hover {
        text-decoration: none;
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
      .countdown.expiring {
        color: #fcd34d;
      }
      .create-panel {
        padding: 1.5rem;
      }
      @media (max-width: 480px) {
        .create-panel {
          padding: 0.5rem 0 1rem;
        }
      }
      .create-heading {
        margin: 0 0 1rem;
      }
      .kind-grid {
        display: grid;
        grid-template-columns: repeat(auto-fill, minmax(160px, 1fr));
        gap: 0.75rem;
        margin-bottom: 1.25rem;
      }
      .kind-card {
        display: flex;
        flex-direction: column;
        align-items: flex-start;
        gap: 0.25rem;
        padding: 0.75rem;
        background: rgba(255, 255, 255, 0.04);
        border: 1px solid rgba(255, 255, 255, 0.12);
        border-radius: 8px;
        cursor: pointer;
        text-align: left;
        transition:
          border-color 0.15s,
          background 0.15s;
      }
      .kind-card:hover {
        background: rgba(255, 255, 255, 0.08);
        border-color: rgba(255, 255, 255, 0.25);
      }
      .kind-icon {
        font-size: 1.4rem;
        line-height: 1;
      }
      .kind-name {
        font-size: 0.875rem;
        font-weight: 600;
      }
      .kind-desc {
        font-size: 0.75rem;
        opacity: 0.6;
        line-height: 1.3;
      }
      app-provisioning-pipeline {
        display: block;
        margin-top: 1.5rem;
      }
      .story {
        display: flex;
        flex-direction: column;
      }
      .cards {
        order: 2;
      }
      app-workspace-arch {
        display: block;
        margin-bottom: 2rem;
      }
      app-try-app,
      app-try-workflow {
        display: block;
        order: 1;
        margin-bottom: 0.75rem;
      }
      app-rollout-map {
        order: 2;
      }
      .cards.sandbox {
        order: 3;
      }
      /* A finished sandbox fits one laptop screen, footer included. */
      .sandbox app-workspace-arch {
        margin-bottom: 0;
      }
      .sandbox .map-hint {
        margin-top: -0.25rem;
      }
      .cards.after-map {
        order: 5;
        margin-top: 2rem;
      }
      /* The build map shows every resource. The cards stay mounted for their health checks. */
      .after-map .card-grid {
        display: none;
      }
      /* One line each, in the same shape as the workspace list. */
      .card-grid {
        grid-template-columns: minmax(0, 1fr);
        gap: 2px;
      }
      /* Two to a row, so a sandbox's long names fit. */
      .sandbox .card-grid {
        gap: 1rem;
        grid-template-columns: repeat(auto-fill, minmax(min(480px, 100%), 1fr));
      }
      .map-hint {
        display: none;
        margin: -1rem 0 0;
        font-size: 0.9rem;
        text-align: center;
        color: var(--color-text-muted);
      }
      /* The map opens the settings, so the list would only repeat it.
         Phones keep the list, because the map's boxes are too small to tap there. */
      @media (min-width: 760px) {
        .on-map app-resource-card:not(.expanded) {
          display: none;
        }
        .on-map app-resource-card.expanded {
          min-height: 0;
        }
        .map-hint {
          display: block;
        }
      }
      /* The map is the page, so it gets the width of a laptop. */
      .page {
        max-width: 1440px;
      }
      .sandbox-page {
        max-width: 1180px;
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
  private readonly route = inject(ActivatedRoute)
  protected readonly pipeline = viewChild(ProvisioningPipeline)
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
  protected readonly commitPlan = signal<string[]>([])
  protected readonly expandedResource = signal<string | null>(null)
  // The resource just saved, so the page can say so.
  protected readonly saved = signal("")
  protected readonly confirmDelete = signal(false)
  protected readonly deletingWorkspace = signal(false)
  protected readonly deleteWorkspaceError = signal<string | null>(null)
  private readonly tick = signal(0)
  private readonly confirmedPreviewSet = signal<ReadonlySet<string>>(new Set())
  protected readonly sortedResources = computed(() =>
    [...this.resources()].sort((a, b) => {
      if (a.kind === "Spa") return -1
      if (b.kind === "Spa") return 1
      return 0
    }),
  )

  protected readonly allPreviewsReady = computed(() => {
    const previewable = this.resources().filter(
      (r) => (r.kind === "Api" || r.kind === "Spa") && r.spec["host"],
    )
    if (previewable.length === 0) return true
    const confirmed = this.confirmedPreviewSet()
    return previewable.every((r) => confirmed.has(r.name))
  })

  // True while the pipeline list has something to show - cards are hidden during this time.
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

  // Resources that have finished one rollout. A later blip, such as a demo worker
  // restarting after an unplug, is not a new rollout. Adding a resource is.
  private readonly settled = signal<Set<string>>(new Set())
  private readonly recordSettled = effect(() => {
    const resources = this.resources()
    if (resources.length === 0) return
    // A sandbox that finished before this page loaded starts settled, so a refresh doesn't replay the rollout.
    const finishedEarlier = !!this.guestDoneAt() && untracked(() => this.settled().size === 0)
    if (finishedEarlier || !this.rolloutRunning()) {
      untracked(() => this.settled.set(new Set(resources.map((r) => statusKey(r.kind, r.name)))))
    }
  })

  protected readonly pipelineActive = computed(() => {
    if (this.commitPlan().length > 0) return true
    // Until the first read of the sandbox's saved finish time, a refresh can't tell
    // a finished sandbox from one mid-rollout.
    if (this.isGuest() && !this.guestMetaTried()) return false
    const settled = this.settled()
    const allSettled =
      settled.size > 0 && this.resources().every((r) => settled.has(statusKey(r.kind, r.name)))
    return allSettled ? false : this.rolloutRunning()
  })

  // A settled sandbox skips waiting on this page's own health checks after a refresh.
  private readonly readyToTry = computed(
    () =>
      this.allPreviewsReady() ||
      (!this.pipelineActive() && (!this.isGuest() || this.guestMetaTried())),
  )

  // The payoff of a sandbox. Shown once the readiness probe passes.
  // WorkflowSpace sandboxes show their demo panel instead.
  protected readonly liveApp = computed(() => {
    const resources = this.resources()
    if (!this.readyToTry() || resources.some((r) => r.kind === "WorkflowSpace")) return null
    const withHost = (kind: string) =>
      resources.find((r) => r.kind === kind && typeof r.spec["host"] === "string")
    const api = withHost("Api")
    if (!api) return null
    const apiHost = api.spec["host"] as string
    return { host: (withHost("Spa")?.spec["host"] as string | undefined) ?? apiHost, apiHost }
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

  readonly platformKinds = PLATFORM_KINDS
  readonly labels = RESOURCE_KIND_LABELS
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
      this.commitPlan.set(guestCommitPlan(newGuest.kind))
      void this.createGuest(newGuest.name, newGuest.kind)
    }

    // Start SSE independently - don't block on resource loading.
    this.sseSub = this.sseService.watchStatus(`${environment.apiUrl}/status/watch`).subscribe({
      next: (s) => {
        if (s.workspace !== workspaceName) return
        if (s.kind === "Pod") {
          this.podStatusMap.update((m) => {
            const { [s.name]: _gone, ...rest } = m
            return s.deleted ? rest : { ...m, [s.name]: s }
          })
          return
        }
        const key = statusKey(s.kind, s.name)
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

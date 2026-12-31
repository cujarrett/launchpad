import {
  ChangeDetectionStrategy,
  Component,
  DestroyRef,
  HostListener,
  computed,
  effect,
  inject,
  input,
  output,
  signal,
} from "@angular/core"
import {
  Resource,
  ResourceKind,
  ResourceStatus,
  RESOURCE_KIND_LABELS,
  RESOURCE_KIND_TYPES,
} from "../../core/models/workspace.model"
import { KindIcon } from "../../core/kind-icon/kind-icon"
import { DynamicForm } from "../../create/dynamic-form/dynamic-form"
import { ApiSettings, STORE_SWITCH, apiSettings } from "../guest-tune/api-change"
import { Activity } from "../activity/activity"
import { GuestTune } from "../guest-tune/guest-tune"

@Component({
  selector: "app-resource-card",
  imports: [DynamicForm, GuestTune, KindIcon],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    @if (expanded()) {
      <div class="resource-card" tabindex="-1">
        <div class="resource-card-row">
          <span class="kind" [class]="'type-' + kindType(resource().kind)">
            <span class="kind-chip"><app-kind-icon [kind]="resource().kind" /></span
            >{{ kindLabel(resource().kind) }}</span
          >
          <span class="name" [title]="resource().name">{{ resource().name }}</span>
          <span
            class="status"
            [class.ready]="off() || (effectiveReady() && !isIntegrating())"
            [class.integrating]="isIntegrating()"
            [class.updating]="updating()"
            [class.error]="status() != null && !status()!.synced"
            [class.unknown]="status() == null"
            [title]="statusTitle()"
          >
            {{
              off()
                ? "Not connected"
                : status() == null
                  ? "Waiting"
                  : isIntegrating()
                    ? "Connecting"
                    : effectiveReady()
                      ? "Running"
                      : !status()!.synced
                        ? "Can't update"
                        : updating()
                          ? "Updating"
                          : "Starting"
            }}
          </span>
          @if (statusMessage()) {
            <span
              class="status-message"
              [class.status-message-error]="status() != null && !status()!.synced"
              >{{ statusMessage() }}</span
            >
          }
          @if (canEdit()) {
            @if (confirming()) {
              <span class="delete-confirm">
                Delete?
                <button class="danger-sm" (click)="confirmDelete()">Yes</button>
                <button class="secondary-sm" (click)="confirming.set(false)">No</button>
              </span>
            } @else {
              <button class="delete-btn" title="Delete" (click)="confirming.set(true)">
                Delete
              </button>
            }
          }
          <button
            type="button"
            class="expand-icon"
            aria-label="Close"
            (click)="confirming.set(false); toggled.emit()"
          >
            ✕
          </button>
        </div>

        @if (previewUrl(); as url) {
          <a
            class="live-url"
            [class]="'type-' + kindType(resource().kind)"
            [href]="url"
            target="_blank"
            rel="noopener noreferrer"
            >{{ url.replace("https://", "") }} <span aria-hidden="true">↗</span></a
          >
        }
        @if (tunes(); as api) {
          <app-guest-tune
            [workspace]="workspace()"
            [api]="api"
            [kind]="resource().kind"
            [rolling]="rolling()"
            [applied]="tuned()"
          />
        }
        <!-- In the app demo a guest uses the buttons above, so the full form is for everyone else. -->
        @if (!tunableApi() || canEdit()) {
          <div class="resource-edit">
            <app-dynamic-form
              mode="edit"
              [initialValues]="resource().spec"
              [workspace]="workspace()"
              [kind]="resource().kind"
              [resourceName]="resource().name"
              [readonly]="!canEdit()"
              (created)="saved.emit()"
              (cancelled)="toggled.emit()"
              (requestCreate)="createKind.emit($event)"
            />
          </div>
        }
        @if (activity().length) {
          <section class="activity">
            <h3>Activity</h3>
            <ol>
              @for (a of activity(); track $index) {
                <li>
                  <time>{{ clock(a.at) }}</time> {{ a.text }}
                </li>
              }
            </ol>
          </section>
        }
      </div>
    }
  `,
})
export class ResourceCard {
  readonly resource = input.required<Resource>()
  readonly workspace = input.required<string>()
  readonly status = input<ResourceStatus | null>(null)
  protected readonly clock = (at: number) => new Date(at).toLocaleTimeString()
  /** What happened to this resource, newest first. */
  readonly activity = input<Activity[]>([])
  /** True while a copy of this API is answering, even midway through a change. */
  readonly serving = input(false)
  /** Controlled by the parent. True while this resource's settings are open. */
  readonly expanded = input<boolean>(false)
  readonly canEdit = input<boolean>(true)
  /** The API of a guest's live app demo, which they can change while it runs. */
  readonly tunableApi = input<Resource | null>(null)
  // A guest's change is still rolling out.
  readonly rolling = input(false)
  // The API's own box and its stores' boxes can change it.
  protected readonly tunes = computed(() => {
    const api = this.tunableApi()
    const { name, kind } = this.resource()
    return api && (name === api.name || kind in STORE_SWITCH) ? api : null
  })

  protected readonly off = computed(() => {
    const api = this.tunes()
    const store = STORE_SWITCH[this.resource().kind]
    return !!api && !!store && !apiSettings(api.spec)[store]
  })

  readonly toggled = output<void>()
  readonly deleted = output<string>()
  readonly saved = output<void>()
  /** Runs after a guest's change is saved, and finishes once the new settings are loaded. */
  readonly tuned =
    input.required<(change: { from: ApiSettings; to: ApiSettings }) => Promise<void>>()
  readonly createKind = output<ResourceKind>()
  readonly previewReady = output<string>()

  protected readonly confirming = signal(false)
  protected readonly previewVisible = signal(false)
  protected readonly effectiveReady = computed(() => this.status()?.ready ?? false)
  protected readonly updating = computed(() => {
    const s = this.status()
    return !this.off() && !!s && s.synced && !s.ready && this.serving()
  })
  protected readonly isIntegrating = computed(
    () => this.effectiveReady() && !!this.probeUrl() && !this.previewVisible(),
  )
  private probeInterval: ReturnType<typeof setInterval> | null = null

  private readonly destroyRef = inject(DestroyRef)

  constructor() {
    effect(() => {
      const ready = this.effectiveReady()
      const probeUrl = this.probeUrl()
      if (ready && probeUrl && !this.previewVisible()) {
        this.startProbing(probeUrl)
      } else if (ready && !probeUrl && this.isInternalHost()) {
        // Internal hosts use self-signed certs - browser can't probe them.
        // Mark visible immediately once Crossplane says ready.
        this.previewVisible.set(true)
        this.previewReady.emit(this.resource().name)
      } else if (!ready) {
        this.stopProbing()
        this.previewVisible.set(false)
      }
    })
    this.destroyRef.onDestroy(() => this.stopProbing())
  }

  // Internal (.local.lab) hosts use self-signed certs that the browser can't
  // verify, so a fetch-based probe will always throw. Skip it.
  private readonly isInternalHost = computed(() => {
    const host = this.resource().spec["host"] as string | undefined
    return host?.endsWith(".local.lab") ?? false
  })

  // Probe /readyz for Api (returns 503 until all integrations are connected)
  // and /healthz for Spa (nginx liveness only, since a website deploys without
  // waiting for its API). Cloudflare error pages have no CORS header so they throw
  // rather than resolve, preventing dead links while TLS is still provisioning.
  private readonly probeUrl = computed(() => {
    const host = this.resource().spec["host"] as string | undefined
    if (!host) return null
    const kind = this.resource().kind
    if (kind !== "Spa" && kind !== "Api") return null
    if (host.endsWith(".local.lab")) return null
    return `https://${host}/${kind === "Api" ? "readyz" : "healthz"}`
  })

  private startProbing(url: string): void {
    if (this.probeInterval) return // already running
    let failCount = 0
    const probe = async () => {
      try {
        const res = await fetch(url, { cache: "no-store" })
        if (res.ok) {
          this.previewVisible.set(true)
          this.previewReady.emit(this.resource().name)
          this.stopProbing()
        } else {
          failCount++
        }
      } catch {
        failCount++
      }
      // Gives up after about 200 seconds of failures, at one probe a second.
      if (failCount > 200) this.stopProbing()
    }
    probe()
    // Each second of polling is a second a guest might wait after the app is up.
    this.probeInterval = setInterval(probe, 1000)
  }

  private stopProbing(): void {
    if (this.probeInterval) {
      clearInterval(this.probeInterval)
      this.probeInterval = null
    }
  }

  // Show the condition message inline when the resource is not ready and
  // there's something actionable to display (not just the default "Creating" noise).
  protected readonly previewUrl = computed(() => {
    const host = this.resource().spec["host"] as string | undefined
    if (!host || this.isInternalHost()) return null
    // Only a website or an API can be probed. Anything else links once it is ready.
    const live = this.probeUrl() ? this.previewVisible() : this.effectiveReady()
    return live ? `https://${host}` : null
  })

  protected readonly statusTitle = computed(() => {
    const s = this.status()
    if (!s) return "ArgoCD is syncing your changes to the cluster…"
    if (s.ready) return "Up and running"
    if (!s.synced) return s.message || "Something went wrong"
    if (this.updating()) return "Your app stays up while this change rolls out"
    return "Crossplane is wiring your resources together…"
  })

  protected readonly statusMessage = computed(() => {
    const s = this.status()
    if (!s || s.ready) return null
    const msg = s.message?.trim()
    if (!msg) return null
    // Filter out generic transient messages that aren't actionable.
    if (msg === "Creating" || msg === "Deleting") return null
    // Routine waiting is shown by the rollout steps, and the card needs the room for its name.
    if (msg.startsWith("Unready resources:")) return null
    return msg
  })

  @HostListener("document:keydown.escape")
  onEscape() {
    if (this.confirming()) {
      this.confirming.set(false)
    }
  }

  kindLabel = (kind: string) =>
    RESOURCE_KIND_LABELS[kind as keyof typeof RESOURCE_KIND_LABELS] ?? kind
  kindType = (kind: string) => RESOURCE_KIND_TYPES[kind as keyof typeof RESOURCE_KIND_TYPES]

  confirmDelete() {
    this.confirming.set(false)
    this.deleted.emit(this.resource().name)
  }
}

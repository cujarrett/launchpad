import {
  ChangeDetectionStrategy,
  Component,
  OnDestroy,
  OnInit,
  computed,
  effect,
  inject,
  input,
  signal,
  untracked,
} from "@angular/core"
import { Resource, ResourceStatus, statusKey } from "../../core/models/workspace.model"
import { WorkspaceService } from "../../core/services/workspace.service"
import { NodeState, PIPELINE_NODES, PipelineNodes } from "./pipeline-nodes"
import {
  COMMIT_S,
  HEALTH_S,
  SYNC_S,
  EntraStep,
  entraSteps,
  provisionSeconds,
  resourceSeconds,
} from "./eta"

type RowStatus = "pending" | "active" | "done"

interface StatusRow {
  kind: "section" | "subsection" | "item"
  key: string
  label: string
  detail: string
  duration: string
  status: RowStatus
}

// Friendly labels for service binding and health check rows
const KIND_LABEL: Partial<Record<string, string>> = {
  Api: "API",
  Spa: "Website",
  NoSql: "NoSQL database",
  Sql: "SQL database",
  ObjectStorage: "Object storage",
  Cache: "Cache",
  Topic: "Topic",
  Subscription: "Subscription",
  Wordpress: "WordPress",
  GraphApi: "Graph API",
  WorkflowSpace: "Workflow space",
  FederatedGraph: "Federated graph",
}

// What each XR creates - abstracted names, no cloud-vendor specifics
// Returns a faded inline detail for the subsection row describing what the XR manages.
// XR ready status covers all listed items - no separate rows needed.
function resourceDetail(r: { kind: string; spec: Record<string, unknown> }): string {
  const backend = (r.spec as { parameters?: { backend?: string } }).parameters?.backend
  switch (r.kind) {
    case "NoSql":
      return "NoSQL table · access role"
    case "ObjectStorage":
      return "Object store · access role"
    case "Sql":
      return backend === "public-cloud" ? "SQL database · access role" : "SQL database"
    case "Cache":
      return "Cache cluster"
    default:
      return ""
  }
}

const BINDING_LABEL: Record<string, string> = {
  sql: "SQL database",
  nosql: "NoSQL database",
  "object-storage": "Object storage",
  cache: "Cache",
}

// What each binding secret contains. nosql/object-storage are always real AWS
// resources, so they always carry an IAM role. sql/cache are in-cluster by
// default (backend: private-cloud) and only get an IAM role when explicitly
// switched to backend: public-cloud - must match the binding secret shape in
// platform/sql/composition.yaml and platform/cache/composition.yaml, not just
// guess based on resource kind.
const BINDING_DETAIL_PRIVATE: Record<string, string> = {
  sql: "host · port · username · password",
  cache: "host · port",
}
const BINDING_DETAIL_PUBLIC: Record<string, string> = {
  sql: "host · port · username · IAM role",
  nosql: "table · region · IAM role",
  "object-storage": "bucket · region · IAM role",
  cache: "host · port · IAM role",
}

function bindingDetail(
  binding: string,
  resources: { kind: string; spec: Record<string, unknown> }[],
): string {
  if (binding === "nosql" || binding === "object-storage") return BINDING_DETAIL_PUBLIC[binding]
  const kind = binding === "sql" ? "Sql" : binding === "cache" ? "Cache" : undefined
  const resource = resources.find((r) => r.kind === kind)
  const backend = (resource?.spec as { parameters?: { backend?: string } })?.parameters?.backend
  const table = backend === "public-cloud" ? BINDING_DETAIL_PUBLIC : BINDING_DETAIL_PRIVATE
  return table[binding] ?? "connection details"
}

function fmt(ms: number): string {
  // Clamp at zero. A negative satisfies the `s < 60` branch below and prints
  // unchanged, so without this a bad input renders as "-112281s".
  const s = Math.max(0, Math.floor(ms / 1000))
  if (s < 60) return `${s}s`
  const m = Math.floor(s / 60)
  const r = s % 60
  return r > 0 ? `${m}m ${r}s` : `${m}m`
}

function usually(seconds: number | null): string {
  return seconds === null ? "" : `usually ~${fmt(seconds * 1000)}`
}

function entraRow(s: EntraStep): StatusRow {
  const detail = {
    done: "done",
    active: `in progress, ${usually(s.seconds)}`,
    pending: usually(s.seconds),
  }
  return item(`entra-${s.key}`, s.label, detail[s.status], s.status)
}

function sec(key: string, label: string, status: RowStatus, duration = ""): StatusRow {
  return { kind: "section", key, label, detail: "", duration, status }
}

function subsec(key: string, label: string, status: RowStatus, detail = ""): StatusRow {
  return { kind: "subsection", key, label, detail, duration: "", status }
}

function item(key: string, label: string, detail: string, status: RowStatus): StatusRow {
  return { kind: "item", key, label, detail, duration: "", status }
}

@Component({
  selector: "app-provisioning-pipeline",
  imports: [PipelineNodes],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    @if (rows().length > 0) {
      <div class="status-list" [class.status-list--done]="isDone()">
        <app-pipeline-nodes [states]="pipelineStates()" [done]="isDone()" />
        <div class="list-header">
          <h3 class="list-title">
            Rollout
            @if (totalDuration()) {
              <span class="total-duration"
                >{{ isDone() ? "took" : "so far" }} {{ totalDuration()
                }}{{ !isDone() && totalEta() ? ", usually " + totalEta() : "" }}</span
              >
            }
          </h3>
          @if (isDone()) {
            <button class="collapse-btn" (click)="expanded.set(!expanded())">
              {{ expanded() ? "Collapse ▲" : "Details ▼" }}
            </button>
          }
        </div>
        @for (
          row of isDone() && expanded()
            ? fullDoneRows()
            : settled() && isDone()
              ? doneSections()
              : rows();
          track row.key
        ) {
          @if (row.kind === "section") {
            <div
              class="section-row"
              [class]="'row--' + row.status"
              [class.section-row--compact]="isDone() && !expanded()"
            >
              <span class="indicator">
                @if (row.status === "done") {
                  <span class="check">✓</span>
                } @else if (row.status === "active") {
                  <span class="spinner"></span>
                } @else {
                  <span class="dot"></span>
                }
              </span>
              <span class="section-label">{{ row.label }}</span>
              @if (row.duration) {
                <span class="section-duration">{{ row.duration }}</span>
              }
            </div>
          } @else if (row.kind === "subsection") {
            <div class="subsection-row" [class]="'row--' + row.status">
              <span class="indicator">
                @if (row.status === "done") {
                  <span class="check">✓</span>
                } @else if (row.status === "active") {
                  <span class="spinner"></span>
                } @else {
                  <span class="dot"></span>
                }
              </span>
              <span class="subsection-label">{{ row.label }}</span>
              @if (row.detail) {
                <span class="subsection-detail">{{ row.detail }}</span>
              }
            </div>
          } @else {
            <div class="item-row" [class]="'row--' + row.status">
              <span class="item-label">{{ row.label }}</span>
              <span class="item-detail">{{ row.detail }}</span>
            </div>
          }
        }
      </div>
    }
  `,
  styles: [
    `
      /* ── Status list ── */

      .status-list {
        background: rgba(255, 255, 255, 0.03);
        border: 1px solid rgba(255, 255, 255, 0.08);
        border-radius: 12px;
        padding: 0.75rem 1.25rem;
        margin-bottom: 1.5rem;
      }

      .status-list--done {
        opacity: 0.55;
        transition: opacity 0.2s;
      }

      .status-list--done:hover {
        opacity: 1;
      }

      .status-list--done:hover .row--done,
      .status-list--done:hover .total-duration,
      .status-list--done:hover .collapse-btn,
      .status-list--done:hover .section-duration,
      .status-list--done:hover .subsection-label,
      .status-list--done:hover .subsection-detail,
      .status-list--done:hover .item-label,
      .status-list--done:hover .item-detail {
        opacity: 1;
      }

      .list-header {
        display: flex;
        align-items: center;
        justify-content: space-between;
        margin-bottom: 0.25rem;
        min-height: 1.5rem;
      }

      .list-title {
        margin: 0;
        font-size: 1rem;
      }
      .list-title .total-duration {
        margin-left: 0.4rem;
        font-weight: 400;
      }
      .total-duration {
        font-size: 0.7rem;
        opacity: 0.35;
        font-variant-numeric: tabular-nums;
      }

      .collapse-btn {
        font-size: 0.7rem;
        opacity: 0.35;
        background: none;
        border: none;
        color: inherit;
        cursor: pointer;
        padding: 0;
      }

      .collapse-btn:hover {
        opacity: 0.7;
      }

      /* ── Section rows ── */

      .section-row {
        display: flex;
        align-items: center;
        gap: 0.6rem;
        padding: 0.45rem 0 0.2rem;
        margin-top: 0.15rem;
        transition: opacity 0.3s;
      }

      .row--pending {
        opacity: 0.55;
      }

      .row--done {
        opacity: 0.5;
      }

      .row--active {
        opacity: 1;
      }

      .section-label {
        font-size: 0.78rem;
        font-weight: 600;
        flex: 1;
      }

      .row--active .section-label {
        color: var(--color-text);
      }

      .section-duration {
        font-size: 0.7rem;
        opacity: 0.45;
        font-variant-numeric: tabular-nums;
        white-space: nowrap;
      }

      .row--active .section-duration {
        opacity: 0.65;
      }

      /* Compact done mode: tighter rows, lighter weight */
      .section-row--compact {
        padding: 0.28rem 0 0.1rem;
        margin-top: 0.05rem;
      }

      .section-row--compact .section-label {
        font-size: 0.72rem;
        font-weight: 400;
      }

      .section-row--compact .section-duration {
        font-size: 0.67rem;
      }

      /* ── Subsection rows ── */

      .subsection-row {
        display: flex;
        align-items: center;
        gap: 0.5rem;
        padding: 0.35rem 0 0.05rem 1.6rem;
        margin-top: 0.1rem;
        transition: opacity 0.3s;
      }

      .subsection-label {
        font-size: 0.72rem;
        font-weight: 500;
        flex: 1;
        opacity: 0.85;
      }

      .row--active .subsection-label {
        color: var(--color-text);
        opacity: 1;
      }

      .row--done .subsection-label {
        opacity: 0.65;
      }

      .subsection-detail {
        font-size: 0.68rem;
        opacity: 0.6;
        white-space: nowrap;
      }

      /* Subsection checkmarks are muted white - not green.
         Green is reserved for section-level milestones. */
      .subsection-row .check {
        color: rgba(255, 255, 255, 0.55);
        animation: none;
      }

      /* ── Item rows ── */

      .item-row {
        display: flex;
        align-items: center;
        gap: 0.5rem;
        padding: 0.15rem 0 0.15rem 3rem;
        transition: opacity 0.3s;
      }

      .item-row::before {
        content: "";
        display: block;
        width: 3px;
        height: 3px;
        border-radius: 50%;
        background: currentColor;
        opacity: 0.3;
        flex-shrink: 0;
      }

      .row--active.item-row::before {
        opacity: 0.5;
      }

      .item-label {
        font-size: 0.73rem;
        flex: 1;
        opacity: 0.7;
      }

      .item-detail {
        font-size: 0.7rem;
        opacity: 0.7;
        white-space: nowrap;
        font-variant-numeric: tabular-nums;
      }

      .row--active .item-detail {
        opacity: 0.6;
      }

      .row--done .item-detail {
        color: #4ade80;
        opacity: 0.45;
      }

      /* ── Indicators ── */

      .indicator {
        display: flex;
        align-items: center;
        justify-content: center;
        width: 16px;
        flex-shrink: 0;
      }

      .check {
        font-size: 0.68rem;
        font-weight: 700;
        color: #22c55e;
        animation: check-pop 0.3s cubic-bezier(0.34, 1.56, 0.64, 1) both;
      }
      @keyframes check-pop {
        from {
          transform: scale(0);
          opacity: 0;
        }
        to {
          transform: scale(1);
          opacity: 1;
        }
      }

      .dot {
        width: 4px;
        height: 4px;
        border-radius: 50%;
        background: currentColor;
        opacity: 0.4;
      }

      .spinner {
        width: 11px;
        height: 11px;
        border-radius: 50%;
        border: 1.5px solid rgba(106, 77, 255, 0.25);
        border-top-color: #6a4dff;
        animation: spin 0.7s linear infinite;
        box-shadow: 0 0 5px rgba(106, 77, 255, 0.35);
      }
      @keyframes spin {
        to {
          transform: rotate(360deg);
        }
      }
      @keyframes row-in {
        from {
          opacity: 0;
          transform: translateY(5px);
        }
        to {
          transform: none;
        }
      }

      .section-row,
      .subsection-row,
      .item-row {
        animation: row-in 0.22s ease-out backwards;
      }
      @keyframes shimmer {
        0% {
          background-position: 150% center;
        }
        100% {
          background-position: -150% center;
        }
      }

      .section-row.row--active .section-label {
        background: linear-gradient(90deg, #aeb7c6 20%, #ffffff 50%, #aeb7c6 80%);
        background-size: 200% 100%;
        -webkit-background-clip: text;
        background-clip: text;
        -webkit-text-fill-color: transparent;
        animation: shimmer 2.8s ease-in-out infinite;
      }
      @keyframes pulse-opacity {
        0%,
        100% {
          opacity: 0.6;
        }
        50% {
          opacity: 0.25;
        }
      }

      .row--active .item-detail {
        animation: pulse-opacity 2s ease-in-out infinite;
      }
    `,
  ],
})
export class ProvisioningPipeline implements OnInit, OnDestroy {
  readonly resources = input.required<Resource[]>()
  readonly statusMap = input.required<Partial<Record<string, ResourceStatus>>>()
  readonly podStatusMap = input<Partial<Record<string, ResourceStatus>>>({})
  readonly allPreviewsReady = input.required<boolean>()
  readonly commitPlan = input<string[]>([])
  // True once the page counts this rollout as finished. A later readiness blip then
  // leaves the finished steps alone instead of redrawing them as in progress.
  readonly settled = input(false)
  readonly workspace = input<string>("")
  // Server-persisted phase times - wins over localStorage so any browser sees the same data.
  readonly initialPhaseTimes = input<Record<string, string>>({})
  readonly initialDoneTime = input<string | null>(null)
  // Earliest legitimate phase timestamp (epoch ms) - the workspace's own createdAt. Guards
  // against a stale localStorage entry from a previous workspace that happened to reuse the
  // same name (the guest name pool is finite; collisions across sessions do happen). No phase
  // can legitimately start before the workspace itself was created, so anything earlier is
  // discarded rather than trusted. null means "no bound" (non-guest workspaces).
  readonly minPhaseTime = input<number | null>(null)

  private readonly workspaceService = inject(WorkspaceService)
  protected readonly expanded = signal(false)

  // Timestamps: phaseIdx → ms when that phase first became active
  private readonly phaseTimes = signal<Partial<Record<number, number>>>({})
  private readonly doneTime = signal<number | null>(null)
  private readonly now = signal(Date.now())
  private ticker?: ReturnType<typeof setInterval>

  // Tracks which workspace's data currently occupies phaseTimes/doneTime - null means
  // "not yet initialized" (distinct from the default "" workspace value) so the reset
  // effect below doesn't wipe the very first load.
  private trackedWorkspace: string | null = null

  private lsKey(suffix: string): string {
    return `pipeline-${suffix}-${this.workspace()}`
  }

  // Restores an immediate fallback from localStorage - used on first mount and again
  // whenever the workspace changes underneath a reused component instance, since
  // ngOnInit only runs once per component lifetime but the router can swap `workspace`
  // without destroying this component (only the `:name` route param changes).
  private restoreFromLocalStorage(): void {
    if (Object.keys(this.initialPhaseTimes()).length === 0) {
      try {
        const raw = localStorage.getItem(this.lsKey("times"))
        if (raw) {
          const parsed = JSON.parse(raw) as Partial<Record<number, number>>
          this.phaseTimes.set(this.clampPhaseTimes(parsed))
        }
      } catch {
        /* ignore */
      }
    }
  }

  // Raised to "now" when a failed commit is discarded, so the reset survives the
  // window where the server is still serving the abandoned attempt's times.
  private readonly phaseFloor = signal<number | null>(null)

  // Drops any phase timestamp earlier than minPhaseTime (the workspace's real createdAt).
  // Applied wherever phaseTimes can be populated from a source other than "record it now"
  // (localStorage, server data) - both can carry a stale value from an earlier workspace
  // that reused the same name.
  private clampPhaseTimes(times: Partial<Record<number, number>>): Partial<Record<number, number>> {
    const floor = this.phaseFloor()
    const bound = this.minPhaseTime()
    const min = floor === null ? bound : bound === null ? floor : Math.max(bound, floor)
    if (min === null) return times
    const clamped: Partial<Record<number, number>> = {}
    for (const [k, v] of Object.entries(times)) {
      if (v !== undefined && v >= min) clamped[Number(k)] = v
    }
    return clamped
  }

  private persistLocal(times: Partial<Record<number, number>>): void {
    const ws = this.workspace()
    if (!ws) return
    try {
      localStorage.setItem(this.lsKey("times"), JSON.stringify(times))
    } catch {
      /* ignore */
    }
  }

  constructor() {
    // Reset phase-timing state when the displayed workspace actually changes. The router
    // reuses this component instance across `workspaces/:name` navigations (only the param
    // changes, no destroy/recreate), so without this reset the phaseTimes/doneTime signals
    // from whichever workspace was viewed previously leak into the newly-displayed one -
    // showing wrong per-step durations, and a hidden Total once totalDuration()'s own
    // minPhaseTime guard (correctly) filters the stale values out entirely.
    effect(() => {
      const ws = this.workspace()
      if (this.trackedWorkspace !== null && this.trackedWorkspace !== ws) {
        this.phaseTimes.set({})
        this.doneTime.set(null)
        this.phaseFloor.set(null)
        this.expanded.set(false)
        this.restoreFromLocalStorage()
      }
      this.trackedWorkspace = ws
    })
    // Record start time the first time each phase becomes active, persist to server + localStorage.
    // Phase 5 is the "done" sentinel - skip it so it can't pollute totalDuration.
    effect(() => {
      const phase = this.phaseIdx()
      if (phase < 0 || phase === 5) return
      this.phaseTimes.update((t) => {
        if (t[phase] !== undefined) return t
        const updated = { ...t, [phase]: Date.now() }
        this.persistLocal(updated)
        const ws = this.workspace()
        if (ws.startsWith("guest-")) this.workspaceService.recordGuestPhase(ws, String(phase))
        return updated
      })
    })
    // If the commit plan clears while resources are still empty, the commit failed or was
    // cancelled. Reset phase 0 so the pipeline doesn't show "Committed → Syncing" for a
    // commit that never produced any resources.
    let planWasActive = false
    effect(() => {
      const planLen = this.commitPlan().length
      if (planLen > 0) {
        planWasActive = true
        return
      }
      if (!planWasActive) return
      planWasActive = false
      if (this.resources().length === 0) {
        this.phaseTimes.update((t) => {
          if (t[0] === undefined) return t
          const updated = { ...t }
          delete updated[0]
          const ws = this.workspace()
          if (ws) {
            try {
              localStorage.removeItem(this.lsKey("times"))
            } catch {
              /* ignore */
            }
            // Server phase times are write-once and get reapplied on the next
            // poll, so clearing only the local copy leaves the failed attempt's
            // clock to come straight back.
            if (ws.startsWith("guest-")) this.workspaceService.resetGuestPhases(ws)
            this.phaseFloor.set(Date.now())
          }
          return updated
        })
      }
    })
    // Record the finish once. The cluster knows when it was, even if this page was closed.
    effect(() => {
      if (!this.isDone() || this.doneTime() !== null || !this.startKnown()) return
      this.doneTime.set(this.clusterDone() ?? Date.now())
      const ws = this.workspace()
      if (ws.startsWith("guest-")) this.workspaceService.recordGuestPhase(ws, "", true)
    })
    // Apply server-side phase times reactively - initialPhaseTimes arrives async (after
    // getWorkspaces() resolves) so ngOnInit reads it too early. This effect re-fires when
    // the input updates and overwrites any localStorage data with the ground truth.
    // A phase the server lacks keeps the local time. Build can start before the sandbox
    // exists, so the server drops that first phase record.
    effect(() => {
      const serverTimes = this.initialPhaseTimes()
      if (Object.keys(serverTimes).length === 0) return
      const parsed: Partial<Record<number, number>> = {}
      for (const [k, v] of Object.entries(serverTimes)) {
        const ms = new Date(v).getTime()
        if (!isNaN(ms)) parsed[Number(k)] = ms
      }
      const local = untracked(() => this.phaseTimes())
      this.phaseTimes.set(this.clampPhaseTimes({ ...local, ...parsed }))
    })
    effect(() => {
      const serverDone = this.initialDoneTime()
      if (!serverDone) return
      const ms = new Date(serverDone).getTime()
      if (!isNaN(ms)) this.doneTime.set(ms)
    })
  }

  ngOnInit(): void {
    // localStorage as an immediate fallback - server data arrives later via effects above.
    this.restoreFromLocalStorage()
    // Already finished when this mounted, so no phase was ever observed live. Phase times
    // are only persisted server-side for guest workspaces, so for everything else there is
    // nothing to fall back on and every duration would read 0s.
    this.joinedAfterCompletion.set(this.isDone())
    this.ticker = setInterval(() => this.now.set(Date.now()), 1000)
  }

  ngOnDestroy(): void {
    clearInterval(this.ticker)
  }

  // Duration string for a phase. Reads signals so it must be called from a computed.
  private dur(phase: number): string {
    if (!this.hasRealTiming()) return ""
    const times = this.phaseTimes()
    const start = times[phase]
    if (start === undefined) return ""
    // Phases can be skipped on page load (e.g. page opened mid-provisioning means
    // phase 1 is never recorded). Scan forward for the nearest recorded phase time
    // so completed rows don't tick up indefinitely.
    let nextStart: number | undefined
    for (let p = phase + 1; p <= 4; p++) {
      if (times[p] !== undefined) {
        nextStart = times[p]
        break
      }
    }
    const end = nextStart ?? this.doneTime() ?? this.now()
    return fmt(Math.max(0, end - start))
  }

  // A sandbox's real start arrives with its details. Until then any total would be a guess.
  private readonly startKnown = computed(
    () => this.minPhaseTime() !== null || !this.workspace().startsWith("guest-"),
  )

  // When the last resource of a sandbox became ready. Null when the cluster hasn't said.
  private readonly clusterDone = computed(() => {
    const min = this.minPhaseTime()
    const statusMap = this.statusMap()
    const last = Math.max(
      ...this.resources().map((r) =>
        Date.parse(statusMap[statusKey(r.kind, r.name)]?.readyAt ?? ""),
      ),
    )
    return min !== null && last >= min ? last : null
  })

  // Phase index drives all section states.
  // 0=committing 1=syncing 2=provisioning 3=binding 4=health 5=done
  private readonly phaseIdx = computed(() => {
    if (this.commitPlan().length > 0) return 0
    const resources = this.resources()
    if (resources.length === 0) return -1
    const statusMap = this.statusMap()
    if (resources.some((r) => !statusMap[statusKey(r.kind, r.name)])) return 1
    if (!resources.every((r) => statusMap[statusKey(r.kind, r.name)]?.ready)) return 2
    const pods = Object.values(this.podStatusMap())
    if (pods.some((p) => p?.initContainers?.some((ic) => !ic.completed))) return 3
    if (!this.allPreviewsReady()) return 4
    return 5
  })

  // Done if SSE confirms all ready, OR if we already know doneTime (restored from
  // the server on refresh) - avoids the "wrong active stage" flash while SSE catches up.
  readonly isDone = computed(() => this.phaseIdx() === 5 || this.doneTime() !== null)

  protected readonly doneSections = computed(() =>
    this.fullDoneRows().filter((r) => r.kind === "section"),
  )

  private readonly joinedAfterCompletion = signal(false)

  // Durations are only meaningful when the run was measured. The server records phase
  // times for guest workspaces; for everything else the only source is watching it happen.
  protected readonly hasRealTiming = computed(() => {
    if (Object.keys(this.initialPhaseTimes()).length > 0) return true
    return !this.joinedAfterCompletion()
  })

  protected readonly pipelineStates = computed<NodeState[]>(() => {
    const phase = this.phaseIdx()
    const committed = this.phaseTimes()[0] !== undefined
    // Map phase to active node index; -1 = all done
    let active: number
    if (phase === 5) active = -1
    else if (phase >= 0) active = phase
    else if (committed)
      active = 1 // after commit, before resources appear = syncing
    else active = 0
    return PIPELINE_NODES.map((_, i) => {
      if (active === -1) return "done"
      if (i < active) return "done"
      if (i === active) return "active"
      return "pending"
    })
  })

  readonly totalDuration = computed(() => {
    if (!this.hasRealTiming() || !this.startKnown()) return null
    const times = this.phaseTimes()
    const starts = Object.values(times).filter((v): v is number => v !== undefined)
    if (starts.length === 0) return null
    // Defensive second layer: clampPhaseTimes already filters at every write site, but a bad
    // value slipping in from an untested path shouldn't produce a nonsensical total.
    const min = this.minPhaseTime()
    const validStarts = min === null ? starts : starts.filter((v) => v >= min)
    if (validStarts.length === 0) return null
    const earliest = Math.min(...validStarts)
    const end = this.isDone() ? (this.doneTime() ?? this.now()) : this.now()
    // A server-supplied doneTime can predate a locally-recorded phase start when
    // localStorage carries timestamps from a later visit than the run that finished.
    // Showing nothing beats showing a negative total.
    if (end < earliest) return null
    return fmt(end - earliest)
  })

  // Commit, sync, provision, connect and health check, each with how long it took so far.
  readonly stages = computed(() =>
    this.pipelineStates().map((state, i) => ({
      state: this.isDone() ? ("done" as const) : state,
      time: state === "pending" ? "" : this.dur(i),
    })),
  )

  // Names the Entra step or the late part a rollout is waiting for. Empty when on time.
  readonly waiting = computed(() => {
    if (this.isDone()) return ""
    const active = this.rows().filter((r) => r.status === "active")
    const late = active.find((r) => r.key === "h-late")
    if (late) return `${late.label}. ${late.detail}.`
    const step = active.find((r) => r.key.startsWith("entra-"))
    if (step) {
      const [, entra] = step.label.split("Entra: ")
      const what = entra ? `Entra to ${entra}` : "the workers to start"
      return `Waiting on ${what}, ${step.detail.replace("in progress, ", "")}`
    }
    return ""
  })

  readonly totalEta = computed(() => {
    const provision = provisionSeconds(this.resources())
    return provision === null ? "" : `~${fmt((COMMIT_S + SYNC_S + provision + HEALTH_S) * 1000)}`
  })

  protected readonly rows = computed<StatusRow[]>(() => {
    const phase = this.phaseIdx()
    const rows: StatusRow[] = []
    const resources = this.resources()
    const statusMap = this.statusMap()

    // ── Commit to Git ──────────────────────────────────────────────────────
    // Must come before the phase === -1 guard: when commit finishes and SSE
    // hasn't delivered resources yet, phase is -1 but we still want this row.
    const plan = this.commitPlan()
    if (plan.length > 0) {
      rows.push(sec("s-commit", "Committing manifests to Git", "active", this.clock(0, COMMIT_S)))
      rows.push(...this.lateRow(0, COMMIT_S, "GitHub to save the commit"))
      return rows
    }
    // Show committed row if we have a timestamp OR if resources exist (proving a commit happened).
    // phase >= 1 means resources appeared, so the commit definitely occurred even if we joined
    // mid-provisioning and never recorded the timestamp.
    if (this.phaseTimes()[0] !== undefined || phase >= 1) {
      rows.push(sec("s-commit", "Committed manifests to Git", "done", this.dur(0)))
    }

    if (phase === -1) return rows

    // ── Syncing to Kubernetes ──────────────────────────────────────────────
    const syncActive = phase === 1
    rows.push(
      sec(
        "s-sync",
        "Syncing to Kubernetes",
        syncActive ? "active" : "done",
        syncActive ? this.clock(1, SYNC_S) : this.dur(1),
      ),
    )
    if (syncActive) return [...rows, ...this.lateRow(1, SYNC_S, "ArgoCD to apply the commit")]

    // ── Provisioning infrastructure ────────────────────────────────────────
    const allReady = resources.every((r) => statusMap[statusKey(r.kind, r.name)]?.ready)
    const provActive = phase === 2
    const provSeconds = provisionSeconds(resources)
    // Each usual time shows once, on the smallest step, so nested rows don't read as a sum.
    // Resources without Entra steps run together, and the row says so.
    const hasWorkflow = resources.some((r) => r.kind === "WorkflowSpace")
    const sideBySide = !hasWorkflow && resources.length > 1
    rows.push(
      sec(
        "s-prov",
        "Provisioning infrastructure",
        allReady ? "done" : "active",
        provActive && sideBySide ? `${this.dur(2)}, all at once` : this.dur(2),
      ),
    )
    // Only expand detail rows while this phase is active
    if (provActive) {
      const waitingOn: string[] = []
      for (const r of resources) {
        const s = statusMap[statusKey(r.kind, r.name)]
        const rStatus: RowStatus = !s ? "pending" : s.ready ? "done" : "active"
        // Entra is most of a WorkflowSpace rollout, so each of its steps gets a line.
        const steps = hasWorkflow && r.kind === "Api" ? entraSteps(s) : []
        const eta = s?.ready || steps.length ? "" : usually(resourceSeconds(r, hasWorkflow))
        const detail = [resourceDetail(r), eta].filter(Boolean).join(" · ")
        rows.push(subsec(r.name, KIND_LABEL[r.kind] ?? r.kind, rStatus, detail))
        rows.push(...steps.map(entraRow))
        const step = steps.find((x) => x.status === "active")
        if (!s?.ready) waitingOn.push(step?.label ?? KIND_LABEL[r.kind] ?? r.kind)
      }
      return [...rows, ...this.lateRow(2, provSeconds, waitingOn.join(", "))]
    }

    if (!allReady) return rows

    // Derived once - needed by both binding and health sections.
    const hasApi = resources.some((r) => r.kind === "Api")
    const hasSpa = resources.some((r) => r.kind === "Spa")
    const hasCloudBindings = resources.some((r) => {
      if (r.kind === "NoSql" || r.kind === "ObjectStorage") return true
      const backend = (r.spec as { parameters?: { backend?: string } }).parameters?.backend
      return (r.kind === "Sql" || r.kind === "Cache") && backend === "public-cloud"
    })

    // ── Service bindings ───────────────────────────────────────────────────
    const pods = Object.values(this.podStatusMap())
    const apiPod = pods.find((p) => p?.initContainers?.length)
    if (apiPod?.initContainers?.length) {
      const allBound = apiPod.initContainers.every((ic) => ic.completed)
      rows.push(sec("s-bind", "Service bindings", allBound ? "done" : "active", this.dur(3)))
      // Only expand while this phase is active
      if (phase === 3) {
        for (const ic of apiPod.initContainers) {
          const label = BINDING_LABEL[ic.binding] ?? ic.binding
          const detail = bindingDetail(ic.binding, resources)
          rows.push(
            item(
              `bind-${ic.binding}`,
              label,
              ic.completed ? detail : `mounting ${detail}…`,
              ic.completed ? "done" : "active",
            ),
          )
        }
        return rows
      }
      if (!allBound) return rows
    }

    // ── Container startup ──────────────────────────────────────────────────
    if (hasApi || hasSpa) {
      const healthDone = this.allPreviewsReady()
      rows.push(
        sec(
          "s-health",
          "Waiting for container readiness probe",
          healthDone ? "done" : "active",
          healthDone ? this.dur(4) : this.clock(4, HEALTH_S),
        ),
      )
      // Only expand while this phase is active
      if (!healthDone) {
        if (hasApi) rows.push(item("h-api", "API", "polling…", "active"))
        if (hasSpa) rows.push(item("h-spa", "Website", "polling…", "active"))
        rows.push(...this.lateRow(4, HEALTH_S, "the public URL to answer"))
      }
    }

    return rows
  })

  // The running clock beside an active stage, with the usual time next to it.
  private clock(phase: number, seconds: number | null): string {
    return [this.dur(phase), usually(seconds)].filter(Boolean).join(", ")
  }

  // Says what a stage is stuck on once it passes twice its usual time.
  // The 10s floor keeps a 2s stage from calling itself late at 4s.
  private lateRow(phase: number, seconds: number | null, waitingOn: string): StatusRow[] {
    const start = this.phaseTimes()[phase]
    if (start === undefined || seconds === null) return []
    if (this.now() - start < Math.max(10, seconds * 2) * 1000) return []
    return [item("h-late", "Slower than usual", `Waiting on ${waitingOn}`, "active")]
  }

  // Full retrospective view: all stages with sub-items expanded.
  // Only used when isDone() && expanded().
  protected readonly fullDoneRows = computed<StatusRow[]>(() => {
    const resources = this.resources()
    const statusMap = this.statusMap()
    const rows: StatusRow[] = []

    rows.push(sec("s-commit", "Committed manifests to Git", "done", this.dur(0)))

    rows.push(sec("s-sync", "Syncing to Kubernetes", "done", this.dur(1)))

    rows.push(sec("s-prov", "Provisioning infrastructure", "done", this.dur(2)))
    const hasWorkflow = resources.some((r) => r.kind === "WorkflowSpace")
    for (const r of resources) {
      const s = statusMap[statusKey(r.kind, r.name)]
      rows.push(
        subsec(
          r.name,
          KIND_LABEL[r.kind] ?? r.kind,
          s?.ready ? "done" : "active",
          resourceDetail(r),
        ),
      )
      if (hasWorkflow && r.kind === "Api") {
        rows.push(...entraSteps(s).map(entraRow))
      }
    }

    const hasApi = resources.some((r) => r.kind === "Api")
    const hasSpa = resources.some((r) => r.kind === "Spa")
    const hasCloudBindings = resources.some((r) => {
      if (r.kind === "NoSql" || r.kind === "ObjectStorage") return true
      const backend = (r.spec as { parameters?: { backend?: string } }).parameters?.backend
      return (r.kind === "Sql" || r.kind === "Cache") && backend === "public-cloud"
    })

    const pods = Object.values(this.podStatusMap())
    const apiPod = pods.find((p) => p?.initContainers?.length)
    if (apiPod?.initContainers?.length) {
      rows.push(sec("s-bind", "Service bindings", "done", this.dur(3)))
      if (hasCloudBindings) {
        rows.push(item("h-spire", "Issuing workload identity", "identity issued", "done"))
      }
      for (const ic of apiPod.initContainers) {
        const label = BINDING_LABEL[ic.binding] ?? ic.binding
        const detail = bindingDetail(ic.binding, resources)
        rows.push(item(`bind-${ic.binding}`, label, detail, "done"))
      }
    }

    if (hasApi || hasSpa) {
      rows.push(sec("s-health", "Waiting for container readiness probe", "done", this.dur(4)))
      if (hasApi) rows.push(item("h-api", "API", "ready", "done"))
      if (hasSpa) rows.push(item("h-spa", "Website", "ready", "done"))
    }

    return rows
  })
}

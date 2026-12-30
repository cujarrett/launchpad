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
import { COMMIT_S, HEALTH_S, SYNC_S, entraSteps, provisionSeconds } from "./eta"

export type NodeState = "done" | "active" | "pending"

// Commit, sync, provision, connect and health check.
const STAGES = 5

// Names for what a late rollout is waiting on.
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

export function fmt(ms: number): string {
  // Clamp at zero. A negative satisfies the `s < 60` branch below and prints
  // unchanged, so without this a bad input renders as "-112281s".
  const s = Math.max(0, Math.floor(ms / 1000))
  if (s < 60) return `${s}s`
  const m = Math.floor(s / 60)
  const r = s % 60
  return r > 0 ? `${m}m ${r}s` : `${m}m`
}

// Times a sandbox's rollout and names what it waits on. The page shows both.
@Component({
  selector: "app-provisioning-pipeline",
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: "",
})
export class ProvisioningPipeline implements OnInit, OnDestroy {
  readonly resources = input.required<Resource[]>()
  readonly statusMap = input.required<Partial<Record<string, ResourceStatus>>>()
  readonly podStatusMap = input<Partial<Record<string, ResourceStatus>>>({})
  readonly allPreviewsReady = input.required<boolean>()
  readonly commitPlan = input<Resource[]>([])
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
        this.restoreFromLocalStorage()
      }
      this.trackedWorkspace = ws
    })
    // Record start time the first time each phase becomes active, persist to server + localStorage.
    // Phase 5 is the "done" sentinel - skip it so it can't pollute totalDuration.
    effect(() => {
      const phase = this.phaseIdx()
      // A change to a finished sandbox is not part of its build.
      if (phase < 0 || phase === 5 || this.doneTime() !== null) return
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
      if (isNaN(ms)) return
      // The server may only be reading this off the cluster, where a later change or crash
      // moves it. Recording it now keeps the build's own time. A saved time stays as it is.
      const ws = this.workspace()
      if (untracked(this.doneTime) === null && ws.startsWith("guest-"))
        this.workspaceService.recordGuestPhase(ws, "", true)
      this.doneTime.set(ms)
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
    return Array.from({ length: STAGES }, (_, i) => {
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

  // Names the late part a rollout is waiting for. Empty when on time.
  readonly waiting = computed(() => {
    if (this.isDone()) return ""
    const resources = this.resources()
    switch (this.phaseIdx()) {
      case 0:
        return this.late(0, COMMIT_S, "GitHub to save the commit")
      case 1:
        return this.late(1, SYNC_S, "Argo CD to apply the commit")
      case 2: {
        const statusMap = this.statusMap()
        const status = (r: Resource) => statusMap[statusKey(r.kind, r.name)]
        // Entra is most of a workflow rollout, so its current step has a name.
        const api = resources.find((r) => r.kind === "Api")
        const step =
          api && resources.some((r) => r.kind === "WorkflowSpace")
            ? entraSteps(status(api)).find((x) => x.status === "active")
            : undefined
        const names = resources
          .filter((r) => !status(r)?.ready)
          .map((r) => (r === api && step ? step.waitingOn : (KIND_LABEL[r.kind] ?? r.kind)))
        return this.late(2, provisionSeconds(resources), names.join(", "))
      }
      case 4:
        return this.late(4, HEALTH_S, "the public URL to answer")
      default:
        return ""
    }
  })

  // Speaks up once a stage passes twice its usual time.
  // The 10s floor keeps a 2s stage from calling itself late at 4s.
  private late(phase: number, seconds: number | null, waitingOn: string): string {
    const start = this.phaseTimes()[phase]
    if (start === undefined || seconds === null) return ""
    if (this.now() - start < Math.max(10, seconds * 2) * 1000) return ""
    return `Slower than usual. Waiting on ${waitingOn}.`
  }
}

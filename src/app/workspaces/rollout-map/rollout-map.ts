import {
  ChangeDetectionStrategy,
  Component,
  DestroyRef,
  ElementRef,
  Injector,
  afterNextRender,
  computed,
  effect,
  inject,
  input,
  signal,
  untracked,
} from "@angular/core"
import {
  RESOURCE_KIND_TYPES,
  Resource,
  ResourceStatus,
  statusKey,
} from "../../core/models/workspace.model"
import { resourceSeconds } from "../provisioning-pipeline/eta"
import { NodeState } from "../provisioning-pipeline/provisioning-pipeline"

interface Part {
  label: string
  // What would surprise a guest about this part, in full sentences.
  hint: string
  // Kinds as launchpad-api reports them.
  kinds: string[]
  // Crossplane names the parts it still waits on by their composition name.
  names: RegExp
  // The API makes the AWS role for each store it reads.
  madeBy?: "Api"
  // Settings take effect the moment they exist, so there is nothing more to wait for.
  instant?: true
  // Crossplane makes this kind only after the part is ready.
  readyOnce?: string
}

const IDENTITY: Part = {
  label: "SPIFFE identity",
  hint: "The app carries its own signed ID, like a passport. It needs no password to prove who it is.",
  kinds: ["ServiceAccount"],
  names: /^serviceaccount$/,
  instant: true,
}
const MESH: Part = {
  label: "Service mesh mTLS",
  hint: "Every call is encrypted and strangers are refused. The app has no code for any of it.",
  kinds: ["PeerAuthentication", "AuthorizationPolicy", "Sidecar"],
  names: /^(connection-(?!egress).*|sql-caller-authz|postgres-(peerauth|authz))$/,
  instant: true,
}
const URL: Part = {
  label: "Public URL",
  hint: "A real HTTPS address on the internet, in seconds. Nobody filed a ticket.",
  kinds: ["HTTPRoute"],
  names: /^(httproute|.*-middleware)$/,
  instant: true,
}
const DEPLOYMENT: Part = {
  label: "Deployment",
  hint: "Your code runs on a real Kubernetes cluster. If it crashes, it restarts itself.",
  kinds: ["Deployment"],
  names: /^(deployment|service)$/,
}
const awsAccess = (names: RegExp): Part => ({
  label: "AWS access",
  hint: "The app can open this one store and nothing else in AWS. There is no key to steal.",
  kinds: ["AWS Role"],
  names,
  madeBy: "Api",
})

// The stops on each line, at most three before the point where the lines join.
const PARTS: Partial<Record<string, Part[]>> = {
  Spa: [IDENTITY, MESH, URL],
  Api: [IDENTITY, MESH, URL],
  Sql: [
    MESH,
    {
      label: "PostgreSQL",
      hint: "Your own database server, shared with nobody. It takes about 20 seconds, with no database team.",
      kinds: ["Cluster", "AWS Instance"],
      names: /^(postgres-cluster|rds-instance)$/,
    },
  ],
  NoSql: [
    {
      label: "Table",
      hint: "A real AWS database in about 13 seconds. Nobody opened the AWS console.",
      kinds: ["AWS Table"],
      names: /^table$/,
    },
    awsAccess(/^role-nosql$/),
  ],
  ObjectStorage: [
    {
      label: "Bucket",
      hint: "Storage with no size limit, in about 4 seconds. There is no disk to fill up.",
      kinds: ["AWS Bucket"],
      names: /^bucket$/,
    },
    awsAccess(/^role-object-storage-/),
  ],
  WorkflowSpace: [
    {
      label: "Namespace",
      hint: "A server can crash halfway through an order here. The work picks up where it stopped.",
      kinds: ["TemporalNamespace"],
      names: /^temporal-namespace$/,
    },
    {
      label: "Entra role",
      hint: "Only an app given this permission can run these workflows. Every other app is refused.",
      kinds: ["Entra AppRole"],
      names: /^temporal-role$/,
    },
  ],
}
// In the workflow demo Entra is most of the wait, so it takes the URL's place.
const WORKFLOW_API: Part[] = [
  IDENTITY,
  MESH,
  {
    label: "Entra app",
    hint: "Microsoft gives this app its own sign-in. It has no password, so there is none to steal.",
    kinds: ["Entra Application"],
    names: /^entra-(application|principal|federated-credential)$/,
    readyOnce: "Entra RoleAssignment",
  },
]

const BINDING: Part = {
  label: "Service binding",
  hint: "Every address and login is handed to the app. Nobody copies or pastes a secret.",
  kinds: [],
  names: /^(cache|binding-secret-.*)$/,
}
const TEMPORAL_ACCESS: Part = {
  label: "Temporal access",
  hint: "This app is let in and every other app is turned away. There is no shared password.",
  kinds: ["Entra RoleAssignment"],
  names: /^(entra-(role|grant|scope-grant)-.*|temporal-grant)$/,
  readyOnce: "Deployment",
}

// The parts a resource still waits on. Null when the message doesn't name them all,
// so every part of that resource stays waiting.
export function waitingNames(message: string | undefined): string[] | null {
  const m = /^Unready resources: (.*)$/.exec(message ?? "")
  if (!m || m[1].includes(" more")) return null
  return m[1].split(/,\s*(?:and\s+)?|\s+and\s+/).map((n) => n.trim())
}

// Long enough to read two short sentences.
const FACT_MS = 6000
// The first statuses arrive together, soon after the page opens.
const SNAPSHOT_MS = 2000

// Top to bottom on the map. A label is also how the commit plan names the resource.
const LINES: Partial<Record<string, string>> = {
  Spa: "Website",
  Api: "API",
  Sql: "SQL database",
  NoSql: "NoSQL database",
  ObjectStorage: "Object storage",
  WorkflowSpace: "Workflow space",
}

// idle: not started. run: in progress. ready: finished.
type State = "idle" | "run" | "ready"

interface Stop {
  label: string
  hint: string
  ready: boolean
  // The first stop on its line that isn't ready.
  next: boolean
  // Where the other lines join the API.
  joins: boolean
  x: number
}

interface Line {
  kind: string
  label: string
  type: string
  y: number
  arrive: State
  build: State
  // How far along its stops the line has got, 0 to 1.
  reach: number
  // Its last stretch is drawn: into the API, or on to Live.
  left: boolean
  stops: Stop[]
  // From Argo CD to the stop this line waits for. Null before it starts and once ready.
  light: string | null
  paths: { arrive: string; build: string; leave: string }
}

const WIDE = {
  width: 1132,
  top: 20,
  pitch: 49,
  git: 36,
  argo: 124,
  // The resource box runs from station to start.
  station: 224,
  start: 372,
  stops: [430, 560, 690],
  join: 830,
  deploy: 955,
  end: 1010,
  live: 1092,
}
const NARROW = {
  width: 342,
  top: 16,
  pitch: 48,
  git: 14,
  argo: 14,
  station: 36,
  start: 172,
  stops: [188, 215, 242],
  join: 282,
  // The website and API lines end at their last stop, inside the screen.
  deploy: 326,
  end: 326,
  live: 14,
}

@Component({
  selector: "app-rollout-map",
  changeDetection: ChangeDetectionStrategy.OnPush,
  host: {
    "(window:resize)": "narrow.set(isNarrow())",
    "[class.building]": "!done()",
    "[class.narrow]": "narrow()",
  },
  template: `
    @if (!done()) {
      <h2>
        Going live <strong>{{ elapsed() }}</strong>
      </h2>
      <svg
        [attr.viewBox]="'0 0 ' + size().width + ' ' + size().height"
        role="group"
        [attr.aria-label]="summary()"
      >
        @if (!narrow()) {
          <path class="track" [attr.d]="trunk()" />
          <path
            class="fill trunk"
            [class]="synced() === 'idle' ? 'idle' : 'ready'"
            [attr.d]="trunk()"
            pathLength="1"
          />
          @if (synced() !== "ready") {
            <path class="light" [attr.d]="trunk()" pathLength="1" />
          }
        }
        @for (l of lines(); track l.kind) {
          <g>
            <path class="track" [attr.d]="l.paths.arrive" />
            <path class="track" [attr.d]="l.paths.build" />
            <path class="track" [attr.d]="l.paths.leave" />
            <path class="fill" [class]="l.arrive" [attr.d]="l.paths.arrive" pathLength="1" />
            <path
              class="fill"
              [class]="l.build"
              [style.stroke-dashoffset]="1 - l.reach"
              [attr.d]="l.paths.build"
              pathLength="1"
            />
            <path
              class="fill leave"
              [class.ready]="l.left"
              [attr.d]="l.paths.leave"
              pathLength="1"
            />
            @if (l.light) {
              <path class="light" [attr.d]="l.light" pathLength="1" />
            }
          </g>
        }
        @for (l of lines(); track l.kind) {
          @for (s of l.stops; track s.label) {
            <g
              class="stop"
              [class.ready]="s.ready"
              [class.next]="s.next"
              [class.told]="!open() && told() === l.kind + '/' + s.label"
              [style.--i]="$index"
              text-anchor="middle"
            >
              <title>{{ s.hint }}</title>
              <circle class="ring" [attr.cx]="s.x" [attr.cy]="l.y" [attr.r]="s.joins ? 10 : 6" />
              <circle class="dot" [attr.cx]="s.x" [attr.cy]="l.y" [attr.r]="s.joins ? 10 : 6" />
              <circle class="spot" [attr.cx]="s.x" [attr.cy]="l.y" [attr.r]="s.joins ? 16 : 12" />
              @if (!narrow()) {
                <!-- Lines come up into the joining stop, so its label sits above. -->
                <text [attr.x]="s.x" [attr.y]="l.y + (s.joins ? -18 : 23)">{{ s.label }}</text>
              }
            </g>
          }
          <g
            class="station kind"
            [class]="'type-' + l.type + ' ' + (l.arrive === 'ready' ? l.build : 'idle')"
            [class.open]="open() === l.kind"
            role="button"
            tabindex="0"
            [attr.aria-label]="l.label + ' steps'"
            [attr.aria-expanded]="open() === l.kind"
            (click)="toggle(l.kind)"
            (keydown.enter)="toggle(l.kind)"
            (keydown.space)="toggle(l.kind); $event.preventDefault()"
          >
            <!-- Fills the gap between lines, so a thumb can hit it. -->
            <rect
              class="hit"
              [attr.x]="size().station"
              [attr.y]="l.y - 23"
              [attr.width]="size().start - size().station"
              height="46"
            />
            <rect
              class="box"
              [attr.x]="size().station"
              [attr.y]="l.y - 15"
              [attr.width]="size().start - size().station"
              height="30"
              rx="8"
            />
            <text class="name" [attr.x]="size().station + 11" [attr.y]="l.y + 5">
              {{ l.label }}
            </text>
            <path
              class="chevron"
              [attr.d]="'M' + (size().start - 18) + ' ' + (l.y - 2) + 'l4 4 4-4'"
            />
          </g>
        }
        @for (e of ends(); track e.name) {
          <g class="station" [class]="e.state">
            <circle class="ring" [attr.cx]="e.x" [attr.cy]="e.y" r="13" />
            <circle class="dot" [attr.cx]="e.x" [attr.cy]="e.y" r="13" />
            <path class="check" [attr.d]="'M' + (e.x - 5) + ' ' + e.y + 'l4 4 7-8'" />
            <text
              [attr.x]="narrow() ? 38 : e.labelX"
              [attr.y]="e.y + (narrow() ? 5 : 33)"
              [attr.text-anchor]="narrow() ? 'start' : 'middle'"
            >
              <tspan class="name">{{ e.name }}</tspan>
              @if (e.time) {
                <tspan
                  class="time"
                  [attr.x]="narrow() ? null : e.labelX"
                  [attr.dx]="narrow() ? 6 : null"
                  [attr.dy]="narrow() ? null : 16"
                >
                  {{ e.time }}
                </tspan>
              }
            </text>
          </g>
        }
      </svg>
      @if (opened(); as o) {
        <section class="steps" [attr.aria-label]="o.label + ' steps'">
          <h3>
            {{ o.label }}
            @if (o.usually) {
              <small>usually about {{ o.usually }}s</small>
            }
          </h3>
          <ol>
            @for (s of o.stops; track s.label) {
              <li [class.ready]="s.ready" [class.next]="s.next">
                <span class="mark" aria-hidden="true">{{ s.ready ? "✓" : "" }}</span>
                <strong>{{ s.label }}</strong>
                <span class="hint">{{ s.hint }}</span>
                <span class="at">{{ s.ready ? s.at : s.next ? "Working" : "" }}</span>
              </li>
            }
          </ol>
        </section>
      } @else {
        <!-- Tracked by its stop, so each new line fades in. -->
        @for (f of fact(); track f.key) {
          <p class="fact">
            <span class="key" aria-hidden="true"></span>
            <strong>{{ f.line }}, {{ f.label }}:</strong> {{ f.hint }}
          </p>
        }
      }
      <p class="waiting">{{ waiting() }}</p>
    }
  `,
  styles: [
    `
      :host {
        --go: #1fe06a;
        --busy: #fff;
        --track: #3b4354;
        --line: #6a4dff;
        --spot: #19e0e6;
        display: block;
        text-align: center;
      }
      /* While it builds there is no demo above it, so it gets some air. */
      :host(.building) {
        margin-top: 5vh;
      }
      h2 {
        margin: 0 0 1.5rem;
        font-size: 2.75rem;
        letter-spacing: -0.02em;
      }
      h2 strong {
        font-variant-numeric: tabular-nums;
      }
      .waiting a {
        color: inherit;
        text-decoration: underline;
      }
      svg {
        display: block;
        width: 100%;
        height: auto;
        overflow: visible;
      }
      path {
        fill: none;
        stroke-width: 5;
        stroke-linecap: round;
        stroke-linejoin: round;
      }
      .track {
        stroke: var(--track);
      }
      .fill {
        stroke: var(--line);
        stroke-dasharray: 1 1;
        stroke-dashoffset: 1;
        opacity: 0;
        transition:
          stroke-dashoffset 0.9s cubic-bezier(0.3, 0, 0.2, 1),
          opacity 0.1s;
      }
      .fill.run {
        opacity: 1;
      }
      .fill.ready {
        opacity: 1;
        stroke-dashoffset: 0;
      }
      /* Work on its way to the stop that is still being made. */
      .light {
        stroke: #a899ff;
        stroke-width: 3;
        stroke-dasharray: 0.04 2;
        animation: travel 3.5s ease-in-out infinite;
      }
      @keyframes travel {
        from {
          stroke-dashoffset: 0.04;
        }
        to {
          stroke-dashoffset: -1;
        }
      }
      .fill.leave.ready {
        transition-delay: 0.7s;
      }
      text {
        font-size: 12px;
        fill: #aab4c5;
      }
      .name {
        font-size: 14px;
        font-weight: 700;
        fill: #fff;
      }
      .time {
        font-size: 14px;
        fill: #dfe5ef;
        font-variant-numeric: tabular-nums;
      }
      .stop text {
        transition: fill 0.5s;
      }
      .stop.ready text,
      .stop.next text {
        fill: #fff;
      }
      .stop {
        animation: appear 0.5s ease-out;
      }
      /* The stop the line under the map is explaining. */
      .stop.told text {
        fill: #fff;
        font-weight: 700;
      }
      /* The ring on the map and the ring beside the words are the same mark. */
      .spot {
        fill: none;
        stroke: var(--spot);
        stroke-width: 4;
        opacity: 0;
        transform: scale(2.5);
        transform-box: fill-box;
        transform-origin: center;
        transition:
          opacity 0.3s,
          transform 0.5s cubic-bezier(0.2, 0.8, 0.2, 1);
      }
      .told .spot {
        opacity: 1;
        transform: none;
      }
      .key {
        display: inline-block;
        width: 1em;
        height: 1em;
        margin-right: 0.4rem;
        border: 0.2em solid var(--spot);
        border-radius: 50%;
        vertical-align: -0.12em;
      }
      .dot {
        fill: var(--color-bg);
        stroke: #6b768a;
        stroke-width: 3;
        transition:
          fill 0.4s,
          stroke 0.4s;
        /* A line that just turned green lights its stops one after another. */
        transition-delay: calc(var(--i, 0) * 90ms);
      }
      .stop.ready .dot,
      .station.ready .dot {
        fill: var(--go);
        stroke: var(--go);
      }
      .station.run .dot {
        fill: var(--busy);
        stroke: var(--busy);
      }
      /* An outline while it builds, filled once ready, in the color of its box on the map. */
      .box {
        fill: var(--color-bg);
        stroke: #6b768a;
        stroke-width: 2;
        transition:
          fill 0.5s,
          stroke 0.5s;
      }
      .kind .name {
        transition: fill 0.5s;
      }
      .station.kind.run .box {
        stroke: var(--busy);
      }
      .station.kind.ready .box {
        fill: var(--tile);
        stroke: var(--tile);
      }
      .station.kind.ready .name {
        fill: var(--tile-text);
      }
      .kind {
        cursor: pointer;
        outline: none;
      }
      .hit {
        fill: transparent;
      }
      .chevron {
        stroke: #aab4c5;
        stroke-width: 2;
        transform-box: fill-box;
        transform-origin: center;
        transition: transform 0.2s;
      }
      .kind.ready .chevron {
        stroke: var(--tile-text);
      }
      .kind.open .chevron {
        transform: rotate(180deg);
      }
      .station.kind:hover .box,
      .station.kind:focus-visible .box,
      .station.kind.open .box {
        stroke: #fff;
        stroke-width: 3;
      }
      .steps {
        max-width: 54rem;
        margin: 1.25rem auto 0;
        padding: 0.9rem 1.25rem;
        text-align: left;
        background: var(--color-surface-alt);
        border-radius: 8px;
        animation: appear 0.25s ease-out;
      }
      .steps h3 {
        display: flex;
        justify-content: space-between;
        align-items: baseline;
        margin: 0 0 0.4rem;
        font-size: 1.1rem;
      }
      .steps small,
      .hint,
      .at {
        font-size: 0.875rem;
        font-weight: 400;
        color: var(--color-text-muted);
      }
      .steps ol {
        margin: 0;
        padding: 0;
        list-style: none;
      }
      .steps li {
        display: grid;
        grid-template-columns: 1.25rem 11rem minmax(0, 1fr) auto;
        column-gap: 0.6rem;
        align-items: center;
        padding: 0.3rem 0;
      }
      .steps li:not(.ready, .next) strong {
        font-weight: 400;
        color: var(--color-text-muted);
      }
      .mark {
        display: grid;
        place-items: center;
        width: 1.2rem;
        height: 1.2rem;
        border: 2px solid #6b768a;
        border-radius: 50%;
        font-size: 0.75rem;
        font-weight: 700;
        color: #06240f;
      }
      .steps .ready .mark {
        background: var(--go);
        border-color: var(--go);
      }
      .steps .next .mark {
        border-color: #fff;
        border-right-color: transparent;
        animation: spin 1s linear infinite;
      }
      .at {
        font-variant-numeric: tabular-nums;
      }
      @keyframes spin {
        to {
          transform: rotate(1turn);
        }
      }
      .ring {
        fill: none;
        stroke: var(--busy);
        stroke-width: 3;
        opacity: 0;
        transform-box: fill-box;
        transform-origin: center;
      }
      .stop.next .dot {
        stroke: var(--busy);
      }
      .stop.next .ring,
      .station.run .ring {
        animation: pulse 2.4s ease-out infinite;
      }
      .station.ready .ring {
        stroke: var(--go);
        animation: pulse 0.9s ease-out;
      }
      .check {
        stroke: #06240f;
        stroke-width: 2.5;
        opacity: 0;
        transition: opacity 0.3s 0.3s;
      }
      .station.ready .check {
        opacity: 1;
      }
      @keyframes pulse {
        from {
          opacity: 0.5;
          transform: scale(1);
        }
        to {
          opacity: 0;
          transform: scale(1.7);
        }
      }
      @keyframes appear {
        from {
          opacity: 0;
        }
      }
      .fact {
        margin: 1.5rem 0 0;
        font-size: 1.3rem;
        color: var(--color-text-muted);
        animation: appear 0.6s ease-out;
      }
      .fact strong {
        margin-right: 0.2rem;
        color: var(--color-text);
      }
      .waiting {
        margin: 0.4rem 0 0;
        font-variant-numeric: tabular-nums;
        color: #aab4c5;
      }
      @media (max-width: 759px) {
        h2 {
          margin-bottom: 0.75rem;
          font-size: 1.9rem;
        }
        .fact {
          margin-top: 0.5rem;
          font-size: 1.05rem;
        }
        :host(.building) {
          margin-top: 0;
        }
        .steps {
          margin-top: 0.75rem;
          padding: 0.75rem;
        }
        .steps li {
          grid-template-columns: 1.25rem minmax(0, 1fr) auto;
        }
        .hint {
          display: none;
        }
        .kind .name {
          font-size: 12px;
        }
      }
      @media (prefers-reduced-motion: reduce) {
        .light {
          display: none;
        }
        .fill,
        .stop,
        .spot,
        .fact,
        .stop.next .ring,
        .station .ring,
        .steps,
        .steps .next .mark {
          animation: none !important;
          transition: none;
        }
      }
    `,
  ],
})
export class RolloutMap {
  readonly resources = input.required<Resource[]>()
  readonly statusMap = input.required<Partial<Record<string, ResourceStatus>>>()
  // Labels of the resources being saved, until their files are in Git.
  readonly plan = input<string[]>([])
  // Stays true through a later blip, such as a demo worker restarting.
  readonly done = input(false)
  readonly elapsed = input<string | null>(null)
  // Commit, sync, provision, connect and health check.
  readonly stages = input<{ state: NodeState; time: string }[]>([])
  // Launchpad API reports each binding file as the API pod receives it.
  readonly podStatusMap = input<Partial<Record<string, ResourceStatus>>>({})
  readonly waiting = input("")

  protected readonly isNarrow = () => window.innerWidth < 760
  protected readonly narrow = signal(this.isNarrow())

  private readonly kinds = computed(() => {
    const made = this.resources().map((r) => r.kind as string)
    return Object.keys(LINES).filter((k) =>
      made.length ? made.includes(k) : this.plan().includes(LINES[k] ?? ""),
    )
  })

  protected readonly size = computed(() => {
    const n = this.kinds().length
    if (this.narrow()) {
      const liveY = NARROW.top + (n + 1) * NARROW.pitch
      return { ...NARROW, height: liveY + 16, gitY: 16, liveY }
    }
    // The API line runs straight from Git to Live, and the others bend to meet it.
    const apiY = WIDE.top + Math.max(0, this.kinds().indexOf("Api")) * WIDE.pitch
    const height = Math.max(WIDE.top + (n - 1) * WIDE.pitch + 30, apiY + 56)
    return { ...WIDE, height, gitY: apiY, liveY: apiY }
  })

  private readonly status = (r: Resource | undefined) =>
    r && this.statusMap()[statusKey(r.kind, r.name)]

  protected readonly lines = computed<Line[]>(() => {
    const size = this.size()
    return this.kinds().map((kind, i) => {
      const r = this.resources().find((x) => x.kind === kind)
      const status = this.status(r)
      const ready = !!status?.ready
      const stops = this.stops(kind, ready)
      const next = stops.find((s) => s.next)
      const y = this.lineY(i)
      const joins = this.joins(kind)
      const end = joins ? size.join - 40 : size.end
      const paths = this.paths(y, end, joins)
      return {
        kind,
        label: LINES[kind] ?? kind,
        type: RESOURCE_KIND_TYPES[kind as keyof typeof RESOURCE_KIND_TYPES],
        y,
        arrive: status || ready ? "ready" : r ? "run" : "idle",
        build: ready ? "ready" : status ? "run" : "idle",
        reach: next ? (next.x - size.start) / (end - size.start) : ready ? 1 : 0,
        left: ready && !next && (kind !== "Api" || this.connected()),
        stops,
        light: ready || !r ? null : next ? `${paths.arrive}H${next.x}` : paths.arrive,
        paths,
      }
    })
  })

  private readonly stage = (i: number): State => {
    const state = this.stages()[i]?.state
    return state === "done" ? "ready" : state === "active" ? "run" : "idle"
  }
  private readonly keyed = computed(() =>
    this.lines().flatMap((l) =>
      l.stops.map((s) => ({ ...s, key: `${l.kind}/${s.label}`, line: l.label })),
    ),
  )
  // The stop explained under the map. Only the timer changes it, so each one gets its full time.
  protected readonly told = signal<string | null>(null)
  protected readonly fact = computed(() => this.keyed().filter((s) => s.key === this.told()))
  private readonly shown: string[] = []
  private nextFact() {
    const reached = this.keyed().filter((s) => s.ready || s.next)
    if (!reached.length) return
    // The newest green stop goes first, then the other new ones, then the one shown longest ago.
    // Several lines share a label, and one telling covers them all.
    const age = (key: string) => this.shown.lastIndexOf(key.split("/")[1])
    const oldest = reached.reduce((a, b) => (age(b.key) < age(a.key) ? b : a)).key
    const green = Object.keys(this.readyTimes()).reverse()
    const key = green.find((k) => age(k) < 0) ?? oldest
    this.shown.push(key.split("/")[1])
    this.told.set(key)
  }

  // The box whose steps are listed under the map.
  protected readonly open = signal<string | null>(null)
  protected toggle(kind: string) {
    this.open.update((now) => (now === kind ? null : kind))
    // On a phone the steps open below the screen.
    afterNextRender(() => this.host.querySelector(".steps")?.scrollIntoView({ block: "nearest" }), {
      injector: this.injector,
    })
  }
  private readonly host = inject<ElementRef<HTMLElement>>(ElementRef).nativeElement
  private readonly injector = inject(Injector)
  // The build clock when each stop turned green.
  private readonly readyTimes = signal<Partial<Record<string, string>>>({})
  protected readonly opened = computed(() => {
    const line = this.lines().find((l) => l.kind === this.open())
    if (!line) return null
    const r = this.resources().find((x) => x.kind === line.kind)
    return {
      label: line.label,
      usually: r && resourceSeconds(r, this.kinds().includes("WorkflowSpace")),
      stops: line.stops.map((s) => ({
        ...s,
        at: this.readyTimes()[`${line.kind}/${s.label}`] ?? "",
      })),
    }
  })

  constructor() {
    // A page opened mid-build gets every earlier step at once, so those show no time.
    const opened = Date.now()
    let timer: ReturnType<typeof setInterval> | undefined
    effect(() => {
      if (timer || !this.keyed().some((s) => s.ready || s.next)) return
      untracked(() => this.nextFact())
      timer = setInterval(() => this.nextFact(), FACT_MS)
    })
    effect(() => {
      const done = this.lines().flatMap((l) =>
        l.stops.filter((s) => s.ready).map((s) => `${l.kind}/${s.label}`),
      )
      untracked(() => {
        const early = Date.now() - opened < SNAPSHOT_MS
        const at = early ? "" : (this.elapsed() ?? "")
        const fresh = done.filter((k) => this.readyTimes()[k] === undefined)
        if (!fresh.length) return
        this.readyTimes.update((t) => ({ ...t, ...Object.fromEntries(fresh.map((k) => [k, at])) }))
      })
    })
    inject(DestroyRef).onDestroy(() => clearInterval(timer))
  }

  protected readonly synced = computed(() => this.stage(1))
  protected readonly connected = computed(() => this.stage(3) === "ready")
  protected readonly ends = computed(() => {
    const { git, gitY, argo, live, liveY } = this.size()
    const time = (i: number) => this.stages()[i]?.time ?? ""
    const all = [
      { name: "Git", x: git, labelX: git, y: gitY, state: this.stage(0), time: time(0) },
      // Lines leave on the right, so the label leans left.
      { name: "Argo CD", x: argo, labelX: argo - 14, y: gitY, state: this.stage(1), time: time(1) },
      {
        name: "Live",
        x: live,
        labelX: live,
        y: liveY,
        state: this.connected() ? "run" : "idle",
        time: "",
      },
    ]
    return this.narrow() ? [all[0], all[2]] : all
  })

  protected readonly trunk = computed(() => {
    const { git, gitY, argo } = this.size()
    return `M${git} ${gitY}H${argo}`
  })

  protected readonly summary = computed(() =>
    this.lines()
      .map((l) => `${l.label}: ${l.build === "ready" ? "ready" : "building"}`)
      .join(", "),
  )

  private lineY(i: number) {
    const { top, pitch } = this.size()
    return top + (this.narrow() ? i + 1 : i) * pitch
  }

  // Everything but the website feeds the API.
  private joins(kind: string) {
    return kind !== "Api" && kind !== "Spa" && this.kinds().includes("Api")
  }

  private statusOf(kind: string) {
    return this.status(this.resources().find((r) => r.kind === kind))
  }

  private partReady(kind: string, p: Part) {
    const status = this.statusOf(p.madeBy ?? kind)
    if (status?.ready) return true
    const made = status?.composed ?? []
    if (p.readyOnce && made.includes(p.readyOnce)) return true
    if (!made.some((k) => p.kinds.includes(k))) return false
    const waiting = waitingNames(status?.message)
    return waiting ? !waiting.some((n) => p.names.test(n)) : !!p.instant
  }

  // Ready once every line that joins here is ready and the API pod has its files.
  private joinReady(p: Part) {
    const feeds = this.kinds().filter((k) => this.joins(k))
    if (!feeds.every((k) => this.statusOf(k)?.ready)) return false
    const files = Object.values(this.podStatusMap()).flatMap((s) => s?.initContainers ?? [])
    return this.partReady("Api", p) || (files.length > 0 && files.every((f) => f.completed))
  }

  // Fixed from the start, so the map shows what is coming and never shifts.
  private stops(kind: string, ready: boolean): Stop[] {
    const { stops: xs, join, deploy } = this.size()
    const workflow = this.kinds().includes("WorkflowSpace")
    const parts = (workflow && kind === "Api" ? WORKFLOW_API : PARTS[kind]) ?? []
    const at = (p: Part, x: number, isReady: boolean, joins = false) => ({
      label: p.label,
      hint: p.hint,
      x,
      ready: isReady,
      joins,
    })
    const all = parts.map((p, i) => at(p, xs[i], this.partReady(kind, p)))
    if (kind === "Api" && this.kinds().some((k) => this.joins(k))) {
      const p = workflow ? TEMPORAL_ACCESS : BINDING
      all.push(at(p, join, this.joinReady(p), true))
    }
    if (kind === "Api" || kind === "Spa") {
      all.push(at(DEPLOYMENT, deploy, ready || this.partReady(kind, DEPLOYMENT)))
    }
    const next = this.statusOf(kind) ? all.find((s) => !s.ready) : undefined
    return all.map((s) => ({ ...s, next: s === next }))
  }

  private paths(y: number, end: number, joins: boolean): Line["paths"] {
    const { git, gitY, argo, station, start, join, live, liveY } = this.size()
    const build = `M${start} ${y}H${end}`
    const apiY = this.lineY(this.kinds().indexOf("Api"))
    const intoApi = `M${end} ${y}H${join - 20}Q${join} ${y} ${join} ${y - 20}V${apiY + 10}`
    // Phones: one trunk down the side, turning into each line.
    if (this.narrow()) {
      return {
        arrive: `M${git} ${gitY}V${y - 16}Q${git} ${y} ${git + 14} ${y}H${station}`,
        build,
        leave: joins ? intoApi : `M${git} ${y - 16}V${liveY}`,
      }
    }
    return {
      arrive: `M${argo} ${gitY}C${argo + 60} ${gitY} ${argo + 32} ${y} ${station - 20} ${y}H${station}`,
      build,
      leave: joins
        ? intoApi
        : `M${end} ${y}C${end + 50} ${y} ${end + 26} ${liveY} ${live} ${liveY}`,
    }
  }
}

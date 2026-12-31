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
  Resource,
  ResourceKind,
  ResourceStatus,
  statusKey,
} from "../../core/models/workspace.model"

interface Part {
  label: string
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
  kinds: ["ServiceAccount"],
  names: /^serviceaccount$/,
  instant: true,
}
const MESH: Part = {
  label: "Service mesh",
  kinds: ["PeerAuthentication", "AuthorizationPolicy", "Sidecar"],
  names: /^(connection-(?!egress).*|sql-caller-authz|postgres-(peerauth|authz))$/,
  instant: true,
}
const URL: Part = {
  label: "Public URL",
  kinds: ["HTTPRoute"],
  names: /^(httproute|.*-middleware)$/,
  instant: true,
}
const DEPLOYMENT: Part = {
  label: "Deployment",
  kinds: ["Deployment"],
  names: /^(deployment|service)$/,
}
const awsAccess = (names: RegExp): Part => ({
  label: "AWS access",
  kinds: ["AWS Role"],
  names,
  madeBy: "Api",
})
const PARTS: Partial<Record<string, Part[]>> = {
  Spa: [IDENTITY, MESH, URL],
  Api: [IDENTITY, MESH, URL],
  Sql: [
    MESH,
    {
      label: "PostgreSQL",
      kinds: ["Cluster", "AWS Instance"],
      names: /^(postgres-cluster|rds-instance)$/,
    },
  ],
  NoSql: [{ label: "Table", kinds: ["AWS Table"], names: /^table$/ }, awsAccess(/^role-nosql$/)],
  ObjectStorage: [
    { label: "Bucket", kinds: ["AWS Bucket"], names: /^bucket$/ },
    awsAccess(/^role-object-storage-/),
  ],
  WorkflowSpace: [
    { label: "Namespace", kinds: ["TemporalNamespace"], names: /^temporal-namespace$/ },
    { label: "Temporal access", kinds: ["EntraAppRole"], names: /^entra-temporal-role$/ },
  ],
}
const BINDING: Part = {
  label: "Service bindings",
  kinds: [],
  names: /^(cache|binding-secret-.*)$/,
}
const ENTRA_ACCESS: Part = {
  label: "Microsoft sign-in",
  kinds: ["EntraApp", "EntraGrant"],
  names: /^entra-(app|temporal-grant)$/,
  readyOnce: "Deployment",
}

// The parts a resource still waits on. Null when the message doesn't name them all,
// so every part of that resource stays waiting.
export function waitingNames(message: string | undefined): string[] | null {
  const m = /^Unready resources: (.*)$/.exec(message ?? "")
  if (!m || m[1].includes(" more")) return null
  return m[1].split(/,\s*(?:and\s+)?|\s+and\s+/).map((n) => n.trim())
}

// One thing the platform set up for a box, and how many real objects it took.
export interface Tile {
  key: string
  label: string
  type: string
  count: number
}

// What each kind of object gives the app, in words anyone can read. Several kinds can share a tile.
const TILES: { label: string; type: string; kinds: RegExp }[] = [
  { label: "Deployment", type: "app", kinds: /^(Deployment|ConfigMap)$/ },
  { label: "PostgreSQL server", type: "data", kinds: /^(Cluster|AWS Instance)$/ },
  { label: "Cache", type: "data", kinds: /^Cache$/ },
  { label: "AWS table", type: "data", kinds: /^AWS Table$/ },
  { label: "AWS bucket", type: "data", kinds: /^AWS Bucket$/ },
  { label: "Public URL", type: "network", kinds: /^(HTTPRoute|Middleware)$/ },
  {
    label: "Service mesh",
    type: "network",
    kinds: /^(Service|Sidecar|ServiceEntry|PeerAuthentication|AuthorizationPolicy)$/,
  },
  { label: "Firewall rules", type: "security", kinds: /^NetworkPolicy$/ },
  { label: "Secure identity", type: "security", kinds: /^ServiceAccount$/ },
  { label: "Credentials", type: "security", kinds: /^Secret$/ },
  { label: "AWS access", type: "security", kinds: /^AWS Role$/ },
  { label: "Temporal access", type: "security", kinds: /^EntraAppRole$/ },
  { label: "Microsoft sign-in", type: "security", kinds: /^Entra/ },
  { label: "Monitoring", type: "watch", kinds: /^(ServiceMonitor|ServiceTarget)$/ },
  { label: "Temporal namespace", type: "workflow", kinds: /^TemporalNamespace$/ },
]

// What the workspace map draws on one box while a sandbox builds.
export interface BuildBox {
  step: string
  started: boolean
  ready: boolean
  made: Tile[]
}
export interface Build {
  // Keyed by the name on the box.
  boxes: Partial<Record<string, BuildBox>>
  // The API has the details and credentials for everything it connects to.
  wired: boolean
}

// The first statuses arrive together, soon after the page opens.
const SNAPSHOT_MS = 2000

// Between one tile leaving the number and the next.
const LAUNCH_MS = 60
const FLIGHT_MS = 650

// What the headline says while each box builds, and once it is ready.
// Listed in the order they usually finish, so the headline names what the build waits on.
const WORK: { kind: ResourceKind; doing: string; done: string }[] = [
  {
    kind: "WorkflowSpace",
    doing: "Creating your Temporal namespace",
    done: "Your Temporal namespace is ready",
  },
  {
    kind: "ObjectStorage",
    doing: "Creating your cloud storage",
    done: "Your cloud storage is ready",
  },
  { kind: "Spa", doing: "Starting your website", done: "Your website is running" },
  {
    kind: "Sql",
    doing: "Starting your PostgreSQL database",
    done: "Your PostgreSQL database is ready",
  },
  { kind: "Api", doing: "Starting your API", done: "Your API is running" },
  {
    kind: "NoSql",
    doing: "Creating your DynamoDB table",
    done: "Your DynamoDB table is ready",
  },
]
// Every headline stays at least this long. Several boxes can finish within a second,
// and then only the newest is told.
const HOLD_MS = 3000

// The headline while a sandbox builds, over one line of live numbers from the cluster.
// It changes only when the cluster reports something.
// The workspace map reads `build` to draw the same moment.
@Component({
  selector: "app-rollout-story",
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <div class="title" role="status">
      @for (title of [shown() || work()]; track title) {
        <h2>{{ title }}</h2>
      }
    </div>
    <!-- The numbers change every second, so they are not announced. -->
    <ul class="numbers">
      <li class="clock">
        <b>{{ elapsed() }}</b>
      </li>
      <li>
        <b class="count">{{ landed() }}</b> real resources
      </li>
      <li>
        <b>{{ ready() }}</b> of {{ boxCount() }} ready
      </li>
    </ul>
  `,
  styles: `
    :host {
      display: flex;
      flex-direction: column;
      align-items: center;
      justify-content: center;
      gap: 0.7rem;
      /* The same height as the finished demo's headline, so the map below stays put. */
      min-height: 14rem;
      text-align: center;
    }
    h2 {
      animation: rise 0.3s ease-out;
      font-size: clamp(1.7rem, 5vw, 2.9rem);
      font-weight: 700;
      line-height: 1.1;
      letter-spacing: -0.03em;
    }
    @keyframes rise {
      from {
        opacity: 0;
        transform: translateY(0.5rem);
      }
    }
    /* Long titles wrap here. Room for two lines keeps the numbers still. */
    @media (max-width: 900px) {
      .title {
        display: grid;
        place-items: end center;
        min-height: calc(2.2 * clamp(1.7rem, 5vw, 2.9rem));
      }
    }
    @media (prefers-reduced-motion: reduce) {
      h2 {
        animation: none;
      }
    }
    /* The clock and the count keep a fixed width, so nothing moves as numbers change. */
    .numbers {
      display: flex;
      margin: 0;
      padding: 0;
      list-style: none;
      font-size: clamp(1.05rem, 2.5vw, 1.4rem);
      font-variant-numeric: tabular-nums;
      white-space: nowrap;
      color: var(--color-text-muted);
    }
    /* Past a minute it needs more room, and takes it on the left. */
    .clock {
      display: flex;
      justify-content: flex-end;
      width: 3ch;
    }
    .count {
      display: inline-block;
      min-width: 2ch;
      text-align: right;
    }
    .numbers li + li::before {
      content: "·";
      margin-inline: 0.6rem;
    }
    .numbers b {
      color: var(--color-text);
    }
    /* A phone shows less at once, so the map starts higher. */
    @media (max-width: 600px) {
      :host {
        min-height: 9rem;
      }
    }
  `,
})
export class RolloutStory {
  readonly resources = input.required<Resource[]>()
  readonly statusMap = input.required<Partial<Record<string, ResourceStatus>>>()
  // Launchpad API reports each binding file as the API pod receives it.
  readonly podStatusMap = input<Partial<Record<string, ResourceStatus>>>({})
  // The files are in Git.
  readonly saved = input(false)

  // Build click to now, such as 9s.
  readonly elapsed = input<string | null>(null)

  private readonly host = inject<ElementRef<HTMLElement>>(ElementRef)
  private readonly injector = inject(Injector)

  // Everything the platform has made so far, read from the cluster and grouped by box.
  // A kind with no words of its own shows its Kubernetes name.
  private readonly made = computed(() => {
    const made: Record<string, Tile[]> = {}
    for (const r of this.resources()) {
      const tiles: Tile[] = []
      for (const kind of this.statusOf(r.kind)?.composed ?? []) {
        const { label, type } = TILES.find((t) => t.kinds.test(kind)) ?? {
          label: kind,
          type: "app",
        }
        const same = tiles.find((t) => t.label === label)
        if (same) same.count++
        else tiles.push({ key: `${r.name}/${label}`, label, type, count: 1 })
      }
      made[r.name] = tiles.sort((a, b) => a.type.localeCompare(b.type))
    }
    return made
  })
  private readonly tiles = computed(() => Object.values(this.made()).flat())
  protected readonly total = computed(() => this.tiles().reduce((n, t) => n + t.count, 0))
  protected readonly landed = signal(0)
  private readonly launched = new Map<string, number>()

  private readonly find = (kind: string) => this.resources().find((r) => r.kind === kind)
  private readonly statusOf = (kind: string) => {
    const r = this.find(kind)
    return r && this.statusMap()[statusKey(r.kind, r.name)]
  }
  private readonly workflow = computed(() => !!this.find("WorkflowSpace"))

  // Everything but the website feeds the API.
  private readonly feeds = computed(() =>
    this.resources().filter((r) => r.kind !== "Api" && r.kind !== "Spa"),
  )
  private readonly files = computed(() =>
    Object.values(this.podStatusMap()).flatMap((p) => p?.initContainers ?? []),
  )
  private readonly joinPart = computed(() => (this.workflow() ? ENTRA_ACCESS : BINDING))
  // Ready once everything that feeds the API is ready and the API pod has its files.
  private readonly wired = computed(() => {
    if (!this.feeds().every((r) => this.statusOf(r.kind)?.ready)) return false
    const files = this.files()
    return (
      this.partReady("Api", this.joinPart()) ||
      (files.length > 0 && files.every((f) => f.completed))
    )
  })

  private partReady(kind: string, p: Part): boolean {
    const status = this.statusOf(p.madeBy ?? kind)
    if (status?.ready) return true
    const made = status?.composed ?? []
    if (p.readyOnce && made.includes(p.readyOnce)) return true
    if (!made.some((k) => p.kinds.includes(k))) return false
    const waiting = waitingNames(status?.message)
    return waiting ? !waiting.some((n) => p.names.test(n)) : !!p.instant
  }

  private steps(kind: string): { label: string; ready: boolean }[] {
    const own = kind === "Api" && this.workflow() ? [IDENTITY, MESH] : PARTS[kind]
    const steps = (own ?? []).map((p) => ({ label: p.label, ready: this.partReady(kind, p) }))
    if (kind === "Api" && this.feeds().length) {
      steps.push({ label: this.joinPart().label, ready: this.wired() })
    }
    if (kind === "Api" || kind === "Spa") {
      steps.push({ label: DEPLOYMENT.label, ready: this.partReady(kind, DEPLOYMENT) })
    }
    return steps
  }
  private readonly next = (kind: string) =>
    this.statusOf(kind) ? this.steps(kind).find((s) => !s.ready)?.label : undefined

  readonly build = computed<Build>(() => {
    const boxes: Build["boxes"] = {}
    for (const { kind, name, spec } of this.resources()) {
      const status = this.statusOf(kind)
      const box = {
        step: status
          ? (this.next(kind) ?? "Finishing")
          : this.saved()
            ? "Applying"
            : "Waiting for Git",
        started: !!status,
        ready: !!status?.ready,
        made: this.made()[name] ?? [],
      }
      boxes[name] = box
      if (kind === "Api" && (spec["cache"] as { enabled?: boolean } | undefined)?.enabled) {
        boxes[`${name}-cache`] = {
          ...box,
          step: status ? "Starting" : box.step,
          ready: this.wired(),
          made: [],
        }
      }
    }
    return { boxes, wired: this.wired() }
  })
  protected readonly boxCount = computed(() => Object.keys(this.build().boxes).length)
  protected readonly ready = computed(
    () => Object.values(this.build().boxes).filter((b) => b?.ready).length,
  )

  // What the build is waiting on right now.
  private readonly left = computed(() =>
    WORK.filter((w) => this.find(w.kind) && !this.statusOf(w.kind)?.ready),
  )
  protected readonly work = computed(() => {
    if (!this.saved()) return "Writing your setup to Git"
    if (!this.resources().some((r) => this.statusOf(r.kind))) return "Sending it to Kubernetes"
    const work = this.left()[0]
    if (!work) return "Checking your public address"
    if (work.kind === "Api" && this.next("Api") === this.joinPart().label) {
      return this.workflow()
        ? "Getting your app its own Microsoft sign-in"
        : "Connecting your app to its data"
    }
    return work.doing
  })

  // The headline on screen, which can trail the cluster by up to HOLD_MS.
  protected readonly shown = signal("")
  private shownAt = 0
  private news = ""
  private timer?: ReturnType<typeof setTimeout>

  private tell() {
    clearTimeout(this.timer)
    const wait = this.shownAt + HOLD_MS - Date.now()
    if (wait <= 0) {
      const next = this.news || this.work()
      if (next !== this.shown()) this.shownAt = Date.now()
      this.shown.set(next)
      // After the news, the headline goes back to the work.
      if (!this.news) return
      this.news = ""
    }
    this.timer = setTimeout(() => this.tell(), Math.max(wait, 0) || HOLD_MS)
  }

  constructor() {
    const opened = Date.now()

    const told = new Set<string>()
    effect(() => {
      this.work()
      const left = this.left()
      const fresh = WORK.filter((w) => this.statusOf(w.kind)?.ready && !told.has(w.kind))
      for (const w of fresh) told.add(w.kind)
      // Already finished when this page opened, so it isn't news.
      if (fresh.length && Date.now() - opened >= SNAPSHOT_MS) {
        // The last box to finish is followed at once by the live headline, so this one waits.
        if (left.length) this.news = fresh.at(-1)!.done
        else this.shownAt = Date.now()
      }
      untracked(() => this.tell())
    })
    inject(DestroyRef).onDestroy(() => clearTimeout(this.timer))

    let made = 0
    effect(() => {
      const count = this.total()
      if (count <= made) return
      made = count
      // Already built when this page opened, so its tiles stay where they are.
      if (Date.now() - opened < SNAPSHOT_MS) {
        for (const t of this.tiles()) this.launched.set(t.key, t.count)
        this.landed.set(count)
        return
      }
      afterNextRender(() => this.launch(), { injector: this.injector })
    })
  }

  // Sends each new tile from the count to its place in the box that owns it.
  private launch() {
    const from = this.host.nativeElement.querySelector(".count")?.getBoundingClientRect()
    let delay = 0
    for (const { key, count } of this.tiles()) {
      const before = this.launched.get(key) ?? 0
      if (count <= before) continue
      this.launched.set(key, count)
      const land = () => this.landed.update((n) => n + count - before)
      const el = document.querySelector<HTMLElement>(`[data-tile="${key}"]`)
      if (!from || !el || matchMedia("(prefers-reduced-motion: reduce)").matches) {
        land()
        continue
      }
      const to = el.getBoundingClientRect()
      // A map wider than the screen is drawn smaller, and so is any distance inside it.
      const zoom = to.width / el.offsetWidth
      const x = (from.x + from.width / 2 - to.x - to.width / 2) / zoom
      const y = (from.y + from.height / 2 - to.y - to.height / 2) / zoom
      el.animate(
        [
          { transform: `translate(${x}px, ${y}px) scale(0)` },
          { transform: `translate(${x * 0.6}px, ${y * 0.6}px) scale(1.7)`, offset: 0.35 },
          { transform: "none" },
        ],
        {
          duration: FLIGHT_MS,
          delay,
          easing: "cubic-bezier(0.3, 0, 0.2, 1)",
          fill: "backwards",
        },
      ).onfinish = land
      delay += LAUNCH_MS
    }
  }
}

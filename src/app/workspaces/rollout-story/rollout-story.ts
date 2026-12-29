import {
  ChangeDetectionStrategy,
  Component,
  DestroyRef,
  computed,
  effect,
  inject,
  input,
  signal,
  untracked,
} from "@angular/core"
import {
  RESOURCE_KIND_LABELS,
  Resource,
  ResourceKind,
  ResourceStatus,
  statusKey,
} from "../../core/models/workspace.model"
import { KindIcon } from "../../core/kind-icon/kind-icon"
import { NodeState, fmt } from "../provisioning-pipeline/provisioning-pipeline"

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
    { label: "Entra role", kinds: ["Entra AppRole"], names: /^temporal-role$/ },
  ],
}
const ENTRA_APP: Part = {
  label: "Entra app",
  kinds: ["Entra Application"],
  names: /^entra-(application|principal|federated-credential)$/,
  readyOnce: "Entra RoleAssignment",
}
const BINDING: Part = {
  label: "Service bindings",
  kinds: [],
  names: /^(cache|binding-secret-.*)$/,
}
const TEMPORAL_ACCESS: Part = {
  label: "Temporal access",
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

// What the workspace map draws on one box while a sandbox builds.
export interface BuildBox {
  step: string
  // How long the box has been building. Empty before it starts.
  time: string
  started: boolean
  ready: boolean
}
export interface Build {
  // Keyed by the name on the box.
  boxes: Partial<Record<string, BuildBox>>
  // The box the headline is about.
  told: string | null
  // The API has the details and credentials for everything it connects to.
  wired: boolean
}

interface Moment {
  key: string
  box: string | null
  kind?: ResourceKind
  chip: string
  title: string
  text: string
  // It has happened, or is happening now.
  open: boolean
  // Still going, so it can be shown again when nothing newer has happened.
  busy?: boolean
}

// Long enough to read a headline and two short sentences.
const HOLD_MS = 4500
// The first statuses arrive together, soon after the page opens.
const SNAPSHOT_MS = 2000

const COUNT = ["no", "one", "two", "three", "four", "five", "six"]

// Tells what the platform is doing for a sandbox while it builds, one real event at a time.
// The workspace map reads `build` to draw the same moment.
@Component({
  selector: "app-rollout-story",
  imports: [KindIcon],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    @for (m of [moment()]; track m.key) {
      <section class="moment">
        <p class="chip">
          @if (m.kind) {
            <app-kind-icon [kind]="m.kind" />
          }
          {{ m.chip }}
        </p>
        <h2 role="status">{{ m.title }}</h2>
        <p class="text">{{ m.text }}</p>
      </section>
    }
  `,
  styles: `
    :host {
      display: grid;
      place-items: center;
      /* The same height as the finished demo's headline, so the map below stays put. */
      min-height: 14rem;
      text-align: center;
    }
    .moment {
      display: flex;
      flex-direction: column;
      align-items: center;
      gap: 0.7rem;
      animation: show 0.3s ease-out;
    }
    @keyframes show {
      from {
        opacity: 0;
      }
    }
    /* The same outline as the box on the map that this moment is about. */
    .chip {
      display: flex;
      align-items: center;
      gap: 0.45rem;
      padding: 0.15rem 0.8rem;
      border: 2px solid var(--color-spot);
      border-radius: 99px;
      font-weight: 600;
    }
    h2 {
      max-width: 26ch;
      font-size: clamp(1.7rem, 5vw, 2.9rem);
      font-weight: 700;
      line-height: 1.1;
      letter-spacing: -0.03em;
    }
    .text {
      max-width: 60ch;
      font-size: 1.2rem;
      font-variant-numeric: tabular-nums;
    }
    /* Room for a third line of text on a phone. */
    @media (max-width: 600px) {
      :host {
        min-height: 16rem;
      }
    }
    @media (prefers-reduced-motion: reduce) {
      .moment {
        animation: none;
      }
    }
  `,
})
export class RolloutStory {
  readonly resources = input.required<Resource[]>()
  readonly statusMap = input.required<Partial<Record<string, ResourceStatus>>>()
  // Launchpad API reports each binding file as the API pod receives it.
  readonly podStatusMap = input<Partial<Record<string, ResourceStatus>>>({})
  // Commit, sync, provision, connect and health check.
  readonly stages = input<{ state: NodeState; time: string }[]>([])

  private readonly now = signal(Date.now())
  // When this page saw each step finish. Null for steps already done when it opened.
  private readonly seen = signal<Partial<Record<string, number | null>>>({})
  private readonly told = signal("git")
  private readonly past = new Set(["git"])
  private toldAt = Date.now()

  private readonly find = (kind: string) => this.resources().find((r) => r.kind === kind)
  private readonly statusOf = (kind: string) => {
    const r = this.find(kind)
    return r && this.statusMap()[statusKey(r.kind, r.name)]
  }
  private readonly workflow = computed(() => !!this.find("WorkflowSpace"))
  private readonly saved = computed(() => this.stages()[0]?.state === "done")

  // Everything but the website feeds the API.
  private readonly feeds = computed(() =>
    this.resources().filter((r) => r.kind !== "Api" && r.kind !== "Spa"),
  )
  private readonly files = computed(() =>
    Object.values(this.podStatusMap()).flatMap((p) => p?.initContainers ?? []),
  )
  private readonly joinPart = computed(() => (this.workflow() ? TEMPORAL_ACCESS : BINDING))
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
    const own = kind === "Api" && this.workflow() ? [IDENTITY, MESH, ENTRA_APP] : PARTS[kind]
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

  // Both times come from the cluster, so they are right even for a page opened late.
  private start(kind: string) {
    return Date.parse(this.statusOf(kind)?.changedAt ?? "")
  }
  private took(kind: string, end = Date.parse(this.statusOf(kind)?.readyAt ?? "")): string {
    const ms = end - this.start(kind)
    if (isNaN(ms)) return ""
    return ms < 1000 ? "less than 1s" : fmt(ms)
  }
  private soFar(kind: string): string {
    const start = this.start(kind)
    return isNaN(start) ? "" : fmt(this.now() - start)
  }

  // The first one that is open and not yet told is told next.
  private readonly moments = computed<Moment[]>(() => {
    const api = this.find("Api")?.name ?? ""
    const site = this.find("Spa")
    const took = (kind: string) => {
      const time = this.took(kind)
      return time && `It took ${time}. `
    }
    const soFar = (kind: string) => {
      const time = this.soFar(kind)
      return time && `${time} so far. `
    }
    const apiMoment = (label: string, m: Omit<Moment, "key" | "box" | "kind" | "chip">) => ({
      key: label,
      box: api,
      kind: "Api" as const,
      chip: label,
      ...m,
    })
    const made = (kind: ResourceKind, title: string, text: string): Moment => ({
      key: kind,
      box: this.find(kind)?.name ?? null,
      kind,
      chip: RESOURCE_KIND_LABELS[kind],
      title,
      text: took(kind) + text,
      open: !!this.statusOf(kind)?.ready,
    })

    const bindings = new Set(this.files().map((f) => f.binding)).size
    const issued = this.seen()[`Api/${IDENTITY.label}`]
    const issuedIn = issued ? this.took("Api", issued) : ""
    const stores = this.feeds().filter((r) => this.statusOf(r.kind)?.ready).length
    const sqlReady = !!this.statusOf("Sql")?.ready
    const files = this.resources().length
    const commit = this.stages()[0]?.time
    const entra = this.steps("Api").find((s) => s.label === ENTRA_APP.label)?.ready

    // Each headline is the work the platform took off the developer. The text says what did it.
    return [
      // The app's container starts only after its binding files are in place.
      {
        ...apiMoment(BINDING.label, {
          title: "Your app is connected before it even starts",
          text: `${
            bindings > 1 ? `${COUNT[bindings] ?? bindings} service bindings` : "Service bindings"
          } put every connection detail and credential in place. You wired nothing.`.replace(
            /^./,
            (c) => c.toUpperCase(),
          ),
          open: !this.workflow() && this.feeds().length > 0 && this.wired(),
        }),
        key: "wired",
      },
      apiMoment(DEPLOYMENT.label, {
        title: "Your code is starting on Kubernetes",
        text: "You wrote no YAML. If the app crashes, it restarts itself.",
        open: this.next("Api") === DEPLOYMENT.label,
        busy: true,
      }),
      apiMoment(IDENTITY.label, {
        title: "Your app can prove who it is without a password",
        text: `SPIFFE gave ${api} its own signed identity${issuedIn && ` in ${issuedIn}`}.`,
        open: this.partReady("Api", IDENTITY),
      }),
      apiMoment(BINDING.label, {
        title: "Your app's connections are wiring themselves",
        text: `${stores} of ${this.feeds().length} data stores ready. Service bindings hand over the details and credentials before the app starts.`,
        open: this.next("Api") === BINDING.label,
        busy: true,
      }),
      {
        key: URL.label,
        box: site?.name ?? null,
        kind: "Spa",
        chip: URL.label,
        title: "Your public address came with HTTPS",
        text: `${site?.spec["host"]} is yours. Nobody asked for DNS or a certificate.`,
        open: !!site && this.partReady("Spa", URL),
      },
      {
        ...made("Sql", "Your own PostgreSQL, with no ticket to file", "The server is yours alone."),
        ...(!sqlReady && {
          text: `Starting now. ${soFar("Sql")}The server is yours alone.`,
          open: !!this.statusOf("Sql"),
          busy: true,
        }),
      },
      apiMoment(MESH.label, {
        title: "Every call is encrypted, with no code from you",
        text: "The service mesh is configured. It also refuses callers you didn't allow.",
        open: this.partReady("Api", MESH),
      }),
      made(
        "ObjectStorage",
        "Cloud storage, and no access key to leak",
        "The bucket is in AWS, and you never needed an account.",
      ),
      made(
        "NoSql",
        "A cloud database nobody had to set up",
        "Your app reaches its own data and nothing else in AWS.",
      ),
      made(
        "WorkflowSpace",
        "Your work can survive a server crash",
        "Temporal is ready for you, and you run none of it.",
      ),
      apiMoment(TEMPORAL_ACCESS.label, {
        title: "Your app is getting its permissions",
        text: `${soFar("Api")}Temporal lets this app in and refuses every other one.`,
        open: this.next("Api") === TEMPORAL_ACCESS.label,
        busy: true,
      }),
      apiMoment(ENTRA_APP.label, {
        title: "Your app is getting its own Microsoft sign-in",
        text: `${soFar("Api")}Nobody registers it by hand, and it has no password to steal.`,
        open: this.workflow() && !!this.statusOf("Api") && !entra,
        busy: true,
      }),
      {
        key: "git",
        box: null,
        chip: "Git",
        title: this.saved()
          ? "One click put your whole setup in Git"
          : "Writing your whole setup to Git",
        text: `${commit ? (this.saved() ? `Saved in ${commit}. ` : `${commit} so far. `) : ""}The platform builds what the ${COUNT[files] ?? files} files describe.`,
        open: true,
      },
    ]
  })
  protected readonly moment = computed(
    () => this.moments().find((m) => m.key === this.told()) ?? this.moments().at(-1)!,
  )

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
        time: status ? this.soFar(kind) : "",
        started: !!status,
        ready: !!status?.ready,
      }
      boxes[name] = box
      if (kind === "Api" && (spec["cache"] as { enabled?: boolean } | undefined)?.enabled) {
        boxes[`${name}-cache`] = {
          ...box,
          step: status ? "Starting" : box.step,
          ready: this.wired(),
        }
      }
    }
    return { boxes, told: this.moment().box, wired: this.wired() }
  })

  constructor() {
    const opened = Date.now()
    const timer = setInterval(() => this.now.set(Date.now()), 500)
    inject(DestroyRef).onDestroy(() => clearInterval(timer))

    effect(() => {
      const done = this.resources().flatMap((r) =>
        this.steps(r.kind)
          .filter((s) => s.ready)
          .map((s) => `${r.kind}/${s.label}`),
      )
      const seen = untracked(this.seen)
      const fresh = done.filter((k) => seen[k] === undefined)
      if (!fresh.length) return
      const at = Date.now() - opened < SNAPSHOT_MS ? null : Date.now()
      this.seen.set({ ...seen, ...Object.fromEntries(fresh.map((k) => [k, at])) })
    })

    effect(() => {
      const now = this.now()
      const open = this.moments().filter((m) => m.open)
      if (now - this.toldAt < HOLD_MS) return
      const next =
        open.find((m) => !this.past.has(m.key)) ??
        // Nothing new, so go back to something still under way.
        (untracked(this.moment).busy ? undefined : open.find((m) => m.busy))
      if (!next) return
      this.past.add(next.key)
      this.toldAt = now
      this.told.set(next.key)
    })
  }
}

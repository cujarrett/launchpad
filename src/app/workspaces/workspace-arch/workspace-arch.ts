import {
  afterNextRender,
  ChangeDetectionStrategy,
  Component,
  computed,
  ElementRef,
  DestroyRef,
  inject,
  input,
  output,
  signal,
  ViewChild,
} from "@angular/core"
import {
  Resource,
  ResourceKind,
  ResourceStatus,
  RESOURCE_KIND_LABELS,
  RESOURCE_KIND_TYPES,
  ResourceType,
  statusKey,
} from "../../core/models/workspace.model"
import { KindIcon } from "../../core/kind-icon/kind-icon"
import { STORE_SWITCH } from "../guest-tune/api-change"
import { Build, Tile } from "../rollout-story/rollout-story"

// Fixed geometry - layout is computed from data, never measured from the DOM.
// Fits a sandbox's longest name, such as quantum-cactus-api-cache.
const NODE_W = 212
const NODE_H = 64
// Boxes widen while a sandbox builds, and grow a row at a time as tiles land in them.
const MAX_BUILD_W = 320
const TILE_ROW = 22
const ROW_GAP = 32
// For a map of four or more rows, so it fits a laptop screen.
const TIGHT_ROW_GAP = 18
const MIN_COL_GAP = 46
const MAX_COL_GAP = 170
// Wider than BOUND_PAD, so the workspace boundary stays inside the canvas.
const PAD_X = 26
// Room above the workspace boundary for its label.
const PAD_TOP = 34
// Space between the workspace boundary and the nodes inside it.
const BOUND_PAD = 14
const PAD_BOTTOM = 16
// Room to the right of a column for its same-column edges to loop through.
const SAME_COL_BEND = 18
// How far around a column a passing arrow runs, clear of the boundary.
const LANE_GAP = BOUND_PAD + 12
// Between arrows that share a loop or a lane.
const LANE_STEP = 8
const SAME_COL_GUTTER = 64
// Between arrows on one side of a box.
const PORT_STEP = 11
// Below this, node text stops being legible - beyond it, fall back to
// horizontal scroll rather than keep shrinking.
const MIN_SCALE = 0.6
// Narrower than this, every box goes in one column, so a phone shows the whole map.
const STACK_BELOW = 560
// Between boxes inside the workspace and boxes outside it, with room for the label.
const STACK_GROUP_GAP = 46
// An app that calls more sites than this gets one box for all of them.
const MAX_SITES = 4

interface DiagramNode {
  id: string
  label: string
  kindLabel: string
  // A resource kind draws its SVG icon; the users node has no kind and uses text.
  icon: string
  iconKind?: ResourceKind
  // Colors the tag once it is ready. Boxes outside the workspace stay plain.
  type?: ResourceType
  // Resource name whose SSE status this node reflects. Derived nodes (cache,
  // MariaDB) inherit their parent resource's status. Null = no status (users).
  statusName: string | null
  // The resource whose settings open on a click. A cache opens the API that made it.
  resource?: string
  // Only set above one, because a single copy needs no badge.
  replicas?: number
  isUser?: boolean
  // Outside this workspace: another workspace's Api, or a third-party host.
  // This page has no status for it.
  isExternal?: boolean
}

// Which way data moves. out: from → to. in: to → from. both: the app reads and writes.
type Flow = "in" | "out" | "both"

interface DiagramEdge {
  from: string
  to: string
  flow: Flow
  // The caller declares this call, but the app it calls does not allow it.
  blocked?: boolean
}

// One entry in an app's consumes list. Each names exactly one destination.
interface Consumes {
  app?: string
  namespace?: string
  host?: string
  address?: string
  entraApp?: { host?: string }
}

interface DiagramColumn {
  nodes: DiagramNode[]
}

interface PlacedNode extends DiagramNode {
  x: number
  y: number
  w: number
  h: number
}

interface PlacedEdge {
  id: string
  from: string
  to: string
  flow: Flow
  blocked: boolean
  d: string
  labelX: number
  labelY: number
}

// A clear height for an arrow to cross a column at. x and w are the column's.
interface Lane {
  x: number
  w: number
  y: number
}

interface Layout {
  width: number
  height: number
  // Box around the nodes this workspace owns. Null when it owns none.
  boundary: { x: number; y: number; w: number; h: number } | null
  nodes: PlacedNode[]
  edges: PlacedEdge[]
}

const USER_NODE_ID = "__users__"

// A box with copies draws a second edge 5px out, so arrows stop there.
const right = (node: PlacedNode) => node.x + node.w + (node.replicas ? 5 : 0)

// Rows the tiles need in a box this wide. Widths are guessed a little high, so none spill out.
function tileRows(tiles: Tile[], boxW: number): number {
  const room = boxW - 26
  let rows = tiles.length ? 1 : 0
  let used = 0
  for (const t of tiles) {
    const w = t.label.length * 6.7 + 14
    if (used && used + w > room) {
      rows++
      used = 0
    }
    used += w + 4
  }
  return rows
}

const colIndexOf = (columns: DiagramColumn[], id: string) =>
  columns.findIndex((c) => c.nodes.some((node) => node.id === id))

@Component({
  selector: "app-workspace-arch",
  imports: [KindIcon],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <div class="arch-view">
      <div class="arch-wrap" [class.arch-wrap--overflow]="isOverflowing()" #archWrap>
        @if (layout(); as l) {
          <div
            class="arch-scaler"
            [class.arch-scaler--build]="build()"
            [style.width.rem]="scaledWidth() / ROOT_PX"
            [style.height.rem]="scaledHeight() / ROOT_PX"
          >
            <div
              class="arch-canvas"
              [style.width.rem]="l.width / ROOT_PX"
              [style.height.rem]="l.height / ROOT_PX"
              [style.transform]="'scale(' + scale() + ')'"
            >
              <svg
                class="arch-svg"
                [style.width.rem]="l.width / ROOT_PX"
                [style.height.rem]="l.height / ROOT_PX"
                [attr.viewBox]="'0 0 ' + l.width + ' ' + l.height"
                aria-hidden="true"
              >
                @if (l.boundary; as b) {
                  <rect
                    class="arch-boundary"
                    [attr.x]="b.x"
                    [attr.y]="b.y"
                    [attr.width]="b.w"
                    [attr.height]="b.h"
                    rx="14"
                  />
                  <text class="arch-boundary-label" [attr.x]="b.x + 10" [attr.y]="b.y - 8">
                    {{ workspace().replace("guest-", "") }} workspace
                  </text>
                }
                <defs>
                  <marker
                    id="arch-arrow-ok"
                    viewBox="0 0 10 10"
                    refX="9"
                    refY="5"
                    markerWidth="5"
                    markerHeight="5"
                    orient="auto-start-reverse"
                  >
                    <path d="M 0 0 L 10 5 L 0 10 z" class="arch-arrow-head arch-arrow-head--ok" />
                  </marker>
                  <marker
                    id="arch-arrow-warn"
                    viewBox="0 0 10 10"
                    refX="9"
                    refY="5"
                    markerWidth="5"
                    markerHeight="5"
                    orient="auto-start-reverse"
                  >
                    <path d="M 0 0 L 10 5 L 0 10 z" class="arch-arrow-head arch-arrow-head--warn" />
                  </marker>
                  <marker
                    id="arch-arrow-blocked"
                    viewBox="0 0 10 10"
                    refX="9"
                    refY="5"
                    markerWidth="5"
                    markerHeight="5"
                    orient="auto-start-reverse"
                  >
                    <path
                      d="M 0 0 L 10 5 L 0 10 z"
                      class="arch-arrow-head arch-arrow-head--blocked"
                    />
                  </marker>
                </defs>
                @for (edge of l.edges; track edge.id) {
                  @let made = isMade(edge);
                  @let ok = made || (!build() && !edge.blocked && edgeOk(edge));
                  @let head =
                    "url(#arch-arrow-" +
                    (edge.blocked ? "blocked" : ok || build() ? "ok" : "warn") +
                    ")";
                  <g
                    class="arch-edge-g"
                    [class.arch-edge-g--ok]="ok"
                    [class.arch-edge-g--warn]="!build() && !ok && !edge.blocked"
                    [class.arch-edge-g--planned]="build() && !ok"
                    [class.arch-edge-g--made]="made"
                    [class.arch-edge-g--blocked]="edge.blocked"
                    [class.arch-edge-g--dim]="isEdgeDimmed(edge)"
                  >
                    <path
                      [attr.id]="edge.id"
                      [attr.d]="edge.d"
                      class="arch-edge"
                      [attr.marker-start]="edge.flow === 'out' ? null : head"
                      [attr.marker-end]="edge.flow === 'in' ? null : head"
                    />
                    <!-- Each box names its kind, so only a refused call needs a word. -->
                    @if (edge.blocked) {
                      <text [attr.x]="edge.labelX" [attr.y]="edge.labelY" class="arch-edge-label">
                        blocked
                      </text>
                    }
                    <!-- Traffic starts once the app is live. -->
                    @if (ok && !build()) {
                      <!-- Two dots. On a two-way arrow they travel in opposite directions.
                           Chrome freezes a dot whose keyPoints are bound, so each way is written out. -->
                      <circle r="2.5" class="arch-particle">
                        @if (edge.flow === "in") {
                          <animateMotion
                            dur="2.4s"
                            repeatCount="indefinite"
                            calcMode="linear"
                            keyTimes="0;1"
                            keyPoints="1;0"
                          >
                            <mpath [attr.href]="'#' + edge.id" />
                          </animateMotion>
                        } @else {
                          <animateMotion dur="2.4s" repeatCount="indefinite">
                            <mpath [attr.href]="'#' + edge.id" />
                          </animateMotion>
                        }
                      </circle>
                      <circle r="2.5" class="arch-particle">
                        @if (edge.flow === "out") {
                          <animateMotion dur="2.4s" begin="-1.2s" repeatCount="indefinite">
                            <mpath [attr.href]="'#' + edge.id" />
                          </animateMotion>
                        } @else {
                          <animateMotion
                            dur="2.4s"
                            begin="-1.2s"
                            repeatCount="indefinite"
                            calcMode="linear"
                            keyTimes="0;1"
                            keyPoints="1;0"
                          >
                            <mpath [attr.href]="'#' + edge.id" />
                          </animateMotion>
                        }
                      </circle>
                    }
                  </g>
                }
              </svg>

              @for (node of l.nodes; track node.id) {
                @let status = nodeStatus(node);
                @let box = build()?.boxes?.[node.id];
                @let ok = box ? box.ready : status !== null && isUp(status);
                @let updating = !box && ok && !status?.ready && node.id === node.resource;
                <!-- A cache has no status of its own, so only its API's box names trouble. -->
                @let off = isOff(node);
                @let trouble = !box && !off && status !== null && !ok && node.id === node.resource;
                <div
                  class="arch-node"
                  [class]="node.type ? 'type-' + node.type : ''"
                  [class.arch-node--user]="node.isUser || node.isExternal"
                  [class.arch-node--ok]="ok && !off"
                  [class.arch-node--off]="off"
                  [class.arch-node--warn]="trouble"
                  [class.arch-node--dim]="isNodeDimmed(node.id)"
                  [class.arch-node--many]="node.replicas"
                  [class.arch-node--open]="node.id === open()"
                  [class.arch-node--planned]="box && !box.started"
                  [class.arch-node--told]="build() && node.id === build()?.told"
                  [attr.role]="node.resource && !build() ? 'button' : null"
                  [attr.tabindex]="node.resource && !build() ? 0 : null"
                  (click)="pick(node)"
                  (keydown.enter)="pick(node)"
                  (keydown.space)="$event.preventDefault(); pick(node)"
                  [style.left.rem]="node.x / ROOT_PX"
                  [style.top.rem]="node.y / ROOT_PX"
                  [style.width.rem]="node.w / ROOT_PX"
                  [style.height.rem]="node.h / ROOT_PX"
                  (mouseenter)="isGuest() || hovered.set(node.id)"
                  (mouseleave)="hovered.set(null)"
                >
                  <div class="arch-node-top">
                    <span class="arch-node-tag">
                      @if (node.iconKind) {
                        <app-kind-icon [kind]="node.iconKind" />
                      } @else {
                        <app-kind-icon [icon]="node.icon" />
                      }
                      <span class="arch-node-kind">{{ node.kindLabel }}</span>
                    </span>
                    @if (node.replicas) {
                      <span class="arch-node-count" [title]="node.replicas + ' replicas'"
                        >×{{ node.replicas }}</span
                      >
                    }
                    @if (off) {
                      <span class="arch-node-pill arch-node-pill--off">Removed</span>
                    } @else if (updating) {
                      <span class="arch-node-pill arch-node-pill--updating">Updating</span>
                    } @else if (trouble) {
                      <span class="arch-node-pill">{{
                        status?.synced ? "Starting" : "Can't update"
                      }}</span>
                    }
                  </div>
                  @if (box) {
                    <div class="arch-node-step">
                      @if (box.ready) {
                        Ready
                      } @else {
                        {{ box.step }} <span>{{ box.time }}</span>
                      }
                    </div>
                  } @else {
                    <div class="arch-node-name">{{ node.label }}</div>
                  }
                  @if (box?.made?.length) {
                    <ul class="arch-tiles">
                      @for (t of box?.made; track t.key) {
                        <li [class]="'type-' + t.type" [attr.data-tile]="t.key">
                          {{ t.label }}
                        </li>
                      }
                    </ul>
                  }
                </div>
              }
            </div>
          </div>
        } @else {
          <p class="muted">No resources yet.</p>
        }
      </div>
    </div>
  `,
})
export class WorkspaceArch {
  readonly resources = input.required<Resource[]>()
  // The workspace name is its namespace. Resources from the API carry no namespace.
  readonly workspace = input("")
  readonly statusMap = input<Partial<Record<string, ResourceStatus>>>({})
  // The API with a copy answering right now. It stays drawn as up while it changes.
  readonly serving = input<string | null>(null)
  // The resource whose settings are open beside the diagram.
  readonly open = input<string | null>(null)
  // Set while a sandbox builds. Each box shows its current step, and none opens settings yet.
  readonly build = input<Build | null>(null)
  readonly picked = output<string>()

  @ViewChild("archWrap", { static: true }) private wrapRef!: ElementRef<HTMLElement>

  protected readonly hovered = signal<string | null>(null)
  private readonly containerW = signal(0)

  constructor() {
    const destroyed = inject(DestroyRef)
    // The width changes with the window, and when the settings panel opens beside it.
    afterNextRender(() => {
      this.measure()
      const observer = new ResizeObserver(() => this.measure())
      observer.observe(this.wrapRef.nativeElement)
      destroyed.onDestroy(() => observer.disconnect())
    })
  }

  protected pick(node: DiagramNode) {
    if (node.resource && !this.build()) this.picked.emit(node.resource)
  }

  // The layout is worked out in pixels at the 15px root size and drawn in rem,
  // so the diagram grows with the page on a big screen.
  protected readonly ROOT_PX = 15

  private measure() {
    const zoom = parseFloat(getComputedStyle(document.documentElement).fontSize) / this.ROOT_PX
    this.containerW.set(this.wrapRef.nativeElement.getBoundingClientRect().width / zoom)
  }

  protected readonly stacked = computed(() => this.containerW() < STACK_BELOW)
  protected readonly isOverflowing = computed(() => this.scaledWidth() > this.containerW() + 1)

  // ── Graph: columns + edges derived purely from resource specs ──

  private readonly graph = computed<{ columns: DiagramColumn[]; edges: DiagramEdge[] }>(() => {
    const resources = this.resources()
    const byKind = (...kinds: ResourceKind[]) => resources.filter((r) => kinds.includes(r.kind))

    // Internal .local.lab hosts are LAN-only, so no internet users.
    const isPublicHost = (r: Resource) => {
      const host = r.spec["host"]
      return typeof host === "string" && host !== "" && !host.endsWith(".local.lab")
    }

    const toNode = (r: Resource): DiagramNode => ({
      id: r.name,
      label: r.name,
      kindLabel: RESOURCE_KIND_LABELS[r.kind] ?? r.kind,
      icon: "",
      iconKind: r.kind,
      type: RESOURCE_KIND_TYPES[r.kind],
      statusName: statusKey(r.kind, r.name),
      resource: r.name,
      replicas: Number(r.spec["replicas"]) > 1 ? Number(r.spec["replicas"]) : undefined,
    })

    const frontend = byKind("Spa", "Wordpress", "FederatedGraph").map(toNode)
    const apis = byKind("Api", "GraphApi").map(toNode)
    // Topics before subscriptions so publish→deliver→consume reads top-down.
    const messaging = [...byKind("Topic"), ...byKind("Subscription")].map(toNode)
    const data = byKind(
      "Sql",
      "NoSql",
      "ObjectStorage",
      "Cache",
      "WorkflowSpace",
      "ManagedSecret",
    ).map(toNode)

    const edges: DiagramEdge[] = []
    const nodeIds = new Set([...frontend, ...apis, ...messaging, ...data].map((n) => n.id))
    // Arrows point the way data moves, read from what each file declares.
    // consumes, secrets: into the app.
    // provides, host: out to the caller.
    // Data stores: both ways, because the platform grants read and write.
    const addEdge = (from: string, to: string, flow: Flow) => {
      if (!nodeIds.has(from) || !nodeIds.has(to)) return
      // Two hosts in one box need one arrow.
      if (edges.some((e) => e.from === from && e.to === to)) return
      edges.push({ from, to, flow })
    }

    // Derived nodes: an Api's embedded cache and a WordPress's MariaDB are
    // real running components with no resource file of their own.
    for (const r of byKind("Api")) {
      const cache = r.spec["cache"] as { enabled?: boolean } | undefined
      if (cache?.enabled) {
        const id = `${r.name}-cache`
        data.push({
          id,
          label: id,
          kindLabel: RESOURCE_KIND_LABELS["Cache"],
          icon: "",
          iconKind: "Cache",
          type: "data",
          statusName: statusKey(r.kind, r.name),
          resource: r.name,
        })
        nodeIds.add(id)
        addEdge(r.name, id, "both")
      }
    }
    for (const r of byKind("Wordpress")) {
      const id = `${r.name}-db`
      data.push({
        id,
        label: id,
        kindLabel: "MariaDB",
        icon: "",
        iconKind: "Sql",
        type: "data",
        statusName: statusKey(r.kind, r.name),
        resource: r.name,
      })
      nodeIds.add(id)
      addEdge(r.name, id, "both")
    }

    // Entry point: browsers reach every app with a public host.
    // An API behind a page here reaches them through that page.
    const proxied = new Set(
      byKind("Spa").flatMap((r) =>
        ((r.spec["apiProxies"] as { app?: string; namespace?: string }[]) ?? [])
          .filter((p) => !p.namespace || p.namespace === this.workspace())
          .map((p) => p.app),
      ),
    )
    const users: DiagramNode[] = []
    const publicFrontends = byKind("Spa", "Wordpress").filter(isPublicHost)
    const publicApis = byKind("Api").filter((r) => isPublicHost(r) && !proxied.has(r.name))
    if (publicFrontends.length > 0 || publicApis.length > 0) {
      users.push({
        id: USER_NODE_ID,
        label: "users",
        kindLabel: "Internet",
        icon: "globe",
        statusName: null,
        isUser: true,
      })
      nodeIds.add(USER_NODE_ID)
      // A Spa only serves files. An Api or WordPress also takes data in.
      for (const r of [...publicFrontends, ...publicApis])
        addEdge(USER_NODE_ID, r.name, r.kind === "Spa" ? "in" : "both")
    }

    // Dependencies outside the workspace sit in a last column, past the boundary.
    const deps: DiagramNode[] = []
    const ownNs = this.workspace()
    const isOtherNs = (ns?: string) => !!ns && ns !== ownNs
    const externalNode = (app: string, ns: string) => {
      const id = `${ns}/${app}`
      if (!nodeIds.has(id)) {
        deps.push({
          id,
          label: app,
          kindLabel: `API · ${ns}`,
          icon: "",
          iconKind: "Api",
          statusName: null,
          isExternal: true,
        })
        nodeIds.add(id)
      }
      return id
    }
    const outsideNode = (id: string, label: string, kindLabel: string) => {
      if (!nodeIds.has(id)) {
        deps.push({
          id,
          label,
          kindLabel,
          icon: "globe",
          statusName: null,
          isExternal: true,
        })
        nodeIds.add(id)
      }
      return id
    }

    // A call inside this workspace passes only if the app it calls names the caller in provides.
    const apiResources = byKind("Api")
    const addCall = (from: string, to: string) => {
      const target = apiResources.find((a) => a.name === to)
      if (!target || from === to) return
      const provides =
        (target.spec["provides"] as {
          allowedCallers?: { namespace?: string; app?: string }[]
        }[]) ?? []
      const allowed = provides.some((i) =>
        i.allowedCallers?.some((c) => c.app === from && !isOtherNs(c.namespace)),
      )
      edges.push({ from, to, flow: "in", blocked: !allowed })
    }

    for (const r of byKind("Spa")) {
      const proxies = (r.spec["apiProxies"] as { app?: string; namespace?: string }[]) ?? []
      for (const p of proxies) {
        if (!p.app) continue
        if (isOtherNs(p.namespace)) addEdge(r.name, externalNode(p.app, p.namespace!), "in")
        else addCall(r.name, p.app)
      }
    }

    // Every consumes entry is an arrow in.
    for (const r of byKind("Api", "Wordpress")) {
      const sites = new Set<string>()
      const take = (id: string) => addEdge(r.name, id, "in")
      for (const c of (r.spec["consumes"] as Consumes[]) ?? []) {
        const host = c.host ?? c.entraApp?.host
        if (c.app && isOtherNs(c.namespace)) take(externalNode(c.app, c.namespace!))
        else if (c.app) addCall(r.name, c.app)
        else if (c.address) take(outsideNode(`ip/${c.address}`, "network device", "By IP address"))
        else if (host?.endsWith(".cluster.local")) {
          // Named <service>.<namespace>.svc.cluster.local. One box stands for the whole namespace.
          const ns = host.split(".")[1]
          take(outsideNode(`platform/${ns}`, ns, "Platform"))
        } else if (host) sites.add(host)
      }
      if (sites.size > MAX_SITES)
        take(outsideNode(`sites/${r.name}`, `${sites.size} sites`, "Third party"))
      else for (const site of sites) take(outsideNode(`host/${site}`, site, "Third party"))
    }

    // Callers in other workspaces that provides lets in.
    const callers: DiagramNode[] = []
    for (const r of apiResources) {
      const provides =
        (r.spec["provides"] as { allowedCallers?: { namespace?: string; app?: string }[] }[]) ?? []
      for (const c of provides.flatMap((i) => i.allowedCallers ?? [])) {
        if (!c.app || !isOtherNs(c.namespace)) continue
        const id = `from/${c.namespace}/${c.app}`
        if (!nodeIds.has(id)) {
          callers.push({
            id,
            label: c.app,
            kindLabel: "Another workspace",
            icon: "globe",
            statusName: null,
            isExternal: true,
          })
          nodeIds.add(id)
        }
        addEdge(id, r.name, "in")
      }
    }

    // API service bindings.
    for (const r of apiResources) {
      const ref = (key: string) => (r.spec[key] as { name?: string } | undefined)?.name
      const sql = ref("sqlRef")
      if (sql) addEdge(r.name, sql, "both")
      const nosql = ref("nosqlRef")
      if (nosql) addEdge(r.name, nosql, "both")
      const stores = r.spec["objectStorageRefs"] as { name?: string }[] | undefined
      for (const s of stores ?? []) {
        if (s.name) addEdge(r.name, s.name, "both")
      }
      const topic = ref("topicRef")
      if (topic) addEdge(r.name, topic, "out")
      const sub = ref("subscriptionRef")
      if (sub) addEdge(sub, r.name, "out")
      const workflow = ref("workflowSpaceRef")
      if (workflow) addEdge(r.name, workflow, "both")
      const secrets = r.spec["managedSecretRefs"] as { name?: string }[] | undefined
      for (const s of secrets ?? []) {
        if (s.name) addEdge(r.name, s.name, "in")
      }
    }

    // Each graph API names the federated graph that serves its part of the schema.
    for (const r of byKind("GraphApi")) {
      const graph = r.spec["graph"]
      if (typeof graph === "string") addEdge(graph, r.name, "in")
    }

    // Subscription ← Topic delivery.
    for (const r of byKind("Subscription")) {
      const topic = (r.spec["topicRef"] as { name?: string } | undefined)?.name
      if (topic) addEdge(topic, r.name, "out")
    }

    // Websites that call no API here share its column, so no arrow has to cross them.
    const apart = apis.some((a) =>
      edges.some((e) => e.to === a.id && frontend.some((f) => f.id === e.from)),
    )
    // Column order: callers → frontend → api → messaging → data → outside.
    const columns: DiagramColumn[] = [
      { nodes: [...users, ...callers] },
      ...(apart ? [{ nodes: frontend }, { nodes: apis }] : [{ nodes: [...frontend, ...apis] }]),
      { nodes: messaging },
      { nodes: data },
      { nodes: deps },
    ].filter((c) => c.nodes.length > 0)

    return { columns, edges }
  })

  // ── Layout: fixed-size nodes on a computed grid, edges as beziers ──

  protected readonly layout = computed<Layout | null>(() => {
    const graph = this.graph()
    const { edges } = graph
    const containerW = this.containerW()
    if (graph.columns.length === 0 || containerW === 0) return null
    const stacked = this.stacked()
    const columns = stacked ? [{ nodes: graph.columns.flatMap((c) => c.nodes) }] : graph.columns

    const n = columns.length
    const boxes = this.build()?.boxes
    const grows = columns.map((c) => c.nodes.some((node) => boxes?.[node.id]))
    const growing = grows.filter(Boolean).length
    // What is left for the growing columns once the gaps and the other columns have their share.
    const loopRoom = stacked ? SAME_COL_BEND + LANE_STEP * edges.length : 0
    const room = containerW - 2 * PAD_X - loopRoom - (n - 1) * MIN_COL_GAP - (n - growing) * NODE_W
    const buildW = Math.max(NODE_W, Math.min(MAX_BUILD_W, room / (growing || 1)))
    const colW = grows.map((g) => (g ? buildW : NODE_W))
    const boxesW = colW.reduce((a, b) => a + b, 0)
    // Tiles sit close under the step, so a laptop still shows the whole map.
    const heightOf = (node: DiagramNode, w: number) => {
      const box = boxes?.[node.id]
      return box?.started ? NODE_H - 14 + TILE_ROW * tileRows(box.made, w) : NODE_H
    }
    const spread = n > 1 ? (containerW - 2 * PAD_X - boxesW) / (n - 1) : 0
    const colGap = Math.max(MIN_COL_GAP, Math.min(MAX_COL_GAP, spread))
    // No horizontal centering offset here - .arch-scaler is margin: 0 auto and
    // clips at this width, so shifting nodes right would crop the last column.
    const gridW = 2 * PAD_X + boxesW + (n - 1) * colGap
    // Same-column edges loop out past the right edge of their column, so the
    // canvas needs a gutter or the last column's loops get clipped away.
    const lastCol = columns.length - 1
    const needsGutter = edges.some(
      (e) => colIndexOf(columns, e.from) === lastCol && colIndexOf(columns, e.to) === lastCol,
    )
    const gutter = stacked ? SAME_COL_BEND + LANE_STEP * edges.length : SAME_COL_GUTTER
    const totalW = gridW + (needsGutter ? gutter : 0)

    const rowGap = columns.some((c) => c.nodes.length > 3) ? TIGHT_ROW_GAP : ROW_GAP
    const isOutside = (node: DiagramNode) => !!node.isUser || !!node.isExternal
    const gapAbove = (col: DiagramColumn, ri: number) => {
      if (ri === 0) return 0
      const crosses = isOutside(col.nodes[ri]) !== isOutside(col.nodes[ri - 1])
      return stacked && crosses ? STACK_GROUP_GAP : rowGap
    }
    const colHeights = columns.map((c, ci) =>
      c.nodes.reduce((h, node, ri) => h + gapAbove(c, ri) + heightOf(node, colW[ci]), 0),
    )
    const maxColH = Math.max(...colHeights)
    const height = PAD_TOP + maxColH + PAD_BOTTOM

    const nodes: PlacedNode[] = []
    const colOf = new Map<string, number>()

    let x = PAD_X
    columns.forEach((col, ci) => {
      const w = colW[ci]
      let y = PAD_TOP + (maxColH - colHeights[ci]) / 2
      col.nodes.forEach((node, ri) => {
        colOf.set(node.id, ci)
        y += gapAbove(col, ri)
        const h = heightOf(node, w)
        nodes.push({ ...node, x, y, w, h })
        y += h
      })
      x += w + colGap
    })

    const pos = new Map(nodes.map((node) => [node.id, node]))
    const placedEdges: PlacedEdge[] = []
    const lanes = this.lanes(columns, edges, pos, colOf)
    const ports = this.ports(edges, pos, lanes)
    // Short loops sit inside long ones, so they cross less.
    const reach = (e: DiagramEdge) => Math.abs(pos.get(e.from)!.y - pos.get(e.to)!.y)
    const loops = edges
      .filter((e) => pos.has(e.from) && colOf.get(e.from) === colOf.get(e.to))
      .sort((a, b) => reach(a) - reach(b))
    edges.forEach((edge, i) => {
      const from = pos.get(edge.from)
      const to = pos.get(edge.to)
      if (!from || !to) return

      const y1 = ports.get(`${i}/from`)!
      const y2 = ports.get(`${i}/to`)!
      let d: string
      let labelX: number
      let labelY: number

      if (colOf.get(edge.from) === colOf.get(edge.to)) {
        // Same column (topic → subscription, api → api): loop out to the right
        // so a link between non-adjacent rows never crosses the cards between.
        const x1 = right(from)
        const x2 = right(to)
        const bend = x1 + SAME_COL_BEND + LANE_STEP * loops.indexOf(edge)
        d = `M${x1},${y1} C${bend},${y1} ${bend},${y2} ${x2},${y2}`
        labelX = bend + 4
        labelY = (y1 + y2) / 2 + 3
      } else {
        const leftToRight = from.x < to.x
        const x1 = leftToRight ? right(from) : from.x
        const x2 = leftToRight ? to.x : right(to)
        // Across the gaps it curves. Past a column it runs level, clear of the boxes there.
        const stops = [{ x: x1, y: y1 }]
        for (const lane of lanes.get(edge) ?? []) {
          stops.push({ x: lane.x, y: lane.y }, { x: lane.x + lane.w, y: lane.y })
        }
        stops.push({ x: x2, y: y2 })
        d = `M${x1},${y1}`
        for (let k = 1; k < stops.length; k++) {
          const a = stops[k - 1]
          const b = stops[k]
          const dx = (b.x - a.x) * 0.5
          d += ` C${a.x + dx},${a.y} ${b.x - dx},${b.y} ${b.x},${b.y}`
        }
        // The label sits on the last stretch, where arrows that share a lane have parted.
        const last = stops[stops.length - 2]
        labelX = (last.x + x2) / 2
        labelY = (last.y + y2) / 2 - 7
      }

      placedEdges.push({
        id: `arch-e${i}`,
        from: edge.from,
        to: edge.to,
        flow: edge.flow,
        blocked: edge.blocked ?? false,
        d,
        labelX,
        labelY,
      })
    })

    const inside = nodes.filter((node) => !isOutside(node))
    let boundary: Layout["boundary"] = null
    if (inside.length > 0) {
      const minX = Math.min(...inside.map((node) => node.x)) - BOUND_PAD
      const minY = Math.min(...inside.map((node) => node.y)) - BOUND_PAD
      const maxX = Math.max(...inside.map((node) => node.x + node.w)) + BOUND_PAD
      const maxY = Math.max(...inside.map((node) => node.y + node.h)) + BOUND_PAD
      boundary = { x: minX, y: minY, w: maxX - minX, h: maxY - minY }
    }

    const lowest = Math.max(0, ...[...lanes.values()].flat().map((l) => l.y))
    return {
      width: totalW,
      height: Math.max(height, lowest + PAD_BOTTOM),
      nodes,
      edges: placedEdges,
      boundary,
    }
  })

  // Each arrow gets its own spot on the side of a box.
  // Sharing one spot would put an arrow's head on its neighbour's line.
  private ports(
    edges: DiagramEdge[],
    pos: Map<string, PlacedNode>,
    lanes: Map<DiagramEdge, Lane[]>,
  ): Map<string, number> {
    const sides = new Map<string, { key: string; towards: number }[]>()
    edges.forEach((edge, i) => {
      const from = pos.get(edge.from)
      const to = pos.get(edge.to)
      if (!from || !to) return
      const lane = lanes.get(edge)
      const add = (side: string, end: string, towards: number) =>
        sides.set(side, [...(sides.get(side) ?? []), { key: `${i}/${end}`, towards }])
      // In one column the nearest box takes the outermost spot, so loops nest instead of crossing.
      const facing = (box: PlacedNode, other: PlacedNode) =>
        this.stacked() ? 1 / (other.y - box.y) : other.y
      // Same-column arrows loop out of the right side at both ends.
      const fromSide = from.x <= to.x ? "right" : "left"
      const toSide = from.x < to.x ? "left" : "right"
      add(`${fromSide} ${from.id}`, "from", lane?.[0].y ?? facing(from, to))
      add(`${toSide} ${to.id}`, "to", lane?.at(-1)?.y ?? facing(to, from))
    })
    const ports = new Map<string, number>()
    for (const [side, ends] of sides) {
      const box = pos.get(side.slice(side.indexOf(" ") + 1))!
      const middle = box.y + box.h / 2
      const step = Math.min(PORT_STEP, (box.h - 12) / ends.length)
      // Sorted by where they go, so arrows from one box don't cross.
      ends.sort((a, b) => a.towards - b.towards)
      ends.forEach((e, k) => ports.set(e.key, middle + (k - (ends.length - 1) / 2) * step))
    }
    return ports
  }

  // An arrow that skips a column would run behind the boxes in it and look like theirs.
  // This finds it a clear height in each column it passes: between two boxes, or around them all.
  private lanes(
    columns: DiagramColumn[],
    edges: DiagramEdge[],
    pos: Map<string, PlacedNode>,
    colOf: Map<string, number>,
  ): Map<DiagramEdge, Lane[]> {
    const groups = new Map<
      string,
      { edge: DiagramEdge; x: number; w: number; base: number; side: number }[]
    >()
    for (const edge of edges) {
      const from = colOf.get(edge.from)
      const to = colOf.get(edge.to)
      if (from === undefined || to === undefined || to - from < 2) continue
      const middle = (id: string) => pos.get(id)!.y + pos.get(id)!.h / 2
      const y1 = middle(edge.from)
      const y2 = middle(edge.to)
      for (let c = from + 1; c < to; c++) {
        const boxes = columns[c].nodes.map((n) => pos.get(n.id)!)
        const top = boxes[0].y
        const last = boxes[boxes.length - 1]
        const bottom = last.y + last.h
        const direct = y1 + ((y2 - y1) * (c - from)) / (to - from)
        const options = [
          { base: bottom + LANE_GAP, side: 1 },
          ...boxes.slice(1).map((b, i) => ({ base: (boxes[i].y + boxes[i].h + b.y) / 2, side: 0 })),
          // Above needs room, because the boundary label sits there.
          ...(top - LANE_GAP > PAD_TOP ? [{ base: top - LANE_GAP, side: -1 }] : []),
        ]
        const best = options.reduce((a, b) =>
          Math.abs(b.base - direct) < Math.abs(a.base - direct) ? b : a,
        )
        const key = `${c}/${best.base}`
        groups.set(key, [
          ...(groups.get(key) ?? []),
          { edge, x: boxes[0].x, w: boxes[0].w, ...best },
        ])
      }
    }
    const lanes = new Map<DiagramEdge, Lane[]>()
    for (const group of groups.values()) {
      // Sorted by where they end up, so arrows in one lane don't cross.
      group.sort((a, b) => pos.get(a.edge.to)!.y - pos.get(b.edge.to)!.y)
      group.forEach(({ edge, x, w, base, side }, i) => {
        const shift =
          side === 1 ? i : side === -1 ? i - group.length + 1 : i - (group.length - 1) / 2
        lanes.set(edge, [...(lanes.get(edge) ?? []), { x, w, y: base + shift * LANE_STEP }])
      })
    }
    return lanes
  }

  // ── Scale-to-fit: shrink the whole diagram down to MIN_SCALE before
  // falling back to horizontal scroll, so mobile widths get a fitted view
  // instead of a partially-cropped one. ──

  protected readonly scale = computed(() => {
    const l = this.layout()
    const w = this.containerW()
    if (!l || w === 0) return 1
    return Math.max(MIN_SCALE, Math.min(1, w / l.width))
  })

  protected readonly scaledWidth = computed(() => {
    const l = this.layout()
    return l ? l.width * this.scale() : 0
  })

  protected readonly scaledHeight = computed(() => {
    const l = this.layout()
    return l ? l.height * this.scale() : 0
  })

  // ── Health + hover state ──

  protected nodeStatus(node: DiagramNode): ResourceStatus | null {
    if (!node.statusName) return null
    return this.statusMap()[node.statusName] ?? null
  }

  protected isUp(s: ResourceStatus): boolean {
    return s.synced && (s.ready || (s.kind === "Api" && s.name === this.serving()))
  }

  private idOk(id: string): boolean {
    if (id === USER_NODE_ID) return true
    const layout = this.layout()
    const node = layout?.nodes.find((n) => n.id === id)
    if (node?.isExternal) return true
    if (!node?.statusName) return false
    const s = this.statusMap()[node.statusName]
    return !!s && this.isUp(s)
  }

  // While a sandbox builds, an arrow is drawn once the API can really use what it points at.
  protected isMade(edge: PlacedEdge): boolean {
    const build = this.build()
    return !!build?.wired && this.resources().some((r) => r.kind === "Api" && r.name === edge.from)
  }

  protected edgeOk(edge: PlacedEdge): boolean {
    return this.idOk(edge.from) && this.idOk(edge.to)
  }

  // A sandbox is small, and a resting mouse would fade the box that just changed.
  protected readonly isGuest = computed(() => this.workspace().startsWith("guest-"))

  // A guest's store that no app connects to.
  protected isOff(node: PlacedNode): boolean {
    if (!this.isGuest() || !((node.iconKind ?? "") in STORE_SWITCH)) return false
    return !this.layout()?.edges.some((e) => e.to === node.id)
  }

  protected isEdgeDimmed(edge: PlacedEdge): boolean {
    const hovered = this.hovered()
    return hovered !== null && edge.from !== hovered && edge.to !== hovered
  }

  protected isNodeDimmed(id: string): boolean {
    const hovered = this.hovered()
    if (hovered === null || hovered === id) return false
    const edges = this.layout()?.edges ?? []
    return !edges.some(
      (e) => (e.from === hovered && e.to === id) || (e.to === hovered && e.from === id),
    )
  }
}

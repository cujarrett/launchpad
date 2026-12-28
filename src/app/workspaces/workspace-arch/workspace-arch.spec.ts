import { TestBed } from "@angular/core/testing"
import { WorkspaceArch } from "./workspace-arch"
import { Resource, ResourceStatus, statusKey } from "../../core/models/workspace.model"

// jsdom has no layout engine - give the wrap element a real width so the
// component can compute the diagram geometry.
const origGetBoundingClientRect = Element.prototype.getBoundingClientRect

// Mirrors what a guest demo workspace provisions with every toggle on.
const guestResources: Resource[] = [
  {
    name: "magic-pretzel-spa",
    kind: "Spa",
    namespace: "guest-magic-pretzel",
    spec: {
      host: "demo1.mattjarrett.dev",
      apiProxies: [{ path: "/api/", app: "magic-pretzel-api" }],
    },
  },
  {
    name: "magic-pretzel-api",
    kind: "Api",
    namespace: "guest-magic-pretzel",
    spec: {
      host: "demo1-api.mattjarrett.dev",
      sqlRef: { name: "magic-pretzel-sql" },
      nosqlRef: { name: "magic-pretzel-nosql" },
      objectStorageRefs: [{ name: "magic-pretzel-store" }],
      cache: { enabled: true },
      provides: [
        {
          name: "demo",
          auth: "mesh",
          allowedCallers: [{ namespace: "guest-magic-pretzel", app: "magic-pretzel-spa" }],
        },
      ],
    },
  },
  { name: "magic-pretzel-sql", kind: "Sql", namespace: "guest-magic-pretzel", spec: {} },
  { name: "magic-pretzel-nosql", kind: "NoSql", namespace: "guest-magic-pretzel", spec: {} },
  {
    name: "magic-pretzel-store",
    kind: "ObjectStorage",
    namespace: "guest-magic-pretzel",
    spec: {},
  },
]

let wrapWidth = 1200

const readyStatus = (kind: string, name: string): ResourceStatus => ({
  workspace: "guest-magic-pretzel",
  kind,
  name,
  synced: true,
  ready: true,
})

function mount(
  resources: Resource[],
  statusMap: Record<string, ResourceStatus> = {},
  workspace = resources[0]?.namespace ?? "",
) {
  const fixture = TestBed.createComponent(WorkspaceArch)
  fixture.componentRef.setInput("resources", resources)
  fixture.componentRef.setInput("statusMap", statusMap)
  fixture.componentRef.setInput("workspace", workspace)
  fixture.detectChanges()
  return fixture
}

// Each arrow by name, pointing the way its data moves.
const arrows = (fixture: ReturnType<typeof mount>) =>
  fixture.componentInstance["layout"]()!.edges.map(
    (e) => `${e.from} ${{ out: "→", in: "←", both: "↔" }[e.flow]} ${e.to}`,
  )

describe("WorkspaceArch", () => {
  beforeEach(async () => {
    vi.stubGlobal(
      "ResizeObserver",
      class {
        observe() {}
        disconnect() {}
      },
    )
    Element.prototype.getBoundingClientRect = function () {
      return {
        width: wrapWidth,
        height: 0,
        top: 0,
        left: 0,
        right: wrapWidth,
        bottom: 0,
        x: 0,
        y: 0,
        toJSON: () => ({}),
      }
    }
    await TestBed.configureTestingModule({ imports: [WorkspaceArch] }).compileComponents()
  })

  afterEach(() => {
    Element.prototype.getBoundingClientRect = origGetBoundingClientRect
    wrapWidth = 1200
    vi.unstubAllGlobals()
  })

  it("renders a node per resource plus users and derived cache", async () => {
    const fixture = mount(guestResources)
    await fixture.whenStable()
    fixture.detectChanges()

    const el: HTMLElement = fixture.nativeElement
    const nodeNames = [...el.querySelectorAll(".arch-node-name")].map((n) => n.textContent?.trim())
    expect(nodeNames).toContain("users")
    expect(nodeNames).toContain("magic-pretzel-spa")
    expect(nodeNames).toContain("magic-pretzel-api")
    expect(nodeNames).toContain("magic-pretzel-sql")
    expect(nodeNames).toContain("magic-pretzel-nosql")
    expect(nodeNames).toContain("magic-pretzel-store")
    expect(nodeNames).toContain("magic-pretzel-api-cache")
  })

  it("shows the whole map on a phone, in one column", async () => {
    wrapWidth = 363
    const fixture = mount(guestResources)
    await fixture.whenStable()
    fixture.detectChanges()

    const map = fixture.componentInstance
    expect(new Set(map["layout"]()!.nodes.map((n) => n.x)).size).toBe(1)
    expect(map["layout"]()!.edges).toHaveLength(6)
    expect(map["isOverflowing"]()).toBe(false)
  })

  it("points each arrow the way data moves", async () => {
    const fixture = mount(guestResources)
    await fixture.whenStable()
    fixture.detectChanges()

    // The API reads and writes every store, and its data reaches users through the page.
    expect(arrows(fixture).sort()).toEqual([
      "__users__ ← magic-pretzel-spa",
      "magic-pretzel-api ↔ magic-pretzel-api-cache",
      "magic-pretzel-api ↔ magic-pretzel-nosql",
      "magic-pretzel-api ↔ magic-pretzel-sql",
      "magic-pretzel-api ↔ magic-pretzel-store",
      "magic-pretzel-spa ← magic-pretzel-api",
    ])
    const el: HTMLElement = fixture.nativeElement
    expect(el.querySelectorAll(".arch-edge[marker-start]")).toHaveLength(6)
    expect(el.querySelectorAll(".arch-edge[marker-end]")).toHaveLength(4)
    // The boxes name their kinds, so the arrows carry no words.
    expect(el.querySelectorAll(".arch-edge-label")).toHaveLength(0)
  })

  it("animates flow particles only when both endpoints are ready", async () => {
    const noneReady = mount(guestResources)
    await noneReady.whenStable()
    noneReady.detectChanges()
    expect(noneReady.nativeElement.querySelectorAll(".arch-particle").length).toBe(0)

    const allReady = mount(
      guestResources,
      Object.fromEntries(
        guestResources.map((r) => [statusKey(r.kind, r.name), readyStatus(r.kind, r.name)]),
      ),
    )
    await allReady.whenStable()
    allReady.detectChanges()
    expect(allReady.nativeElement.querySelectorAll(".arch-particle").length).toBeGreaterThan(0)
  })

  it("renders WordPress with a derived MariaDB node", async () => {
    const fixture = mount([
      {
        name: "foo",
        kind: "Wordpress",
        namespace: "foo",
        spec: { host: "foo.example.com" },
      },
    ])
    await fixture.whenStable()
    fixture.detectChanges()

    const el: HTMLElement = fixture.nativeElement
    const nodeNames = [...el.querySelectorAll(".arch-node-name")].map((n) => n.textContent?.trim())
    expect(nodeNames).toContain("users")
    expect(nodeNames).toContain("foo")
    expect(nodeNames).toContain("foo-db")
    expect(arrows(fixture)).toEqual(["foo ↔ foo-db", "__users__ ↔ foo"])
  })

  it("omits the internet users node when all hosts are internal", async () => {
    // Mirrors the sump-pump workspace: IoT APIs on .local.lab plus messaging.
    const fixture = mount([
      {
        name: "foo-bridge",
        kind: "Api",
        namespace: "foo",
        spec: { host: "foo-bridge.local.lab", topicRef: { name: "foo-events" } },
      },
      {
        name: "foo-consumer",
        kind: "Api",
        namespace: "foo",
        spec: { subscriptionRef: { name: "foo-monitor" } },
      },
      { name: "foo-events", kind: "Topic", namespace: "foo", spec: {} },
      {
        name: "foo-monitor",
        kind: "Subscription",
        namespace: "foo",
        spec: { topicRef: { name: "foo-events" } },
      },
    ])
    await fixture.whenStable()
    fixture.detectChanges()

    const el: HTMLElement = fixture.nativeElement
    const nodeNames = [...el.querySelectorAll(".arch-node-name")].map((n) => n.textContent?.trim())
    expect(nodeNames).not.toContain("users")
    expect(arrows(fixture)).toEqual([
      "foo-bridge → foo-events",
      "foo-monitor → foo-consumer",
      "foo-events → foo-monitor",
    ])
  })

  // The canvas clips at its own width, so a node placed past it disappears
  // apart from its 3px left border. Narrow graphs used to hit this.
  it("keeps every node inside the canvas when the graph is narrower than the container", async () => {
    const fixture = mount([
      { name: "foo", kind: "Spa", namespace: "foo", spec: { host: "foo.example.com" } },
    ])
    await fixture.whenStable()
    fixture.detectChanges()

    const el: HTMLElement = fixture.nativeElement
    const canvas = el.querySelector<HTMLElement>(".arch-canvas")!
    const canvasW = Math.round(parseFloat(canvas.style.width) * 15)
    for (const node of el.querySelectorAll<HTMLElement>(".arch-node")) {
      expect(Math.round(parseFloat(node.style.left) * 15) + 212).toBeLessThanOrEqual(canvasW)
    }
  })

  it("marks a call blocked when the app it calls does not allow the caller", async () => {
    // Mirrors platform-connections-demo: both APIs call upstream, and upstream allows one.
    const allow = (app: string) => [
      { name: "demo", auth: "mesh", allowedCallers: [{ namespace: "foo", app }] },
    ]
    const consumes = [{ namespace: "foo", app: "upstream" }]
    const fixture = mount([
      {
        name: "page",
        kind: "Spa",
        namespace: "foo",
        spec: {
          host: "foo.example.com",
          apiProxies: [
            { path: "/yes/", app: "yes-api" },
            { path: "/no/", app: "no-api" },
          ],
        },
      },
      {
        name: "yes-api",
        kind: "Api",
        namespace: "foo",
        spec: { consumes, provides: allow("page") },
      },
      {
        name: "no-api",
        kind: "Api",
        namespace: "foo",
        spec: { consumes, provides: allow("page") },
      },
      { name: "upstream", kind: "Api", namespace: "foo", spec: { provides: allow("yes-api") } },
    ])
    await fixture.whenStable()
    fixture.detectChanges()

    const el: HTMLElement = fixture.nativeElement
    const labels = [...el.querySelectorAll(".arch-edge-label")].map((n) => n.textContent?.trim())
    expect(labels).toEqual(["blocked"])
    expect(arrows(fixture)).toEqual([
      "__users__ ← page",
      "page ← yes-api",
      "page ← no-api",
      "yes-api ← upstream",
      "no-api ← upstream",
    ])
    expect(el.querySelectorAll(".arch-edge-g--blocked")).toHaveLength(1)
  })

  it("draws every consumes entry, and callers that provides lets in", async () => {
    const site = (n: number) => ({ host: `site-${n}.example.com` })
    const fixture = mount([
      {
        name: "foo-api",
        kind: "Api",
        namespace: "foo",
        spec: {
          consumes: [
            { host: "loki.monitoring.svc.cluster.local" },
            { host: "prometheus.monitoring.svc.cluster.local" },
            { address: "192.0.2.10" },
          ],
          provides: [
            { name: "stats", auth: "mesh", allowedCallers: [{ namespace: "bar", app: "bar-spa" }] },
          ],
          managedSecretRefs: [{ name: "foo-token" }],
        },
      },
      { name: "foo-token", kind: "ManagedSecret", namespace: "foo", spec: {} },
      {
        name: "foo-blog",
        kind: "Wordpress",
        namespace: "foo",
        spec: { consumes: [1, 2, 3, 4, 5].map(site) },
      },
    ])
    await fixture.whenStable()
    fixture.detectChanges()

    const el: HTMLElement = fixture.nativeElement
    const names = [...el.querySelectorAll(".arch-node-name")].map((n) => n.textContent?.trim())
    expect(names).toContain("bar-spa")
    expect(names).toContain("network device")
    expect(names).toContain("5 sites")
    // Two hosts in one namespace share a box.
    expect(names.filter((n) => n === "monitoring")).toHaveLength(1)
    expect(arrows(fixture)).toEqual([
      "foo-blog ↔ foo-blog-db",
      "foo-api ← platform/monitoring",
      "foo-api ← ip/192.0.2.10",
      "foo-blog ← sites/foo-blog",
      "from/bar/bar-spa ← foo-api",
      "foo-api ← foo-token",
    ])
  })

  it("runs an arrow around the boxes it passes", async () => {
    // The API calls a site, and its secret sits between them.
    const fixture = mount([
      {
        name: "foo-api",
        kind: "Api",
        namespace: "foo",
        spec: {
          consumes: [{ host: "api.example.com" }],
          managedSecretRefs: [{ name: "foo-token" }],
        },
      },
      { name: "foo-token", kind: "ManagedSecret", namespace: "foo", spec: {} },
    ])
    await fixture.whenStable()
    fixture.detectChanges()

    const el: HTMLElement = fixture.nativeElement
    const box = [...el.querySelectorAll<HTMLElement>(".arch-node")].find((n) =>
      n.textContent?.includes("foo-token"),
    )!
    const top = Math.round(parseFloat(box.style.top) * 15)
    const call = arrows(fixture).indexOf("foo-api ← host/api.example.com")
    const d = el.querySelectorAll(".arch-edge")[call].getAttribute("d")!
    // The end of each stretch. The two in the middle are where it passes the secret.
    const ends = [...d.matchAll(/ ([\d.]+),([\d.]+)(?= C|$)/g)].map((m) => Number(m[2]))
    expect(ends).toHaveLength(3)
    for (const y of ends.slice(0, 2)) expect(y < top || y > top + 64).toBe(true)
  })

  it("draws other workspaces and third-party hosts outside the workspace boundary", async () => {
    const fixture = mount([
      {
        name: "foo-spa",
        kind: "Spa",
        namespace: "foo",
        spec: {
          host: "foo.example.com",
          apiProxies: [{ path: "/stats/", app: "bar-api", namespace: "bar" }],
        },
      },
      {
        name: "foo-api",
        kind: "Api",
        namespace: "foo",
        spec: {
          consumes: [
            { host: "api.example.com" },
            { host: "prometheus.monitoring.svc.cluster.local" },
          ],
        },
      },
    ])
    await fixture.whenStable()
    fixture.detectChanges()

    const el: HTMLElement = fixture.nativeElement
    const kinds = [...el.querySelectorAll(".arch-node-kind")].map((n) => n.textContent?.trim())
    expect(kinds).toContain("API · bar")
    expect(kinds).toContain("Third party")
    const names = [...el.querySelectorAll(".arch-node-name")].map((n) => n.textContent?.trim())
    expect(names).toContain("api.example.com")
    expect(names).toContain("monitoring")
    expect(el.querySelector(".arch-boundary-label")?.textContent?.trim()).toBe("This workspace")
  })

  it("links a federated graph to its APIs, with the whole boundary inside the canvas", async () => {
    const namespace = "graph-foo"
    const fixture = mount([
      { name: "records", kind: "GraphApi", namespace, spec: { graph: "storefront" } },
      { name: "reviews", kind: "GraphApi", namespace, spec: { graph: "storefront" } },
      { name: "storefront", kind: "FederatedGraph", namespace, spec: {} },
    ])
    await fixture.whenStable()
    fixture.detectChanges()

    const el: HTMLElement = fixture.nativeElement
    expect(el.querySelectorAll(".arch-edge")).toHaveLength(2)
    const box = el.querySelector(".arch-boundary")!
    const x = Number(box.getAttribute("x"))
    const canvas = Number(el.querySelector(".arch-svg")!.getAttribute("viewBox")!.split(" ")[2])
    expect(x).toBeGreaterThan(0)
    expect(x + Number(box.getAttribute("width"))).toBeLessThan(canvas)
  })

  it("shows many replicas as one box, and opens a resource when picked", async () => {
    const resources = guestResources.map((r) =>
      r.kind === "Api" ? { ...r, spec: { ...r.spec, replicas: 22 } } : r,
    )
    const fixture = mount(resources)
    const picked: string[] = []
    fixture.componentInstance.picked.subscribe((name) => picked.push(name))
    await fixture.whenStable()
    fixture.detectChanges()

    const el: HTMLElement = fixture.nativeElement
    expect([...el.querySelectorAll(".arch-node-count")].map((n) => n.textContent)).toEqual(["×22"])
    // Users cannot be opened. The cache opens the API that made it.
    el.querySelectorAll<HTMLElement>(".arch-node").forEach((n) => n.click())
    expect(picked).toHaveLength(6)
    expect(picked.filter((name) => name === "magic-pretzel-api")).toHaveLength(2)
  })

  it("shows the empty state when there are no resources", () => {
    const fixture = mount([])
    expect(fixture.nativeElement.textContent).toContain("No resources yet.")
  })

  it("says Starting on the box that is changing, and not on its cache", () => {
    const starting = { ...readyStatus("Api", "magic-pretzel-api"), ready: false }
    const el: HTMLElement = mount(guestResources, {
      "Api/magic-pretzel-api": starting,
    }).nativeElement
    const pills = [...el.querySelectorAll(".arch-node-pill")]
    expect(pills.map((p) => p.textContent?.trim())).toEqual(["Starting"])
    expect(pills[0].closest(".arch-node")?.textContent).toContain("magic-pretzel-api")
  })

  it("keeps an API drawn as up while it changes with a copy still answering", () => {
    const changing = { ...readyStatus("Api", "magic-pretzel-api"), ready: false }
    const fixture = mount(guestResources, { "Api/magic-pretzel-api": changing })
    fixture.componentRef.setInput("serving", "magic-pretzel-api")
    fixture.detectChanges()
    const el: HTMLElement = fixture.nativeElement
    const pills = [...el.querySelectorAll(".arch-node-pill")]
    expect(pills.map((p) => p.textContent?.trim())).toEqual(["Updating"])
    expect(pills[0].closest(".arch-node")?.classList).toContain("arch-node--ok")
    expect(el.querySelector(".arch-node--warn")).toBeNull()
  })

  it("says Can't update on a box whose change was refused", () => {
    const refused = { ...readyStatus("Api", "magic-pretzel-api"), synced: false }
    const el: HTMLElement = mount(guestResources, {
      "Api/magic-pretzel-api": refused,
    }).nativeElement
    expect(el.querySelector(".arch-node-pill")?.textContent?.trim()).toBe("Can't update")
  })
})

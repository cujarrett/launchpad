import { ResourceStatus } from "../../core/models/workspace.model"

// One thing that happened to a resource, for the list in its settings.
export interface Activity {
  // The resource it happened to, or the pod, whose name starts with its API's name.
  source: string
  at: number
  text: string
}

// Kinds as launchpad-api reports them. The rest are plumbing nobody looks for.
const MADE: Partial<Record<string, string>> = {
  ServiceAccount: "SPIFFE identity issued",
  PeerAuthentication: "Service mesh configured",
  HTTPRoute: "Public URL created",
  Deployment: "Deployment created",
  Cluster: "PostgreSQL server created",
  "AWS Table": "AWS table created",
  "AWS Bucket": "AWS bucket created",
  TemporalNamespace: "Temporal namespace created",
  "Entra Application": "Entra app created",
  "Entra RoleAssignment": "Temporal access granted",
}

const BINDINGS: Partial<Record<string, string>> = {
  sql: "SQL",
  nosql: "NoSQL",
  cache: "Cache",
  "object-storage": "Object storage",
}

// What changed between two statuses of one resource or pod.
// live: false while a new connection replays the current state. Only events the cluster
// timed itself are kept then, because the page didn't see the others happen.
export function activityOf(
  prev: ResourceStatus | undefined,
  next: ResourceStatus,
  live: boolean,
  now = Date.now(),
): Activity[] {
  const found: Activity[] = []
  const add = (text: string, at: string | number | undefined) => {
    const time = typeof at === "string" ? Date.parse(at) : (at ?? NaN)
    if (!isNaN(time)) found.push({ source: next.name, at: time, text })
  }
  const seen = live ? now : undefined

  if (next.kind === "Pod") {
    if (next.deleted) add("Copy stopped", seen)
    else if (!prev) add("Copy started", next.ready ? undefined : seen)
    // One line per copy, once the last binding lands. A copy waits for all of them.
    const waits = next.initContainers ?? []
    const wired = (pod?: ResourceStatus) =>
      !!pod?.initContainers?.length && pod.initContainers.every((c) => c.completed)
    if (wired(next) && !wired(prev)) {
      const names = waits.map((c) => BINDINGS[c.binding] ?? c.binding).join(", ")
      const times = waits.map((c) => Date.parse(c.finishedAt ?? ""))
      const last = Math.max(...times)
      add(`Service bindings delivered: ${names}`, isNaN(last) ? seen : last)
    }
    if (next.ready && !prev?.ready) add("Copy ready", seen)
    return found
  }

  if (next.changedAt !== prev?.changedAt) add("Applied from Git", next.changedAt)
  for (const kind of next.composed ?? []) {
    const text = MADE[kind]
    if (text && !prev?.composed?.includes(kind)) add(text, seen)
  }
  // Ready can flip several times a second during one change, so only the cluster's own
  // ready time counts. The badge beside the name shows a resource that is updating.
  if (next.ready && !prev?.ready) add("Ready", next.readyAt ?? seen)
  return found
}

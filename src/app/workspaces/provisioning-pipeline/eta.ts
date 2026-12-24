import { Resource, ResourceStatus } from "../../core/models/workspace.model"

export type StepStatus = "pending" | "active" | "done"

export interface EntraStep {
  key: string
  label: string
  seconds: number
  status: StepStatus
}

// Median seconds from guest sandboxes on the live cluster, December 2026.
// Kinds: platform_xr_time_to_ready_seconds_instance in Prometheus.
// Commit, sync and health: the phase times in each guest.yaml.
export const COMMIT_S = 3
export const SYNC_S = 6
export const HEALTH_S = 2
const KIND_S: Partial<Record<string, number>> = {
  Api: 24,
  Sql: 22,
  NoSql: 13,
  Spa: 12,
  ObjectStorage: 4,
  WorkflowSpace: 1,
}

// Entra creates these one after another, and the workers start last.
// made: the resource that appears when the step begins.
const ENTRA_STEPS = [
  { key: "app", label: "Entra: register the app", made: "Entra Application", seconds: 25 },
  { key: "identity", label: "Entra: create its identity", made: "Entra Principal", seconds: 24 },
  {
    key: "grant",
    label: "Entra: grant Temporal access",
    made: "Entra RoleAssignment",
    seconds: 22,
  },
  { key: "workers", label: "Start the workers", made: "Deployment", seconds: 16 },
]

export function entraSteps(status: ResourceStatus | undefined): EntraStep[] {
  const made = status?.composed ?? []
  const current = ENTRA_STEPS.map((s) => made.includes(s.made)).lastIndexOf(true)
  return ENTRA_STEPS.map(({ key, label, seconds }, i) => ({
    key,
    label,
    seconds,
    status: status?.ready || i < current ? "done" : i === current ? "active" : "pending",
  }))
}

// Null when nothing has been measured for this kind.
export function resourceSeconds(r: Resource, hasWorkflow: boolean): number | null {
  if (r.kind === "Sql" && r.spec["backend"] === "public-cloud") return null
  if (r.kind === "Api" && hasWorkflow) return ENTRA_STEPS.reduce((n, s) => n + s.seconds, 0)
  return KIND_S[r.kind] ?? null
}

// Resources are made side by side, so the slowest one sets the time.
export function provisionSeconds(resources: Resource[]): number | null {
  const hasWorkflow = resources.some((r) => r.kind === "WorkflowSpace")
  const each = resources.map((r) => resourceSeconds(r, hasWorkflow))
  return each.length === 0 || each.includes(null) ? null : Math.max(...(each as number[]))
}

import {
  ResourceKind,
  ResourceStatus,
  RESOURCE_KIND_LABELS,
  Workspace,
} from "../../core/models/workspace.model"

// Argo CD, Crossplane and a new pod take a few minutes, so a fresh change that isn't ready is normal.
const DEPLOY_MS = 10 * 60_000

export interface WorkspaceRow {
  name: string
  host?: string
  kinds: { kind: ResourceKind; count: number }[]
  changedAt: number
  // Why it needs attention, in words.
  problem?: string
  deploying: boolean
}

// One row per workspace. Broken ones come first, then the latest change.
// Visitors can't fix a problem, so they get the plain list.
export function workspaceRows(
  workspaces: Workspace[],
  statuses: ResourceStatus[],
  now: number,
  showProblems: boolean,
): WorkspaceRow[] {
  return workspaces
    .map(({ name }) => {
      const own = statuses.filter((s) => s.workspace === name && s.kind !== "Pod")
      const graphApis = new Set(own.filter((s) => s.kind === "GraphApi").map((s) => s.name))
      const counts = new Map<ResourceKind, number>()
      for (const s of own) {
        // A Graph API runs on an API of the same name. It is one thing to its owner.
        if (s.kind === "Api" && graphApis.has(s.name)) continue
        counts.set(s.kind as ResourceKind, (counts.get(s.kind as ResourceKind) ?? 0) + 1)
      }
      const changedAt = Math.max(0, ...own.map((s) => Date.parse(s.changedAt ?? "") || 0))
      const failing = own.find((s) => !s.synced) ?? own.find((s) => !s.ready)
      const deploying = !!failing && failing.synced && now - changedAt < DEPLOY_MS
      const hosts = own
        .filter((s) => s.host)
        .sort((a, b) => Number(isInternal(a.host!)) - Number(isInternal(b.host!)))
      return {
        name,
        host: (hosts.find((s) => s.kind !== "Api") ?? hosts[0])?.host,
        kinds: [...counts]
          .map(([kind, count]) => ({ kind, count }))
          .sort((a, b) => KIND_ORDER.indexOf(a.kind) - KIND_ORDER.indexOf(b.kind)),
        changedAt,
        problem: showProblems && failing && !deploying ? reason(failing) : undefined,
        deploying,
      }
    })
    .sort(
      (a, b) =>
        Number(!!b.problem) - Number(!!a.problem) ||
        b.changedAt - a.changedAt ||
        a.name.localeCompare(b.name),
    )
}

// Websites first, then APIs, then what they use, so the icons line up between rows.
const KIND_ORDER = Object.keys(RESOURCE_KIND_LABELS)

const isInternal = (host: string) => host.endsWith(".local.lab")

function reason(s: ResourceStatus): string {
  const message = s.message?.trim() ?? ""
  if (!s.synced) return message ? `${s.name} can't update: ${message}` : `${s.name} can't update`
  const waiting = message.match(/^Unready resources: (.+)$/)?.[1]
  return waiting ? `${s.name} is waiting for ${waiting}` : `${s.name} isn't ready`
}

export function timeAgo(then: number, now: number): string {
  const minutes = Math.floor((now - then) / 60_000)
  if (minutes < 1) return "Just now"
  if (minutes < 60) return `${minutes} min ago`
  const hours = Math.floor(minutes / 60)
  if (hours < 24) return hours === 1 ? "1 hour ago" : `${hours} hours ago`
  const days = Math.floor(hours / 24)
  return days === 1 ? "Yesterday" : `${days} days ago`
}

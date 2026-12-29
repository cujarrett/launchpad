import { ResourceKind, ResourceStatus } from "../../core/models/workspace.model"

// The settings a guest can change on a running API.
export interface ApiSettings {
  replicas: number
  withCache: boolean
  withSql: boolean
  withNoSql: boolean
  withStorage: boolean
}

// The switch that connects each kind of store. Its box on the map opens that switch.
export const STORE_SWITCH: Partial<Record<ResourceKind, keyof ApiSettings>> = {
  Sql: "withSql",
  NoSql: "withNoSql",
  ObjectStorage: "withStorage",
}

// Must match guestMaxReplicas in launchpad-api's guest.go.
export const MAX_COPIES = 3

export function apiSettings(spec: Record<string, unknown>): ApiSettings {
  return {
    replicas: Number(spec["replicas"]) || 1,
    withCache: (spec["cache"] as { enabled?: boolean } | undefined)?.enabled === true,
    withSql: !!spec["sqlRef"],
    withNoSql: !!spec["nosqlRef"],
    withStorage: !!(spec["objectStorageRefs"] as unknown[] | undefined)?.length,
  }
}

export interface ApiChange {
  from: ApiSettings
  to: ApiSettings
  // The pods running when the change was sent.
  oldPods: string[]
}

export interface Rollout {
  ready: number
  want: number
  done: boolean
}

// Reads a rollout from the live pods. A connection change replaces every pod.
// A new number of copies keeps the ones already running.
export function rolloutOf(change: ApiChange, pods: ResourceStatus[]): Rollout {
  const { from, to, oldPods } = change
  const replaced = changedSettings(from, to).some((k) => k !== "replicas")
  const counted = replaced ? pods.filter((p) => !oldPods.includes(p.name)) : pods
  const ready = Math.min(to.replicas, counted.filter((p) => p.ready).length)
  return { ready, want: to.replicas, done: ready === to.replicas && pods.length === to.replicas }
}

type Setting = keyof ApiSettings

export function changedSettings(from: ApiSettings, to: ApiSettings): Setting[] {
  return (Object.keys(to) as Setting[]).filter((k) => from[k] !== to[k])
}

export interface Idea {
  // Starts the sentence "... now."
  text: string
  key: Setting
  value: number | boolean
}

// The next change to suggest, until the guest has seen each kind.
export function nextIdea(now: ApiSettings): Idea | null {
  if (!now.withSql) return { text: "Add a SQL database", key: "withSql", value: true }
  if (now.replicas < MAX_COPIES)
    return { text: `Run ${MAX_COPIES} copies`, key: "replicas", value: MAX_COPIES }
  return now.withCache ? { text: "Remove the cache", key: "withCache", value: false } : null
}

const STORE_NAMES = {
  withSql: "SQL database",
  withCache: "cache",
  withNoSql: "NoSQL database",
  withStorage: "object storage",
}

// The headline of a change, while it rolls out and once it is live.
export function changeTitle(from: ApiSettings, to: ApiSettings, seconds: number | null): string {
  const changed = changedSettings(from, to)
  const key = changed[0]
  const took = `in ${seconds}s.`
  if (changed.length !== 1) return seconds ? `Changes live ${took}` : "Shipping your changes"
  if (key === "replicas") {
    const copies = to.replicas === 1 ? "1 copy" : `${to.replicas} copies`
    return seconds ? `${copies} running ${took}` : `Scaling to ${copies}`
  }
  const name = STORE_NAMES[key]
  if (!seconds) return `${to[key] ? "Adding" : "Removing"} the ${name}`
  return `${name[0].toUpperCase()}${name.slice(1)} ${to[key] ? "added" : "removed"} ${took}`
}

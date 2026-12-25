// Must match guestTTL in launchpad-api's guest.go.
export const GUEST_TTL_MS = 10 * 60 * 1000

export interface Workspace {
  name: string
  isGuest: boolean
  expiresAt?: string
  phaseTimes?: Record<string, string>
  doneAt?: string
}

export type ResourceKind =
  | "Spa"
  | "Api"
  | "Sql"
  | "NoSql"
  | "ObjectStorage"
  | "Cache"
  | "Topic"
  | "Subscription"
  | "Wordpress"
  | "GraphApi"
  | "FederatedGraph"
  | "WorkflowSpace"
  | "ManagedSecret"

export const RESOURCE_KIND_LABELS: Record<ResourceKind, string> = {
  Spa: "SPA",
  Api: "API",
  Sql: "SQL Database",
  NoSql: "NoSQL Database",
  ObjectStorage: "Object Storage",
  Cache: "Cache",
  Topic: "Topic",
  Subscription: "Subscription",
  Wordpress: "WordPress",
  GraphApi: "Graph API",
  FederatedGraph: "Federated Graph",
  WorkflowSpace: "Workflow Space",
  ManagedSecret: "Managed Secret",
}

// Each type has one color, set in styles.css and the same as the demo app's tiles.
export type ResourceType = "app" | "data" | "workflow" | "security"

export const RESOURCE_KIND_TYPES: Record<ResourceKind, ResourceType> = {
  Spa: "app",
  Api: "app",
  Wordpress: "app",
  GraphApi: "app",
  FederatedGraph: "app",
  Sql: "data",
  NoSql: "data",
  ObjectStorage: "data",
  Cache: "data",
  Topic: "workflow",
  Subscription: "workflow",
  WorkflowSpace: "workflow",
  ManagedSecret: "security",
}

// File names in public/icons. Lucide (ISC) for generic kinds, Simple Icons (CC0) for brands.
export const RESOURCE_KIND_ICONS: Record<ResourceKind, string> = {
  Spa: "app-window",
  Api: "zap",
  Sql: "database",
  NoSql: "braces",
  ObjectStorage: "archive",
  Cache: "memory-stick",
  Topic: "megaphone",
  Subscription: "bell",
  Wordpress: "wordpress",
  GraphApi: "graphql",
  FederatedGraph: "network",
  WorkflowSpace: "workflow",
  ManagedSecret: "key-round",
}

export interface Resource {
  name: string
  kind: ResourceKind
  namespace: string
  spec: Record<string, unknown>
}

export interface InitContainerStatus {
  name: string
  binding: string
  completed: boolean
  finishedAt?: string
}

// Keyed by kind as well as name because a GraphApi and the Api it composes
// share a name and both stream status.
export const statusKey = (kind: string, name: string) => `${kind}/${name}`

export interface ResourceStatus {
  workspace: string
  kind: string
  name: string
  synced: boolean
  ready: boolean
  message?: string
  // The address it serves, and when Argo CD last applied a change to it from Git.
  host?: string
  changedAt?: string
  // When the cluster saw it become ready.
  readyAt?: string
  initContainers?: InitContainerStatus[]
  // The kind of each resource the platform made for this XR.
  composed?: string[]
  // A pod that no longer exists.
  deleted?: boolean
}

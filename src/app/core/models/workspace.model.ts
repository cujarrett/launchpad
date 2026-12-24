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

// One color per type of thing, the same four the demo app uses.
const APP = "#8fff00"
const CLOUD = "#19e0e6"
const FLOW = "#ff2ec4"
const SECRET = "#ffffff"

export const RESOURCE_KIND_COLORS: Record<ResourceKind, string> = {
  Spa: APP,
  Api: APP,
  Wordpress: APP,
  GraphApi: APP,
  FederatedGraph: APP,
  Sql: CLOUD,
  NoSql: CLOUD,
  ObjectStorage: CLOUD,
  Cache: CLOUD,
  Topic: FLOW,
  Subscription: FLOW,
  WorkflowSpace: FLOW,
  ManagedSecret: SECRET,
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

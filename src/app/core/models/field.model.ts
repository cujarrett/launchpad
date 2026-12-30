import { ResourceKind } from "./workspace.model"

// FieldKind maps to how the dynamic form renders each field.
export type FieldKind =
  | "text"
  | "number"
  | "boolean"
  | "select"
  | "array"
  | "object-array" // array of objects (consumes, provides, apiProxies)
  | "display" // read-only value shown as a link/label, not an input
  | "resource-ref" // *Ref objects - rendered as a dropdown of existing tenant resources
  | "sub-object" // nested object (e.g. cache, apiProxy) - rendered as a toggled sub-group

export interface FieldDef {
  key: string
  kind: FieldKind
  label: string
  description?: string
  default?: unknown
  minimum?: number
  maximum?: number
  enum?: (string | number)[]
  enumLabels?: string[]
  pattern?: string
  required: boolean
  /** The API accepts a change to this setting on a running resource. */
  editable?: boolean
  advanced?: boolean
  connection?: boolean
  refKind?: ResourceKind // only for resource-ref
  children?: FieldDef[] // only for sub-object and object-array
  /** Hide this field when a sibling field has the given value. */
  hiddenWhen?: { key: string; value: unknown }
}

// Maps *Ref field names → the ResourceKind they reference.
// objectStorageRefs is an array in the XRD but the UI treats it as a single
// connection (first element) so it can render as a resource-ref dropdown.
export const REF_KIND: Record<string, ResourceKind> = {
  sqlRef: "Sql",
  nosqlRef: "NoSql",
  objectStorageRefs: "ObjectStorage",
  topicRef: "Topic",
  subscriptionRef: "Subscription",
  workflowSpaceRef: "WorkflowSpace",
}

// Fields hidden when a sibling field has a specific value.
// Use this for fields that only apply to certain backends/modes, not general optional fields.
const HIDDEN_WHEN: Record<string, { key: string; value: unknown }> = {
  consumerServiceAccounts: { key: "backend", value: "private-cloud" },
}

// Fields excluded from the Launchpad UI entirely.
// CI-managed or platform-internal fields that app developers never need to touch.
// secretRef is omitted: binding arbitrary Kubernetes Secrets via the UI is too
// sensitive, so it stays in the YAML.
// userAuth and publicConfig are omitted: they need a matching change outside Launchpad,
// so they stay in the YAML.
const HIDDEN_KEYS = new Set([
  "namespace",
  "scrapeInterval",
  "secretRef",
  "userAuth",
  "publicConfig",
])

// Parses the raw OpenAPI parameters schema from the BFF into a flat FieldDef[].
export function parseSchema(paramsSchema: Record<string, unknown>): FieldDef[] {
  const properties = (paramsSchema["properties"] ?? {}) as Record<string, unknown>
  const required = (paramsSchema["required"] ?? []) as string[]
  return Object.entries(properties)
    .filter(([key]) => !HIDDEN_KEYS.has(key))
    .map(([key, schema]) =>
      classifyField(key, schema as Record<string, unknown>, required.includes(key)),
    )
}

// Display labels for enum fields, keyed by field name then by value.
// Value-keyed so any subset of an enum (e.g. [sm, md, lg] vs [xs, sm, md, lg]) gets correct labels.
// This is a UI-layer decision - do not add x-enumLabels to XRDs.
const ENUM_LABEL_OVERRIDES: Record<string, Record<string, string>> = {
  size: { xs: "Extra Small", sm: "Small", md: "Medium", lg: "Large" },
  backend: { "private-cloud": "Private cloud", "public-cloud": "Public cloud" },
}

// Fields behind the "Advanced" toggle. Each has a safe default, or needs the platform team.
// This is a UI-layer decision - do not add x-advanced to XRDs.
const ADVANCED_KEYS = new Set([
  "contentSecurityPolicy",
  "metricsPort",
  "readinessCheckPath",
  "callsClusterApi",
  "port",
  "configFrom",
  "managedSecretRefs",
  "consumes",
  "provides",
  "apiProxies",
  "slo",
  "repo",
])

function classifyField(key: string, schema: Record<string, unknown>, required: boolean): FieldDef {
  const base = {
    key,
    label: LABEL_OVERRIDES[key] ?? toLabel(key),
    description: schema["description"] as string | undefined,
    default: schema["default"],
    ...(schema["minimum"] !== undefined ? { minimum: schema["minimum"] as number } : {}),
    ...(schema["maximum"] !== undefined ? { maximum: schema["maximum"] as number } : {}),
    pattern: schema["pattern"] as string | undefined,
    required,
    ...(schema["editable"] ? { editable: true } : {}),
    ...(ADVANCED_KEYS.has(key) ? { advanced: true } : {}),
    ...(HIDDEN_WHEN[key] ? { hiddenWhen: HIDDEN_WHEN[key] } : {}),
  }

  if (key === "repo" || key === "image") {
    return { ...base, kind: "display" }
  }

  if ((schema["type"] === "object" || schema["type"] === "array") && key in REF_KIND) {
    return { ...base, kind: "resource-ref", refKind: REF_KIND[key], connection: true }
  }

  if (schema["type"] === "object") {
    const children = childFields(schema)
    const hasEnabledChild = children.some((c) => c.key === "enabled" && c.kind === "boolean")
    return {
      ...base,
      kind: "sub-object",
      children,
      ...(hasEnabledChild ? { connection: true } : {}),
    }
  }

  if (schema["type"] === "array") {
    const items = (schema["items"] ?? {}) as Record<string, unknown>
    if (items["type"] === "object")
      return { ...base, kind: "object-array", children: childFields(items) }
    return { ...base, kind: "array" }
  }

  if (schema["enum"]) {
    const labelMap = ENUM_LABEL_OVERRIDES[key]
    const enumValues = schema["enum"] as string[]
    const enumLabels = labelMap ? enumValues.map((v) => labelMap[v] ?? v) : undefined
    return { ...base, kind: "select", enum: enumValues, ...(enumLabels ? { enumLabels } : {}) }
  }

  if (schema["type"] === "boolean") {
    return { ...base, kind: "boolean" }
  }

  // A short range of whole numbers is a list to pick from, such as 1 to 5 replicas.
  if (schema["type"] === "integer" && base.minimum !== undefined && base.maximum !== undefined) {
    const { minimum, maximum } = base
    if (maximum - minimum < 20) {
      const values = Array.from({ length: maximum - minimum + 1 }, (_, i) => minimum + i)
      return { ...base, kind: "select", enum: values }
    }
  }

  if (schema["type"] === "integer" || schema["type"] === "number") {
    return { ...base, kind: "number" }
  }

  return { ...base, kind: "text" }
}

function childFields(schema: Record<string, unknown>): FieldDef[] {
  const required = (schema["required"] ?? []) as string[]
  return Object.entries((schema["properties"] ?? {}) as Record<string, unknown>).map(([k, s]) =>
    classifyField(k, s as Record<string, unknown>, required.includes(k)),
  )
}

const ACRONYMS = new Set([
  "cpu",
  "ram",
  "url",
  "api",
  "id",
  "ip",
  "db",
  "ssl",
  "tls",
  "iam",
  "aws",
  "gcp",
  "sql",
  "nosql",
])

const LABEL_OVERRIDES: Record<string, string> = {
  backend: "Runs in",
  nosqlRef: "NoSQL Database",
  sqlRef: "SQL Database",
  objectStorageRefs: "Object Storage",
  topicRef: "Topic",
  subscriptionRef: "Subscription",
  workflowSpaceRef: "Workflow Space",
  repo: "Source Repository",
}

function toLabel(key: string): string {
  // camelCase → words, then uppercase known acronyms
  return key
    .replace(/([A-Z])/g, " $1")
    .replace(/^./, (c) => c.toUpperCase())
    .trim()
    .split(" ")
    .map((word) => (ACRONYMS.has(word.toLowerCase()) ? word.toUpperCase() : word))
    .join(" ")
}

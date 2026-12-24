import { describe, expect, it } from "vitest"
import { Resource, ResourceStatus } from "../../core/models/workspace.model"
import { entraSteps, provisionSeconds } from "./eta"

const res = (kind: string, backend?: string) =>
  ({ kind, name: kind.toLowerCase(), spec: { backend } }) as unknown as Resource
const api = (composed: string[], ready = false) => ({ composed, ready }) as ResourceStatus

describe("entraSteps", () => {
  const statuses = (s: ResourceStatus) => entraSteps(s).map((x) => x.status)

  it("follows the resources as Entra makes them", () => {
    expect(statuses(api(["Service"]))).toEqual(["pending", "pending", "pending", "pending"])
    expect(statuses(api(["Entra Application"]))[0]).toBe("active")
    expect(statuses(api(["Entra RoleAssignment", "Entra Principal", "Entra Application"]))).toEqual(
      ["done", "done", "active", "pending"],
    )
  })

  it("is all done once the Api is ready", () => {
    expect(new Set(statuses(api([], true)))).toEqual(new Set(["done"]))
  })
})

describe("provisionSeconds", () => {
  it("takes the slowest resource", () => {
    expect(provisionSeconds([res("Spa"), res("Api"), res("NoSql")])).toBe(24)
    expect(provisionSeconds([res("WorkflowSpace"), res("Api")])).toBe(87)
  })

  it("gives no estimate for something unmeasured", () => {
    expect(provisionSeconds([res("Api"), res("Wordpress")])).toBeNull()
    expect(provisionSeconds([res("Sql", "public-cloud")])).toBeNull()
  })
})

import { ChangeDetectionStrategy, Component, input, output } from "@angular/core"
import { KindIcon } from "../../core/kind-icon/kind-icon"
import { techParts } from "../../core/tech-text"
import {
  Resource,
  ResourceKind,
  RESOURCE_KIND_TYPES,
  RESOURCE_KIND_LABELS,
} from "../../core/models/workspace.model"

// Kinds available to guests - Wordpress excluded (production data risk),
// Subscription excluded (requires existing topic).
// Sql, NoSql, ObjectStorage are only available as Api add-ons, not as standalone options.
// WorkflowSpace brings its own Api, so it is a sandbox of its own.
// The API demo already includes a Single Page App, so the Spa has no card of its own.
export const GUEST_KINDS: ResourceKind[] = ["Api", "WorkflowSpace"]

// The resources launchpad-api will write for a demo, so the map is whole before the files exist.
// Names and links match guest.go in launchpad-api.
export function guestPlan(kind: ResourceKind, workspace: string): Resource[] {
  const slug = workspace.replace("guest-", "")
  const name = (suffix: string) => `${slug}-${suffix}`
  const resource = (kind: ResourceKind, suffix: string, spec: Resource["spec"] = {}): Resource => ({
    kind,
    name: name(suffix),
    namespace: workspace,
    spec,
  })
  const host = `${name("api")}.mattjarrett.dev`
  if (kind === "WorkflowSpace") {
    return [
      resource("WorkflowSpace", "workflow-space"),
      resource("Api", "api", {
        host,
        replicas: 2,
        workflowSpaceRef: { name: name("workflow-space") },
      }),
    ]
  }
  return [
    resource("ObjectStorage", "store"),
    resource("Sql", "sql"),
    resource("NoSql", "nosql"),
    resource("Spa", "spa", {
      host: `${slug}.mattjarrett.dev`,
      apiProxies: [{ app: name("api") }],
    }),
    resource("Api", "api", {
      host,
      sqlRef: { name: name("sql") },
      nosqlRef: { name: name("nosql") },
      objectStorageRefs: [{ name: name("store") }],
      cache: { enabled: true },
      provides: [{ allowedCallers: [{ namespace: workspace, app: name("spa") }] }],
    }),
  ]
}

// Where a demo answers. The workflow demo has no website, so its API is the address.
export function guestHost(name: string, kind: ResourceKind): string {
  return `${name}${kind === "WorkflowSpace" ? "-api" : ""}.mattjarrett.dev`
}

// What each demo card promises. Written as the outcome a guest sees, not the kind name.
const DEMO_CARDS: Partial<Record<ResourceKind, { title: string; desc: string; action: string }>> = {
  Api: {
    title: "App with real data",
    // Data stores use general names. Temporal is the one product a guest sees by name.
    desc: "A website, an API and real data stores.",
    action: "Build the app",
  },
  WorkflowSpace: {
    title: "Durable workflow",
    desc: "An order that survives a server crash.",
    action: "Build the workflow",
  },
}

@Component({
  selector: "app-guest-create",
  imports: [KindIcon],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <div class="picker">
      <h3>What do you want to try?</h3>
      <p class="lede">Watch it build for real. It is yours for 10 minutes.</p>

      <!-- Two equal doors with "or" between them. Each one names what its click builds. -->
      <div class="doors">
        @for (k of guestKinds; track k) {
          @if (!$first) {
            <span class="or">or</span>
          }
          <button class="demo-door" type="button" (click)="picked.emit(k)">
            <span class="disc" [class]="'type-' + types[k]"
              ><app-kind-icon class="kind-icon" [kind]="k"
            /></span>
            <span class="title">{{ demo[k]?.title ?? labels[k] }}</span>
            <span class="desc">
              <!-- prettier-ignore -->
              @for (part of techParts(demo[k]?.desc ?? ""); track $index) {@if (part.tech) {<b class="tech">{{ part.text }}</b>} @else {{{ part.text }}}}
            </span>
            <span class="action">{{ demo[k]?.action }}</span>
          </button>
        }
      </div>

      @if (allowCancel()) {
        <div class="actions">
          <button type="button" class="secondary" (click)="cancelled.emit()">Cancel</button>
        </div>
      }
    </div>
  `,
  styles: [
    `
      .picker {
        max-width: 46rem;
        margin: 0 auto;
        padding: 1.5rem 0 1rem;
        text-align: center;
      }
      h3 {
        margin: 0;
        font-size: clamp(1.4rem, 3.4vw, 2.15rem);
        letter-spacing: -0.02em;
      }
      .lede {
        margin: 0.4rem 0 2rem;
        font-size: 1.05rem;
        color: var(--color-text-muted);
      }
      .doors {
        display: grid;
        grid-template-columns: minmax(0, 1fr) auto minmax(0, 1fr);
        gap: 1.25rem;
      }
      .or {
        align-self: center;
        font-size: 1.2rem;
        font-weight: 700;
        color: var(--color-text-muted);
      }
      /* The running border is in styles.css, shared with the sandbox button. */
      .demo-door {
        position: relative;
        display: flex;
        flex-direction: column;
        gap: 0.4rem;
        padding: 1.4rem 1.1rem;
        border: 3px solid transparent;
        border-radius: 24px;
        background: var(--color-surface-alt) padding-box;
        color: var(--color-text);
        font-weight: 400;
      }
      /* A phone keeps hover on whatever lands under the last tap.
         Mouse only, so both doors look the same there. */
      @media (hover: hover) {
        .demo-door:hover {
          background: var(--color-lift) padding-box;
        }
        .demo-door:hover .action {
          background: var(--color-accent-hover);
        }
      }
      .demo-door:focus-visible {
        outline: 3px solid #fff;
        outline-offset: 5px;
      }
      .disc {
        width: 3.25rem;
        height: 3.25rem;
        border-radius: 50%;
        display: grid;
        place-items: center;
        background: var(--tile);
        color: var(--tile-text);
        font-size: 1.5rem;
      }
      .title {
        margin-top: 0.4rem;
        font-size: 1.35rem;
        font-weight: 700;
        line-height: 1.2;
        letter-spacing: -0.02em;
      }
      .desc {
        margin-bottom: 0.9rem;
        font-size: 1rem;
        line-height: 1.4;
      }
      /* Lines up across both doors, however long the text above it is. */
      .action {
        margin-top: auto;
        padding: 0.45rem 1.4rem;
        border-radius: 999px;
        background: var(--color-accent);
        color: var(--color-on-accent);
        font-size: 0.95rem;
        font-weight: 700;
      }
      .actions {
        justify-content: center;
        margin-top: 1.5rem;
      }
      /* Cancel is the same pill as the two build buttons, without the fill. */
      .actions button {
        min-height: 3rem;
        padding: 0.45rem 1.4rem;
        border-radius: 999px;
        font-size: 0.95rem;
        font-weight: 700;
      }
      /* Stacked, with less in each, so both doors fit on one phone screen. */
      @media (max-width: 600px) {
        .picker {
          padding: 0 0 0.4rem;
        }
        .lede {
          margin-bottom: 1rem;
          font-size: 0.95rem;
        }
        .doors {
          grid-template-columns: minmax(0, 1fr);
          gap: 0.4rem;
        }
        .or {
          justify-self: center;
          font-size: 1rem;
          line-height: 1.2;
        }
        .demo-door {
          gap: 0.3rem;
          padding: 0.9rem 1rem;
          border-radius: 18px;
        }
        .disc {
          width: 2.5rem;
          height: 2.5rem;
          font-size: 1.25rem;
        }
        .title {
          margin-top: 0;
          font-size: 1.3rem;
        }
        .desc {
          font-size: 0.95rem;
        }
        .action {
          margin-top: 0.4rem;
          padding: 0.45rem 1.4rem;
        }
        .actions {
          margin-top: 1rem;
        }
      }
    `,
  ],
})
export class GuestCreate {
  readonly allowCancel = input(true)
  readonly picked = output<ResourceKind>()
  readonly cancelled = output<void>()

  protected readonly guestKinds = GUEST_KINDS
  protected readonly labels = RESOURCE_KIND_LABELS
  protected readonly demo = DEMO_CARDS
  protected readonly types = RESOURCE_KIND_TYPES
  protected readonly techParts = techParts
}

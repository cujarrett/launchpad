import { ChangeDetectionStrategy, Component, input, output } from "@angular/core"
import { KindIcon } from "../../core/kind-icon/kind-icon"
import { techParts } from "../../core/tech-text"
import {
  ResourceKind,
  RESOURCE_KIND_COLORS,
  RESOURCE_KIND_LABELS,
} from "../../core/models/workspace.model"

// Kinds available to guests - Wordpress excluded (production data risk),
// Subscription excluded (requires existing topic).
// Sql, NoSql, ObjectStorage are only available as Api add-ons, not as standalone options.
// WorkflowSpace brings its own Api, so it is a sandbox of its own.
// The API demo already includes a Single Page App, so the Spa has no card of its own.
export const GUEST_KINDS: ResourceKind[] = ["Api", "WorkflowSpace"]

// The steps the rollout shows while a demo's commit is in flight.
export function guestCommitPlan(kind: ResourceKind): string[] {
  if (kind === "WorkflowSpace") return ["Workflow space", "API"]
  return ["Object storage", "SQL database", "NoSQL database", "Website", "API"]
}

// What each demo card promises. Written as the outcome a guest sees, not the kind name.
const DEMO_CARDS: Partial<Record<ResourceKind, { title: string; desc: string; includes: string }>> =
  {
    Api: {
      title: "App with real data",
      // Data stores use general names. Temporal is the one product a guest sees by name.
      desc: "A website and API, wired to every kind of data store.",
      includes: "Website + API + SQL + NoSQL + Object storage + Cache",
    },
    WorkflowSpace: {
      title: "Durable workflow",
      desc: "A business process, kept running through a worker crash.",
      includes: "API + Temporal + Crash test",
    },
  }

@Component({
  selector: "app-guest-create",
  imports: [KindIcon],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <div class="picker">
      <h3>What do you want to try?</h3>
      <p class="lede">Each demo builds real infrastructure in under a minute.</p>

      <div class="cards">
        @for (k of guestKinds; track k) {
          <button class="card" type="button" (click)="picked.emit(k)">
            <span class="disc" [style.--kind]="colors[k]"
              ><app-kind-icon class="kind-icon" [kind]="k"
            /></span>
            <span class="card-title">{{ demo[k]?.title ?? labels[k] }}</span>
            <span class="card-desc">
              <!-- prettier-ignore -->
              @for (part of techParts(demo[k]?.desc ?? ""); track $index) {@if (part.tech) {<b class="tech">{{ part.text }}</b>} @else {{{ part.text }}}}
            </span>
            <span class="card-includes">{{ demo[k]?.includes }}</span>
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
        max-width: 760px;
        margin: 0 auto;
        padding: 1.5rem 0;
        text-align: center;
      }
      h3 {
        margin: 0;
        font-size: 1.4rem;
      }
      .lede {
        margin: 0.4rem 0 1.5rem;
        opacity: 0.7;
      }
      .cards {
        display: grid;
        grid-template-columns: repeat(auto-fit, minmax(200px, 1fr));
        gap: 1rem;
        text-align: left;
      }
      .card {
        position: relative;
        display: flex;
        flex-direction: column;
        gap: 0.5rem;
        padding: 1.25rem;
        border-radius: 14px;
        border: 1px solid rgba(255, 255, 255, 0.1);
        background: linear-gradient(160deg, rgba(255, 255, 255, 0.06), rgba(255, 255, 255, 0.02));
        color: inherit;
        cursor: pointer;
        transition:
          transform 0.15s,
          border-color 0.15s,
          box-shadow 0.15s;
      }
      .card:hover {
        transform: translateY(-2px);
        border-color: rgba(255, 255, 255, 0.25);
      }
      .card:focus-visible {
        outline: 2px solid #a78bfa;
        outline-offset: 2px;
      }
      .disc {
        width: 2.75rem;
        height: 2.75rem;
        border-radius: 50%;
        display: grid;
        place-items: center;
        background: color-mix(in srgb, var(--kind) 22%, transparent);
        color: var(--kind);
        font-size: 1.3rem;
      }
      .card-title {
        font-size: 1.05rem;
        font-weight: 700;
      }
      .card-desc {
        font-size: 0.85rem;
        line-height: 1.4;
        opacity: 0.8;
      }
      .card-includes {
        margin-top: auto;
        font-size: 0.75rem;
        opacity: 0.55;
      }
      .actions {
        display: flex;
        justify-content: center;
        align-items: center;
        gap: 0.75rem;
        margin-top: 1rem;
      }
      @media (max-width: 600px) {
        .picker {
          padding: 0.5rem 0 1rem;
        }
        h3 {
          font-size: 1.2rem;
        }
        .lede {
          margin-bottom: 1rem;
        }
        /* Compact rows, so both demos fit on one phone screen. */
        .cards {
          grid-template-columns: 1fr;
          gap: 0.6rem;
        }
        .card {
          display: grid;
          grid-template-columns: auto 1fr;
          align-items: center;
          column-gap: 0.85rem;
          row-gap: 0.15rem;
          padding: 0.85rem;
          text-align: left;
        }
        .disc {
          grid-row: span 2;
          width: 2.25rem;
          height: 2.25rem;
          font-size: 1.1rem;
        }
        .card-includes {
          display: none;
        }
        .actions {
          flex-direction: column;
          align-items: stretch;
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
  protected readonly colors = RESOURCE_KIND_COLORS
  protected readonly techParts = techParts
}

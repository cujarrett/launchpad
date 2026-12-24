import {
  ChangeDetectionStrategy,
  Component,
  computed,
  inject,
  input,
  OnDestroy,
  OnInit,
  signal,
} from "@angular/core"
import { RouterLink } from "@angular/router"
import { Subscription } from "rxjs"
import { KindIcon } from "../../core/kind-icon/kind-icon"
import {
  ResourceKind,
  ResourceStatus,
  RESOURCE_KIND_LABELS,
  Workspace,
} from "../../core/models/workspace.model"
import { SseService } from "../../core/services/sse.service"
import { environment } from "../../../environments/environment"
import { timeAgo, workspaceRows } from "./workspace-rows"

@Component({
  selector: "app-workspace-list",
  imports: [RouterLink, KindIcon],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    @for (row of shown(); track row.name) {
      <div class="row" [class.broken]="row.problem">
        <a class="name" [routerLink]="['/workspaces', row.name]">{{ row.name }}</a>
        @if (row.host) {
          <a
            class="host"
            [href]="'https://' + row.host"
            [title]="row.host"
            [attr.aria-label]="'Open ' + row.host"
            target="_blank"
            rel="noopener noreferrer"
            >↗</a
          >
        }
        <span class="kinds">
          @for (k of row.kinds; track k.kind) {
            <span
              [title]="label(k.kind, k.count)"
              role="img"
              [attr.aria-label]="label(k.kind, k.count)"
            >
              <app-kind-icon [kind]="k.kind" />{{ k.count > 1 ? k.count : "" }}
            </span>
          }
        </span>
        <span class="when">
          @if (row.problem) {
            Needs attention
          } @else if (row.deploying) {
            Deploying
          } @else if (row.changedAt) {
            {{ ago(row.changedAt) }}
          }
        </span>
        @if (row.problem) {
          <span class="problem" [title]="row.problem">{{ row.problem }}</span>
        }
      </div>
    } @empty {
      <p class="muted">No workspace matches "{{ find() }}".</p>
    }
    @if (hidden() > 0) {
      <button type="button" class="secondary more" (click)="all.set(true)">
        Show {{ hidden() }} more
      </button>
    }
  `,
  styles: `
    :host {
      display: grid;
      gap: 2px;
    }
    .row {
      position: relative;
      display: grid;
      grid-template-columns: auto minmax(0, 1fr) auto 7.5rem;
      align-items: center;
      column-gap: 0.75rem;
      min-height: 2.1rem;
      padding: 0.2rem 1rem;
      background: var(--color-surface-alt);
    }
    .row:hover {
      background: var(--color-lift);
    }
    .row.broken {
      box-shadow: inset 3px 0 var(--color-error);
    }
    .name {
      font-weight: 600;
      color: var(--color-text);
    }
    /* The whole row opens the workspace. The address sits above it and stays its own link. */
    .name::after {
      content: "";
      position: absolute;
      inset: 0;
    }
    .name:hover {
      text-decoration: none;
    }
    .name:focus-visible {
      outline: none;
    }
    .name:focus-visible::after {
      outline: 2px solid var(--color-text);
      outline-offset: -2px;
    }
    .host {
      position: relative;
      z-index: 1;
      grid-column: 2;
      justify-self: start;
      margin-left: -0.75rem;
      padding: 0.25rem 0.75rem;
      color: var(--color-text-muted);
    }
    .host:hover {
      color: var(--color-text);
      text-decoration: none;
    }
    .kinds {
      grid-column: 3;
      display: flex;
      gap: 0.75rem;
      font-size: 0.875rem;
      color: var(--color-text-muted);
    }
    .kinds span {
      display: inline-flex;
      align-items: center;
      gap: 0.25rem;
    }
    .when {
      grid-column: 4;
      text-align: right;
      font-size: 0.875rem;
      white-space: nowrap;
      color: var(--color-text-muted);
    }
    .broken .when {
      color: #fff;
      font-weight: 600;
    }
    .problem {
      grid-column: 1 / -1;
      overflow: hidden;
      text-overflow: ellipsis;
      white-space: nowrap;
      font-size: 0.875rem;
    }
    .more {
      justify-self: center;
      min-height: 2rem;
      margin-top: 0.5rem;
      padding: 0 1rem;
    }
    @media (max-width: 767px) {
      .row {
        grid-template-columns: auto minmax(0, 1fr) auto;
        min-height: 2.75rem;
        padding: 0.6rem 0.75rem;
      }
      .problem {
        grid-row: 2;
        white-space: normal;
      }
      .kinds {
        display: none;
      }
      .when {
        grid-column: 3;
        grid-row: 1;
      }
    }
  `,
})
export class WorkspaceList implements OnInit, OnDestroy {
  readonly workspaces = input.required<Workspace[]>()
  readonly find = input("")
  // Rows shown before "Show more". 0 shows every row.
  readonly limit = input(0)
  readonly showProblems = input(false)

  private readonly sse = inject(SseService)
  private sub?: Subscription
  private flush?: ReturnType<typeof setTimeout>
  private clock?: ReturnType<typeof setInterval>
  private readonly live = new Map<string, ResourceStatus>()
  private readonly statuses = signal<ResourceStatus[]>([])
  private readonly now = signal(Date.now())
  protected readonly all = signal(false)

  private readonly matches = computed(() => {
    const find = this.find().trim().toLowerCase()
    return workspaceRows(
      this.workspaces(),
      this.statuses(),
      this.now(),
      this.showProblems(),
    ).filter((row) => `${row.name} ${row.host ?? ""}`.toLowerCase().includes(find))
  })
  protected readonly shown = computed(() =>
    this.limit() && !this.all() && !this.find()
      ? this.matches().slice(0, this.limit())
      : this.matches(),
  )
  protected readonly hidden = computed(() => this.matches().length - this.shown().length)

  ngOnInit() {
    this.sub = this.sse.watchStatus(`${environment.apiUrl}/status/watch`).subscribe({
      next: (s) => {
        this.live.set(`${s.workspace}/${s.kind}/${s.name}`, s)
        // The first statuses arrive in one burst. Drawing them together keeps rows from jumping.
        this.flush ??= setTimeout(() => {
          this.flush = undefined
          this.statuses.set([...this.live.values()])
        }, 100)
      },
      error: () => {},
    })
    this.clock = setInterval(() => this.now.set(Date.now()), 30_000)
  }

  ngOnDestroy() {
    this.sub?.unsubscribe()
    clearTimeout(this.flush)
    clearInterval(this.clock)
  }

  protected ago = (then: number) => timeAgo(then, this.now())

  protected label(kind: ResourceKind, count: number) {
    const name = RESOURCE_KIND_LABELS[kind] ?? kind
    return count > 1 ? `${count} × ${name}` : name
  }
}

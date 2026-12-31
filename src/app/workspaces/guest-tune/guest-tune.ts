import {
  ChangeDetectionStrategy,
  Component,
  computed,
  inject,
  input,
  linkedSignal,
  signal,
} from "@angular/core"
import { firstValueFrom } from "rxjs"
import { httpErrorMessage } from "../../core/http-error"
import { Resource, ResourceKind } from "../../core/models/workspace.model"
import { WorkspaceService } from "../../core/services/workspace.service"
import {
  ApiSettings,
  MAX_COPIES,
  STORE_SWITCH,
  apiSettings,
  changedSettings,
  nextIdea,
} from "./api-change"

// What a guest can change on their running API, in the panel beside the map.
// A store's own box shows only that store's button.
@Component({
  selector: "app-guest-tune",
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <h3>Change it while it runs</h3>
    @if (kind() === "Api") {
      @if (idea() || inFlight()) {
        <p class="idea">{{ idea() ? idea()?.text + " now." : "" }}</p>
      }
      <div class="row">
        <span id="tune-copies">Copies</span>
        <div class="choices" role="group" aria-labelledby="tune-copies">
          @for (n of copies; track n) {
            <button
              type="button"
              [class.sandbox-btn]="idea()?.value === n && draft().replicas !== n"
              [attr.aria-pressed]="draft().replicas === n"
              (click)="set('replicas', n)"
            >
              {{ n }}
            </button>
          }
        </div>
      </div>
    }
    @for (s of shown(); track s.key) {
      <div class="row">
        <span>{{ s.label }}</span>
        <div class="choices">
          <button
            type="button"
            [class.sandbox-btn]="idea()?.key === s.key && draft()[s.key] === current()[s.key]"
            [attr.aria-label]="(current()[s.key] ? 'Remove: ' : 'Add it: ') + s.label"
            [attr.aria-pressed]="draft()[s.key] !== current()[s.key]"
            (click)="set(s.key, !draft()[s.key])"
          >
            {{ current()[s.key] ? "Remove" : "Add it" }}
          </button>
        </div>
      </div>
    }
    @if (kind() === "Sql") {
      <div class="row">
        <span id="tune-cloud">Runs in</span>
        <div class="choices" role="group" aria-labelledby="tune-cloud">
          <button type="button" aria-pressed="true">Private cloud</button>
          <button type="button" aria-pressed="false" aria-describedby="tune-cloud-why" disabled>
            Public cloud
          </button>
        </div>
      </div>
      <p id="tune-cloud-why" class="more">
        Public cloud would still be building when your 10 minutes ran out.
      </p>
    } @else if (kind() === "NoSql" || kind() === "ObjectStorage") {
      <div class="row">
        <span>Runs in</span>
        <span>Public cloud</span>
      </div>
    }
    <button type="button" class="apply" [disabled]="!changed() || saving()" (click)="apply()">
      {{ saving() ? "Shipping…" : "Ship it" }}
    </button>
    @if (error()) {
      <p class="field-error" role="alert">{{ error() }}</p>
    }
    @if (kind() === "Api") {
      <p class="more">A real workspace can have many of each.</p>
    }
  `,
  styles: [
    `
      :host {
        display: grid;
        gap: 0.9rem;
        padding: 1.25rem 1.5rem;
        border-top: 1px solid var(--color-border);
      }
      h3 {
        font-size: 1.15rem;
      }
      /* Keeps its line while empty, so the buttons below stay put. */
      .idea {
        min-height: 1lh;
        margin: -0.6rem 0 0;
      }
      .more {
        margin: 0;
        color: var(--color-text-muted);
      }
      .row {
        display: flex;
        align-items: center;
        justify-content: space-between;
      }
      .choices {
        display: flex;
        gap: 0.4rem;
      }
      .choices button {
        justify-content: center;
        min-width: 3.25rem;
        min-height: 3rem;
        border-color: var(--color-border);
        background-color: var(--color-bg);
        color: var(--color-text);
      }
      /* The suggested choice looks like the demo button until it is picked. Then Ship it stands out. */
      .choices .sandbox-btn {
        padding: 0 1.4rem;
        border-color: transparent;
        background-color: var(--color-accent);
        color: var(--color-on-accent);
      }
      .choices button[aria-pressed="true"] {
        border-color: var(--color-text);
        background: var(--color-text);
        color: var(--color-on-accent);
      }
      .apply {
        justify-content: center;
        min-height: 3rem;
        font-size: 1rem;
      }
      /* Blue only once there is a change to ship. */
      .apply:disabled {
        border-color: var(--color-border);
        background: transparent;
        color: var(--color-text-muted);
        opacity: 1;
      }
    `,
  ],
})
export class GuestTune {
  readonly workspace = input.required<string>()
  // The API that changes, whichever box is open.
  readonly api = input.required<Resource>()
  readonly kind = input.required<ResourceKind>()
  // The last change is still reaching the pods.
  readonly rolling = input(false)
  // A function, because an output goes silent when the guest closes the panel mid-save.
  readonly applied =
    input.required<(change: { from: ApiSettings; to: ApiSettings }) => Promise<void>>()

  private readonly workspaceService = inject(WorkspaceService)

  protected readonly copies = Array.from({ length: MAX_COPIES }, (_, i) => i + 1)
  private readonly switches = [
    { key: "withSql", label: "SQL database" },
    { key: "withCache", label: "Cache" },
    { key: "withNoSql", label: "NoSQL database" },
    { key: "withStorage", label: "Object storage" },
  ] as const
  protected readonly shown = computed(() => {
    const only = STORE_SWITCH[this.kind()]
    return only ? this.switches.filter((s) => s.key === only) : this.switches
  })

  protected readonly current = computed(() => apiSettings(this.api().spec))
  protected readonly inFlight = computed(() => this.saving() || this.rolling())
  // Waits for the last change to finish, so the guest watches it land first.
  protected readonly idea = computed(() => (this.inFlight() ? null : nextIdea(this.current())))
  protected readonly draft = linkedSignal(() => this.current())
  protected readonly changed = computed(
    () => changedSettings(this.current(), this.draft()).length > 0,
  )
  protected readonly saving = signal(false)
  protected readonly error = signal("")

  protected set<K extends keyof ApiSettings>(key: K, value: ApiSettings[K]) {
    this.draft.update((d) => ({ ...d, [key]: value }))
  }

  protected async apply() {
    const from = this.current()
    const to = this.draft()
    this.saving.set(true)
    this.error.set("")
    try {
      await firstValueFrom(
        this.workspaceService.patchGuestApi(this.workspace(), this.api().name, to),
      )
      // The button stays off until the new settings are in, so nothing ships twice.
      await this.applied()({ from, to })
    } catch (err: unknown) {
      this.error.set(httpErrorMessage(err, "Could not save the change."))
    } finally {
      this.saving.set(false)
    }
  }
}

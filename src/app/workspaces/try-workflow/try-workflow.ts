import { Component, computed, DestroyRef, inject, input, signal } from "@angular/core"
import { ResourceStatus } from "../../core/models/workspace.model"

interface Step {
  name: string
  status: string
  worker: string
}

interface OrderView {
  workflow: { steps: Step[]; handoffs: number; done: boolean }
  plain: { worker: string; steps: string[]; stuck: boolean }
  payments: { attempts: number; charges: number; plainCharged: boolean }
  events: { time: string; text: string }[] | null
}

// A step the workflow moved after its worker died. Pod names.
interface Move {
  step: string
  from: string
  to: string
}

const STEP_NAMES = ["Charge", "Pack", "Ship", "Email"]

// Polling stops once both copies have settled, or after this long.
const MAX_POLL_MS = 2 * 60 * 1000

@Component({
  selector: "app-try-workflow",
  template: `
    <section class="stage" [class.idle]="!started()" [class]="mood()">
      <h2 aria-live="polite">{{ headline() }}</h2>
      @if (!started()) {
        <p class="lead">
          Now crash it. Your order API runs as two copies, and Temporal keeps the order safe.
        </p>
      } @else {
        <div class="lanes">
          @for (lane of lanes(); track lane.name) {
            <div class="lane" [class]="lane.result">
              <h3>{{ lane.name }}</h3>
              <ol>
                @for (step of lane.steps; track $index) {
                  <li [class]="step"><span class="bar"></span>{{ stepNames[$index] }}</li>
                }
              </ol>
              <p class="verdict">{{ lane.verdict }}</p>
            </div>
          }
        </div>
      }
      <!-- One button, in one place. The crash needs a second worker, so a rerun waits for the restart. -->
      @if (!started() || finished()) {
        <button (click)="placeOrder()" [disabled]="busy() || !!restarting()">
          @if (restarting(); as w) {
            {{ w.label }} is restarting…
          } @else {
            {{ finished() ? "Run it again" : "Run the demo" }}
          }
        </button>
      }
      @if (error()) {
        <p class="error">{{ error() }}</p>
      }
      @if (finished() && order()?.events?.length) {
        <details>
          <summary>See Temporal's own record of it</summary>
          <ol>
            @for (e of order()!.events; track $index) {
              <li>
                <time>{{ e.time.slice(11, 19) }}</time> {{ eventText(e.text) }}
              </li>
            }
          </ol>
        </details>
      }
    </section>
  `,
  styleUrl: "../demo-stage.css",
  styles: [
    `
      .stage.down {
        background: #b91c1c;
        animation: jolt 0.45s ease-out;
      }
      .lanes {
        display: grid;
        grid-template-columns: repeat(2, minmax(0, 1fr));
        gap: 1rem;
        width: 100%;
      }
      .lane {
        padding: 1.5rem;
        border-radius: 18px;
        background: var(--color-bg);
        text-align: left;
        transition: opacity 0.7s ease;
      }
      .lane.lost {
        opacity: 0.75;
      }
      .lane h3 {
        margin: 0 0 1rem;
        font-size: 1rem;
      }
      .lane ol {
        display: grid;
        grid-template-columns: repeat(4, minmax(0, 1fr));
        gap: 0.4rem;
        margin: 0;
        padding: 0;
        list-style: none;
        font-size: 0.85rem;
      }
      .bar {
        display: block;
        height: 10px;
        margin-bottom: 0.4rem;
        border-radius: 5px;
        background: rgba(255, 255, 255, 0.22);
        overflow: hidden;
      }
      .bar::after {
        content: "";
        display: block;
        height: 100%;
        width: 0;
        border-radius: 5px;
        background: var(--color-accent);
      }
      .done .bar::after {
        width: 100%;
      }
      /* A step works for 4 seconds, so the bar fills over the same time. */
      .running .bar::after {
        width: 100%;
        animation: fill 4s linear;
      }
      .stuck .bar::after,
      .interrupted .bar::after {
        width: 40%;
        background: #f87171;
      }
      .verdict {
        min-height: 1.3em;
        margin: 1.25rem 0 0;
        font-size: 1.35rem;
        font-weight: 700;
        line-height: 1.3;
      }
      details {
        font-size: 0.9rem;
      }
      summary {
        cursor: pointer;
      }
      details ol {
        margin: 0.75rem 0 0;
        padding: 0;
        list-style: none;
        text-align: left;
      }
      time {
        opacity: 0.75;
        font-variant-numeric: tabular-nums;
      }
      @keyframes fill {
        from {
          width: 0;
        }
      }
      @keyframes jolt {
        20% {
          transform: translateX(-10px);
        }
        45% {
          transform: translateX(8px);
        }
        70% {
          transform: translateX(-4px);
        }
      }
      @media (max-width: 600px) {
        .lanes {
          grid-template-columns: minmax(0, 1fr);
        }
        .lane {
          padding: 1rem;
        }
      }
      @media (prefers-reduced-motion: reduce) {
        .stage.down,
        .running .bar::after {
          animation: none;
        }
      }
    `,
  ],
})
export class TryWorkflow {
  // The Api's public host, such as cosmic-taco-api.mattjarrett.dev.
  readonly host = input.required<string>()
  // Pod names start with this, so the panel can find the workers in the pod stream.
  readonly apiName = input.required<string>()
  // Build click to live, such as 1m 31s.
  readonly elapsed = input<string | null>(null)
  readonly podStatusMap = input.required<Partial<Record<string, ResourceStatus>>>()

  protected readonly stepNames = STEP_NAMES
  protected readonly order = signal<OrderView | null>(null)
  protected readonly error = signal<string | null>(null)
  protected readonly busy = signal(false)
  protected readonly started = signal(false)
  private readonly unpluggedLabel = signal("")
  private readonly unplugged = signal(false)
  private unplugging = false
  // The server keeps only each step's last worker, so the page remembers the earlier one.
  private readonly moves = signal<Move[]>([])

  private orderId = ""
  private pollTimer: ReturnType<typeof setInterval> | null = null
  private pollStarted = 0

  // Pods this page has seen Ready. A rollout replaces pods that never got there,
  // and those are left out, so only real workers get a card.
  private readonly seenReady = new Set<string>()

  protected readonly workers = computed(() =>
    Object.values(this.podStatusMap())
      .filter((p): p is ResourceStatus => !!p && p.name.startsWith(this.apiName() + "-"))
      .filter((p) => {
        if (p.ready) this.seenReady.add(p.name)
        return this.seenReady.has(p.name)
      })
      .sort((a, b) => a.name.localeCompare(b.name))
      .map((p, i) => ({
        pod: p.name,
        label: `Copy ${i + 1}`,
        online: p.ready,
      })),
  )

  protected readonly busyPod = computed(
    () => this.order()?.workflow.steps.find((s) => s.status === "running")?.worker ?? "",
  )

  protected readonly restarting = computed(() => this.workers().find((w) => !w.online))

  // Both workers online, so the order has somewhere to go.
  private readonly canUnplug = computed(
    () =>
      !!this.busyPod() && this.workers().filter((w) => w.online).length >= 2 && !this.unplugged(),
  )

  protected readonly finished = computed(() => !!this.order()?.workflow.done)

  private readonly crashed = computed(
    () => this.unplugged() || (this.order()?.workflow.handoffs ?? 0) > 0,
  )
  // Another worker, or the same one after its restart, has the order again.
  private readonly recovered = computed(() => {
    const w = this.order()?.workflow
    return !!w && w.handoffs > 0 && w.steps.some((s) => s.status === "running")
  })

  // The background colour of the whole panel.
  protected readonly mood = computed(() => {
    if (!this.crashed()) return ""
    if (this.finished()) return "won"
    return this.recovered() ? "" : "down"
  })

  protected readonly headline = computed(() => {
    if (!this.started()) {
      const time = this.elapsed()
      return time ? `Your app went live in ${time}.` : "Your app is live."
    }
    const o = this.order()
    if (!o) return "Placing the order…"
    if (this.finished()) {
      return this.crashed()
        ? "Your API crashed. Temporal handled it."
        : "The crash missed. Try again."
    }
    if (this.recovered()) {
      const to = this.moves()[0]?.to
      return to
        ? `Temporal moved the order to ${this.labelOf(to).toLowerCase()}.`
        : "Temporal picked it back up."
    }
    if (this.crashed()) return `${this.unpluggedLabel() || "One copy"} of your API just crashed.`
    return o.payments.plainCharged && this.canUnplug()
      ? "Card charged. Crashing your API…"
      : "Order placed."
  })

  // The same order, run both ways.
  protected readonly lanes = computed(() => {
    const o = this.order()
    const waiting = STEP_NAMES.map(() => "waiting")
    const plain = o?.plain.steps ?? waiting
    const temporal = o?.workflow.steps.map((s) => s.status) ?? waiting
    const plainDone = plain.at(-1) === "done"
    // Both copies start on the same worker, so losing it ends the one held in memory.
    const lost = !!o && !plainDone && (o.plain.stuck || o.workflow.handoffs > 0)
    // Between the crash and the recovery, neither copy is moving.
    const stopped = this.mood() === "down"
    const freeze = (steps: string[]) => steps.map((s) => (s === "running" ? "stuck" : s))
    const on = (pod?: string) =>
      pod && this.labelOf(pod) ? `Running on ${this.labelOf(pod).toLowerCase()}` : ""
    const running = o?.workflow.steps.find((s) => s.status === "running")
    return [
      {
        name: "Without Temporal",
        steps: lost || stopped ? freeze(plain) : plain,
        result: lost ? "lost" : "",
        verdict: lost
          ? o.payments.plainCharged
            ? "Charged. Never shipped."
            : "Never finished."
          : plainDone
            ? "Finished."
            : stopped
              ? "Stopped."
              : on(o?.plain.worker),
      },
      {
        name: "With Temporal",
        steps: stopped ? freeze(temporal) : temporal,
        result: "",
        verdict: o?.workflow.done
          ? o.payments.charges === 1
            ? "Shipped. Charged once."
            : "Shipped."
          : stopped
            ? "Stopped."
            : on(running?.worker),
      },
    ]
  })

  constructor() {
    inject(DestroyRef).onDestroy(() => this.stopPolling())
  }

  protected labelOf(pod: string): string {
    return this.workers().find((w) => w.pod === pod)?.label ?? ""
  }

  private moveOf(step: string): Move | undefined {
    return this.moves().find((m) => m.step === step)
  }

  // History lines name pods. Show the same worker letters as the cards.
  protected eventText(text: string): string {
    return this.workers().reduce((t, w) => t.replaceAll(w.pod, w.label), text)
  }

  async placeOrder(): Promise<void> {
    this.error.set(null)
    this.busy.set(true)
    try {
      const res = await fetch(`https://${this.host()}/orders`, { method: "POST" })
      if (!res.ok) throw new Error(await res.text())
      const { id } = (await res.json()) as { id: string }
      this.orderId = id
      this.order.set(null)
      this.moves.set([])
      this.unplugged.set(false)
      this.started.set(true)
      this.startPolling()
    } catch (e) {
      this.error.set(`Could not start the demo. ${e instanceof Error ? e.message : ""}`.trim())
    } finally {
      this.busy.set(false)
    }
  }

  // Crashes the worker once the card is charged, so the copy without Temporal has something to lose.
  // A miss, such as a step that just finished, is tried again on the next poll.
  private async crashWhenReady(o: OrderView): Promise<void> {
    const running = o.workflow.steps.find((s) => s.status === "running")
    if (!running || running.name === "charge" || !o.payments.plainCharged) return
    if (this.unplugging || !this.canUnplug()) return
    this.unplugging = true
    const id = this.orderId
    const res = await fetch(`https://${this.host()}/orders/${id}/unplug`, {
      method: "POST",
    }).catch(() => null)
    this.unplugging = false
    if (!res?.ok || id !== this.orderId) return
    this.unpluggedLabel.set(this.labelOf(running.worker))
    this.unplugged.set(true)
  }

  // A step whose worker changed between polls was moved by the workflow.
  private recordMoves(prev: OrderView | null, next: OrderView): void {
    if (!prev) return
    for (const step of next.workflow.steps) {
      const before = prev.workflow.steps.find((s) => s.name === step.name)
      if (
        before?.worker &&
        step.worker &&
        before.worker !== step.worker &&
        !this.moveOf(step.name)
      ) {
        this.moves.update((m) => [...m, { step: step.name, from: before.worker, to: step.worker }])
      }
    }
  }

  private startPolling(): void {
    this.stopPolling()
    this.pollStarted = Date.now()
    const tick = async () => {
      const res = await fetch(`https://${this.host()}/orders/${this.orderId}`, {
        cache: "no-store",
      }).catch(() => null)
      if (res?.ok) {
        const o = (await res.json()) as OrderView
        this.recordMoves(this.order(), o)
        this.order.set(o)
        void this.crashWhenReady(o)
        const plainSettled = o.plain.stuck || o.plain.steps.at(-1) === "done"
        if (o.workflow.done && plainSettled) this.stopPolling()
      }
      if (Date.now() - this.pollStarted > MAX_POLL_MS) this.stopPolling()
    }
    void tick()
    this.pollTimer = setInterval(tick, 1000)
  }

  private stopPolling(): void {
    if (this.pollTimer) clearInterval(this.pollTimer)
    this.pollTimer = null
  }
}

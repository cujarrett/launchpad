import { Component, computed, DestroyRef, inject, input, signal } from "@angular/core"
import { toSignal } from "@angular/core/rxjs-interop"
import { catchError, of } from "rxjs"
import { WorkspaceService } from "../../core/services/workspace.service"

interface Integration {
  name: string
  status: string
  detail?: string
}

interface Store {
  key: string
  name: string
  ok: boolean
  ms: number | null
}

// demo-api's names, in the general words the rest of Launchpad uses.
const NAMES: Record<string, string> = {
  "SQL Database": "SQL",
  "NoSQL Database": "NoSQL",
  "Object Storage": "Object storage",
}

// The same pace as the guest's own page.
const REFRESH_MS = 5000

// Two minutes of readings.
const POINTS = 24

const COUNT = ["No", "One", "Two", "Three", "Four", "Five", "Six"]

// demo-api ends each detail with its round-trip time, such as "(9ms)".
function toStore(i: Integration): Store {
  const ms = /\((\d+)ms\)\s*$/.exec(i.detail ?? "")
  return {
    key: i.name,
    name: NAMES[i.name] ?? i.name,
    ok: i.status === "ok",
    ms: ms ? Number(ms[1]) : null,
  }
}

// Puts the platform's usual time across the middle of a 100 by 40 box.
// Slower readings go above it and faster ones below.
function trend(readings: number[], usual: number | undefined) {
  const middle = usual ?? readings.reduce((sum, ms) => sum + ms, 0) / readings.length
  // Swings under a quarter of the usual time stay small, so noise does not look like news.
  const spread = Math.max(1, middle / 4, ...readings.map((ms) => Math.abs(ms - middle)))
  const y = (ms: number) => (20 - ((ms - middle) / spread) * 18).toFixed(1)
  const points = readings.map(
    (ms, i) => `${((i / Math.max(1, readings.length - 1)) * 100).toFixed(1)} ${y(ms)}`,
  )
  // Drawing the first point twice shows a single reading as a dot.
  return {
    line: `M${[points[0], ...points].join("L")}`,
    usual: usual === undefined ? null : `M0 ${y(usual)}H100`,
  }
}

@Component({
  selector: "app-try-app",
  template: `
    <section class="stage" [class.idle]="!started()" [class.won]="won()">
      <h2>{{ headline() }}</h2>
      <div class="say">
        <p class="lead" aria-live="polite">{{ lead() }}</p>
        <!-- The app opens in its own tab, and its live numbers start here. -->
        <a
          class="button"
          [href]="'https://' + appHost()"
          target="_blank"
          rel="noopener noreferrer"
          (click)="started() || run()"
          >Open the app you just built ↗</a
        >
      </div>
      @if (stores(); as list) {
        <ul>
          @for (s of list; track s.key) {
            <li class="type-data">
              <div class="reading">
                {{ s.name }}
                <strong>{{ s.ok ? (s.ms === null ? "OK" : s.ms + " ms") : "Starting…" }}</strong>
              </div>
              @if (trends()[s.key]; as t) {
                <svg viewBox="0 0 100 40" preserveAspectRatio="none" aria-hidden="true">
                  @if (t.usual) {
                    <path class="usual" [attr.d]="t.usual" />
                  }
                  <path [attr.d]="t.line" />
                </svg>
              }
              @if (versus(s); as text) {
                <small>
                  <span>Platform {{ usual()[s.key] }} ms</span>
                  <span>{{ text }}</span>
                </small>
              }
            </li>
          }
        </ul>
      }
    </section>
  `,
  styleUrl: "../demo-stage.css",
  styles: [
    `
      .say {
        display: flex;
        flex-direction: column;
        align-items: center;
        gap: 0.9rem;
      }
      /* Once the numbers are in, they lead, and the button sits beside the text. */
      .stage:not(.idle) {
        gap: 0.7rem;
        padding-block: 1rem;
      }
      .stage:not(.idle) h2 {
        max-width: none;
        font-size: clamp(2.1rem, 6vw, 3.25rem);
      }
      .stage:not(.idle) .say {
        flex-flow: row wrap;
        justify-content: center;
        gap: 0.5rem 1.25rem;
      }
      .stage:not(.idle) .button {
        min-height: 2.5rem;
        padding: 0 1.25rem;
        font-size: 1rem;
      }
      ul {
        display: grid;
        grid-template-columns: repeat(auto-fit, minmax(9rem, 1fr));
        gap: 1rem;
        width: 100%;
        margin: 0;
        padding: 0;
        list-style: none;
      }
      li {
        padding: 0.7rem 1.1rem;
        border-radius: 18px;
        background: var(--tile);
        font-weight: 600;
        text-align: left;
        animation: rise 0.45s ease-out backwards;
      }
      li:nth-child(2) {
        animation-delay: 0.08s;
      }
      li:nth-child(3) {
        animation-delay: 0.16s;
      }
      li:nth-child(4) {
        animation-delay: 0.24s;
      }
      .reading {
        display: flex;
        flex-wrap: wrap;
        align-items: baseline;
        justify-content: space-between;
        column-gap: 0.5rem;
      }
      strong {
        color: var(--color-accent);
        font-size: 1.7rem;
        line-height: 1.2;
        letter-spacing: -0.02em;
        font-variant-numeric: tabular-nums;
        white-space: nowrap;
      }
      svg {
        display: block;
        width: 100%;
        height: 1.75rem;
        margin-top: 0.3rem;
        overflow: visible;
      }
      path {
        fill: none;
        stroke: var(--color-accent);
        stroke-width: 3;
        stroke-linecap: round;
        stroke-linejoin: round;
        vector-effect: non-scaling-stroke;
      }
      .usual {
        stroke: var(--color-text-muted);
        stroke-width: 2;
        stroke-dasharray: 2 6;
      }
      small {
        display: flex;
        flex-wrap: wrap;
        justify-content: space-between;
        margin-top: 0.3rem;
        font-size: 0.85rem;
      }
      @keyframes rise {
        from {
          opacity: 0;
          transform: translateY(16px);
        }
      }
      @media (max-width: 600px) {
        ul {
          grid-template-columns: repeat(2, minmax(0, 1fr));
          gap: 0.6rem;
        }
        li {
          padding: 1rem;
        }
        strong {
          font-size: 1.5rem;
        }
      }
      @media (prefers-reduced-motion: reduce) {
        li {
          animation: none;
        }
      }
    `,
  ],
})
export class TryApp {
  // The guest's own website, such as demo2.mattjarrett.dev.
  readonly appHost = input.required<string>()
  // Its API. One GET makes a real write and read in every data store.
  readonly apiHost = input.required<string>()

  // Build click to live, such as 31s.
  readonly elapsed = input<string | null>(null)

  protected readonly stores = signal<Store[] | null>(null)
  protected readonly started = signal(false)
  private readonly failed = signal(false)
  private readonly readings = signal<Record<string, number[]>>({})

  // The median over every recent sandbox. Tiles leave it out until it loads.
  protected readonly usual = toSignal(
    inject(WorkspaceService)
      .getGuestBaseline()
      .pipe(catchError(() => of<Record<string, number>>({}))),
    { initialValue: {} as Record<string, number> },
  )

  protected versus(s: Store): string | null {
    const usual = this.usual()[s.key]
    if (usual === undefined || s.ms === null) return null
    const gap = s.ms - usual
    if (gap === 0) return "Same speed"
    return gap > 0 ? `▲ ${gap} ms slower` : `▼ ${-gap} ms faster`
  }

  protected readonly trends = computed(() =>
    Object.fromEntries(
      Object.entries(this.readings()).map(([key, ms]) => [key, trend(ms, this.usual()[key])]),
    ),
  )

  protected readonly won = computed(() => {
    const list = this.stores()
    return !!list?.length && list.every((s) => s.ok)
  })

  protected readonly headline = computed(() => {
    const time = this.elapsed()
    return time ? `Your app went live in ${time}.` : "Your app is live."
  })

  protected readonly lead = computed(() => {
    if (!this.started()) {
      return "A website, an API and every kind of data store. All real, all yours."
    }
    if (this.failed()) return "No answer yet. Trying again…"
    const list = this.stores()
    if (!list) return "Writing to every data store…"
    if (!this.won()) return "Almost ready. Trying again…"
    // The API calls them all at once, so the slowest one is the whole wait.
    const slowest = Math.max(...list.map((s) => s.ms ?? 0))
    const stores = `${COUNT[list.length] ?? list.length} data ${list.length === 1 ? "store" : "stores"}.`
    return `${stores} Written and read back${slowest ? ` in ${slowest} ms` : ""}.`
  })

  private timer?: ReturnType<typeof setTimeout>
  private destroyed = false

  constructor() {
    inject(DestroyRef).onDestroy(() => {
      this.destroyed = true
      clearTimeout(this.timer)
    })
  }

  // One press starts it. After that the numbers keep themselves fresh.
  async run(): Promise<void> {
    this.started.set(true)
    try {
      const res = await fetch(`https://${this.apiHost()}/`, { cache: "no-store" })
      if (!res.ok) throw new Error(`HTTP ${res.status}`)
      const { integrations } = (await res.json()) as { integrations: Integration[] }
      const stores = integrations.map(toStore)
      this.stores.set(stores)
      this.readings.update((past) => {
        const next = { ...past }
        for (const s of stores) {
          if (s.ok && s.ms !== null) next[s.key] = [...(past[s.key] ?? []), s.ms].slice(-POINTS)
        }
        return next
      })
      this.failed.set(false)
    } catch {
      this.stores.set(null)
      this.failed.set(true)
    }
    if (!this.destroyed) this.timer = setTimeout(() => void this.run(), REFRESH_MS)
  }
}

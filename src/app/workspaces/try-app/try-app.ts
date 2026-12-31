import { ChangeDetectionStrategy, Component, computed, input, output } from "@angular/core"

export const APP_TAB = "launchpad-app"

export interface News {
  title: string
  text: string
  done: boolean
}

@Component({
  selector: "app-try-app",
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <section class="stage idle">
      <div role="status">
        <h2>{{ news()?.title ?? headline() }}</h2>
        <p class="lead">
          {{
            news()?.text ??
              "It started with every connection and credential already in place. You clicked once."
          }}
        </p>
      </div>
      <!-- One named tab, so a second click brings the same app back. -->
      <a
        class="button"
        [class.quiet]="news()?.done === false"
        [href]="'https://' + appHost()"
        [target]="appTab"
        (click)="opened.emit()"
        >{{ news()?.done ? "See it in your app" : "Open the app you just built" }} ↗</a
      >
    </section>
  `,
  styleUrl: "../demo-stage.css",
  styles: `
    /* It takes over from the build headline, in the same space and with no panel. */
    .stage {
      min-height: 14rem;
      padding-block: 0;
      border-color: transparent;
      background: none;
      animation: none;
      font-variant-numeric: tabular-nums;
    }
    /* This button steps back while a change rolls out, and while an open settings panel
       has the next thing to click. */
    .button.quiet,
    :host-context(.with-panel) .button {
      box-shadow: inset 0 0 0 1px var(--color-border);
      background: transparent;
      color: var(--color-text);
    }
    /* Room for a third line of text on a phone. */
    @media (max-width: 600px) {
      .stage {
        min-height: 16rem;
      }
    }
    h2 {
      font-size: clamp(1.7rem, 5vw, 2.9rem);
    }
    .lead {
      margin: 0.6rem 0 0;
    }
  `,
})
export class TryApp {
  protected readonly appTab = APP_TAB
  // The latest change to the app, as it rolls out and once it is live.
  readonly news = input<News | null>(null)

  readonly opened = output<void>()

  // The guest's own website, such as cosmic-taco.mattjarrett.dev.
  readonly appHost = input.required<string>()

  // Build click to live, such as 31s.
  readonly elapsed = input<string | null>(null)

  protected readonly headline = computed(() => {
    const time = this.elapsed()
    return time ? `Your app went live in ${time}.` : "Your app is live."
  })
}

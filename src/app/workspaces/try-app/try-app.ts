import { ChangeDetectionStrategy, Component, computed, input } from "@angular/core"

@Component({
  selector: "app-try-app",
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <section class="stage idle">
      <h2>{{ headline() }}</h2>
      <p class="lead">A website, an API and every kind of data store. All real, all yours.</p>
      <a class="button" [href]="'https://' + appHost()" target="_blank" rel="noopener noreferrer"
        >Open the app you just built ↗</a
      >
    </section>
  `,
  styleUrl: "../demo-stage.css",
})
export class TryApp {
  // The guest's own website, such as cosmic-taco.mattjarrett.dev.
  readonly appHost = input.required<string>()

  // Build click to live, such as 31s.
  readonly elapsed = input<string | null>(null)

  protected readonly headline = computed(() => {
    const time = this.elapsed()
    return time ? `Your app went live in ${time}.` : "Your app is live."
  })
}

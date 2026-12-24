import { ChangeDetectionStrategy, Component, input, output } from "@angular/core"
import { FieldDef } from "../../core/models/field.model"

type Entry = Record<string, unknown>

// Edits a list of small objects, such as the hosts an app calls.
// Each entry shows the settings it has, and a button for each one it could have.
@Component({
  selector: "app-entry-list",
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    @for (entry of value(); track $index; let i = $index) {
      <div class="entry" [class.single]="single()">
        @for (f of fields(); track f.key) {
          @if (f.key in entry) {
            <div class="setting" [class.wide]="f.children">
              <span class="head">
                {{ f.label }}
                @if (!f.required) {
                  <button
                    type="button"
                    class="btn-remove-conn"
                    [attr.aria-label]="'Remove ' + f.label"
                    (click)="set(i, f.key, undefined)"
                  >
                    ×
                  </button>
                }
              </span>
              @if (f.children; as children) {
                <app-entry-list
                  [fields]="children"
                  [single]="f.kind === 'sub-object'"
                  [value]="list(entry[f.key])"
                  (changed)="set(i, f.key, f.kind === 'sub-object' ? $event[0] : $event)"
                />
              } @else if (f.enum) {
                <select
                  [attr.aria-label]="f.label"
                  (change)="set(i, f.key, $any($event.target).value)"
                >
                  @for (option of f.enum; track option) {
                    <option [value]="option" [selected]="option === entry[f.key]">
                      {{ option }}
                    </option>
                  }
                </select>
              } @else {
                <input
                  [type]="f.kind === 'number' ? 'number' : 'text'"
                  [attr.aria-label]="f.label"
                  [class.invalid]="!settingValid(f, entry[f.key])"
                  [value]="entry[f.key]"
                  (input)="setText(i, f, $any($event.target).value)"
                />
              }
            </div>
          }
        }
        <div class="more">
          @for (f of offered(entry); track f.key) {
            <button type="button" class="secondary-sm" (click)="set(i, f.key, blank(f))">
              + {{ f.label }}
            </button>
          }
          @if (!single()) {
            <button type="button" class="secondary-sm remove" (click)="remove(i)">Remove</button>
          }
        </div>
      </div>
    }
    @if (!single()) {
      <button type="button" class="secondary-sm" (click)="add()">+ Add</button>
    }
  `,
  styles: `
    :host {
      display: grid;
      gap: 0.5rem;
      justify-items: start;
    }
    .entry {
      display: flex;
      flex-wrap: wrap;
      gap: 0.5rem 0.75rem;
      width: 100%;
      padding: 0.6rem;
      border: 1px solid var(--color-border);
      border-radius: var(--radius-sm);
    }
    .entry.single {
      padding: 0;
      border: 0;
    }
    .setting {
      display: grid;
      flex: 1 1 11rem;
      align-content: start;
      gap: 0.25rem;
      min-width: 0;
    }
    .wide,
    .more {
      flex-basis: 100%;
    }
    .head {
      display: flex;
      align-items: center;
      font-size: 0.8125rem;
      color: var(--color-text-muted);
    }
    .more {
      display: flex;
      flex-wrap: wrap;
      gap: 0.4rem;
    }
    .remove {
      margin-left: auto;
    }
    .invalid {
      border-color: var(--color-error);
    }
  `,
})
export class EntryList {
  readonly fields = input.required<FieldDef[]>()
  readonly value = input.required<Entry[]>()
  // One object in place of a list, so nothing can be added or removed.
  readonly single = input(false)
  readonly changed = output<Entry[]>()

  protected readonly settingValid = settingValid
  protected readonly blank = blank
  protected readonly list = (value: unknown) => (Array.isArray(value) ? value : [value]) as Entry[]

  // The settings this entry could still have.
  protected offered(entry: Entry): FieldDef[] {
    const place = placesIn(entry)[0]
    const allowed = place ? PLACES[place] : Object.keys(PLACES)
    return this.fields().filter(
      (f) => !(f.key in entry) && (!isCall(this.fields()) || allowed.includes(f.key)),
    )
  }

  protected add() {
    this.changed.emit([...this.value(), blankEntry(this.fields())])
  }

  protected remove(index: number) {
    this.changed.emit(this.value().filter((_, i) => i !== index))
  }

  protected set(index: number, key: string, value: unknown) {
    this.changed.emit(
      this.value().map((entry, i) => {
        if (i !== index) return entry
        const { [key]: _, ...rest } = entry
        return value === undefined ? rest : { ...entry, [key]: value }
      }),
    )
  }

  protected setText(index: number, field: FieldDef, text: string) {
    this.set(index, field.key, field.kind === "number" && text !== "" ? Number(text) : text)
  }
}

function blank(field: FieldDef): unknown {
  if (field.kind === "object-array") return [blankEntry(field.children ?? [])]
  if (field.kind === "sub-object") return blankEntry(field.children ?? [])
  return field.enum?.[0] ?? ""
}

function blankEntry(fields: FieldDef[]): Entry {
  return Object.fromEntries(fields.filter((f) => f.required).map((f) => [f.key, blank(f)]))
}

function settingValid(field: FieldDef, value: unknown): boolean {
  if (field.kind === "object-array") return entriesValid(field.children ?? [], value)
  if (field.kind === "sub-object") return entriesValid(field.children ?? [], [value])
  if (value === "" || value === undefined || value === null) return false
  return !field.pattern || new RegExp(field.pattern).test(String(value))
}

// An outgoing call names one place, and each kind of place has its own extra settings.
const PLACES: Record<string, string[]> = {
  app: ["namespace"],
  host: ["port", "protocol"],
  address: ["port"],
  entraApp: [],
}
const isCall = (fields: FieldDef[]) => fields.some((f) => f.key === "address")
const placesIn = (entry: Entry) => Object.keys(PLACES).filter((key) => key in entry)

function oneDestination(fields: FieldDef[], entry: Entry): boolean {
  if (!isCall(fields)) return true
  const places = placesIn(entry)
  return places.length === 1 && (places[0] !== "app" || "namespace" in entry)
}

// Every setting an entry shows needs a value the platform accepts.
export function entriesValid(fields: FieldDef[], value: unknown): boolean {
  return ((value || []) as Entry[]).every(
    (entry) =>
      oneDestination(fields, entry) &&
      fields.every((f) => (f.key in entry ? settingValid(f, entry[f.key]) : !f.required)),
  )
}

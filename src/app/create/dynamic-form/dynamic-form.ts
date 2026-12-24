import {
  ChangeDetectionStrategy,
  Component,
  computed,
  HostListener,
  inject,
  input,
  OnInit,
  output,
  signal,
} from "@angular/core"
import { toSignal, toObservable } from "@angular/core/rxjs-interop"
import { NgTemplateOutlet } from "@angular/common"
import {
  ReactiveFormsModule,
  AbstractControl,
  FormGroup,
  FormControl,
  Validators,
} from "@angular/forms"
import { firstValueFrom, switchMap, catchError, of, timeout } from "rxjs"
import { FieldDef, REF_KIND } from "../../core/models/field.model"
import { httpErrorMessage } from "../../core/http-error"
import { Resource, ResourceKind } from "../../core/models/workspace.model"
import { EntryList, entriesValid } from "./entry-list"
import { SchemaService } from "../../core/services/schema.service"
import { WorkspaceService } from "../../core/services/workspace.service"

// A new resource starts without these. They are added once it exists.
const EDIT_ONLY = new Set(["configFrom", "callsClusterApi", "slo"])

@Component({
  selector: "app-dynamic-form",
  imports: [ReactiveFormsModule, NgTemplateOutlet, EntryList],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    @if (loading()) {
      <p class="muted">Loading form…</p>
    } @else {
      <form [formGroup]="formSig()" (ngSubmit)="submit()">
        @if (mode() !== "edit") {
          <div class="field-group">
            <label>
              Name
              <input type="text" formControlName="__name" placeholder="e.g. my-app" />
            </label>
          </div>
        }

        <ng-container
          [ngTemplateOutlet]="fieldList"
          [ngTemplateOutletContext]="{ list: editableFields() }"
        />

        @if (connectionFields().length > 0 && (!readonly() || shownConnectionFields().length > 0)) {
          <div class="connections-section">
            <div class="connections-header">
              <span class="connections-label">Connections</span>
              @if (
                availableConnectionFields().length > 0 && (!readonly() || connectionsEditable())
              ) {
                <div class="connection-add-row">
                  <button
                    type="button"
                    class="btn-add-connection"
                    (click)="
                      showConnectionPicker.set(!showConnectionPicker()); $event.stopPropagation()
                    "
                    title="Add integration"
                  >
                    +
                  </button>
                  @if (showConnectionPicker()) {
                    <div class="connection-picker" (click)="$event.stopPropagation()">
                      @for (f of availableConnectionFields(); track f.key) {
                        <button type="button" class="picker-opt" (click)="addConnection(f.key)">
                          {{ f.label }}
                        </button>
                      }
                    </div>
                  }
                </div>
              }
            </div>
            @for (field of shownConnectionFields(); track field.key) {
              @if (field.kind === "resource-ref") {
                <div class="connection-row">
                  <span class="connection-type">{{ field.label }}</span>
                  <select [formControlName]="field.key">
                    <option value="">- select -</option>
                    @for (r of refsFor(field.refKind!); track r.name) {
                      <option [value]="r.name">{{ r.name }}</option>
                    }
                  </select>
                  @if (!readonly()) {
                    <button
                      type="button"
                      class="btn-new-ref"
                      (click)="requestCreate.emit(field.refKind!)"
                    >
                      + New
                    </button>
                  }
                  @if (!readonly()) {
                    <button
                      type="button"
                      class="btn-remove-conn"
                      (click)="removeConnection(field.key)"
                      title="Remove"
                    >
                      ×
                    </button>
                  }
                </div>
              } @else if (field.kind === "sub-object") {
                <div class="connection-row sub-object-conn" [formGroupName]="field.key">
                  <span class="connection-type">{{ field.label }}</span>
                  <div class="connection-sub-controls">
                    @for (child of field.children ?? []; track child.key) {
                      @if (child.key !== "enabled") {
                        <label class="inline-label">
                          {{ child.label }}
                          @if (child.kind === "select") {
                            <select [formControlName]="child.key">
                              @for (opt of child.enum ?? []; track opt; let i = $index) {
                                <option [value]="opt">{{ child.enumLabels?.[i] ?? opt }}</option>
                              }
                            </select>
                          } @else {
                            <input type="text" [formControlName]="child.key" />
                          }
                        </label>
                      }
                    }
                  </div>
                  @if (!readonly()) {
                    <button
                      type="button"
                      class="btn-remove-conn"
                      (click)="removeConnection(field.key)"
                      title="Remove"
                    >
                      ×
                    </button>
                  }
                </div>
              }
            }
          </div>
        }

        @if (advancedFields().length > 0 || ciFields().length > 0) {
          <details class="advanced-fields" [open]="mode() === 'edit' && !anyEditable()">
            <summary>Advanced</summary>
            @if (ciFields().length > 0) {
              <div class="ci-context">
                @for (field of ciFields(); track field.key) {
                  <div class="ci-field">
                    <span class="ci-field-label">{{ field.label }}</span>
                    @if (formSig().get(field.key)?.value; as val) {
                      @if (val.toString().startsWith("http")) {
                        <a
                          [href]="val"
                          target="_blank"
                          rel="noopener noreferrer"
                          class="ci-field-link"
                          >{{ val }}</a
                        >
                      } @else {
                        <code class="ci-field-code">{{ val }}</code>
                      }
                    } @else {
                      <span class="muted">-</span>
                    }
                  </div>
                }
              </div>
            }

            <ng-container
              [ngTemplateOutlet]="fieldList"
              [ngTemplateOutletContext]="{ list: advancedFields() }"
            />
          </details>
        }

        @if (companionKind() !== null) {
          <fieldset class="companion-section">
            <legend>
              <label class="checkbox-label">
                <input
                  type="checkbox"
                  [checked]="withCompanion()"
                  (change)="withCompanion.set(!withCompanion())"
                />
                Also create a {{ companionKind() === "Spa" ? "SPA" : "API" }}
              </label>
            </legend>
            @if (withCompanion()) {
              <div class="field-group">
                <label>
                  Name *
                  <input
                    #cName
                    type="text"
                    (input)="companionName.set(cName.value)"
                    placeholder="e.g. my-app"
                  />
                </label>
              </div>
              <div class="field-group">
                <label>
                  Image *
                  <input #cImage type="text" (input)="companionImage.set(cImage.value)" />
                </label>
              </div>
              @if (companionKind() === "Spa") {
                <div class="field-group">
                  <label>
                    Host *
                    <input #cHost type="text" (input)="companionHost.set(cHost.value)" />
                  </label>
                </div>
              } @else {
                <div class="field-group">
                  <label>
                    Port
                    <input
                      #cPort
                      type="number"
                      value="8080"
                      (input)="companionPort.set(+cPort.value)"
                    />
                  </label>
                </div>
              }
              <div class="field-group">
                <label>
                  Replicas
                  <input
                    #cReplicas
                    type="number"
                    value="1"
                    (input)="companionReplicas.set(+cReplicas.value)"
                  />
                </label>
              </div>
            }
          </fieldset>
        }

        <div class="form-actions">
          @if (!readonly() && (mode() === "create" || anyEditable())) {
            <button
              type="submit"
              [disabled]="
                formSig().invalid ||
                submitting() ||
                !companionValid() ||
                (mode() === 'edit' && !hasChanges())
              "
            >
              {{
                submitting()
                  ? mode() === "edit"
                    ? "Saving…"
                    : "Creating…"
                  : mode() === "edit"
                    ? "Save"
                    : "Create"
              }}
            </button>
          }
          <button type="button" class="secondary" (click)="cancelled.emit()">
            {{ readonly() ? "Close" : "Cancel" }}
          </button>
        </div>
        @if (saveError()) {
          <p class="field-error" style="margin-top: 0.5rem">{{ saveError() }}</p>
        }

        <ng-template #fieldList let-list="list">
          <div class="form-fields">
            @for (field of $any(list); track field.key) {
              @if (!fieldIsHidden(field)) {
                @if (field.kind === "sub-object") {
                  <fieldset class="sub-group" [formGroupName]="field.key">
                    <legend>{{ field.label }}</legend>
                    @if (hasEnabledToggle(field)) {
                      <label class="toggle">
                        <input type="checkbox" formControlName="enabled" />
                        Enable {{ field.label }}
                      </label>
                    }
                    @if (!hasEnabledToggle(field) || isSubObjectEnabled(field.key)) {
                      @for (child of field.children ?? []; track child.key) {
                        @if (child.key !== "enabled") {
                          <label>
                            {{ child.label }}{{ child.required ? " *" : "" }}
                            @switch (child.kind) {
                              @case ("select") {
                                <select [formControlName]="child.key">
                                  @if (!child.required) {
                                    <option value="">- none -</option>
                                  }
                                  @for (opt of child.enum ?? []; track opt; let i = $index) {
                                    <option [ngValue]="opt">
                                      {{ child.enumLabels?.[i] ?? opt }}
                                    </option>
                                  }
                                </select>
                              }
                              @case ("boolean") {
                                <input type="checkbox" [formControlName]="child.key" />
                              }
                              @case ("number") {
                                <input
                                  type="number"
                                  [min]="child.minimum ?? 0"
                                  [max]="child.maximum ?? null"
                                  step="any"
                                  [formControlName]="child.key"
                                  [placeholder]="child.default?.toString() ?? ''"
                                />
                              }
                              @default {
                                <input
                                  type="text"
                                  [formControlName]="child.key"
                                  [placeholder]="child.default?.toString() ?? ''"
                                />
                              }
                            }
                          </label>
                        }
                      }
                    }
                  </fieldset>
                } @else if (field.kind === "object-array") {
                  <!-- No label element here. A click on one would press the first button in the list. -->
                  <div class="field-group wide">
                    <span class="field-label-row">
                      {{ field.label }}
                      @if (field.description) {
                        <span class="hint-icon" [title]="field.description">ⓘ</span>
                      }
                    </span>
                    <ng-container
                      [ngTemplateOutlet]="fieldInput"
                      [ngTemplateOutletContext]="{
                        field: field,
                        controlName: field.key,
                        fullControlName: field.key,
                      }"
                    />
                  </div>
                } @else {
                  <div class="field-group">
                    <label>
                      <span class="field-label-row">
                        {{ field.label }}{{ field.required ? " *" : "" }}
                        @if (field.description) {
                          <span class="hint-icon" [title]="field.description">ⓘ</span>
                        }
                      </span>
                      <ng-container
                        [ngTemplateOutlet]="fieldInput"
                        [ngTemplateOutletContext]="{
                          field: field,
                          controlName: field.key,
                          fullControlName: field.key,
                        }"
                      />
                    </label>
                  </div>
                }
              }
            }
          </div>
        </ng-template>

        <ng-template
          #fieldInput
          let-field="field"
          let-controlName="controlName"
          let-fullControlName="fullControlName"
        >
          @switch (field.kind) {
            @case ("select") {
              <select [formControlName]="controlName">
                @if (!field.required && field.default === undefined) {
                  <option value="">- none -</option>
                }
                @for (opt of field.enum ?? []; track opt; let i = $index) {
                  <option [ngValue]="opt">{{ field.enumLabels?.[i] ?? opt }}</option>
                }
              </select>
            }
            @case ("boolean") {
              <input type="checkbox" [formControlName]="controlName" />
            }
            @case ("number") {
              <div class="stepper">
                <input
                  type="number"
                  [min]="field.minimum ?? 0"
                  [formControlName]="controlName"
                  [placeholder]="field.default?.toString() ?? ''"
                />
                @if (formSig().get(fullControlName)?.enabled) {
                  <button
                    type="button"
                    class="secondary"
                    [attr.aria-label]="'Decrease ' + field.label"
                    (click)="step(field, fullControlName, -1)"
                  >
                    −
                  </button>
                  <button
                    type="button"
                    class="secondary"
                    [attr.aria-label]="'Increase ' + field.label"
                    (click)="step(field, fullControlName, 1)"
                  >
                    +
                  </button>
                }
              </div>
            }
            @case ("array") {
              <textarea
                [formControlName]="controlName"
                rows="3"
                placeholder="One entry per line"
              ></textarea>
            }
            @case ("object-array") {
              @let entries = objectEntries(fullControlName);
              @if (formSig().get(fullControlName)?.enabled) {
                <app-entry-list
                  [fields]="field.children ?? []"
                  [value]="formSig().get(fullControlName)?.value || []"
                  (changed)="formSig().get(fullControlName)?.setValue($event)"
                />
              } @else if (entries.length === 0) {
                <p class="obj-empty">None declared</p>
              } @else {
                <ul class="obj-list">
                  @for (entry of entries; track $index) {
                    <li>
                      <span class="obj-main">{{ entry.main }}</span>
                      @if (entry.detail) {
                        <span class="obj-detail">{{ entry.detail }}</span>
                      }
                    </li>
                  }
                </ul>
              }
            }
            @case ("resource-ref") {
              <select [formControlName]="controlName">
                <option value="">- select -</option>
                @for (r of refsFor(field.refKind!); track r.name) {
                  <option [value]="r.name">{{ r.name }}</option>
                }
              </select>
            }
            @default {
              <input
                type="text"
                [formControlName]="controlName"
                [placeholder]="field.default?.toString() ?? ''"
              />
              @if (
                formSig().get(fullControlName)?.hasError("pattern") &&
                formSig().get(fullControlName)?.touched
              ) {
                <span class="field-error">Invalid format - e.g. {{ field.default }}</span>
              }
            }
          }
        </ng-template>
      </form>
    }
  `,
})
export class DynamicForm implements OnInit {
  readonly workspace = input.required<string>()
  readonly kind = input.required<ResourceKind>()
  /** 'edit' pre-populates the form and locks the name field. */
  readonly mode = input<"create" | "edit">("create")
  /** When true, the form is view-only: save button is hidden and the form cannot be submitted. */
  readonly readonly = input<boolean>(false)
  /** When true, the connections section remains editable even in readonly mode (guest sandbox). */
  readonly connectionsEditable = input<boolean>(false)
  /** The resource's settings from Git, used to pre-populate in edit mode. */
  readonly initialValues = input<Record<string, unknown> | null>(null)
  /** When set, the name field is pre-filled and made read-only. */
  readonly resourceName = input<string | null>(null)

  readonly created = output<void>()
  readonly cancelled = output<void>()
  readonly requestCreate = output<ResourceKind>()
  readonly connectionsChanged = output<{ withSql: boolean; withCache: boolean }>()

  private readonly schemaService = inject(SchemaService)
  private readonly workspaceService = inject(WorkspaceService)

  // Schema fields loaded via toSignal - properly integrated with Angular's zoneless scheduler
  protected readonly fields = toSignal(
    toObservable(this.kind).pipe(
      switchMap((kind) =>
        this.schemaService.getFields(kind).pipe(
          timeout(8000),
          catchError(() => of([] as FieldDef[])),
        ),
      ),
    ),
  )

  protected readonly normalFields = computed(() =>
    (this.fields() ?? []).filter((f) => !f.advanced && !f.connection),
  )
  protected readonly ciFields = computed(() =>
    (this.fields() ?? []).filter(
      (f) => f.kind === "display" && this.mode() === "edit" && (this.readonly() || !f.editable),
    ),
  )
  protected readonly editableFields = computed(() =>
    this.mode() === "create"
      ? this.normalFields().sort((a, b) => Number(b.required) - Number(a.required))
      : this.normalFields().filter((f) => f.editable),
  )
  protected readonly anyEditable = computed(() => (this.fields() ?? []).some((f) => f.editable))
  // On a running resource, settings that can no longer change come last, for reference.
  protected readonly advancedFields = computed(() =>
    (this.fields() ?? [])
      .filter((f) =>
        this.mode() === "create"
          ? f.advanced && f.kind !== "object-array" && !EDIT_ONLY.has(f.key)
          : (f.advanced || !f.editable) && !f.connection && !this.ciFields().includes(f),
      )
      .sort((a, b) => Number(!!b.editable) - Number(!!a.editable)),
  )

  protected readonly connectionFields = computed(() =>
    (this.fields() ?? []).filter((f) => !!f.connection),
  )
  protected readonly showConnectionPicker = signal(false)

  @HostListener("document:click")
  closeConnectionPicker() {
    this.showConnectionPicker.set(false)
  }

  private readonly extraKeys = signal<Set<string>>(new Set())
  private readonly hiddenKeys = signal<Set<string>>(new Set())

  private readonly prePopulatedKeys = computed((): Set<string> => {
    const fields = this.fields()
    const values = this.loadedValues()
    if (!fields?.length || !values) return new Set()
    const s = new Set<string>()
    for (const f of fields) {
      if (!f.connection) continue
      if (f.kind === "resource-ref" && values[f.key]) s.add(f.key)
      if (f.kind === "sub-object") {
        if ((values[f.key] as Record<string, unknown> | undefined)?.["enabled"] === true)
          s.add(f.key)
      }
    }
    return s
  })

  protected readonly shownConnectionFields = computed(() => {
    const extra = this.extraKeys()
    const hidden = this.hiddenKeys()
    const pre = this.prePopulatedKeys()
    return this.connectionFields().filter(
      (f) => !hidden.has(f.key) && (pre.has(f.key) || extra.has(f.key)),
    )
  })

  protected readonly availableConnectionFields = computed(() => {
    const shown = new Set(this.shownConnectionFields().map((f) => f.key))
    const existing = this.existingResources()
    return this.connectionFields().filter((f) => {
      if (shown.has(f.key)) return false
      if (f.kind === "resource-ref") return existing.some((r) => r.kind === f.refKind)
      return true
    })
  })

  // null until the workspace's other resources are loaded too.
  private readonly loadedValues = signal<Record<string, unknown> | null>(null)

  protected readonly existingResources = signal<Resource[]>([])
  protected readonly submitting = signal(false)
  protected readonly saveError = signal<string | null>(null)

  // Companion creation: Api → also create Spa, Spa → also create Api
  protected readonly companionKind = computed<ResourceKind | null>(() => {
    if (this.mode() !== "create") return null
    const k = this.kind()
    if (k === "Api") return "Spa"
    if (k === "Spa") return "Api"
    return null
  })
  protected readonly withCompanion = signal(false)
  protected readonly companionName = signal("")
  protected readonly companionImage = signal("")
  protected readonly companionHost = signal("")
  protected readonly companionPort = signal(8080)
  protected readonly companionReplicas = signal(1)
  protected readonly companionValid = computed(() => {
    if (!this.withCompanion()) return true
    const ck = this.companionKind()
    if (!ck) return true
    if (!this.companionName().trim() || !this.companionImage().trim()) return false
    if (ck === "Spa" && !this.companionHost().trim()) return false
    return true
  })

  // loading until both schema AND values are ready
  protected readonly loading = computed(
    () => this.fields() === undefined || this.loadedValues() === null,
  )

  // What the form held when it opened, so a save sends only the difference.
  private before: Record<string, unknown> = {}

  // FormGroup derived from fields + values; memoized by computed so it's only rebuilt once
  protected readonly formSig = computed<FormGroup>(() => {
    const fields = this.fields()
    const values = this.loadedValues()
    if (!fields?.length || values === null) {
      return new FormGroup({ __name: new FormControl("", Validators.required) })
    }
    const form = buildForm(fields, values, this.resourceName())
    // A new API marks what can change. Everything else shows its value and stays put.
    if (this.mode() === "edit") {
      for (const f of fields) if (!f.editable) form.get(f.key)?.disable()
    }
    this.before = buildParams(form.getRawValue(), fields)
    if (this.readonly()) {
      form.disable()
      if (this.connectionsEditable()) {
        for (const f of fields.filter((field) => !!field.connection)) {
          form.get(f.key)?.enable()
        }
      }
    }
    return form
  })

  async ngOnInit() {
    const resources = await firstValueFrom(
      this.workspaceService.getResources(this.workspace()).pipe(timeout(8000)),
    ).catch((): Resource[] => [])

    this.existingResources.set(resources)
    this.loadedValues.set(this.initialValues() ?? {})
  }

  protected hasEnabledToggle(field: FieldDef): boolean {
    return field.children?.some((c) => c.key === "enabled" && c.kind === "boolean") ?? false
  }

  protected isSubObjectEnabled(key: string): boolean {
    if (this.formSig().get(`${key}.enabled`)?.value === true) return true
    return false
  }

  protected fieldIsHidden(field: FieldDef): boolean {
    if (!field.hiddenWhen) return false
    return this.formSig().get(field.hiddenWhen.key)?.value === field.hiddenWhen.value
  }

  protected refsFor(kind: ResourceKind): Resource[] {
    return this.existingResources().filter((r) => r.kind === kind)
  }

  protected objectEntries(controlName: string): ObjectEntry[] {
    const value = this.formSig().get(controlName)?.value
    return Array.isArray(value) ? value.map(summariseEntry) : []
  }

  protected addConnection(key: string) {
    const field = this.connectionFields().find((f) => f.key === key)!
    if (field.kind === "sub-object") {
      this.formSig().get(`${key}.enabled`)?.setValue(true)
    }
    this.extraKeys.update((s) => new Set([...s, key]))
    this.hiddenKeys.update((s) => {
      const n = new Set(s)
      n.delete(key)
      return n
    })
    this.showConnectionPicker.set(false)
    if (this.connectionsEditable()) this.emitConnectionsChanged()
  }

  protected removeConnection(key: string) {
    const field = this.connectionFields().find((f) => f.key === key)!
    if (field.kind === "sub-object") {
      this.formSig().get(`${key}.enabled`)?.setValue(false)
    } else {
      this.formSig().get(key)?.setValue("")
    }
    this.hiddenKeys.update((s) => new Set([...s, key]))
    this.extraKeys.update((s) => {
      const n = new Set(s)
      n.delete(key)
      return n
    })
    if (this.connectionsEditable()) this.emitConnectionsChanged()
  }

  private emitConnectionsChanged() {
    const shown = new Set(this.shownConnectionFields().map((f) => f.key))
    this.connectionsChanged.emit({
      withSql: shown.has("sqlRef"),
      withCache: shown.has("cache"),
    })
  }

  protected step(field: FieldDef, controlName: string, by: number) {
    const control = this.formSig().get(controlName)
    const now = Number(control?.value || field.default || 0)
    control?.setValue(Math.max(field.minimum ?? 0, now + by))
    control?.markAsDirty()
  }

  private changes(): Record<string, unknown> {
    const after = buildParams(this.formSig().getRawValue(), this.fields() ?? [])
    return changedParams(this.before, after, this.initialValues() ?? {}, this.existingResources())
  }

  protected hasChanges(): boolean {
    return Object.keys(this.changes()).length > 0
  }

  async submit() {
    if (this.formSig().invalid) return
    if (!this.companionValid()) return
    this.submitting.set(true)
    this.saveError.set(null)
    try {
      if (this.mode() === "edit") {
        await firstValueFrom(
          this.workspaceService.editResource(
            this.workspace(),
            this.resourceName()!,
            this.changes(),
          ),
        )
        this.created.emit()
        return
      }
      const raw = this.formSig().getRawValue() as Record<string, unknown>
      const name = raw["__name"] as string
      const params = buildParams(raw, this.fields() ?? [])
      await firstValueFrom(
        this.workspaceService.createResource(this.workspace(), { kind: this.kind(), name, params }),
      )
      if (this.withCompanion()) {
        const ck = this.companionKind()!
        const cparams: Record<string, unknown> = {
          image: this.companionImage().trim(),
          replicas: this.companionReplicas(),
        }
        if (ck === "Spa") {
          cparams["host"] = this.companionHost().trim()
        } else {
          cparams["port"] = this.companionPort()
        }
        await firstValueFrom(
          this.workspaceService.createResource(this.workspace(), {
            kind: ck,
            name: this.companionName().trim(),
            params: cparams,
          }),
        )
      }
      this.created.emit()
    } catch (err: unknown) {
      const detail = httpErrorMessage(err, "")
      this.saveError.set(
        detail ? `Save failed: ${detail}` : "Save failed. Check your inputs and try again.",
      )
    } finally {
      this.submitting.set(false)
    }
  }
}

// Builds a ReactiveForm from FieldDef[], optionally pre-populated with initial values.
function buildForm(
  fields: FieldDef[],
  initial: Record<string, unknown> = {},
  name: string | null = null,
): FormGroup {
  const nameCtrl = name
    ? new FormControl({ value: name, disabled: true }, Validators.required)
    : new FormControl("", Validators.required)

  const controls: Record<string, FormControl | FormGroup> = { __name: nameCtrl }

  for (const field of fields) {
    if (field.kind === "sub-object") {
      const subInitial = (initial[field.key] ?? {}) as Record<string, unknown>
      const sub: Record<string, FormControl> = {}
      for (const child of field.children ?? []) {
        sub[child.key] = makeControl(child, subInitial[child.key])
      }
      controls[field.key] = new FormGroup(sub)
    } else if (field.kind === "display" && name && !field.editable) {
      controls[field.key] = new FormControl({ value: initial[field.key] ?? "", disabled: true })
    } else {
      controls[field.key] = makeControl(field, initial[field.key])
    }
  }

  return new FormGroup(controls)
}

export interface ObjectEntry {
  main: string
  detail: string
}

// One readable line per entry of an object-array. Covers the three shapes the
// XRDs actually define; anything new falls back to key: value rather than the
// "[object Object]" a plain join would give.
export function summariseEntry(raw: unknown): ObjectEntry {
  if (raw === null || typeof raw !== "object") return { main: String(raw), detail: "" }
  const e = raw as Record<string, unknown>

  // apiProxies - a path prefix routed to an in-cluster service
  if (e["path"] && e["upstream"]) {
    return { main: `${e["path"]} → ${e["upstream"]}`, detail: "" }
  }

  // consumes - an off-platform host, or another workload on the platform
  if (e["host"]) {
    const port = e["port"] ? `:${e["port"]}` : ""
    return { main: `${e["host"]}${port}`, detail: (e["protocol"] as string) ?? "" }
  }
  if (e["app"]) {
    return { main: String(e["app"]), detail: e["namespace"] ? `in ${e["namespace"]}` : "" }
  }

  // provides - a named interface and the workloads granted it
  if (e["name"]) {
    const callers = Array.isArray(e["allowedCallers"])
      ? (e["allowedCallers"] as Record<string, unknown>[]).map(
          (c) => `${c["app"]} in ${c["namespace"]}`,
        )
      : []
    const detail = [
      e["auth"] ? String(e["auth"]) : "",
      callers.length ? `granted to ${callers.join(", ")}` : "",
    ]
      .filter(Boolean)
      .join(" · ")
    return { main: String(e["name"]), detail }
  }

  const pairs = Object.entries(e).map(
    ([k, v]) => `${k}: ${typeof v === "object" && v !== null ? JSON.stringify(v) : v}`,
  )
  return { main: pairs.join(", "), detail: "" }
}

function makeControl(field: FieldDef, initialValue?: unknown): FormControl {
  let v: unknown
  if (initialValue !== undefined && initialValue !== null) {
    if (field.kind === "array" && Array.isArray(initialValue)) {
      v = initialValue.join("\n")
    } else if (field.kind === "object-array") {
      // Held as the objects themselves. EntryList edits them in place.
      v = initialValue
    } else if (field.kind === "resource-ref" && Array.isArray(initialValue)) {
      v = (initialValue[0] as Record<string, unknown> | undefined)?.["name"] ?? ""
    } else if (field.kind === "resource-ref" && typeof initialValue === "object") {
      v = (initialValue as Record<string, unknown>)["name"] ?? ""
    } else {
      v = initialValue
    }
  } else {
    v = field.default ?? (field.kind === "boolean" ? false : "")
  }
  const validators = [
    ...(field.required && field.kind !== "boolean" ? [Validators.required] : []),
    ...(field.pattern ? [Validators.pattern(field.pattern)] : []),
    ...(field.kind === "object-array"
      ? [
          (c: AbstractControl) =>
            entriesValid(field.children ?? [], c.value) ? null : { entries: true },
        ]
      : []),
  ]
  return new FormControl(v, validators)
}

// Converts flat form values back into the nested params shape the BFF expects.
function buildParams(raw: Record<string, unknown>, fields: FieldDef[]): Record<string, unknown> {
  const params: Record<string, unknown> = {}

  for (const field of fields) {
    const val = raw[field.key]
    if (val === "" || val === null || val === undefined) continue

    if (field.kind === "resource-ref") {
      // render templates expect the string name directly: `name: {{ .Params.sqlRef }}`
      params[field.key] = val
    } else if (field.kind === "sub-object") {
      const subRaw = val as Record<string, unknown>
      const hasEnabled = field.children?.some((c) => c.key === "enabled")
      if (hasEnabled && subRaw["enabled"] !== true) continue
      const sub: Record<string, unknown> = {}
      for (const child of field.children ?? []) {
        const cv = subRaw[child.key]
        if (cv !== "" && cv !== null && cv !== undefined) sub[child.key] = cv
      }
      if (Object.keys(sub).length > 0) params[field.key] = sub
    } else if (field.kind === "object-array") {
      if (Array.isArray(val) && val.length > 0) params[field.key] = val
    } else if (field.kind === "array") {
      const lines = (val as string)
        .split("\n")
        .map((s) => s.trim())
        .filter(Boolean)
      if (lines.length > 0) params[field.key] = lines
    } else {
      params[field.key] = val
    }
  }

  return params
}

// The settings that differ, in the shape the YAML file uses. null removes a setting.
export function changedParams(
  before: Record<string, unknown>,
  after: Record<string, unknown>,
  original: Record<string, unknown>,
  resources: Resource[],
): Record<string, unknown> {
  const changes: Record<string, unknown> = {}
  for (const key of new Set([...Object.keys(before), ...Object.keys(after)])) {
    if (JSON.stringify(before[key]) === JSON.stringify(after[key])) continue
    if (!(key in REF_KIND)) {
      changes[key] = after[key] ?? null
      continue
    }
    const name = after[key] as string | undefined
    const listed = original[key]
    if (key.endsWith("Refs")) {
      // The form shows the first one. Any others stay as they are.
      const rest = Array.isArray(listed) ? listed.slice(1) : []
      const list = name ? [{ name }, ...rest] : rest
      changes[key] = list.length > 0 ? list : null
    } else if (!name) {
      changes[key] = null
    } else {
      // A binding has to name the same backend as the resource it points at.
      const backend = resources.find((r) => r.kind === REF_KIND[key] && r.name === name)?.spec[
        "backend"
      ]
      changes[key] =
        key === "sqlRef" || key === "workflowSpaceRef"
          ? { name, backend: backend ?? "private-cloud" }
          : { name }
    }
  }
  return changes
}

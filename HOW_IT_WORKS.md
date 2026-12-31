# How It Works - launchpad

Launchpad is a standalone Angular SPA (no SSR) that uses standalone components, zoneless change detection, and signals for state.

It talks to a single backend: `launchpad-api` (Go BFF). The frontend does not call Kubernetes directly and does not write to GitHub directly.

See [launchpad-api/HOW_IT_WORKS.md](../launchpad-api/HOW_IT_WORKS.md) for backend internals.

---

## High-level behavior

From the browser perspective:

1. User authenticates with Azure Entra (MSAL + PKCE) or uses guest mode.
2. User opens or creates a workspace.
3. User adds/edits resources through generated forms.
4. The API commits desired state and starts reconciling.
5. The SPA receives live status updates via SSE and updates cards/architecture view in real time.

---

## Request flow

```text
User action
  ↓
Signal update in component state
  ↓
WorkspaceService HTTP call  →  authInterceptor adds ****** (when available)
  ↓
POST/GET/PATCH/DELETE /api/...  →  launchpad-api
  ↓
SSE /api/status/watch?ticket={single-use ticket}
  ↓
SseService Observable<ResourceStatus>
  ↓
WorkspaceDetail.statusMap[name] update
  ↓
ResourceCard + ProvisioningPipeline + WorkspaceArch rerender
```

---

## App bootstrap

### `src/app/app.config.ts`

- Enables zoneless change detection (`provideZonelessChangeDetection`).
- Configures MSAL `PublicClientApplication` with tenant/client/scope values from environment.
- Fails fast at startup if required MSAL config is missing.
- Registers `authInterceptor` globally for HTTP.
- Uses `APP_INITIALIZER` + `handleRedirectObservable()` to process login redirects and set active account before app usage.

### `src/app/app.ts`

- Root layout (header, auth buttons, router outlet, footer).
- Reads auth state from `RoleService` signals.
- Shows a maintenance page instead when `environment.maintenanceMode` is on.

### `src/app/app.routes.ts`

- `/` → `Workspaces`
- `/workspaces/:name` → `WorkspaceDetail`
- `/how-it-works` → `HowItWorks`
- `/signed-out` → `SignedOut`
- `**` redirects to `/`

---

## Core services and auth

### `src/app/core/services/role.service.ts`

Primary auth-state source for UI.

- Subscribes to MSAL broadcast events (`LOGIN_SUCCESS`, `ACQUIRE_TOKEN_SUCCESS`, `LOGOUT_SUCCESS`).
- Maintains reactive account-based state:
  - `isAuthenticated`
  - `isContributor` (checks `idTokenClaims.roles` for `Contributor`)
  - `userName`

### `src/app/core/interceptors/auth.interceptor.ts`

- Runs for `/api/*` requests only.
- Attempts `acquireTokenSilent()` and attaches `Authorization: ******
- On `InteractionRequiredAuthError` or any write-request token failure, triggers redirect auth.
- For read-only failures, allows unauthenticated pass-through.

### `src/app/core/services/workspace.service.ts`

Main API client for workspaces/resources.

Notable methods:

- `getWorkspaces()`
- `createWorkspace(name)` / `deleteWorkspace(name)`
- `getResources(workspace)`
- `createResource(workspace, payload)`
- `deleteResource(workspace, name)`
- `editResource(workspace, name, changes)`
- Guest methods:
  - `createGuestWorkspace(name)`
  - `patchGuestApi(...)`

### `src/app/core/services/schema.service.ts`

- Fetches `GET /api/schema/{kind}`.
- Converts raw schema via `parseSchema`.
- Caches parsed field definitions by resource kind.

### `src/app/core/services/sse.service.ts`

- Opens EventSource-based status stream.
- Trades the token for a single-use ticket first (`POST /api/status/watch/ticket`) and passes it as `?ticket=...`. EventSource cannot set auth headers, and a used ticket in a log is worthless.
- Parses event payloads into `ResourceStatus`.
- Retries stream on failure.

---

## Core models

### `src/app/core/models/workspace.model.ts`

Defines workspace/resource/status types and display metadata:

- `Workspace` (`isGuest`, optional `expiresAt`)
- `Resource`
- `ResourceStatus`
- `ResourceKind` unions and label/color/icon maps

### `src/app/core/models/field.model.ts`

Defines schema-to-form mapping:

- `FieldDef` and `FieldKind`
- `parseSchema()` translation from OpenAPI-like params schema
- UI behavior metadata (advanced fields, hidden fields, connection fields)
- `REF_KIND` mapping for resource reference dropdowns

---

## Main views

### `src/app/workspaces/workspaces.ts`

Workspace list page.

- Loads all workspaces.
- Splits display into standard workspaces and guest sandboxes.
- Contributor users can create regular workspaces.
- Everyone else picks a demo, and it launches in a guest workspace with a random name.
- `demo-spa` links to `/#workflow-demo`, which skips the picker and launches the workflow demo.
- Guest cards show live TTL countdown.
- `launchGuestWorkspace()` navigates to the new workspace's route immediately after picking a name, without waiting for the create request to finish - the name is validated in-memory server-side before any Git write, so it's safe to assume success. The create call itself fires in the background; a failure (rare - mostly a 409 name race) bounces the user back with the error surfaced.

### `src/app/workspaces/workspace-detail/workspace-detail.ts`

Main orchestration screen for one workspace.

- Loads resources.
- The first `loadResources()` call retries for up to about 25 seconds, because the list page opens this one before the files have landed in Git. Later refreshes don't retry.
- Subscribes to live SSE status and stores by resource name (`statusMap`).
- Shows the workspace map with a card per resource. Picking a box on the map opens its card.
- Shows progress while resources move toward ready: each box shows its current step.
- Shows the finished demo in a sandbox (`TryApp` or `TryWorkflow`).
- Lets a Contributor add resources with the type picker and the dynamic form.
- Supports workspace deletion when eligible.

### `src/app/workspaces/resource-card/resource-card.ts`

One resource card.

- Displays type, status, and optional message.
- Expands into edit/view form (`DynamicForm`).
- Handles resource delete confirmation.
- Leads with the live address of a website or API.
- Lists recent activity, such as service bindings delivered or a copy started. `activity.ts` reads it from the status stream, so a reload keeps only events the cluster timed.
- Detects preview readiness for API/SPA hosts by probing `/readyz` on an Api and `/healthz` on a Spa, and emits readiness upward.
- Shows `GuestTune` above the settings of a guest's API and its data stores.

### `src/app/workspaces/guest-tune/`

What a guest can change once their app is live.

- `guest-tune.ts` sets the number of copies, up to 3, and adds or removes each data store.
- Removing a database or bucket only disconnects it, so its data is still there when it is added back.
- `api-change.ts` reads the rollout from the live pods and picks the next thing to suggest, up to three.
- Opening the app also opens the API's settings, so they are waiting when the guest comes back.
- A removed store in `demo-spa` links back to the same Launchpad tab with `#change`, which opens those settings.

### `src/app/workspaces/workspace-list/workspace-list.ts`

The workspace list on the home page.

- Reads address, contents, health and last change from the live status stream.
- Puts workspaces that need attention first, then the latest change.

### `src/app/workspaces/provisioning-pipeline/provisioning-pipeline.ts`

Progress visualization component.

- Derives stage from resource statuses (`syncing`, `provisioning`, `integrating`, `idle`).
- Shows animated pipeline nodes and explanatory copy while resources reconcile.

### `src/app/workspaces/workspace-arch/workspace-arch.ts`

Architecture diagram view.

- Groups resources into columns by kind.
- Draws arrows only from what the files declare: `host`, `apiProxies`, `consumes`, `provides` and the resource references.
- Points each arrow the way data moves. `consumes` and secrets come in. `provides` and `host` go out. Data stores go both ways, because the platform grants read and write.
- Marks a call `blocked` when the app it calls doesn't name the caller in `provides`.
- Shows callers from other workspaces that `provides` lets in.
- Opens a resource's settings on a click. Wide screens show no separate list.
- Handles WordPress/CMS layout case specially.
- Uses live status to color readiness state.

### `src/app/workspaces/guest-create/guest-create.ts`

The demo picker. It offers two demos, `Api` and `WorkflowSpace`, and emits the one picked.

### `src/app/workspaces/rollout-story/rollout-story.ts`

The headline a sandbox shows while it builds, above the same workspace map it keeps once live.

- Opens with every object the platform makes. Each one flies into the box that owns it on the map as the cluster reports it, and a count in the headline goes up. Tiles say what the objects do in plain words, such as "Service mesh", colored by type. One tile can stand for several objects, and the number counts them all. A page opened later shows the tiles without the flight.
- Names the work the build is waiting on, such as "Starting your PostgreSQL database". When a box becomes ready, the headline says so for a moment first.
- Shows one running clock from the click, the count, and how many boxes are ready. Everything else changes only when the cluster reports something.
- Gives the map each box's current step. An arrow is drawn once the API has its service bindings, and traffic starts at live.

The clock starts at the click and stops when the cluster saw the last resource become ready. Both times come from the server, so closing the tab changes nothing.

### `src/app/workspaces/try-app/try-app.ts`

The finished API demo. Once the guest opens the app, it reads the store timings from the guest's own API every 5 seconds and shows them beside the platform average.

It also reports each change the guest makes, from "Adding the SQL database" to "SQL database added in 31s". The app always opens in the same tab.

### `src/app/workspaces/try-workflow/try-workflow.ts`

The finished workflow demo. It runs the same order with and without a workflow, and shows what happens when a server dies.

### `src/app/sandbox-map/sandbox-map.ts`

The home page map of places in the US that sandboxes were launched from. It stays hidden when there are no pins.

### `src/app/how-it-works/`

The animated walkthrough. `topology-map.ts` holds every box, step and example. `topology.ts` draws and plays them.

---

## Dynamic form engine

### `src/app/create/dynamic-form/dynamic-form.ts`

Runtime form builder used for both create and edit.

- Loads schema fields from `SchemaService`.
- Loads existing resources to populate connection/reference controls.
- In edit mode, starts from the settings in Git and enables only the ones the API marks `editable`.
- Supports connection management UI (add/remove connections).
- Supports optional companion creation (`Api ↔ Spa`) in create mode.
- Creates via `WorkspaceService.createResource(...)`.
- Saves an edit via `WorkspaceService.editResource(...)`, which sends only the settings that changed.

---

## Environment and dev proxy

- `src/environments/environment.ts` contains production-safe public MSAL identifiers and `/api` base URL.
- `src/environments/environment.development.ts` contains placeholder development values replaced by local/CI config.
- `proxy.conf.json` proxies `/api` to `http://localhost:8080` for local frontend development.

---

## Browser-side end-to-end flow

1. **Auth**: redirect-based Entra login establishes account/session.
2. **Workspace list**: app loads all workspaces; guest and regular are rendered differently.
3. **Workspace open**: resources load; SSE starts in parallel.
4. **Create/edit**: a new resource sends its settings, and an edit sends only what changed.
5. **Provisioning**: statuses stream back; cards + pipeline + architecture update reactively.
6. **Ready**: resources transition to ready; preview links appear when health probes succeed.

No terminal, no YAML, no cluster credentials required in the UI.

import { Routes, UrlSegment } from "@angular/router"

// The name goes into API paths, so a link with "../" in it must not match.
const isWorkspaceName = (_: unknown, [, name]: UrlSegment[]) =>
  /^[a-z0-9]([a-z0-9-]*[a-z0-9])?$/.test(name.path)

export const routes: Routes = [
  {
    path: "",
    loadComponent: () => import("./workspaces/workspaces").then((m) => m.Workspaces),
  },
  {
    path: "workspaces/:name",
    canMatch: [isWorkspaceName],
    loadComponent: () =>
      import("./workspaces/workspace-detail/workspace-detail").then((m) => m.WorkspaceDetail),
  },
  {
    path: "how-it-works",
    loadComponent: () => import("./how-it-works/how-it-works").then((m) => m.HowItWorks),
  },
  {
    path: "signed-out",
    loadComponent: () => import("./signed-out/signed-out").then((m) => m.SignedOut),
  },
  {
    path: "**",
    redirectTo: "",
  },
]

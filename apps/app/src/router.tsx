import type { QueryClient } from '@tanstack/react-query'
import {
  Outlet,
  createRootRouteWithContext,
  createRoute,
  createRouter,
  lazyRouteComponent,
  redirect,
  useRouter,
} from '@tanstack/react-router'
import type { ErrorComponentProps, RouterHistory } from '@tanstack/react-router'
import { z } from 'zod'
import { isApiError } from '@/api/client'
import { meQuery } from '@/api/queries'
import { Button } from '@/components/ui/button'
import { AppShell } from '@/shell/AppShell'
import { selectActiveTab, workspaceStore } from '@/workspace/store'
import {
  CatalogSearchSchema,
  CustomerSearchSchema,
  CustomersSearchSchema,
  DocumentSearchSchema,
  DocumentsSearchSchema,
  SettingsSearchSchema,
  targetToLocation,
} from '@/workspace/targets'

export interface RouterContext {
  queryClient: QueryClient
}

/**
 * Server down or not reachable (no answer, proxy error, 5xx) – the usual reason a page can't load. Every failed request is
 * an `ApiError`; anything else is an error in the app itself and must not send the user looking at the network.
 */
const unreachable = (error: unknown) => isApiError(error) && (error.status === 0 || error.status >= 500)

/** Instead of a blank page: what went wrong and „Erneut versuchen“ (runs the route's loading again). */
export function RouteError({ error, reset }: ErrorComponentProps) {
  const router = useRouter()
  const offline = unreachable(error)
  return (
    <div className="grid h-full place-items-center bg-white p-8" role="alert">
      <div className="flex max-w-[440px] flex-col items-start gap-3">
        <div className="h text-xl">{offline ? 'Server nicht erreichbar' : 'Die Seite konnte nicht geladen werden'}</div>
        <div className="text-ink-2">
          {offline
            ? 'Die Verbindung zum Server ist unterbrochen. Bitte Netzwerk prüfen und erneut versuchen.'
            : isApiError(error)
              ? error.message
              : 'Ein unerwarteter Fehler ist aufgetreten.'}
        </div>
        <Button
          variant="primary"
          onClick={() => {
            reset()
            void router.invalidate()
          }}
        >
          Erneut versuchen
        </Button>
      </div>
    </div>
  )
}

/** Shown while the session is checked (slow or unreachable server). */
function RoutePending() {
  return (
    <div className="grid h-full place-items-center bg-white p-8 text-ink-3" role="status">
      Verbindung zum Server wird hergestellt …
    </div>
  )
}

const rootRoute = createRootRouteWithContext<RouterContext>()({
  component: Outlet,
  errorComponent: RouteError,
  pendingComponent: RoutePending,
})

const loginRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: '/login',
  validateSearch: z.object({ redirect: z.string().optional().catch(undefined) }),
  beforeLoad: async ({ context }) => {
    const me = await context.queryClient.ensureQueryData(meQuery).catch(() => null)
    if (me) throw redirect({ to: '/' })
  },
  component: lazyRouteComponent(() => import('@/features/auth/LoginPage'), 'LoginPage'),
})

/** Signed-in area: the workspace shell. Route components render nothing – the shell renders the tabs. */
const appRoute = createRoute({
  getParentRoute: () => rootRoute,
  id: 'app',
  beforeLoad: async ({ context, location }) => {
    const me = await context.queryClient.ensureQueryData(meQuery)
    if (!me) throw redirect({ to: '/login', search: { redirect: location.href } })
    return { me }
  },
  component: AppShell,
})

const empty = () => null

const indexRoute = createRoute({
  getParentRoute: () => appRoute,
  path: '/',
  // Back to the tab that was active last time.
  beforeLoad: () => {
    throw redirect(targetToLocation(selectActiveTab(workspaceStore.getState()).target) as never)
  },
})
const documentsRoute = createRoute({
  getParentRoute: () => appRoute,
  path: '/belege',
  validateSearch: DocumentsSearchSchema,
  component: empty,
})
const documentRoute = createRoute({
  getParentRoute: () => appRoute,
  path: '/belege/$id',
  validateSearch: DocumentSearchSchema,
  component: empty,
})
const customersRoute = createRoute({
  getParentRoute: () => appRoute,
  path: '/kunden',
  validateSearch: CustomersSearchSchema,
  component: empty,
})
const customerRoute = createRoute({
  getParentRoute: () => appRoute,
  path: '/kunden/$id',
  validateSearch: CustomerSearchSchema,
  component: empty,
})
const catalogRoute = createRoute({
  getParentRoute: () => appRoute,
  path: '/artikel',
  validateSearch: CatalogSearchSchema,
  component: empty,
})
const settingsRoute = createRoute({
  getParentRoute: () => appRoute,
  path: '/einstellungen',
  validateSearch: SettingsSearchSchema,
  component: empty,
})

const routeTree = rootRoute.addChildren([
  loginRoute,
  appRoute.addChildren([indexRoute, documentsRoute, documentRoute, customersRoute, customerRoute, catalogRoute, settingsRoute]),
])

export function createAppRouter(queryClient: QueryClient, history?: RouterHistory) {
  return createRouter({
    routeTree,
    ...(history ? { history } : {}),
    context: { queryClient },
    defaultPreload: false,
    scrollRestoration: false,
    defaultErrorComponent: RouteError,
    defaultPendingComponent: RoutePending,
    defaultPendingMs: 500,
    defaultNotFoundComponent: () => <div className="p-8 text-ink-3">Diese Seite gibt es nicht.</div>,
  })
}

export type AppRouter = ReturnType<typeof createAppRouter>

declare module '@tanstack/react-router' {
  interface Register {
    router: AppRouter
  }
}

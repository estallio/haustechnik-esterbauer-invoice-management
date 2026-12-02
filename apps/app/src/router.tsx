import type { QueryClient } from '@tanstack/react-query'
import { Outlet, createRootRouteWithContext, createRoute, createRouter, lazyRouteComponent, redirect } from '@tanstack/react-router'
import type { RouterHistory } from '@tanstack/react-router'
import { z } from 'zod'
import { meQuery } from '@/api/queries'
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

const rootRoute = createRootRouteWithContext<RouterContext>()({ component: Outlet })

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
    defaultNotFoundComponent: () => <div className="p-8 text-ink-3">Diese Seite gibt es nicht.</div>,
  })
}

export type AppRouter = ReturnType<typeof createAppRouter>

declare module '@tanstack/react-router' {
  interface Register {
    router: AppRouter
  }
}

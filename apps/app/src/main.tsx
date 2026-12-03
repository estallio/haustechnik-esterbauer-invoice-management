import { MutationCache, QueryCache, QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { RouterProvider } from '@tanstack/react-router'
import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
import { toast } from 'sonner'
import { setUnauthorizedHandler } from '@/api/client'
import { qk } from '@/api/queries'
import { Toaster } from '@/components/ui/sonner'
import { TooltipProvider } from '@/components/ui/tooltip'
import { configureEditors } from '@/features/editor/editorStore'
import { errorMessage } from '@/lib/errors'
import { createAppRouter } from '@/router'
import { workspace } from '@/workspace/store'
import './styles.css'

const isSilent = (meta: Record<string, unknown> | undefined) => meta?.silent === true

// Gleiche Fehler (z. B. „Server nicht erreichbar“ aus mehreren Abfragen) nur einmal anzeigen.
const isNetworkError = (error: unknown) =>
  !!error && typeof error === 'object' && 'status' in error && Number((error as { status: unknown }).status) === 0
const toastId = (error: unknown, fallback?: string) => (isNetworkError(error) ? 'network' : fallback)

const queryClient = new QueryClient({
  defaultOptions: {
    queries: {
      staleTime: 30_000,
      retry: (count, error) => count < 2 && !(error && typeof error === 'object' && 'status' in error && Number(error.status) >= 400),
      refetchOnWindowFocus: false,
    },
  },
  // German error toasts for everything that isn't handled where it happens.
  queryCache: new QueryCache({
    onError: (error, query) => {
      if (!isSilent(query.meta)) toast.error(errorMessage(error), { id: toastId(error, `q-${query.queryHash}`) })
    },
  }),
  mutationCache: new MutationCache({
    onError: (error, _vars, _ctx, mutation) => {
      if (!isSilent(mutation.meta)) toast.error(errorMessage(error), { id: toastId(error) })
    },
  }),
})

const router = createAppRouter(queryClient)
configureEditors(queryClient)

// Session expired (401 from any API call): forget the user and go to the login.
setUnauthorizedHandler(() => {
  queryClient.setQueryData(qk.me, null)
  if (router.state.location.pathname !== '/login') {
    toast.error('Die Sitzung ist abgelaufen. Bitte neu anmelden.', { id: 'session' })
    void router.navigate({ to: '/login', search: { redirect: router.state.location.href } })
  }
})

// Development only: the assistant's workspace API in the browser console (`__workspace.openTabs([...], 'split')`).
if (import.meta.env.DEV) Object.assign(window, { __workspace: workspace })

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <QueryClientProvider client={queryClient}>
      <TooltipProvider delayDuration={400}>
        <RouterProvider router={router} />
        <Toaster position="bottom-right" closeButton />
      </TooltipProvider>
    </QueryClientProvider>
  </StrictMode>,
)

import { Sparkles } from 'lucide-react'
import { Suspense, lazy, useMemo } from 'react'
import { Button } from '@/components/ui/button'
import { cn } from '@/lib/utils'
import { TabContext } from '@/workspace/TabContext'
import { selectActiveTab, useWorkspace, workspaceStore } from '@/workspace/store'
import type { WorkspaceTab } from '@/workspace/store'

// Pages are loaded on demand (route-level code splitting): the shell stays small, the editor with dnd-kit only loads
// when a document is opened.
const DocumentsPage = lazy(() => import('@/features/documents/DocumentsPage').then((m) => ({ default: m.DocumentsPage })))
const DocumentTab = lazy(() => import('@/features/editor/DocumentTab').then((m) => ({ default: m.DocumentTab })))
const CustomersPage = lazy(() => import('@/features/customers/CustomersPage').then((m) => ({ default: m.CustomersPage })))
const CustomerView = lazy(() => import('@/features/customers/CustomerView').then((m) => ({ default: m.CustomerView })))
const CatalogPage = lazy(() => import('@/features/articles/CatalogPage').then((m) => ({ default: m.CatalogPage })))
const SettingsPage = lazy(() => import('@/features/settings/SettingsPage').then((m) => ({ default: m.SettingsPage })))

function TabBody({ tab }: { tab: WorkspaceTab }) {
  const target = tab.target
  switch (target.page) {
    case 'documents':
      return <DocumentsPage filter={target.filter ?? {}} />
    case 'document':
      return <DocumentTab id={target.id} />
    case 'customers':
      return <CustomersPage target={target} />
    case 'customer':
      return <CustomerView id={target.id} tab={target.tab ?? 'overview'} />
    case 'catalog':
      return <CatalogPage target={target} />
    case 'settings':
      return <SettingsPage section={target.section ?? 'company'} />
  }
}

function TabPane({ tab, inSplit, active }: { tab: WorkspaceTab; inSplit: boolean; active: boolean }) {
  const value = useMemo(() => ({ tabId: tab.id, target: tab.target, inSplit }), [tab.id, tab.target, inSplit])
  return (
    <TabContext.Provider value={value}>
      <section
        aria-label={tab.title}
        data-tab-pane={tab.id}
        className={cn(
          'relative flex min-h-0 min-w-0 flex-1 flex-col bg-white',
          inSplit && 'rounded-[10px] border border-line',
          inSplit && active && 'shadow-[0_0_0_2px_var(--color-brand-line)]',
        )}
        onMouseDownCapture={() => {
          if (!active) workspaceStore.getState().focusTab(tab.id)
        }}
      >
        <Suspense fallback={<div className="p-6 text-ink-3">Lädt …</div>}>
          <TabBody tab={tab} />
        </Suspense>
      </section>
    </TabContext.Provider>
  )
}

/** The workspace: the active tab, or two tabs side by side. */
export function WorkspaceContent() {
  const active = useWorkspace(selectActiveTab)
  const layout = useWorkspace((s) => s.layout)
  const splitTabIds = useWorkspace((s) => s.splitTabIds)
  const tabs = useWorkspace((s) => s.tabs)
  const notice = useWorkspace((s) => s.notice)
  const split =
    layout === 'split' ? splitTabIds.map((id) => tabs.find((t) => t.id === id)).filter((t): t is WorkspaceTab => Boolean(t)) : []

  return (
    <main className="relative flex min-w-0 flex-1 flex-col bg-white" aria-label="Arbeitsbereich">
      {notice && (
        <div className="navnote" role="status">
          <Sparkles className="size-4" aria-hidden="true" />
          {notice.message}
          <span className="flex-1" />
          {layout === 'split' && (
            <Button variant="ghost" size="sm" onClick={() => workspaceStore.getState().setSplit(null)}>
              Nur einen zeigen
            </Button>
          )}
          {notice.undo && (
            <Button variant="ghost" size="sm" onClick={() => workspaceStore.getState().undoNotice()}>
              Rückgängig
            </Button>
          )}
          <Button variant="ghost" size="sm" onClick={() => workspaceStore.getState().dismissNotice()}>
            Ausblenden
          </Button>
        </div>
      )}
      {split.length === 2 ? (
        <div className="grid min-h-0 flex-1 grid-cols-2 gap-3.5 bg-side p-3.5">
          {split.map((tab) => (
            <TabPane key={tab.id} tab={tab} inSplit active={tab.id === active.id} />
          ))}
        </div>
      ) : (
        <TabPane key={active.id} tab={active} inSplit={false} active />
      )}
    </main>
  )
}

import { Sparkles } from 'lucide-react'
import { Fragment, Suspense, lazy, memo, useMemo, useRef } from 'react'
import { ResizeHandle } from '@/components/ResizeHandle'
import { Button } from '@/components/ui/button'
import { TabContext } from '@/workspace/TabContext'
import { useWorkspace, workspaceStore } from '@/workspace/store'
import type { TabGroup, WorkspaceTab } from '@/workspace/store'
import { PANE_SIZES, useUi, uiStore } from '@/workspace/ui'
import { GroupTabBar, PaneDropOverlay, TabDragProvider, usePaneDrop } from './WorkspaceTabs'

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

/** A tab's page (memoized: resizing the panes doesn't re-render the pages). */
const TabPane = memo(function TabPane({ tab, inSplit }: { tab: WorkspaceTab; inSplit: boolean }) {
  const value = useMemo(() => ({ tabId: tab.id, target: tab.target, inSplit }), [tab.id, tab.target, inSplit])
  return (
    <TabContext.Provider value={value}>
      <section aria-label={tab.title} data-tab-pane={tab.id} className="relative flex min-h-0 min-w-0 flex-1 flex-col bg-white">
        <Suspense fallback={<div className="p-6 text-ink-3">Lädt …</div>}>
          <TabBody tab={tab} />
        </Suspense>
      </section>
    </TabContext.Provider>
  )
})

/** One tab group: its tab bar and the tab it shows. Clicking or focusing into it makes it the active group. */
const GroupPane = memo(function GroupPane({ group, index, count }: { group: TabGroup; index: number; count: number }) {
  const tab = useWorkspace((s) => s.tabs.find((t) => t.id === group.activeTabId))
  const active = useWorkspace((s) => s.activeGroupId === group.id)
  const { setNodeRef, drop } = usePaneDrop(group.id)
  const focus = () => {
    if (!active) workspaceStore.getState().focusGroup(group.id)
  }
  return (
    <div
      className="flex min-h-0 min-w-0 flex-1 flex-col"
      data-group-id={group.id}
      data-active={count > 1 ? active : undefined}
      onMouseDownCapture={focus}
      onFocusCapture={focus}
    >
      <GroupTabBar group={group} index={index} count={count} />
      <div ref={setNodeRef} className="relative flex min-h-0 min-w-0 flex-1 flex-col">
        {tab && <TabPane key={tab.id} tab={tab} inSplit={count > 1} />}
        <PaneDropOverlay drop={drop} />
      </div>
    </div>
  )
})

/** Each tab group keeps at least this width when the divider is dragged. */
const MIN_GROUP_WIDTH = 320

/** Share of the left group, so that both groups keep their minimum width (if there is room for it). */
function clampRatio(ratio: number, width: number): number {
  const min = Math.max(PANE_SIZES.split.min, MIN_GROUP_WIDTH / Math.max(width, 1))
  const max = Math.min(PANE_SIZES.split.max, 1 - MIN_GROUP_WIDTH / Math.max(width, 1))
  return min > max ? 0.5 : Math.min(max, Math.max(min, ratio))
}

/** The workspace: one tab group, or two side by side with a divider to resize them. */
export function WorkspaceContent() {
  const groups = useWorkspace((s) => s.groups)
  const layout = useWorkspace((s) => s.layout)
  const notice = useWorkspace((s) => s.notice)
  const ratio = useUi((s) => s.sizes.split)
  const container = useRef<HTMLDivElement>(null)
  const setSize = (value: number) => uiStore.getState().setSize('split', clampRatio(value, container.current?.clientWidth ?? 0))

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
      <TabDragProvider>
        <div ref={container} className="flex min-h-0 flex-1">
          {groups.map((group, index) => (
            <Fragment key={group.id}>
              {index > 0 && (
                <ResizeHandle
                  label="Breite der Tab-Bereiche ändern"
                  className="resizer-line"
                  value={ratio}
                  min={PANE_SIZES.split.min}
                  max={PANE_SIZES.split.max}
                  step={0.02}
                  perPixel={() => 1 / Math.max(1, container.current?.clientWidth ?? 1)}
                  onChange={setSize}
                  onReset={() => setSize(PANE_SIZES.split.initial)}
                />
              )}
              <div
                className="flex min-h-0 min-w-0 basis-0"
                style={{
                  flexGrow: groups.length > 1 ? (index === 0 ? ratio : 1 - ratio) : 1,
                  minWidth: groups.length > 1 ? 'min(320px, 50%)' : 0,
                }}
              >
                <GroupPane group={group} index={index} count={groups.length} />
              </div>
            </Fragment>
          ))}
        </div>
      </TabDragProvider>
    </main>
  )
}

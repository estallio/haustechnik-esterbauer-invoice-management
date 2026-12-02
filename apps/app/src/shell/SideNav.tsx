import { FileText, Package, PanelLeftClose, PanelLeftOpen, Plus, SlidersHorizontal, Users } from 'lucide-react'
import { useRef } from 'react'
import type { CSSProperties, ReactNode } from 'react'
import { useMe } from '@/api/queries'
import { ResizeHandle } from '@/components/ResizeHandle'
import { useViewCounts } from '@/features/documents/views'
import { cn } from '@/lib/utils'
import { linkHandlers } from '@/workspace/links'
import { HOME_TAB_ID, selectActiveTab, useWorkspace } from '@/workspace/store'
import { DOCUMENT_VIEWS, DOCUMENT_VIEW_LABELS, navAreaOf } from '@/workspace/targets'
import type { AppTarget, DocumentView } from '@/workspace/targets'
import { PANE_SIZES, uiStore, useUi } from '@/workspace/ui'

const VIEW_TONE: Record<DocumentView, string> = { todo: 'late', drafts: 'draft', 'open-invoices': 'open', 'offers-sent': 'sent' }

/** Width of the collapsed navigation (icons only). */
const COLLAPSED_WIDTH = 56
/** Dragging the divider below this width collapses the navigation, dragging a collapsed one beyond it expands it. */
const COLLAPSE_BELOW = 120

export function SideNav() {
  const me = useMe()
  // A user setting only (button or dragging the divider) – never depends on the tab that is shown or focused.
  const collapsed = useUi((s) => s.sidebarCollapsed)
  const width = useUi((s) => s.sizes.sidebar)
  const toggle = useUi((s) => s.toggleSidebar)
  const navigate = useWorkspace((s) => s.navigate)
  const active = useWorkspace(selectActiveTab)
  const counts = useViewCounts()
  const area = navAreaOf(active.target)
  const currentView = active.id === HOME_TAB_ID && active.target.page === 'documents' ? active.target.filter?.view : undefined

  const item = (label: string, icon: ReactNode, target: AppTarget, current: boolean) => (
    <button
      type="button"
      className={cn('nav max-[1100px]:size-10 max-[1100px]:justify-center max-[1100px]:p-0', collapsed && 'size-10 justify-center p-0')}
      aria-current={current ? 'page' : undefined}
      aria-label={label}
      title={collapsed ? label : undefined}
      {...linkHandlers(target, { onClick: () => navigate(target) })}
    >
      {icon}
      {!collapsed && <span className="truncate max-[1100px]:hidden">{label}</span>}
    </button>
  )

  // Width when a drag started: a drag that ends collapsed keeps it (expanding again restores it).
  const startWidth = useRef(width)
  const resize = (value: number) => {
    const ui = uiStore.getState()
    if (value < COLLAPSE_BELOW) ui.setSidebarCollapsed(true)
    else {
      ui.setSidebarCollapsed(false)
      if (value >= PANE_SIZES.sidebar.min) ui.setSize('sidebar', value)
    }
  }

  return (
    <>
      <nav
        aria-label="Bereiche"
        className={cn(
          'flex flex-none flex-col gap-0.5 border-r border-line bg-side px-2 py-2.5 max-[1100px]:w-14 max-[1100px]:items-center',
          collapsed ? 'w-14 items-center' : 'w-[min(var(--nav-w),25vw)]',
        )}
        style={{ '--nav-w': `${width}px` } as CSSProperties}
      >
        {item(
          'Angebote & Rechnungen',
          <FileText className="size-4 flex-none" />,
          { page: 'documents' },
          area === 'documents' && !currentView,
        )}
        {item('Kunden', <Users className="size-4 flex-none" />, { page: 'customers' }, area === 'customers')}
        {item('Artikel & Kataloge', <Package className="size-4 flex-none" />, { page: 'catalog' }, area === 'catalog')}
        {!collapsed && <div className="navh max-[1100px]:hidden">Ansichten</div>}
        {!collapsed &&
          DOCUMENT_VIEWS.map((view) => (
            <button
              key={view}
              type="button"
              className="nav max-[1100px]:hidden"
              aria-current={currentView === view ? 'page' : undefined}
              {...linkHandlers(
                { page: 'documents', filter: { view } },
                { onClick: () => navigate({ page: 'documents', filter: { view } }) },
              )}
            >
              <span className={cn('st', VIEW_TONE[view])} aria-hidden="true" />
              <span className="truncate">{DOCUMENT_VIEW_LABELS[view]}</span>
              <span className="c">{counts[view] ?? ''}</span>
            </button>
          ))}
        {!collapsed && (
          <button
            type="button"
            className="nav text-ink-3 max-[1100px]:hidden"
            title="Eigene Ansichten kommen später"
            disabled
            aria-disabled="true"
          >
            <Plus className="size-3.5 flex-none" aria-hidden="true" />
            <span>Ansicht speichern</span>
          </button>
        )}
        <div className="flex-1" />
        {me.data?.role === 'admin' &&
          item('Einstellungen', <SlidersHorizontal className="size-4 flex-none" />, { page: 'settings' }, area === 'settings')}
        <button
          type="button"
          className={cn('nav text-ink-3 max-[1100px]:hidden', collapsed && 'size-10 justify-center p-0')}
          onClick={toggle}
          aria-label={collapsed ? 'Navigation ausklappen' : 'Navigation einklappen'}
          title={collapsed ? 'Navigation ausklappen' : 'Navigation einklappen'}
        >
          {collapsed ? <PanelLeftOpen className="size-4" /> : <PanelLeftClose className="size-4" />}
          {!collapsed && <span>Einklappen</span>}
        </button>
      </nav>
      <ResizeHandle
        label="Breite der Navigation ändern"
        className="max-[1100px]:hidden"
        value={collapsed ? COLLAPSED_WIDTH : width}
        min={COLLAPSED_WIDTH}
        max={PANE_SIZES.sidebar.max}
        step={16}
        perPixel={1}
        onChange={resize}
        onStart={() => {
          startWidth.current = uiStore.getState().sizes.sidebar
        }}
        onRelease={() => {
          if (uiStore.getState().sidebarCollapsed) uiStore.getState().setSize('sidebar', startWidth.current)
        }}
        onReset={() => {
          uiStore.getState().setSidebarCollapsed(false)
          uiStore.getState().setSize('sidebar', PANE_SIZES.sidebar.initial)
        }}
      />
    </>
  )
}

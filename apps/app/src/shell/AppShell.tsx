import { useEffect } from 'react'
import type { ReactNode } from 'react'
import { useMe } from '@/api/queries'
import { ResizeHandle } from '@/components/ResizeHandle'
import { PANE_SIZES, useUi, uiStore } from '@/workspace/ui'
import { useWorkspace } from '@/workspace/store'
import type { WorkspaceState } from '@/workspace/store'
import type { AppPage } from '@/workspace/targets'
import { ConvertOfferDialog } from '@/features/documents/ConvertOfferDialog'
import { IssueDialog } from '@/features/documents/IssueDialog'
import { SendMailDialog } from '@/features/documents/SendMailDialog'
import { CommandPalette } from './CommandPalette'
import { ContextPane } from './ContextPane'
import { SideNav } from './SideNav'
import { TopBar } from './TopBar'
import { UrlSync } from './UrlSync'
import { WorkspaceContent } from './WorkspaceContent'

/** Pages that show their details themselves (customers, settings) need the context pane only for the assistant. */
const needsContext = (page: AppPage) => page !== 'customers' && page !== 'customer' && page !== 'settings'

/**
 * Whether a shown tab needs the context pane. With two groups: either one – so clicking from one pane into the other
 * never shows/hides the context pane (no layout jump).
 */
const selectNeedsContext = (s: WorkspaceState) =>
  s.groups.some(
    (g) =>
      (s.groups.length > 1 || g.id === s.activeGroupId) &&
      needsContext(s.tabs.find((t) => t.id === g.activeTabId)?.target.page ?? 'documents'),
  )

/** The context pane with a divider to resize it (details/assistant and preview remember their own width). */
function ContextFrame({ children }: { children: ReactNode }) {
  const size = useUi((s) => (s.contextTab === 'preview' ? 'preview' : 'context'))
  const width = useUi((s) => s.sizes[size])
  const setSize = (value: number) => uiStore.getState().setSize(size, value)
  return (
    <>
      <ResizeHandle
        label="Breite des Kontextbereichs ändern"
        className="max-[1100px]:hidden"
        value={width}
        min={PANE_SIZES[size].min}
        max={PANE_SIZES[size].max}
        step={16}
        perPixel={-1}
        onChange={setSize}
        onReset={() => setSize(PANE_SIZES[size].initial)}
      />
      <div
        className="flex min-w-0 flex-none max-[1100px]:hidden [&>aside]:w-full [&>aside]:min-w-0"
        style={{ width: `min(${width}px, 45vw)` }}
      >
        {children}
      </div>
    </>
  )
}

/** Variante 4 · Übersichtlich: top bar, navigation left, tab groups (each with its tab bar), context pane right. */
export function AppShell() {
  const me = useMe()
  const ensureUser = useWorkspace((s) => s.ensureUser)
  const setPaletteOpen = useUi((s) => s.setPaletteOpen)
  const contextOpen = useUi((s) => s.contextOpen)
  const contextTab = useUi((s) => s.contextTab)
  const pagesNeedContext = useWorkspace(selectNeedsContext)
  const showContext = contextOpen && (contextTab === 'assistant' || pagesNeedContext)

  useEffect(() => {
    if (me.data) ensureUser(me.data.id)
  }, [me.data, ensureUser])

  // Strg/⌘ K: command palette.
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if ((e.ctrlKey || e.metaKey) && !e.altKey && e.key.toLowerCase() === 'k') {
        e.preventDefault()
        setPaletteOpen(true)
      }
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [setPaletteOpen])

  return (
    // `clip`, not `hidden`: a hidden overflow can still be scrolled by the browser (focus, opening a select), and then the
    // whole app sits shifted to the left with no way back.
    <div className="flex h-full min-w-0 flex-col overflow-clip bg-white">
      <UrlSync />
      <TopBar />
      <div className="flex min-h-0 flex-1">
        <SideNav />
        <WorkspaceContent />
        {showContext && (
          <ContextFrame>
            <ContextPane />
          </ContextFrame>
        )}
      </div>
      <CommandPalette />
      <ConvertOfferDialog />
      <IssueDialog />
      <SendMailDialog />
    </div>
  )
}

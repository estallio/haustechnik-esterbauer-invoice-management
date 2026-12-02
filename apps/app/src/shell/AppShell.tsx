import { useEffect } from 'react'
import { useMe } from '@/api/queries'
import { useUi } from '@/workspace/ui'
import { selectActiveTab, useWorkspace } from '@/workspace/store'
import { ConvertOfferDialog } from '@/features/documents/ConvertOfferDialog'
import { IssueDialog } from '@/features/documents/IssueDialog'
import { CommandPalette } from './CommandPalette'
import { ContextPane } from './ContextPane'
import { SideNav } from './SideNav'
import { TopBar } from './TopBar'
import { UrlSync } from './UrlSync'
import { WorkspaceContent } from './WorkspaceContent'
import { WorkspaceTabs } from './WorkspaceTabs'

/** Variante 4 · Übersichtlich: top bar, workspace tabs, navigation left, workspace, context pane right. */
export function AppShell() {
  const me = useMe()
  const ensureUser = useWorkspace((s) => s.ensureUser)
  const setPaletteOpen = useUi((s) => s.setPaletteOpen)
  const contextOpen = useUi((s) => s.contextOpen)
  const contextTab = useUi((s) => s.contextTab)
  const activePage = useWorkspace((s) => selectActiveTab(s).target.page)
  // Pages that show their details themselves (customers, settings) need the pane only for the assistant.
  const showContext =
    contextOpen && (contextTab === 'assistant' || (activePage !== 'customers' && activePage !== 'customer' && activePage !== 'settings'))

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
    <div className="flex h-full min-w-0 flex-col overflow-hidden bg-white">
      <UrlSync />
      <TopBar />
      <WorkspaceTabs />
      <div className="flex min-h-0 flex-1">
        <SideNav />
        <WorkspaceContent />
        {showContext && <ContextPane />}
      </div>
      <CommandPalette />
      <ConvertOfferDialog />
      <IssueDialog />
    </div>
  )
}

import { Columns2, FileText, Package, PanelRightOpen, SlidersHorizontal, Sparkles, User, Users, X } from 'lucide-react'
import { useState } from 'react'
import type { DragEvent, ReactNode } from 'react'
import { Button } from '@/components/ui/button'
import { ContextMenu, ContextMenuContent, ContextMenuItem, ContextMenuSeparator, ContextMenuTrigger } from '@/components/ui/context-menu'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'
import { closeTabSafely } from '@/features/editor/editorStore'
import { cn } from '@/lib/utils'
import { HOME_TAB_ID, useWorkspace, workspaceStore } from '@/workspace/store'
import type { WorkspaceTab } from '@/workspace/store'
import type { AppTarget } from '@/workspace/targets'
import { useUi } from '@/workspace/ui'

export function tabIcon(target: AppTarget): ReactNode {
  const cls = 'size-4 flex-none'
  switch (target.page) {
    case 'documents':
    case 'document':
      return <FileText className={cls} aria-hidden="true" />
    case 'customers':
      return <Users className={cls} aria-hidden="true" />
    case 'customer':
      return <User className={cls} aria-hidden="true" />
    case 'catalog':
      return <Package className={cls} aria-hidden="true" />
    case 'settings':
      return <SlidersHorizontal className={cls} aria-hidden="true" />
  }
}

/** Open documents/customers as tabs (voice.css `.wt`); the first tab holds the list pages. */
export function WorkspaceTabs() {
  const tabs = useWorkspace((s) => s.tabs)
  const activeTabId = useWorkspace((s) => s.activeTabId)
  const layout = useWorkspace((s) => s.layout)
  const splitTabIds = useWorkspace((s) => s.splitTabIds)
  const { focusTab, closeOtherTabs, moveTab, setSplit, toggleSplit } = workspaceStore.getState()
  // Unsaved changes are saved first; the tab stays open if that fails.
  const closeTab = (id: string) => void closeTabSafely(id)
  const [dragId, setDragId] = useState<string | null>(null)
  const contextOpen = useUi((s) => s.contextOpen)
  const setContextOpen = useUi((s) => s.setContextOpen)

  const onDrop = (event: DragEvent, targetId: string) => {
    event.preventDefault()
    if (!dragId || dragId === targetId) return
    moveTab(
      dragId,
      tabs.findIndex((t) => t.id === targetId),
    )
    setDragId(null)
  }

  const renderTab = (tab: WorkspaceTab) => {
    const home = tab.id === HOME_TAB_ID
    const inSplit = layout === 'split' && splitTabIds.includes(tab.id)
    const selected = tab.id === activeTabId || inSplit
    const tabEl = (
      <div
        role="tab"
        aria-selected={selected}
        tabIndex={tab.id === activeTabId ? 0 : -1}
        data-tab-id={tab.id}
        className={cn('wtab', home && 'home', tab.openedBy === 'assistant' && 'ai', inSplit && 'split', dragId === tab.id && 'dragging')}
        title={tab.openedBy === 'assistant' ? `${tab.title} – vom Assistenten geöffnet` : tab.title}
        draggable={!home}
        onDragStart={(e) => {
          setDragId(tab.id)
          e.dataTransfer.effectAllowed = 'move'
        }}
        onDragEnd={() => setDragId(null)}
        onDragOver={(e) => dragId && e.preventDefault()}
        onDrop={(e) => onDrop(e, tab.id)}
        onClick={() => focusTab(tab.id)}
        onKeyDown={(e) => {
          if (e.key === 'Enter' || e.key === ' ') focusTab(tab.id)
        }}
        onAuxClick={(e) => {
          if (e.button === 1 && !home) closeTab(tab.id)
        }}
      >
        {tab.openedBy === 'assistant' && !home ? (
          <Sparkles className="size-3.5 flex-none text-brand-strong" aria-hidden="true" />
        ) : (
          tabIcon(tab.target)
        )}
        <span className="tt">{tab.title}</span>
        {tab.dirty && <span className="size-1.5 flex-none rounded-full bg-brand" aria-label="ungespeichert" />}
        {!home && (
          <button
            type="button"
            className="x"
            aria-label={`${tab.title} schließen`}
            onClick={(e) => {
              e.stopPropagation()
              closeTab(tab.id)
            }}
          >
            <X className="size-3.5" />
          </button>
        )}
      </div>
    )
    return (
      <ContextMenu key={tab.id}>
        <ContextMenuTrigger asChild>{tabEl}</ContextMenuTrigger>
        <ContextMenuContent className="w-60">
          {tab.id !== activeTabId && (
            <ContextMenuItem onSelect={() => setSplit([activeTabId, tab.id])}>
              <Columns2 /> Neben aktivem Tab anzeigen
            </ContextMenuItem>
          )}
          {layout === 'split' && (
            <ContextMenuItem onSelect={() => setSplit(null)}>
              <Columns2 /> Nur einen Tab zeigen
            </ContextMenuItem>
          )}
          {!home && (
            <>
              <ContextMenuSeparator />
              <ContextMenuItem onSelect={() => closeTab(tab.id)}>Schließen</ContextMenuItem>
            </>
          )}
          <ContextMenuItem onSelect={() => closeOtherTabs(tab.id)}>Andere Tabs schließen</ContextMenuItem>
        </ContextMenuContent>
      </ContextMenu>
    )
  }

  return (
    <div className="wt" role="tablist" aria-label="Geöffnete Bereiche">
      {tabs.map(renderTab)}
      <div className="flex-1" />
      <Tooltip>
        <TooltipTrigger asChild>
          <Button
            variant="ghost"
            size="icon-sm"
            className={cn('mb-1 self-center', layout === 'split' && 'bg-brand-soft text-brand-deep')}
            aria-pressed={layout === 'split'}
            aria-label="Zwei Tabs nebeneinander"
            disabled={tabs.length < 2}
            onClick={toggleSplit}
          >
            <Columns2 />
          </Button>
        </TooltipTrigger>
        <TooltipContent>{layout === 'split' ? 'Nur einen Tab zeigen' : 'Zwei Tabs nebeneinander (Vergleich)'}</TooltipContent>
      </Tooltip>
      {!contextOpen && (
        <Button
          variant="ghost"
          size="icon-sm"
          className="mb-1 self-center"
          aria-label="Kontextbereich einblenden"
          title="Kontextbereich einblenden"
          onClick={() => setContextOpen(true)}
        >
          <PanelRightOpen />
        </Button>
      )}
    </div>
  )
}

// Tab bars of the tab groups (voice.css `.wt`) and dragging tabs like in a browser: while a tab is dragged the other
// tabs slide aside to show where it lands (also in the other group's bar); dropping it on a pane moves it into that
// group, on the right half of the only pane it opens a second group (split view). Nothing changes until the drop.
import { DndContext, DragOverlay, PointerSensor, closestCenter, pointerWithin, useDroppable, useSensor, useSensors } from '@dnd-kit/core'
import type { CollisionDetection, DragEndEvent, DragMoveEvent, DragOverEvent, DragStartEvent } from '@dnd-kit/core'
import { SortableContext, arrayMove, horizontalListSortingStrategy, useSortable } from '@dnd-kit/sortable'
import { CSS } from '@dnd-kit/utilities'
import { Columns2, FileText, Package, PanelRightOpen, SlidersHorizontal, Sparkles, User, Users, X } from 'lucide-react'
import { createContext, useContext, useMemo, useState } from 'react'
import type { KeyboardEvent, ReactNode } from 'react'
import { Button } from '@/components/ui/button'
import { ContextMenu, ContextMenuContent, ContextMenuItem, ContextMenuSeparator, ContextMenuTrigger } from '@/components/ui/context-menu'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'
import { closeTabSafely } from '@/features/editor/editorStore'
import { cn } from '@/lib/utils'
import { HOME_TAB_ID, MAX_GROUPS, groupOf, useWorkspace, workspaceStore } from '@/workspace/store'
import type { TabGroup, WorkspaceTab } from '@/workspace/store'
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

// ---------- Dragging tabs ----------

/** Where a dragged tab would land on a pane: the right half (new group) or the whole pane (move into its group). */
export interface PaneDrop {
  groupId: string
  zone: 'right' | 'all'
}

interface TabDrag {
  activeId: string
  /** Draggable tabs per group while dragging (the home tab is fixed); the bars render this order. */
  order: Record<string, string[]>
  pane: PaneDrop | null
}

const TabDragContext = createContext<TabDrag | null>(null)

type DragData = { type: 'tab'; groupId: string } | { type: 'strip'; groupId: string } | { type: 'pane'; groupId: string }
const dataOf = (value: unknown) => value as DragData | undefined

const storeOrder = (groups: readonly TabGroup[]): Record<string, string[]> =>
  Object.fromEntries(groups.map((g) => [g.id, g.tabIds.filter((id) => id !== HOME_TAB_ID)]))
const groupInOrder = (order: Record<string, string[]>, id: string) => Object.keys(order).find((g) => order[g]!.includes(id))

/** Over a tab bar: the nearest tab of that bar (or the bar itself); else the pane under the pointer. */
const collision: CollisionDetection = (args) => {
  const within = pointerWithin(args)
  const strip = within.find((c) => dataOf(c.data?.droppableContainer?.data.current)?.type === 'strip')
  if (strip) {
    const groupId = dataOf(strip.data?.droppableContainer?.data.current)?.groupId
    const tabs = args.droppableContainers.filter((c) => {
      const data = dataOf(c.data.current)
      return data?.type === 'tab' && data.groupId === groupId
    })
    const nearest = tabs.length > 0 ? closestCenter({ ...args, droppableContainers: tabs }) : []
    return nearest.length > 0 ? nearest.slice(0, 1) : [strip]
  }
  const pane = within.find((c) => dataOf(c.data?.droppableContainer?.data.current)?.type === 'pane')
  return pane ? [pane] : []
}

/** Small threshold: a click focuses, a drag moves. */
const POINTER_OPTIONS = { activationConstraint: { distance: 5 } }

const accessibility = {
  screenReaderInstructions: { draggable: 'Tab zum Verschieben mit der Maus ziehen – auch in die andere Hälfte oder an den rechten Rand.' },
  announcements: {
    onDragStart: () => 'Tab wird verschoben.',
    onDragOver: () => undefined,
    onDragMove: () => undefined,
    onDragEnd: ({ over }: DragEndEvent) => (over ? 'Tab verschoben.' : 'Nicht verschoben.'),
    onDragCancel: () => 'Verschieben abgebrochen.',
  },
}

/** Drag & drop of tabs for all tab bars and panes inside. */
export function TabDragProvider({ children }: { children: ReactNode }) {
  const sensors = useSensors(useSensor(PointerSensor, POINTER_OPTIONS))
  const [drag, setDrag] = useState<TabDrag | null>(null)
  const tabs = useWorkspace((s) => s.tabs)
  const dragged = drag ? tabs.find((t) => t.id === drag.activeId) : undefined

  const paneDrop = (
    groupId: string,
    rect: { left: number; width: number } | null,
    pointerX: number | null,
    tabId: string,
  ): PaneDrop | null => {
    const { groups } = workspaceStore.getState()
    if (groups.length < MAX_GROUPS) {
      // One group: the right half opens a second group.
      return rect && pointerX !== null && pointerX > rect.left + rect.width / 2 ? { groupId, zone: 'right' } : null
    }
    return groupOf({ groups }, tabId)?.id === groupId ? null : { groupId, zone: 'all' }
  }

  const pointerX = (event: DragMoveEvent | DragOverEvent): number | null => {
    const start = event.activatorEvent as PointerEvent | null
    return start && 'clientX' in start ? start.clientX + event.delta.x : null
  }

  const onDragStart = ({ active }: DragStartEvent) => {
    setDrag({ activeId: String(active.id), order: storeOrder(workspaceStore.getState().groups), pane: null })
  }

  const onDragOver = (event: DragOverEvent) => {
    const { active, over } = event
    const id = String(active.id)
    const data = dataOf(over?.data.current)
    setDrag((d) => {
      if (!d) return d
      if (!over || !data) return { ...d, pane: null }
      if (data.type === 'pane') {
        // Over a pane the bars show the tabs as they are; the pane shows where the tab would go.
        return { ...d, order: storeOrder(workspaceStore.getState().groups), pane: paneDrop(data.groupId, over.rect, pointerX(event), id) }
      }
      const from = groupInOrder(d.order, id)
      const to = data.groupId
      if (!from || from === to) return d.pane ? { ...d, pane: null } : d
      // Into the other bar: the tabs there slide aside at the place under the pointer.
      const target = d.order[to]!
      const overIndex = data.type === 'tab' ? target.indexOf(String(over.id)) : -1
      const right = active.rect.current.translated && active.rect.current.translated.left > over.rect.left + over.rect.width / 2
      const index = overIndex < 0 ? target.length : overIndex + (right ? 1 : 0)
      const order = {
        ...d.order,
        [from]: d.order[from]!.filter((t) => t !== id),
        [to]: [...target.slice(0, index), id, ...target.slice(index)],
      }
      return { ...d, order, pane: null }
    })
  }

  const onDragMove = (event: DragMoveEvent) => {
    const data = dataOf(event.over?.data.current)
    if (data?.type !== 'pane') return
    const pane = paneDrop(data.groupId, event.over!.rect, pointerX(event), String(event.active.id))
    setDrag((d) => (d && (d.pane?.zone !== pane?.zone || d.pane?.groupId !== pane?.groupId) ? { ...d, pane } : d))
  }

  const onDragEnd = ({ active, over }: DragEndEvent) => {
    const d = drag
    setDrag(null)
    const data = dataOf(over?.data.current)
    if (!d || !over || !data) return
    const id = String(active.id)
    const ws = workspaceStore.getState()
    if (data.type === 'pane') {
      if (d.pane?.zone === 'right') ws.moveTabToGroup(id, 'new')
      else if (d.pane?.zone === 'all') ws.moveTabToGroup(id, d.pane.groupId)
      return
    }
    const groupId = groupInOrder(d.order, id)
    if (!groupId) return
    let ids = d.order[groupId]!
    if (data.type === 'tab' && String(over.id) !== id) {
      const overIndex = ids.indexOf(String(over.id))
      if (overIndex >= 0) ids = arrayMove(ids, ids.indexOf(id), overIndex)
    }
    const group = ws.groups.find((g) => g.id === groupId)
    const offset = group?.tabIds[0] === HOME_TAB_ID ? 1 : 0
    const index = ids.indexOf(id) + offset
    if (group && group.tabIds.indexOf(id) === index) return ws.focusTab(id)
    ws.moveTabToGroup(id, groupId, index)
  }

  return (
    <DndContext
      sensors={sensors}
      collisionDetection={collision}
      accessibility={accessibility}
      onDragStart={onDragStart}
      onDragOver={onDragOver}
      onDragMove={onDragMove}
      onDragEnd={onDragEnd}
      onDragCancel={() => setDrag(null)}
    >
      <TabDragContext.Provider value={drag}>{children}</TabDragContext.Provider>
      <DragOverlay dropAnimation={null} zIndex={60}>
        {dragged ? (
          <div className="wtab dragover" aria-hidden="true">
            {tabIcon(dragged.target)}
            <span className="tt">{dragged.title}</span>
          </div>
        ) : null}
      </DragOverlay>
    </DndContext>
  )
}

/** Drop target of a pane (moving a tab into its group / splitting) and what to highlight while dragging. */
export function usePaneDrop(groupId: string): { setNodeRef: (node: HTMLElement | null) => void; drop: PaneDrop | null } {
  const { setNodeRef } = useDroppable({ id: `pane:${groupId}`, data: { type: 'pane', groupId } satisfies DragData })
  const drag = useContext(TabDragContext)
  return { setNodeRef, drop: drag?.pane?.groupId === groupId ? drag.pane : null }
}

/** Highlight on a pane while a tab is dragged over it. */
export function PaneDropOverlay({ drop }: { drop: PaneDrop | null }) {
  if (!drop) return null
  return (
    <div className={cn('panedrop', drop.zone === 'right' && 'right')} aria-hidden="true">
      <span>{drop.zone === 'right' ? 'Rechts daneben öffnen' : 'In diese Seite verschieben'}</span>
    </div>
  )
}

// ---------- Tab bar ----------

interface TabProps {
  tab: WorkspaceTab
  group: TabGroup
  sortable?: ReturnType<typeof useSortable>
}

/** Arrow keys, Home and End move the focus within the tab bar; Enter or Space shows the focused tab. */
function moveTabFocus(event: KeyboardEvent<HTMLElement>): void {
  const tabs = [...(event.currentTarget.closest('[role="tablist"]')?.querySelectorAll<HTMLElement>('[role="tab"]') ?? [])]
  const index = tabs.indexOf(event.currentTarget)
  let next: number
  if (event.key === 'ArrowRight') next = (index + 1) % tabs.length
  else if (event.key === 'ArrowLeft') next = (index - 1 + tabs.length) % tabs.length
  else if (event.key === 'Home') next = 0
  else if (event.key === 'End') next = tabs.length - 1
  else return
  if (event.ctrlKey || event.metaKey || event.altKey) return
  event.preventDefault()
  tabs[next]?.focus()
}

function Tab({ tab, group, sortable }: TabProps) {
  const groups = useWorkspace((s) => s.groups)
  const { focusTab, closeOtherTabs, moveTabToGroup, setSplit } = workspaceStore.getState()
  // Unsaved changes are saved first; the tab stays open if that fails.
  const closeTab = (id: string) => void closeTabSafely(id)
  const home = tab.id === HOME_TAB_ID
  const selected = group.activeTabId === tab.id
  const otherGroup = groups.find((g) => g.id !== group.id)
  const style = sortable ? { transform: CSS.Translate.toString(sortable.transform), transition: sortable.transition } : undefined

  const tabEl = (
    <div
      ref={sortable?.setNodeRef}
      style={style}
      role="tab"
      aria-selected={selected}
      tabIndex={selected ? 0 : -1}
      data-tab-id={tab.id}
      className={cn('wtab', home && 'home', tab.openedBy === 'assistant' && 'ai', sortable?.isDragging && 'dragging')}
      title={tab.openedBy === 'assistant' ? `${tab.title} – vom Assistenten geöffnet` : tab.title}
      {...(sortable ? { ...sortable.attributes, ...sortable.listeners, role: 'tab', tabIndex: selected ? 0 : -1 } : {})}
      onClick={() => focusTab(tab.id)}
      onKeyDown={(e) => {
        if (e.target !== e.currentTarget) return // the × has its own keys
        if (e.key === 'Enter' || e.key === ' ') {
          e.preventDefault()
          focusTab(tab.id)
        } else moveTabFocus(e)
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
          onPointerDown={(e) => e.stopPropagation()}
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
    <ContextMenu>
      <ContextMenuTrigger asChild>{tabEl}</ContextMenuTrigger>
      <ContextMenuContent className="w-64">
        {!home && !otherGroup && (
          <ContextMenuItem onSelect={() => moveTabToGroup(tab.id, 'new')}>
            <Columns2 /> Rechts daneben öffnen
          </ContextMenuItem>
        )}
        {!home && otherGroup && (
          <ContextMenuItem onSelect={() => moveTabToGroup(tab.id, otherGroup.id)}>
            <Columns2 /> In die {groups[0]?.id === group.id ? 'rechte' : 'linke'} Seite verschieben
          </ContextMenuItem>
        )}
        {groups.length > 1 && (
          <ContextMenuItem onSelect={() => setSplit(null)}>
            <Columns2 /> Seiten zusammenführen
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

function SortableTab({ tab, group }: { tab: WorkspaceTab; group: TabGroup }) {
  const sortable = useSortable({ id: tab.id, data: { type: 'tab', groupId: group.id } satisfies DragData })
  return <Tab tab={tab} group={group} sortable={sortable} />
}

/** Tab bar of one group; the last bar also has the split and context pane buttons. */
export function GroupTabBar({ group, index, count }: { group: TabGroup; index: number; count: number }) {
  const tabs = useWorkspace((s) => s.tabs)
  const activeGroupId = useWorkspace((s) => s.activeGroupId)
  const toggleSplit = workspaceStore.getState().toggleSplit
  const drag = useContext(TabDragContext)
  const contextOpen = useUi((s) => s.contextOpen)
  const setContextOpen = useUi((s) => s.setContextOpen)
  const { setNodeRef } = useDroppable({ id: `strip:${group.id}`, data: { type: 'strip', groupId: group.id } satisfies DragData })
  const byId = useMemo(() => new Map(tabs.map((t) => [t.id, t])), [tabs])
  const order = drag?.order[group.id] ?? group.tabIds.filter((id) => id !== HOME_TAB_ID)
  const sortableIds = useMemo(() => order.filter((id) => byId.has(id)), [order, byId])
  const home = group.tabIds.includes(HOME_TAB_ID) ? byId.get(HOME_TAB_ID) : undefined
  const split = count > 1
  const last = index === count - 1

  return (
    <div
      ref={setNodeRef}
      className="wt"
      role="tablist"
      aria-label={split ? `Geöffnete Bereiche – ${index === 0 ? 'links' : 'rechts'}` : 'Geöffnete Bereiche'}
      data-split={split || undefined}
      data-active-group={split ? group.id === activeGroupId : undefined}
    >
      {home && <Tab tab={home} group={group} />}
      <SortableContext id={`tabs:${group.id}`} items={sortableIds} strategy={horizontalListSortingStrategy}>
        {sortableIds.map((id) => (
          <SortableTab key={id} tab={byId.get(id)!} group={group} />
        ))}
      </SortableContext>
      <div className="min-w-2 flex-1" />
      {last && (
        <Tooltip>
          <TooltipTrigger asChild>
            <Button
              variant="ghost"
              size="icon-sm"
              className={cn('mb-1 flex-none self-center', split && 'bg-brand-soft text-brand-deep')}
              aria-pressed={split}
              aria-label="Zwei Tabs nebeneinander"
              disabled={!split && tabs.length < 2}
              onClick={toggleSplit}
            >
              <Columns2 />
            </Button>
          </TooltipTrigger>
          <TooltipContent>
            {split ? 'Seiten zusammenführen (ein Tab-Bereich)' : 'Zwei Tabs nebeneinander (Tab auch an den rechten Rand ziehen)'}
          </TooltipContent>
        </Tooltip>
      )}
      {last && !contextOpen && (
        <Button
          variant="ghost"
          size="icon-sm"
          className="mb-1 flex-none self-center"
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

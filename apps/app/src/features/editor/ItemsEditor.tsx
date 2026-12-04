// Positions of the editor: groups (collapsible, subtotal), positions, alternatives, insertion line, drag & drop
// (dnd-kit: positions within/between groups, groups as blocks, alternatives within their position).
//
// Performance: rows are memoized and get their slice of the live view (amounts, checks) as props; they re-render only
// when their own line, amounts or checks change, not on every keystroke elsewhere (100+ positions stay responsive).
//
// Drag & drop: rows don't move while dragging (no sortable transforms, no droppables – nothing reflows or is renumbered
// before the drop); a drop line (an overlay, never part of the layout) shows the gap the line lands in and a compact copy
// follows the pointer. The gap comes from the pointer and the midpoints of the main rows with hysteresis, once per
// animation frame (`useLineDrag`, `dropSlots`).
import { DndContext, DragOverlay, PointerSensor, useDraggable, useSensor, useSensors } from '@dnd-kit/core'
import type { Announcements, DragStartEvent, Modifier } from '@dnd-kit/core'
import { getEventCoordinates } from '@dnd-kit/utilities'
import { UNITS, UNIT_LABELS, formatPercent, positionMargin } from '@hte/shared'
import type { Alternative, Check, DocumentItem, Group, GroupTotals, Position, PositionTotals, Unit } from '@hte/shared'
import { ChevronDown, ChevronRight, FolderPlus, GripVertical, Plus } from 'lucide-react'
import { Fragment, memo, useEffect, useMemo, useRef } from 'react'
import type { CSSProperties, MouseEvent, ReactNode } from 'react'
import { Button } from '@/components/ui/button'
import {
  ContextMenu,
  ContextMenuContent,
  ContextMenuItem,
  ContextMenuSeparator,
  ContextMenuShortcut,
  ContextMenuTrigger,
} from '@/components/ui/context-menu'
import { formatMoney } from '@/lib/format'
import { cn } from '@/lib/utils'
import { worst } from './checks'
import type { CheckIndex } from './checks'
import { addAlternativeTo, addGroup, addPosition, addPositionAtStart, duplicate, move, remove, setLine } from './commands'
import { useEditor, useEditorLive } from './context'
import type { EditorLive } from './context'
import { useEditorState } from './editorStore'
import { moneyField, ParsedField, percentField, quantityField } from './fields'
import { LineTitle } from './LineTitle'
import { findItem, hasGroups, moveAlternativeBefore, moveGroupBefore, movePositionBefore, renameGroup, shortPos, toBlocks } from './model'
import type { Block } from './model'
import { PurchasePanel } from './PurchasePanel'
import { useLineDrag } from './useLineDrag'
import type { DragData, LineDrag } from './useLineDrag'
import { Choice } from '@/components/ui/choice'

const dataOf = (value: unknown) => value as DragData | undefined

/** Screen reader texts of dnd-kit in German (moving by keyboard: Alt ↑/↓). */
const accessibility = {
  screenReaderInstructions: {
    draggable: 'Zum Verschieben mit der Maus ziehen. Mit der Tastatur: Zeile wählen, dann Alt Pfeil hoch oder runter.',
  },
  announcements: {
    onDragStart: () => 'Verschieben gestartet.',
    onDragOver: () => undefined,
    onDragEnd: () => (lastDropMoved ? 'Verschoben.' : 'Nicht verschoben.'),
    onDragCancel: () => 'Verschieben abgebrochen.',
  } satisfies Announcements,
}
/** Whether the last drop moved something (for the screen reader announcement, set before dnd-kit announces). */
let lastDropMoved = false
const roleDescription = { roleDescription: 'verschiebbar' }
/**
 * Pressing a drag handle must not select the row: selecting expands it (Zusatztext field) and collapses the previously
 * selected one – rows would jump at the start of the drag and the measured drop targets would be off. A click without
 * dragging still selects (`onClick`).
 */
const keepRowsStill = (e: MouseEvent) => {
  e.preventDefault()
  e.stopPropagation()
}

/** A constant: new options would make dnd-kit re-render every row (new sensors → new context). */
const POINTER_OPTIONS = { activationConstraint: { distance: 4 } }

export function ItemsEditor({ readOnly = false }: { readOnly?: boolean }) {
  const editor = useEditor()
  const live = useEditorLive()
  const { totals } = live
  const items = useEditorState(editor, (s) => s.draft.items)
  const collapsed = useEditorState(editor, (s) => s.collapsed)
  const blocks = useMemo(() => toBlocks(items), [items])
  const grouped = hasGroups(items)
  const sensors = useSensors(useSensor(PointerSensor, POINTER_OPTIONS))
  const tableRef = useRef<HTMLDivElement>(null)
  const { drag, indicator, start, end } = useLineDrag(tableRef, (dragged: LineDrag, beforeId: string | null) => {
    const current = editor.state.draft.items
    const next =
      dragged.data.type === 'group'
        ? moveGroupBefore(current, dragged.itemId, beforeId)
        : dragged.data.type === 'alternative'
          ? moveAlternativeBefore(current, dragged.itemId, beforeId)
          : movePositionBefore(current, dragged.itemId, beforeId)
    if (JSON.stringify(next) === JSON.stringify(current)) return
    lastDropMoved = true
    editor.edit((d) => ({ ...d, items: next }), { select: dragged.itemId })
  })
  // The dragged copy sits just below the pointer (offset fixed at the start – no feedback from re-measuring it).
  const ghostOffset = useRef(0)
  const modifiers = useMemo<Modifier[]>(() => [({ transform }) => ({ ...transform, x: 0, y: transform.y + ghostOffset.current })], [])

  const onDragStart = ({ active, activatorEvent }: DragStartEvent) => {
    const data = dataOf(active.data.current)
    if (!data) return
    const pointer = activatorEvent ? getEventCoordinates(activatorEvent) : null
    // top of the dragged row (dnd-kit's own measurement may not be there yet when the drag starts)
    const row = (activatorEvent?.target as Element | null)?.closest('[data-drop-row], [data-alt-of]')
    const top = active.rect.current.initial?.top ?? row?.getBoundingClientRect().top
    ghostOffset.current = pointer && top !== undefined ? pointer.y - top + 12 : 0
    const id = String(active.id)
    start({ id, itemId: data.type === 'group' ? data.groupId : id, data }, pointer?.y ?? 0)
  }

  return (
    <div ref={tableRef} role="table" aria-label="Positionen" className={cn('items-table relative flex flex-col', drag && 'dragging')}>
      <div className="pg e h" role="row">
        <span />
        <span role="columnheader">Pos.</span>
        <span role="columnheader">Bezeichnung</span>
        <span className="r" role="columnheader">
          Menge
        </span>
        <span role="columnheader" className="pl-1.5">
          Einheit
        </span>
        <span className="r" role="columnheader">
          Einzelpreis
        </span>
        <span className="r" role="columnheader">
          Rabatt
        </span>
        <span className="r" role="columnheader">
          Gesamt
        </span>
      </div>
      <DndContext
        accessibility={accessibility}
        sensors={sensors}
        autoScroll={false}
        onDragStart={(event) => {
          lastDropMoved = false
          onDragStart(event)
        }}
        onDragEnd={() => end(true)}
        onDragCancel={() => end(false)}
      >
        {!readOnly && blocks[0] && !blocks[0].group && <InsertLine afterId={null} />}
        {blocks.map((block) => {
          const group = block.group
          const isCollapsed = Boolean(group && collapsed[group.id])
          const groupAmounts = group ? live.groups.get(group.id) : undefined
          return (
            <Fragment key={group?.id ?? 'loose'}>
              {group && (
                <GroupHeader
                  group={group}
                  amounts={groupAmounts}
                  summary={isCollapsed ? collapsedSummary(block, live.positions) : ''}
                  collapsed={isCollapsed}
                  readOnly={readOnly}
                />
              )}
              {!isCollapsed && group && !readOnly && <InsertLine afterId={group.id} />}
              {!isCollapsed &&
                block.positions.map((position) => (
                  <Fragment key={position.id}>
                    <PositionRow position={position} live={live} readOnly={readOnly} />
                    {!readOnly && <InsertLine afterId={position.id} />}
                  </Fragment>
                ))}
              {group && !isCollapsed && (
                <div className="gsum" data-group-end={group.id}>
                  Summe {group.title || `Gruppe ${shortPos(groupAmounts?.pos)}`} <b>{formatMoney(groupAmounts?.subtotalCents ?? 0)}</b>
                </div>
              )}
            </Fragment>
          )
        })}
        {indicator && (
          <div
            className="dropind"
            aria-hidden="true"
            data-drop-indicator=""
            style={{ transform: `translateY(${indicator.y}px)`, left: indicator.left, right: indicator.right } as CSSProperties}
          />
        )}
        <DragOverlay dropAnimation={null} modifiers={modifiers} zIndex={5}>
          {drag ? <DragGhost drag={drag} items={items} live={live} /> : null}
        </DragOverlay>
      </DndContext>
      {items.length === 0 && (
        <div className="m-2 rounded-lg border border-dashed border-line-2 p-6 text-center text-ink-3">
          Noch keine Positionen. Mit <span className="kb">Strg ↵</span> oder „Position“ beginnen – ein Suchbegriff in der Bezeichnung findet
          Artikel aus den Katalogen.
        </div>
      )}
      {!readOnly && (
        <div className="flex gap-1 px-2 pt-2">
          <Button variant="ghost" size="sm" onClick={() => addPosition(editor, lastPositionId(items))}>
            <Plus aria-hidden="true" />
            Position
          </Button>
          <Button variant="ghost" size="sm" onClick={() => addGroup(editor, null)}>
            <FolderPlus aria-hidden="true" />
            {grouped ? 'Gruppe' : items.length ? 'Gruppe (wandelt in Gruppen um)' : 'Gruppe'}
          </Button>
          <span className="flex-1" />
          {grouped && (
            <span className="say self-center">
              {totals.groups.length} {totals.groups.length === 1 ? 'Gruppe' : 'Gruppen'} · {totals.positions.length}{' '}
              {totals.positions.length === 1 ? 'Position' : 'Positionen'}
            </span>
          )}
        </div>
      )}
    </div>
  )
}

/** „3 Positionen · 1 Rabatt · 2 Alternativen“ for a collapsed group. */
function collapsedSummary(block: Block, positions: Map<string, PositionTotals>): string {
  const alternatives = block.positions.reduce((n, p) => n + (positions.get(p.id)?.alternatives.length ?? p.alternatives.length), 0)
  const discounts = block.positions.filter((p) => p.discountPercent !== 0).length
  const count = block.positions.length
  return [
    `${count} ${count === 1 ? 'Position' : 'Positionen'}`,
    discounts ? `${discounts} Rabatt` : null,
    alternatives ? `${alternatives} ${alternatives === 1 ? 'Alternative' : 'Alternativen'}` : null,
  ]
    .filter(Boolean)
    .join(' · ')
}

/** Compact copy of the dragged line that follows the pointer. */
function DragGhost({ drag, items, live }: { drag: LineDrag; items: readonly DocumentItem[]; live: EditorLive }) {
  if (drag.data.type === 'group') {
    const amounts = live.groups.get(drag.data.groupId)
    return (
      <div className="grp e rounded-lg border border-brand-line shadow-pop">
        <GripVertical className="size-4 text-brand-strong" aria-hidden="true" />
        <span className="nr">{shortPos(amounts?.pos)}</span>
        <span className="tt">{amounts?.title || 'Gruppe'}</span>
        <span className="say">
          {amounts?.positionCount} {amounts?.positionCount === 1 ? 'Position' : 'Positionen'}
        </span>
      </div>
    )
  }
  const found = findItem(items, drag.itemId)
  if (found?.kind !== 'position' && found?.kind !== 'alternative') return null
  const line = found.kind === 'position' ? found.position : found.alternative
  const amounts = live.positions.get(found.position.id)
  const label = found.kind === 'position' ? shortPos(amounts?.pos) : (amounts?.alternatives[found.altIndex]?.letter ?? '')
  const total = found.kind === 'position' ? amounts?.lineTotalCents : amounts?.alternatives[found.altIndex]?.lineTotalCents
  return (
    <div className="dragghost">
      <GripVertical className="size-4 text-brand-strong" aria-hidden="true" />
      <span className="n">{label}</span>
      <span className="tt">{line.title || (found.kind === 'position' ? 'Position' : 'Alternative')}</span>
      {found.kind === 'position' && found.position.alternatives.length > 0 && (
        <span className="say">
          + {found.position.alternatives.length} {found.position.alternatives.length === 1 ? 'Alternative' : 'Alternativen'}
        </span>
      )}
      <span className="flex-1" />
      <b className="tnum">{formatMoney(total ?? 0)}</b>
    </div>
  )
}

const lastPositionId = (items: readonly { id: string; type: string }[]) =>
  [...items].reverse().find((i) => i.type === 'POSITION')?.id ?? null

/** „+“ between rows: a new position here (`afterId` null: above the first row). */
const InsertLine = memo(function InsertLine({ afterId }: { afterId: string | null }) {
  const editor = useEditor()
  return (
    <div className="insz">
      <span className="insl" />
      <button
        type="button"
        className="insb"
        aria-label="Position hier einfügen"
        tabIndex={-1}
        onClick={() => (afterId === null ? addPositionAtStart(editor) : addPosition(editor, afterId))}
      >
        +
      </button>
    </div>
  )
})

function LineMenu({ id, kind, children }: { id: string; kind: 'group' | 'position' | 'alternative'; children: ReactNode }) {
  const editor = useEditor()
  return (
    <ContextMenu>
      <ContextMenuTrigger asChild>{children}</ContextMenuTrigger>
      <ContextMenuContent className="w-60">
        <ContextMenuItem onSelect={() => addPosition(editor, id)}>
          Position darunter <ContextMenuShortcut>Strg ↵</ContextMenuShortcut>
        </ContextMenuItem>
        {kind !== 'group' && <ContextMenuItem onSelect={() => addAlternativeTo(editor, id)}>Alternative hinzufügen</ContextMenuItem>}
        <ContextMenuItem onSelect={() => addGroup(editor, id)}>Gruppe darunter</ContextMenuItem>
        <ContextMenuSeparator />
        <ContextMenuItem onSelect={() => duplicate(editor, id)}>Duplizieren</ContextMenuItem>
        <ContextMenuItem onSelect={() => move(editor, -1, id)}>
          Nach oben <ContextMenuShortcut>Alt ↑</ContextMenuShortcut>
        </ContextMenuItem>
        <ContextMenuItem onSelect={() => move(editor, 1, id)}>
          Nach unten <ContextMenuShortcut>Alt ↓</ContextMenuShortcut>
        </ContextMenuItem>
        <ContextMenuSeparator />
        <ContextMenuItem variant="destructive" onSelect={() => remove(editor, id)}>
          {kind === 'group' ? 'Gruppe mit Positionen löschen' : 'Löschen'}
        </ContextMenuItem>
      </ContextMenuContent>
    </ContextMenu>
  )
}

const sameJson = (a: unknown, b: unknown) => a === b || JSON.stringify(a) === JSON.stringify(b)

interface GroupHeaderProps {
  group: Group
  amounts: GroupTotals | undefined
  summary: string
  collapsed: boolean
  readOnly: boolean
}

const GroupHeader = memo(
  function GroupHeader({ group, amounts, summary, collapsed, readOnly }: GroupHeaderProps) {
    const editor = useEditor()
    const selected = useEditorState(editor, (s) => s.selectedId === group.id)
    const focus = useEditorState(editor, (s) => s.focusId === group.id)
    const input = useRef<HTMLInputElement>(null)
    const drag = useDraggable({
      id: `grp:${group.id}`,
      data: { type: 'group', groupId: group.id } satisfies DragData,
      disabled: readOnly,
      attributes: roleDescription,
    })

    useEffect(() => {
      if (focus) {
        input.current?.focus()
        editor.focused()
      }
    }, [focus, editor])

    return (
      <LineMenu id={group.id} kind="group">
        <div
          ref={drag.setNodeRef}
          className={cn('grp e', collapsed && 'collapsed', selected && 'bg-brand-softer', drag.isDragging && 'opacity-40')}
          role="row"
          data-line-id={group.id}
          data-drop-row="group"
          data-drop-id={group.id}
          onMouseDown={() => editor.select(group.id)}
          onFocusCapture={() => editor.select(group.id)}
        >
          {!readOnly ? (
            <button
              type="button"
              className="g -ml-1 grid h-[22px] w-5 place-items-center border-0 bg-transparent p-0 text-[#b4b4af]"
              aria-label={`Gruppe ${shortPos(amounts?.pos)} verschieben (ziehen)`}
              ref={drag.setActivatorNodeRef}
              {...drag.attributes}
              {...drag.listeners}
              onMouseDown={keepRowsStill}
              onClick={() => editor.select(group.id)}
            >
              <GripVertical className="size-4" aria-hidden="true" />
            </button>
          ) : (
            <span className="w-4" />
          )}
          <button
            type="button"
            className="tw"
            aria-expanded={!collapsed}
            aria-label={collapsed ? 'Gruppe aufklappen' : 'Gruppe zuklappen'}
            onClick={() => editor.toggleCollapsed(group.id)}
          >
            {collapsed ? <ChevronRight className="size-4" /> : <ChevronDown className="size-4" />}
          </button>
          <span className="nr">{shortPos(amounts?.pos)}</span>
          <input
            ref={input}
            className="ed"
            value={group.title}
            placeholder="Gruppenname"
            aria-label={`Gruppe ${shortPos(amounts?.pos)}`}
            disabled={readOnly}
            onChange={(e) =>
              editor.edit((d) => ({ ...d, items: renameGroup(d.items, group.id, e.target.value) }), { key: `${group.id}:title` })
            }
          />
          {collapsed && <span className="say whitespace-nowrap">{summary}</span>}
          <span className="flex-1" />
          {collapsed && <span className="tnum text-ink">{formatMoney(amounts?.subtotalCents ?? 0)}</span>}
        </div>
      </LineMenu>
    )
  },
  (a, b) =>
    a.group === b.group &&
    a.summary === b.summary &&
    a.collapsed === b.collapsed &&
    a.readOnly === b.readOnly &&
    sameJson(a.amounts, b.amounts),
)

/** Codes of field checks that are shown under the row (the others mark their field). */
const ROW_CODES: ReadonlySet<string> = new Set(['BELOW_PURCHASE_PRICE', 'POSITION_TITLE_MISSING'])

/** Checks shown under a row; „keine Bezeichnung“ not while the row is being edited (a new line starts empty). */
function rowChecks(checks: Check[] | undefined, selected: boolean): Check[] | undefined {
  return checks?.filter(
    (c) => (!c.path || c.path.length <= 2 || ROW_CODES.has(c.code)) && !(selected && c.code === 'POSITION_TITLE_MISSING'),
  )
}

function CheckLines({ checks }: { checks: Check[] | undefined }) {
  const relevant = (checks ?? []).filter((c) => c.severity !== 'info')
  if (relevant.length === 0) return null
  return (
    <>
      {relevant.map((c, i) => (
        <div key={`${c.code}-${i}`} className={cn('rowchk', c.severity === 'error' ? 'text-danger' : 'text-warn')}>
          {c.message}
        </div>
      ))}
    </>
  )
}

function fieldClass(checks: Check[] | undefined): string {
  const level = worst(checks)
  return level === 'warning' ? 'warn' : ''
}

/** Discount column: „−5 %“ (a negative discount from elsewhere is a surcharge: „+5 %“). */
const discountDisplay = (v: number) => (v === 0 ? '' : v < 0 ? `+${formatPercent(-v)} %` : `−${formatPercent(v)} %`)

/** Quantity, unit, unit price, discount, total – shared by positions and alternatives. */
function LineCells({ line, readOnly, total, index }: { line: Alternative; readOnly: boolean; total: ReactNode; index: CheckIndex }) {
  const editor = useEditor()
  const priceChecks = index.fields.get(`${line.id}:unitPriceCents`)
  const discountChecks = index.fields.get(`${line.id}:discountPercent`)
  return (
    <>
      <ParsedField
        className="ed r"
        aria-label="Menge"
        disabled={readOnly}
        value={line.quantity}
        {...quantityField}
        onCommit={(quantity) => setLine(editor, line.id, { quantity }, 'quantity')}
      />
      <Choice
        className="ed"
        aria-label="Einheit"
        disabled={readOnly}
        value={line.unit}
        onChange={(unit) => setLine(editor, line.id, { unit: unit as Unit })}
        options={UNITS.map((unit) => ({
          value: unit as string,
          label: line.quantity === 1 && UNIT_LABELS[unit].singular ? UNIT_LABELS[unit].singular : UNIT_LABELS[unit].plural,
        }))}
      />
      <ParsedField
        className={cn('ed r', fieldClass(priceChecks))}
        aria-label="Einzelpreis"
        title={priceChecks?.map((c) => c.message).join('\n')}
        aria-invalid={worst(priceChecks) === 'error' || undefined}
        disabled={readOnly}
        value={line.unitPriceCents}
        {...moneyField}
        onCommit={(unitPriceCents) => setLine(editor, line.id, { unitPriceCents }, 'price')}
      />
      <ParsedField
        className={cn('ed r', line.discountPercent !== 0 && 'font-semibold text-ok', fieldClass(discountChecks))}
        aria-label="Rabatt in Prozent"
        title={discountChecks?.map((c) => c.message).join('\n')}
        aria-invalid={worst(discountChecks) === 'error' || undefined}
        placeholder="–"
        disabled={readOnly}
        value={line.discountPercent}
        {...percentField}
        display={discountDisplay}
        onCommit={(discountPercent) => setLine(editor, line.id, { discountPercent }, 'discount')}
      />
      <span className="r">{total}</span>
    </>
  )
}

function PurchaseLine({ line }: { line: Alternative }) {
  const source = line.priceSource
  if (!source) return null
  const margin = positionMargin(line)
  return (
    <div className="int" title="Intern – wird nicht gedruckt">
      {source.purchasePriceCents !== null && <span>EK {formatMoney(source.purchasePriceCents)}</span>}
      {(source.supplierName || source.articleNo) && <span>· {[source.supplierName, source.articleNo].filter(Boolean).join(' ')}</span>}
      {source.markupPercent ? <span>· +{formatPercent(source.markupPercent)} %</span> : null}
      {margin && margin.marginCents < 0 && <span className="font-semibold text-danger">· unter Einkauf</span>}
    </div>
  )
}

interface PositionRowProps {
  position: Position
  /** Live view of the whole editor – the row only looks at (and only re-renders for) its own lines. */
  live: EditorLive
  readOnly: boolean
}

/** Only re-render when this position, its amounts or the checks of its lines changed. */
function positionRowEqual(a: PositionRowProps, b: PositionRowProps): boolean {
  if (a.position !== b.position || a.readOnly !== b.readOnly) return false
  if (a.live === b.live) return true
  const id = b.position.id
  if (!sameJson(a.live.positions.get(id), b.live.positions.get(id))) return false
  if (a.live.index === b.live.index) return true
  const lines = [id, ...b.position.alternatives.map((alt) => alt.id)]
  return lines.every((line) => sameJson(a.live.index.lines.get(line), b.live.index.lines.get(line)))
}

const PositionRow = memo(function PositionRow({ position, live, readOnly }: PositionRowProps) {
  const editor = useEditor()
  const { index } = live
  const amounts = live.positions.get(position.id)
  const selected = useEditorState(editor, (s) => s.selectedId === position.id)
  const selectedAlternativeId = useEditorState(editor, (s) =>
    position.alternatives.some((a) => a.id === s.selectedId) ? s.selectedId : null,
  )
  const showPurchase = useEditorState(editor, (s) => s.showPurchase)
  const selectedAlternative = position.alternatives.find((a) => a.id === selectedAlternativeId)
  const sortable = useDraggable({
    id: position.id,
    data: { type: 'position' } satisfies DragData,
    disabled: readOnly,
    attributes: roleDescription,
  })
  const checks = index.lines.get(position.id)
  const level = worst(checks)

  return (
    <div className={cn('relative', sortable.isDragging && 'opacity-40')} data-line-id={position.id}>
      <LineMenu id={position.id} kind="position">
        {/* Only the main row is the drag/drop node: its alternatives don't make the target taller. */}
        <div
          ref={sortable.setNodeRef}
          className={cn('pg e', selected && 'sel', !selected && level === 'error' && 'err', !selected && level === 'warning' && 'warnrow')}
          role="row"
          aria-selected={selected}
          data-drop-row="position"
          data-drop-id={position.id}
          onMouseDown={() => editor.select(position.id)}
          onFocusCapture={() => editor.select(position.id)}
        >
          {!readOnly ? (
            <button
              type="button"
              className="g"
              aria-label={`Position ${shortPos(amounts?.pos)} verschieben (ziehen)`}
              ref={sortable.setActivatorNodeRef}
              {...sortable.attributes}
              {...sortable.listeners}
              onMouseDown={keepRowsStill}
              onClick={() => editor.select(position.id)}
            >
              <GripVertical className="size-4" aria-hidden="true" />
            </button>
          ) : (
            <span />
          )}
          <span className="n">{shortPos(amounts?.pos)}</span>
          <div className="min-w-0">
            <LineTitle line={position} kind="position" readOnly={readOnly} />
            {(position.text || selected) && (
              <textarea
                className="ed zt"
                rows={1}
                aria-label="Zusatztext"
                placeholder="Zusatztext (mehrzeilig, optional)"
                disabled={readOnly}
                value={position.text}
                data-text-for={position.id}
                onChange={(e) => setLine(editor, position.id, { text: e.target.value }, 'text')}
              />
            )}
            {showPurchase && <PurchaseLine line={position} />}
            <CheckLines checks={rowChecks(checks, selected)} />
          </div>
          <LineCells
            line={position}
            readOnly={readOnly}
            index={index}
            total={
              <span className="inline-block font-semibold leading-5">
                {formatMoney(amounts?.lineTotalCents ?? 0)}
                {amounts && amounts.discountCents !== 0 && <span className="was">statt {formatMoney(amounts.listTotalCents)}</span>}
              </span>
            }
          />
        </div>
      </LineMenu>
      {showPurchase && (selected || selectedAlternative) && !readOnly && <PurchasePanel line={selectedAlternative ?? position} />}
      {position.alternatives.length > 0 && (
        <>
          {position.alternatives.map((alternative, altIndex) => (
            <AlternativeRow
              key={alternative.id}
              alternative={alternative}
              parent={position}
              letter={amounts?.alternatives[altIndex]?.letter ?? ''}
              differenceCents={amounts?.alternatives[altIndex]?.differenceCents ?? 0}
              lineTotalCents={amounts?.alternatives[altIndex]?.lineTotalCents ?? 0}
              pos={shortPos(amounts?.pos)}
              index={index}
              readOnly={readOnly}
            />
          ))}
        </>
      )}
    </div>
  )
}, positionRowEqual)

function AlternativeRow({
  alternative,
  parent,
  letter,
  differenceCents,
  lineTotalCents,
  pos,
  index,
  readOnly,
}: {
  alternative: Alternative
  parent: Position
  letter: string
  differenceCents: number
  lineTotalCents: number
  pos: string
  index: CheckIndex
  readOnly: boolean
}) {
  const editor = useEditor()
  const selected = useEditorState(editor, (s) => s.selectedId === alternative.id)
  const sortable = useDraggable({
    id: alternative.id,
    data: { type: 'alternative', parentId: parent.id } satisfies DragData,
    disabled: readOnly,
    attributes: roleDescription,
  })
  const checks = index.lines.get(alternative.id)
  return (
    <LineMenu id={alternative.id} kind="alternative">
      <div
        ref={sortable.setNodeRef}
        className={cn('altb e', selected && 'bg-brand-softer', sortable.isDragging && 'opacity-40')}
        data-line-id={alternative.id}
        data-alt-of={parent.id}
        data-drop-id={alternative.id}
        onMouseDown={() => editor.select(alternative.id)}
        onFocusCapture={() => editor.select(alternative.id)}
      >
        <div className="altl">
          <span className="inline-flex items-center gap-1.5">
            Alternative {letter} zu Position {pos}
          </span>
          <span>{differenceCents >= 0 ? 'Mehrpreis' : 'Minderpreis'}, nicht in der Summe</span>
        </div>
        <div className="pg e" role="row" aria-selected={selected}>
          {!readOnly ? (
            <button
              type="button"
              className="g"
              aria-label={`Alternative ${letter} verschieben (ziehen)`}
              ref={sortable.setActivatorNodeRef}
              {...sortable.attributes}
              {...sortable.listeners}
              onMouseDown={keepRowsStill}
              onClick={() => editor.select(alternative.id)}
            >
              <GripVertical className="size-4" aria-hidden="true" />
            </button>
          ) : (
            <span />
          )}
          <div className="min-w-0">
            <LineTitle line={alternative} kind="alternative" readOnly={readOnly} />
            {(alternative.text || selected) && (
              <textarea
                className="ed zt"
                rows={1}
                aria-label="Zusatztext der Alternative"
                placeholder="Zusatztext (optional)"
                disabled={readOnly}
                value={alternative.text}
                data-text-for={alternative.id}
                onChange={(e) => setLine(editor, alternative.id, { text: e.target.value }, 'text')}
              />
            )}
            <CheckLines checks={checks?.filter((c) => !(selected && c.code === 'POSITION_TITLE_MISSING'))} />
          </div>
          <LineCells
            line={alternative}
            readOnly={readOnly}
            index={index}
            total={
              // the alternative's own total, below it the difference to the position it replaces
              <span className="inline-block font-semibold leading-5">
                {formatMoney(lineTotalCents)}
                <span className="was" title="Unterschied zur Position">
                  {formatMoney(differenceCents, { sign: true })}
                </span>
              </span>
            }
          />
        </div>
      </div>
    </LineMenu>
  )
}

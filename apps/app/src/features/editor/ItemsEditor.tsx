// Positions of the editor: groups (collapsible, subtotal), positions, alternatives, insertion line, drag & drop
// (dnd-kit: positions within/between groups, groups as blocks, alternatives within their position).
import { DndContext, DragOverlay, PointerSensor, closestCenter, useDraggable, useDroppable, useSensor, useSensors } from '@dnd-kit/core'
import type { Announcements, CollisionDetection, DragEndEvent, DragStartEvent, Modifier } from '@dnd-kit/core'
import { SortableContext, useSortable, verticalListSortingStrategy } from '@dnd-kit/sortable'
import { CSS } from '@dnd-kit/utilities'
import { UNITS, UNIT_LABELS, formatPercent, positionMargin } from '@hte/shared'
import type { Alternative, Check, Group, Position, Unit } from '@hte/shared'
import { ChevronDown, ChevronRight, FolderPlus, GripVertical, Plus } from 'lucide-react'
import { Fragment, useEffect, useMemo, useRef, useState } from 'react'
import type { ReactNode } from 'react'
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
import { addAlternativeTo, addGroup, addPosition, duplicate, move, remove, setLine } from './commands'
import { useEditorView } from './context'
import { useEditorState } from './editorStore'
import { moneyField, ParsedField, percentField, quantityField } from './fields'
import { LineTitle } from './LineTitle'
import { dropAlternative, dropGroup, dropPosition, hasGroups, renameGroup, shortPos, toBlocks } from './model'
import { PurchasePanel } from './PurchasePanel'

type DragData =
  | { type: 'position' }
  | { type: 'group'; groupId: string }
  | { type: 'group-drop'; groupId: string }
  | { type: 'alternative'; parentId: string }

const dataOf = (value: unknown) => value as DragData | undefined

/** Only targets that make sense for what is dragged. */
const collision: CollisionDetection = (args) => {
  const active = dataOf(args.active.data.current)
  const droppableContainers = args.droppableContainers.filter((container) => {
    const data = dataOf(container.data.current)
    if (!active || !data) return false
    if (active.type === 'position') return data.type === 'position' || data.type === 'group-drop'
    if (active.type === 'group') return data.type === 'group-drop'
    if (active.type === 'alternative') return data.type === 'alternative' && data.parentId === active.parentId
    return false
  })
  return closestCenter({ ...args, droppableContainers })
}

const vertical: Modifier = ({ transform }) => ({ ...transform, x: 0 })

/** Screen reader texts of dnd-kit in German (moving by keyboard: Alt ↑/↓). */
const accessibility = {
  screenReaderInstructions: {
    draggable: 'Zum Verschieben mit der Maus ziehen. Mit der Tastatur: Zeile wählen, dann Alt Pfeil hoch oder runter.',
  },
  announcements: {
    onDragStart: () => 'Verschieben gestartet.',
    onDragOver: () => undefined,
    onDragEnd: ({ over }) => (over ? 'Verschoben.' : 'Nicht verschoben.'),
    onDragCancel: () => 'Verschieben abgebrochen.',
  } satisfies Announcements,
}
const roleDescription = { roleDescription: 'verschiebbar' }

export function ItemsEditor({ readOnly = false }: { readOnly?: boolean }) {
  const { editor, groups, totals } = useEditorView()
  const items = useEditorState(editor, (s) => s.draft.items)
  const collapsed = useEditorState(editor, (s) => s.collapsed)
  const blocks = useMemo(() => toBlocks(items), [items])
  const grouped = hasGroups(items)
  const visiblePositions = useMemo(
    () => blocks.flatMap((b) => (b.group && collapsed[b.group.id] ? [] : b.positions.map((p) => p.id))),
    [blocks, collapsed],
  )
  const sensors = useSensors(useSensor(PointerSensor, { activationConstraint: { distance: 4 } }))
  const [draggedGroup, setDraggedGroup] = useState<string | null>(null)

  const onDragStart = (event: DragStartEvent) => {
    const data = dataOf(event.active.data.current)
    if (data?.type === 'group') setDraggedGroup(data.groupId)
  }
  const onDragEnd = ({ active, over }: DragEndEvent) => {
    setDraggedGroup(null)
    const from = dataOf(active.data.current)
    const to = dataOf(over?.data.current)
    if (!from || !to || !over) return
    const current = editor.state.draft.items
    let next = current
    let select: string = String(active.id)
    if (from.type === 'position') next = dropPosition(current, String(active.id), to.type === 'group-drop' ? to.groupId : String(over.id))
    else if (from.type === 'group' && to.type === 'group-drop') {
      next = dropGroup(current, from.groupId, to.groupId)
      select = from.groupId
    } else if (from.type === 'alternative') next = dropAlternative(current, String(active.id), String(over.id))
    if (JSON.stringify(next.map((i) => i.id)) === JSON.stringify(current.map((i) => i.id)) && from.type !== 'alternative') return
    editor.edit((d) => ({ ...d, items: next }), { select })
  }

  const dragged = draggedGroup ? groups.get(draggedGroup) : undefined

  return (
    <div role="table" aria-label="Positionen" className="flex flex-col">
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
        collisionDetection={collision}
        onDragStart={onDragStart}
        onDragEnd={onDragEnd}
        onDragCancel={() => setDraggedGroup(null)}
        modifiers={[vertical]}
      >
        <SortableContext id="positions" items={visiblePositions} strategy={verticalListSortingStrategy}>
          {blocks.map((block) => {
            const isCollapsed = Boolean(block.group && collapsed[block.group.id])
            return (
              <Fragment key={block.group?.id ?? 'loose'}>
                {block.group && <GroupHeader group={block.group} collapsed={isCollapsed} readOnly={readOnly} />}
                {!isCollapsed && block.group && !readOnly && <InsertLine afterId={block.group.id} />}
                {!isCollapsed &&
                  block.positions.map((position) => (
                    <Fragment key={position.id}>
                      <PositionRow position={position} readOnly={readOnly} />
                      {!readOnly && <InsertLine afterId={position.id} />}
                    </Fragment>
                  ))}
                {block.group && !isCollapsed && (
                  <div className="gsum">
                    Summe {block.group.title || `Gruppe ${shortPos(groups.get(block.group.id)?.pos)}`}{' '}
                    <b>{formatMoney(groups.get(block.group.id)?.subtotalCents ?? 0)}</b>
                  </div>
                )}
              </Fragment>
            )
          })}
        </SortableContext>
        <DragOverlay>
          {dragged ? (
            <div className="grp e rounded-lg border border-brand-line shadow-pop">
              <GripVertical className="size-4 text-brand-strong" aria-hidden="true" />
              <span className="nr">{shortPos(dragged.pos)}</span>
              <span className="tt">{dragged.title || 'Gruppe'}</span>
              <span className="say">
                {dragged.positionCount} {dragged.positionCount === 1 ? 'Position' : 'Positionen'}
              </span>
            </div>
          ) : null}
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

const lastPositionId = (items: readonly { id: string; type: string }[]) =>
  [...items].reverse().find((i) => i.type === 'POSITION')?.id ?? null

function InsertLine({ afterId }: { afterId: string }) {
  const { editor } = useEditorView()
  return (
    <div className="insz">
      <span className="insl" />
      <button type="button" className="insb" aria-label="Position hier einfügen" tabIndex={-1} onClick={() => addPosition(editor, afterId)}>
        +
      </button>
    </div>
  )
}

function LineMenu({ id, kind, children }: { id: string; kind: 'group' | 'position' | 'alternative'; children: ReactNode }) {
  const { editor } = useEditorView()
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

function GroupHeader({ group, collapsed, readOnly }: { group: Group; collapsed: boolean; readOnly: boolean }) {
  const { editor, groups, positions } = useEditorView()
  const amounts = groups.get(group.id)
  const selected = useEditorState(editor, (s) => s.selectedId === group.id)
  const focusId = useEditorState(editor, (s) => s.focusId)
  const input = useRef<HTMLInputElement>(null)
  const drag = useDraggable({
    id: `grp:${group.id}`,
    data: { type: 'group', groupId: group.id } satisfies DragData,
    disabled: readOnly,
    attributes: roleDescription,
  })
  const drop = useDroppable({ id: `gd:${group.id}`, data: { type: 'group-drop', groupId: group.id } satisfies DragData })
  const items = useEditorState(editor, (s) => s.draft.items)

  useEffect(() => {
    if (focusId === group.id) {
      input.current?.focus()
      editor.focused()
    }
  }, [focusId, group.id, editor])

  const summary = useMemo(() => {
    if (!collapsed) return ''
    const own = [...positions.values()].filter((p) => p.groupId === group.id)
    const alternatives = own.reduce((n, p) => n + p.alternatives.length, 0)
    const discounts = items.filter((i) => i.type === 'POSITION' && own.some((p) => p.id === i.id) && i.discountPercent !== 0).length
    return [
      `${own.length} ${own.length === 1 ? 'Position' : 'Positionen'}`,
      discounts ? `${discounts} Rabatt` : null,
      alternatives ? `${alternatives} ${alternatives === 1 ? 'Alternative' : 'Alternativen'}` : null,
    ]
      .filter(Boolean)
      .join(' · ')
  }, [collapsed, positions, group.id, items])

  return (
    <LineMenu id={group.id} kind="group">
      <div
        ref={(node) => {
          drop.setNodeRef(node)
          drag.setNodeRef(node)
        }}
        className={cn(
          'grp e',
          collapsed && 'collapsed',
          selected && 'bg-brand-softer',
          drop.isOver && drag.active?.id !== `grp:${group.id}` && dataOf(drag.active?.data.current)?.type !== 'alternative' && 'drop',
          drag.isDragging && 'opacity-40',
        )}
        role="row"
        data-line-id={group.id}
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

/** Quantity, unit, unit price, discount, total – shared by positions and alternatives. */
function LineCells({ line, readOnly, total }: { line: Alternative; readOnly: boolean; total: ReactNode }) {
  const { editor, index } = useEditorView()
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
      <select
        className="ed"
        aria-label="Einheit"
        disabled={readOnly}
        value={line.unit}
        onChange={(e) => setLine(editor, line.id, { unit: e.target.value as Unit })}
      >
        {UNITS.map((unit) => (
          <option key={unit} value={unit}>
            {line.quantity === 1 && UNIT_LABELS[unit].singular ? UNIT_LABELS[unit].singular : UNIT_LABELS[unit].plural}
          </option>
        ))}
      </select>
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
        display={(v) => (v === 0 ? '' : `−${formatPercent(v)} %`)}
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

function PositionRow({ position, readOnly }: { position: Position; readOnly: boolean }) {
  const { editor, positions, index } = useEditorView()
  const amounts = positions.get(position.id)
  const selectedId = useEditorState(editor, (s) => s.selectedId)
  const showPurchase = useEditorState(editor, (s) => s.showPurchase)
  const selected = selectedId === position.id
  const selectedAlternative = position.alternatives.find((a) => a.id === selectedId)
  const sortable = useSortable({
    id: position.id,
    data: { type: 'position' } satisfies DragData,
    disabled: readOnly,
    attributes: roleDescription,
  })
  const checks = index.lines.get(position.id)
  const level = worst(checks)
  const style = { transform: CSS.Translate.toString(sortable.transform), transition: sortable.transition }

  return (
    <div ref={sortable.setNodeRef} style={style} className={cn('relative', sortable.isDragging && 'z-10')} data-line-id={position.id}>
      <LineMenu id={position.id} kind="position">
        <div
          className={cn(
            'pg e',
            selected && 'sel',
            !selected && level === 'error' && 'err',
            !selected && level === 'warning' && 'warnrow',
            sortable.isDragging && 'dragging',
          )}
          role="row"
          aria-selected={selected}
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
            <CheckLines checks={checks?.filter((c) => !c.path || c.path.length <= 2 || c.code === 'BELOW_PURCHASE_PRICE')} />
          </div>
          <LineCells
            line={position}
            readOnly={readOnly}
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
        <SortableContext id={`alts:${position.id}`} items={position.alternatives.map((a) => a.id)} strategy={verticalListSortingStrategy}>
          {position.alternatives.map((alternative, altIndex) => (
            <AlternativeRow
              key={alternative.id}
              alternative={alternative}
              parent={position}
              letter={amounts?.alternatives[altIndex]?.letter ?? ''}
              differenceCents={amounts?.alternatives[altIndex]?.differenceCents ?? 0}
              lineTotalCents={amounts?.alternatives[altIndex]?.lineTotalCents ?? 0}
              pos={shortPos(amounts?.pos)}
              readOnly={readOnly}
            />
          ))}
        </SortableContext>
      )}
    </div>
  )
}

function AlternativeRow({
  alternative,
  parent,
  letter,
  differenceCents,
  lineTotalCents,
  pos,
  readOnly,
}: {
  alternative: Alternative
  parent: Position
  letter: string
  differenceCents: number
  lineTotalCents: number
  pos: string
  readOnly: boolean
}) {
  const { editor, index } = useEditorView()
  const selected = useEditorState(editor, (s) => s.selectedId === alternative.id)
  const sortable = useSortable({
    id: alternative.id,
    data: { type: 'alternative', parentId: parent.id } satisfies DragData,
    disabled: readOnly,
    attributes: roleDescription,
  })
  const style = { transform: CSS.Translate.toString(sortable.transform), transition: sortable.transition }
  const checks = index.lines.get(alternative.id)
  return (
    <LineMenu id={alternative.id} kind="alternative">
      <div
        ref={sortable.setNodeRef}
        style={style}
        className={cn('altb e', selected && 'bg-brand-softer', sortable.isDragging && 'relative z-10 bg-white shadow-pop')}
        data-line-id={alternative.id}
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
            <CheckLines checks={checks} />
          </div>
          <LineCells
            line={alternative}
            readOnly={readOnly}
            total={
              <span className="inline-block font-semibold leading-5">
                {formatMoney(differenceCents, { sign: true })}
                <span className="was">Zeile {formatMoney(lineTotalCents)}</span>
              </span>
            }
          />
        </div>
      </div>
    </LineMenu>
  )
}

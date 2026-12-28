// Umbauen und Übernehmen von Elementen (Gruppen/Positionen/Alternativen): flache Belege in Gruppen umwandeln und
// Elemente aus einem anderen Beleg kopieren. Rein funktional; die API speichert das Ergebnis wie jede andere Änderung.
import { randomId } from './defaults.ts'
import type { Alternative, DocumentItem, Group, Position } from './schemas.ts'

/** Standard-Titel der Gruppe, in die nicht zugeordnete Positionen kommen. */
export const DEFAULT_GROUP_TITLE = 'Allgemein'

export interface GroupMapping {
  title: string
  /** IDs der Positionen dieser Gruppe (Reihenfolge im Beleg bleibt erhalten). */
  positionIds: readonly string[]
}

export interface GroupItemsOptions {
  /** Gruppen mit ihren Positionen. Ohne Angabe (oder leer): eine Gruppe mit allen Positionen. */
  groups?: readonly GroupMapping[]
  /** Titel der Gruppe für alle nicht zugeordneten Positionen. Standard: „Allgemein“. */
  defaultTitle?: string
  newId?: () => string
}

/**
 * Macht aus einem Beleg ohne Gruppen einen mit Gruppen. Die Positionen behalten ihre IDs und ihre Reihenfolge
 * innerhalb jeder Gruppe; die Gruppen stehen in der Reihenfolge ihrer ersten Position (eine zusammenhängende
 * Zuordnung ändert die Reihenfolge der Positionen also nicht). Nicht zugeordnete Positionen kommen in eine Gruppe
 * `defaultTitle`. Wirft einen Fehler (deutsch), wenn der Beleg schon Gruppen hat, keine Positionen enthält oder die
 * Zuordnung unbekannte bzw. doppelte Positionen nennt.
 */
export function groupItems(items: readonly DocumentItem[], options: GroupItemsOptions = {}): DocumentItem[] {
  const newId = options.newId ?? randomId
  if (items.some((item) => item.type === 'GROUP')) throw new Error('Der Beleg hat bereits Gruppen.')
  const positions = items.filter((item): item is Position => item.type === 'POSITION')
  if (positions.length === 0) throw new Error('Der Beleg enthält keine Positionen.')
  const indexById = new Map(positions.map((position, index) => [position.id, index]))

  const assigned = new Map<string, number>()
  const mappings = options.groups ?? []
  mappings.forEach((group, groupIndex) => {
    if (group.positionIds.length === 0) throw new Error(`Gruppe „${group.title}“ enthält keine Positionen.`)
    for (const id of group.positionIds) {
      if (!indexById.has(id)) throw new Error(`Position ${id} gibt es im Beleg nicht.`)
      if (assigned.has(id)) throw new Error(`Position ${id} ist mehreren Gruppen zugeordnet.`)
      assigned.set(id, groupIndex)
    }
  })

  const buckets = mappings.map((group) => ({ title: group.title, positions: [] as Position[] }))
  const rest = { title: options.defaultTitle?.trim() || DEFAULT_GROUP_TITLE, positions: [] as Position[] }
  for (const position of positions) {
    const groupIndex = assigned.get(position.id)
    ;(groupIndex === undefined ? rest : buckets[groupIndex]!).positions.push(position)
  }
  const firstIndex = (bucket: { positions: Position[] }) => indexById.get(bucket.positions[0]!.id)!
  return [...buckets, rest]
    .filter((bucket) => bucket.positions.length > 0)
    .sort((a, b) => firstIndex(a) - firstIndex(b))
    .flatMap((bucket): DocumentItem[] => [{ id: newId(), type: 'GROUP', title: bucket.title }, ...bucket.positions])
}

export interface CopyItemsOptions {
  /**
   * Was kopiert wird, in dieser Reihenfolge: Gruppen-ID (Gruppe samt ihren Positionen), Positions-ID (Position) oder
   * Alternativen-ID (wird als eigene Position übernommen). Ohne Angabe: alle Elemente.
   */
  itemIds?: readonly string[]
  /** Alternativen der Positionen mitkopieren. Standard: true. */
  includeAlternatives?: boolean
  newId?: () => string
}

/**
 * Kopiert Elemente eines Belegs (für einen anderen Beleg) – mit neuen IDs. Doppelt ausgewählte Elemente (z. B.
 * eine Gruppe und eine ihrer Positionen) werden nur einmal übernommen. Wirft einen Fehler bei unbekannten IDs.
 */
export function copyItems(source: readonly DocumentItem[], options: CopyItemsOptions = {}): DocumentItem[] {
  const newId = options.newId ?? randomId
  const includeAlternatives = options.includeAlternatives ?? true
  const picked: (Group | Position | Alternative)[] = []
  const seen = new Set<string>()
  const pick = (element: Group | Position | Alternative) => {
    if (seen.has(element.id)) return
    seen.add(element.id)
    picked.push(element)
  }

  if (!options.itemIds) source.forEach(pick)
  else {
    for (const id of options.itemIds) {
      const index = source.findIndex((item) => item.id === id)
      const item = source[index]
      if (item?.type === 'GROUP') {
        pick(item)
        for (let next = index + 1; next < source.length && source[next]!.type === 'POSITION'; next++) pick(source[next]!)
        continue
      }
      if (item) {
        pick(item)
        continue
      }
      const alternative = source
        .flatMap((element) => (element.type === 'POSITION' ? element.alternatives : []))
        .find((candidate) => candidate.id === id)
      if (!alternative) throw new Error(`Element ${id} gibt es im Quellbeleg nicht.`)
      pick(alternative)
    }
  }

  return picked.map((element): DocumentItem => {
    if ('type' in element && element.type === 'GROUP') return { ...element, id: newId() }
    const alternatives = 'type' in element && includeAlternatives ? element.alternatives.map((alt) => ({ ...alt, id: newId() })) : []
    const { title, text, quantity, unit, unitPriceCents, discountPercent, priceSource } = element
    return {
      id: newId(),
      type: 'POSITION',
      title,
      text,
      quantity,
      unit,
      unitPriceCents,
      discountPercent,
      ...(priceSource ? { priceSource } : {}),
      alternatives,
    }
  })
}

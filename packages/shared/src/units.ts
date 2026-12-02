// Einheiten wie in der alten App (`apps/web/src/database/constants.js`, `utils/unitUtils.js`).

export const UNITS = ['HOURS', 'LITRES', 'PIECES', 'METERS', 'UNIT', 'TOTAL', 'FLAT_RATE', 'SET'] as const

export type Unit = (typeof UNITS)[number]

export interface UnitLabel {
  /** Anzeige für Mengen ≠ 1 (und für alle Mengen, wenn es keine Einzahl gibt). */
  plural: string
  /** Einzahl für Menge 1, falls abweichend. */
  singular: string | null
}

export const UNIT_LABELS: Readonly<Record<Unit, UnitLabel>> = {
  HOURS: { plural: 'Stunden', singular: 'Stunde' },
  LITRES: { plural: 'Liter', singular: null },
  PIECES: { plural: 'Stück', singular: null },
  METERS: { plural: 'Meter', singular: null },
  UNIT: { plural: 'Einheiten', singular: 'Einheit' },
  TOTAL: { plural: 'Gesamt', singular: null },
  FLAT_RATE: { plural: 'Pauschal', singular: null },
  SET: { plural: 'Sets', singular: 'Set' },
}

export function isUnit(value: unknown): value is Unit {
  return typeof value === 'string' && (UNITS as readonly string[]).includes(value)
}

/** Anzeige der Einheit passend zur Menge: `1 Stunde`, `2 Stunden`, `1 Stück`. */
export function unitText(unit: Unit, quantity?: number): string {
  const label = UNIT_LABELS[unit]
  return quantity === 1 && label.singular !== null ? label.singular : label.plural
}

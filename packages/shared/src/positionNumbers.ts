// Abgeleitete Positionsnummern wie in der alten App:
//   ohne Gruppen: "1.", "2.", …
//   mit Gruppen:  Gruppen "1.", "2.", Positionen "1.1", "1.2", "2.1", …

interface NumberableItem {
  id: string
  type: 'GROUP' | 'POSITION'
}

/**
 * Positionsnummer je Element-ID. Positionen vor der ersten Gruppe (Prüfung `GROUP_NOT_FIRST`,
 * wenn es Gruppen gibt) werden als Gruppe 0 gezählt („0.1“).
 */
export function derivePositionNumbers(items: readonly NumberableItem[]): Map<string, string> {
  const numbers = new Map<string, string>()
  const hasGroups = items.some((item) => item.type === 'GROUP')
  let group = 0
  let position = 0
  for (const item of items) {
    if (item.type === 'GROUP') {
      group += 1
      position = 0
      numbers.set(item.id, `${group}.`)
    } else {
      position += 1
      numbers.set(item.id, hasGroups ? `${group}.${position}` : `${position}.`)
    }
  }
  return numbers
}

/** Buchstabe einer Alternative: 0 → „A“, 25 → „Z“, 26 → „AA“. */
export function alternativeLetter(index: number): string {
  let n = index
  let out = ''
  do {
    out = String.fromCharCode(65 + (n % 26)) + out
    n = Math.floor(n / 26) - 1
  } while (n >= 0)
  return out
}

/** „4.“ → „4“ für Fließtext wie „Alternative A zu Position 4“. */
export function positionLabel(pos: string): string {
  return pos.replace(/\.$/, '')
}

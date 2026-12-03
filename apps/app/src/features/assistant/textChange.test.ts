import { describe, expect, it } from 'vitest'
import { textChange } from './editorActions'

const footer = `Abrechnung erfolgt nach tatsächlichem Aufwand.
Angebot gültig bis

Für Fragen stehen wir Ihnen jederzeit zur Verfügung!
Mit freundlichen Grüßen`

describe('textChange', () => {
  it('shows only the removed sentence', () => {
    expect(textChange(footer, footer.replace('Für Fragen stehen wir Ihnen jederzeit zur Verfügung!\n', ''))).toBe(
      '**„Für Fragen stehen wir Ihnen jederzeit zur Verfügung!“ entfernt**',
    )
  })
  it('shows additions and replacements', () => {
    expect(textChange('Danke.', 'Danke. Bis bald.')).toBe('ergänzt **„Bis bald.“**')
    expect(textChange('Zahlbar in 14 Tagen.', 'Zahlbar in 30 Tagen.')).toBe('„14“ → **„30“**')
    expect(textChange('', 'Neu')).toBe('**„Neu“**')
    expect(textChange('Alt', '')).toBe('„Alt“ → (leer)')
  })
})

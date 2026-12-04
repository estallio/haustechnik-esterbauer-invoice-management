import { describe, expect, it } from 'vitest'
import { isHintEcho, transcriptionContext } from './openaiConversation'

describe('transcriptionContext', () => {
  const base = 'Installateur spricht mit seiner Rechnungs-App. Kunden: Maria Brenner, Bäckerei Huber GmbH.'

  it('ends with the assistant’s last words, so a short reply is heard as the answer to them', () => {
    const prompt = transcriptionContext(base, 'Welches soll ich öffnen,\n das neuere oder das vom 4.?')
    expect(prompt.startsWith(base)).toBe(true)
    expect(prompt.endsWith('Assistent: „Welches soll ich öffnen, das neuere oder das vom 4.?“\nInstallateur:')).toBe(true)
  })

  it('keeps only the end of a long answer and leaves the hint alone without one', () => {
    const long = `${'Blabla '.repeat(100)}Soll ich das so übernehmen?`
    const prompt = transcriptionContext(base, long)
    expect(prompt).toContain('…')
    expect(prompt).toContain('Soll ich das so übernehmen?“')
    expect(prompt.length).toBeLessThan(base.length + 340)
    expect(transcriptionContext(base, '  ')).toBe(base)
  })
})

describe('isHintEcho', () => {
  const hint =
    'Installateur (Sanitär, Heizung, Lüftung) spricht mit seiner Rechnungs-App: Angebote, Rechnungen, Positionen, Kunden. Marken: Viega, Geberit. Kunden: Bäckerei Huber GmbH, Gemeinde Altenberg bei Linz, Maria Brenner.'

  it('recognises the hint coming back as the transcript (also with other punctuation)', () => {
    expect(isHintEcho('Installateur, Sanitär, Heizung, Lüftung spricht mit seiner Rechnungs-App. Angebote, Rechnungen, Positionen, Kunden.', [hint])).toBe(true)
    expect(isHintEcho('Marken: Viega, Geberit. Kunden: Bäckerei Huber GmbH, Gemeinde Altenberg bei Linz', ['x', hint])).toBe(true)
  })

  it('keeps real replies, even a customer name said on its own', () => {
    expect(isHintEcho('Gemeinde Altenberg bei Linz', [hint])).toBe(false)
    expect(isHintEcho('Nein, lass das, wir machen das später mit den Angeboten von Maria Brenner.', [hint])).toBe(false)
    expect(isHintEcho('', [hint])).toBe(false)
  })
})

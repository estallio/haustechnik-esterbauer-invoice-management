// Renders documents with unusual content (overlong texts, many groups/alternatives, negative quantities, …) with and
// without groups and checks via pdftotext that nothing is lost, runs into the page footer or is printed wrongly.
import { execFileSync } from 'node:child_process'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterAll, describe, expect, it } from 'vitest'
import { DocumentSchema, createEmptyDocument, toTypstData } from '../../../packages/shared/src/index.ts'
import type { Document } from '../../../packages/shared/src/index.ts'
import company from '../templates/company.example.json' with { type: 'json' }
import { loadEnv } from '../src/env.ts'
import { renderPdf } from '../src/render.ts'

const env = loadEnv({})
const runs = (bin: string, args: string[]) => {
  try {
    execFileSync(bin, args, { stdio: 'ignore' })
    return true
  } catch {
    return false
  }
}
const available = runs(env.TYPST_BIN, ['--version']) && runs('pdftotext', ['-v'])
if (!available) console.warn('[pdf tests] typst or pdftotext not found: layout tests are skipped')

const work = mkdtempSync(join(tmpdir(), 'hte-layout-'))
afterAll(() => rmSync(work, { recursive: true, force: true }))

type Item = Record<string, unknown>
let id = 0
const line = (o: Item = {}): Item => ({
  id: `l${id++}`,
  title: 'Artikel',
  text: '',
  unit: 'PIECES',
  quantity: 1,
  unitPriceCents: 10000,
  discountPercent: 0,
  ...o,
})
const position = (o: Item = {}): Item => ({ ...line(o), type: 'POSITION', alternatives: o.alternatives ?? [] })
const group = (title: string): Item => ({ id: `g${id++}`, type: 'GROUP', title })
const lines = (n: number, word: string) => Array.from({ length: n }, (_, i) => `${word}-${i + 1}.`).join('\n')

const make = (items: Item[], o: Item = {}): Document =>
  DocumentSchema.parse({
    ...createEmptyDocument('OFFER', { id: 'layout', now: '2027-03-12T08:00:00.000Z' }),
    number: '2027-018',
    customer: { name: 'Familie Berger', address: 'Hauptstraße 5\n4060 Leonding' },
    items,
    footerText: 'Schlusstext',
    ...o,
  })

interface Word {
  page: number
  x0: number
  x1: number
  y0: number
  y1: number
  text: string
}

/** Text per page (layout mode) and every word with its position in pt. */
async function render(doc: Document, options: { preview?: boolean } = {}) {
  const { data } = toTypstData(doc, company, options)
  const pdf = await renderPdf(data, company, {
    templatesDir: env.TEMPLATES_DIR,
    typstBin: env.TYPST_BIN,
    timeoutMs: env.RENDER_TIMEOUT_MS,
    tempPrefix: 'hte-layout-render-', // not 'hte-pdf-': render.test.ts counts those
  })
  const file = join(work, `${id++}.pdf`)
  writeFileSync(file, pdf)
  const run = (...args: string[]) => execFileSync('pdftotext', [...args, '-enc', 'UTF-8', file, '-'], { encoding: 'utf8' })
  const pages = run('-layout').split('\f').slice(0, -1)
  const words: Word[] = []
  let page = 0
  for (const row of run('-bbox').split('\n')) {
    if (row.includes('<page ')) page++
    const m = /<word xMin="([\d.-]+)" yMin="([\d.-]+)" xMax="([\d.-]+)" yMax="([\d.-]+)">(.*)<\/word>/.exec(row)
    if (m) words.push({ page, x0: +m[1]!, y0: +m[2]!, x1: +m[3]!, y1: +m[4]!, text: m[5]! })
  }
  return { pages, text: pages.join('\n'), words }
}

const FOOTER_TOP = 774 // y of the page footer in pt
/** Every `WORD-1.` … `WORD-n.` is printed exactly once, in order and above the page footer. */
function expectAllLines(words: Word[], word: string, n: number) {
  const found = words.filter((w) => w.text.startsWith(`${word}-`))
  expect(found.map((w) => w.text)).toEqual(Array.from({ length: n }, (_, i) => `${word}-${i + 1}.`))
  expect(Math.max(...found.map((w) => w.y1))).toBeLessThan(FOOTER_TOP)
}
/** No table content (carry-over, amounts, text lines) is printed in the area of the page footer. */
function expectFreeFooter(words: Word[]) {
  const inFooter = words.filter((w) => w.y1 > FOOTER_TOP - 2)
  expect(inFooter.map((w) => w.text).join(' ')).not.toMatch(/Übertrag|€|Artikel|-\d+\./)
}

const variants: Array<[string, (items: Item[]) => Item[]]> = [
  ['without groups', (items) => items],
  ['with groups', (items) => [group('Heizung'), ...items, group('Regie'), position()]],
]

describe.skipIf(!available).each(variants)('layout %s', (_name, wrap) => {
  const grouped = wrap([]).length > 0

  it('prints negative quantities with a leading minus', async () => {
    const quantities = [-1, -2.5, -10, -100, -1000, -1234.5, 1250]
    const { text } = await render(make(wrap(quantities.map((quantity) => position({ quantity })))))
    const printed = [...text.matchAll(/Artikel\s+(\S+) Stück/g)].map((m) => m[1])
    expect(printed.slice(0, quantities.length)).toEqual(['−1', '−2,5', '−10', '−100', '−1.000', '−1.234,5', '1.250'])
  })

  it.each([90, 200])('breaks a position text of %i lines without losing any', async (n) => {
    const { pages, words } = await render(make(wrap([position(), position({ text: lines(n, 'LV') }), position()])))
    expectAllLines(words, 'LV', n)
    expectFreeFooter(words)
    // the broken position counts on the page where its total is printed
    expect(pages[0]).toMatch(/Übertrag auf Seite 2\s+200,00 €/)
    expect(pages[1]).toMatch(/Übertrag von Seite 1\s+200,00 €/)
  })

  it('breaks a long last position: both carry-over rows are printed', async () => {
    const { pages, words } = await render(make([...(grouped ? [group('Heizung')] : []), position({ text: lines(120, 'LV') })]))
    expectAllLines(words, 'LV', 120)
    expectFreeFooter(words)
    expect(pages[0]).toMatch(/Übertrag auf Seite 2\s+100,00 €/)
    expect(pages[1]).toMatch(/Übertrag von Seite 1\s+100,00 €/)
  })

  it('keeps every alternative together when the position is higher than a page', async () => {
    const alternatives = Array.from({ length: 9 }, (_, i) => line({ title: `VAR${i}`, text: lines(8, `ALT${i}`) }))
    const { words } = await render(make(wrap([position({ alternatives })])))
    for (let i = 0; i < 9; i++) {
      expectAllLines(words, `ALT${i}`, 8)
      const box = words.filter((w) => w.text === `VAR${i}` || w.text.startsWith(`ALT${i}-`))
      expect(box).toHaveLength(9)
      expect(new Set(box.map((w) => w.page)).size).toBe(1)
    }
    expectFreeFooter(words)
  })

  it('breaks a single alternative that is higher than a page', async () => {
    const { words } = await render(make(wrap([position({ alternatives: [line({ text: lines(90, 'ALT') })] })])))
    expectAllLines(words, 'ALT', 90)
    expectFreeFooter(words)
  })

  it('letters alternatives beyond Z', async () => {
    const alternatives = Array.from({ length: 28 }, () => line())
    const { text } = await render(make(wrap([position({ alternatives })])))
    const letters = [...text.matchAll(/ALTERNATIVE ([A-Z]+) ZU POSITION/g)].map((m) => m[1])
    expect(letters).toHaveLength(28)
    expect(letters.slice(24)).toEqual(['Y', 'Z', 'AA', 'AB'])
  })

  it('breaks a closing text of 75 lines', async () => {
    const { words } = await render(make(wrap([position()]), { footerText: lines(75, 'FUSS') }))
    expectAllLines(words, 'FUSS', 75)
    expectFreeFooter(words)
  })

  it('wraps a long service period and leaves the address its space', async () => {
    const text = 'März bis Mai 2027 (KW 10–21), Nacharbeiten am Heizkreisverteiler im Obergeschoß am 14.06.2027'
    const { words } = await render(make(wrap([position()]), { servicePeriod: { kind: 'TEXT', text } }))
    const word = (t: string) => words.find((w) => w.page === 1 && w.text === t)!
    // address on one line each, right column wrapped and within the page margin
    expect(word('Berger').y0).toBeCloseTo(word('Familie').y0, 0)
    expect(word('5').y0).toBeCloseTo(word('Hauptstraße').y0, 0)
    expect(word('Leistungszeitraum').x0).toBeGreaterThan(300)
    expect(word('14.06.2027').y0).toBeGreaterThan(word('März').y0 + 10)
    expect(word('14.06.2027').x1).toBeLessThan(554)
  })

  it('prints "Entwurf" on every page of a preview only, without changing the layout', async () => {
    const doc = make(wrap(Array.from({ length: 30 }, () => position())))
    const final = await render(doc)
    const preview = await render(doc, { preview: true })
    expect(final.text).not.toContain('Entwurf')
    expect(preview.pages.length).toBeGreaterThan(1)
    for (const page of preview.pages) expect(page.match(/Entwurf/g)).toHaveLength(1)
    // pdftotext may list the words in another order
    const sorted = (words: Word[]) => words.map((w) => JSON.stringify(w)).sort()
    expect(sorted(preview.words.filter((w) => w.text !== 'Entwurf'))).toEqual(sorted(final.words))
  })
})

describe.skipIf(!available)('summary', () => {
  it('breaks a list of 40 groups and keeps the totals box together', async () => {
    const items = Array.from({ length: 40 }, (_, i) => [group(`GRUPPE-${i + 1}.`), position()]).flat()
    const { pages, words } = await render(make(items))
    const start = pages.findIndex((page) => page.includes('Zusammenfassung'))
    const summary = pages.slice(start).join('\n').split('Zusammenfassung')[1]!
    const rows = [...summary.matchAll(/^\s*(\d+)\s+GRUPPE-(\d+)\.\s+100,00 €$/gm)].map((m) => [m[1], m[2]])
    expect(rows).toEqual(Array.from({ length: 40 }, (_, i) => [String(i + 1), String(i + 1)]))
    const box = words.filter((w) => ['Nettobetrag', 'Umsatzsteuer', 'Gesamtbetrag'].includes(w.text))
    expect(box).toHaveLength(3)
    expect(new Set(box.map((w) => w.page)).size).toBe(1)
    expectFreeFooter(words)
  })

  it('lists positions before the first group, so the rows add up to the net amount', async () => {
    const { text } = await render(make([position(), group('Heizung'), position()]))
    const summary = text.split('Zusammenfassung')[1]!
    expect(summary).toMatch(/^\s*Positionen ohne Gruppe\s+100,00 €$/m)
    expect(summary).toMatch(/^\s*1\s+Heizung\s+100,00 €$/m)
    expect(summary).toMatch(/Nettobetrag\s+200,00 €/)
    const usual = await render(make([group('Heizung'), position()]))
    expect(usual.text).not.toContain('Positionen ohne Gruppe')
  })
})

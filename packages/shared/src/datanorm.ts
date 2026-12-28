// Datanorm 4.0 lesen (Artikelstamm und Änderungen der Großhändler) – rein funktional, zeilenweise, ohne I/O.
//
// Aufbau (an den Dateien von IMPEX 11/2026 geprüft; Feldbedeutungen dort, wo nicht anders vermerkt, nach der
// Datanorm-4-Spezifikation aus zweiter Hand – siehe docs/lieferanten-integration.md):
//   V  Kopfsatz (feste Breite): `V ` + Datum TTMMJJ + Infotext … + Version `04` + Währung `EUR`
//   A  Artikel: Kennz.;Art.-Nr.;Textkennz.;Kurztext 1;Kurztext 2;Preiskennz.;Preiseinheit;Mengeneinheit;Preis;
//      Rabattgruppe;Hauptwarengruppe;Langtextschlüssel
//   B  Zusatz zum vorigen A: Kennz.;Art.-Nr.;Matchcode;Alternativ-Nr.;Katalogseite;…;EAN;Anbindungsnr.;Warengruppe;…
//   D  Artikeltext zum vorigen A, je Satz bis zu zwei Zeilen (Zeilennr.;Kennz.;;Text)
//   T  Langtext unter einem Schlüssel (von mehreren Artikeln genutzt), je Satz bis zu zwei Zeilen
//   Z  Aktionspreis zum vorigen A (Text, Preiskennz., Preis, gültig von/bis) – Bedeutung aus den Daten abgeleitet
//   S  Warengruppen-Datei (`datanorm.wrg`): Hauptwarengruppe bzw. Warengruppe mit Bezeichnung
//   R  Rabattdatei (`datanorm.rab`): Kennz.;Rabattgruppe;Rabattkennz.;Wert;Bezeichnung – Rabattkennz. 1 = Rabatt in
//      Prozent mit zwei Nachkommastellen (3000 = 30 %); an den Dateien von IMPEX und Sanitär Heinze geprüft
//   P  Preisdatei (`Datpreis.001`, `DATPREIS.002`): Kennz. und bis zu drei Artikel je Satz zu je
//      Art.-Nr.;Preiskennz.;Preis;Rabattkennz.;Rabatt;Rabattkennz.;Rabatt;Rabattkennz.;Rabatt (IMPEX: Nettopreise)
// Verarbeitungskennzeichen: N = neu, A = Änderung, L = Löschung.
// Preise stehen in Cent und gelten für die Preiseinheit (0 = 1, 1 = 10, 2 = 100, 3 = 1000 Mengeneinheiten).
// Preiskennzeichen 1 = Listenpreis (brutto, vor Händlerrabatt), 2 = Nettopreis.

import { percentToBasisPoints, roundDiv } from './money.ts'
import type { Unit } from './units.ts'

// ---------- Zeichensatz ----------

/** Codepage 850 (DOS, Westeuropa), Zeichen 0x80–0xFF. Datanorm-Dateien sind meist so kodiert. */
const CP850_HIGH =
  'ÇüéâäàåçêëèïîìÄÅÉæÆôöòûùÿÖÜø£Ø×ƒáíóúñÑªº¿®¬½¼¡«»░▒▓│┤ÁÂÀ©╣║╗╝¢¥┐└┴┬├─┼ãÃ╚╔╩╦╠═╬¤ðÐÊËÈıÍÎÏ┘┌█▄¦Ì▀ÓßÔÒõÕµþÞÚÛÙýÝ¯´­±‗¾¶§÷¸°¨·¹³²■ '

export type DatanormEncoding = 'cp850' | 'windows-1252' | 'utf-8'

/** Dekodiert CP850-Bytes. Einbyte-Kodierung: beliebige Stücke einer Datei können einzeln dekodiert werden. */
export function decodeCp850(bytes: Uint8Array): string {
  let out = ''
  let start = 0
  // ASCII-Läufe am Stück übernehmen (schnell), nur Zeichen ≥ 0x80 nachschlagen
  for (let i = 0; i < bytes.length; i++) {
    const byte = bytes[i]!
    if (byte < 0x80) continue
    if (i > start) out += asciiRun(bytes, start, i)
    out += CP850_HIGH[byte - 0x80]
    start = i + 1
  }
  if (start < bytes.length) out += asciiRun(bytes, start, bytes.length)
  return out
}

/** ASCII-Bytes in Blöcken umwandeln (begrenzt die Argumentanzahl von `fromCharCode`). */
function asciiRun(bytes: Uint8Array, start: number, end: number): string {
  let out = ''
  for (let i = start; i < end; i += 8192) out += String.fromCharCode(...bytes.subarray(i, Math.min(i + 8192, end)))
  return out
}

/** Typische Umlaut-Bytes (ä ö ü Ä Ö Ü ß) je Kodierung. */
const CP850_UMLAUTS = new Set([0x84, 0x94, 0x81, 0x8e, 0x99, 0x9a, 0xe1])
const CP1252_UMLAUTS = new Set([0xe4, 0xf6, 0xfc, 0xc4, 0xd6, 0xdc, 0xdf])

/** Erkennt die Kodierung an einer Stichprobe (Dateianfang): gültiges UTF-8 mit Umlauten, sonst CP850 oder Windows-1252. */
export function detectDatanormEncoding(sample: Uint8Array): DatanormEncoding {
  let highBytes = 0
  for (const byte of sample) if (byte >= 0x80) highBytes++
  if (highBytes === 0) return 'cp850'
  try {
    new TextDecoder('utf-8', { fatal: true }).decode(sample)
    return 'utf-8'
  } catch {
    // kein (vollständiges) UTF-8 – eine abgeschnittene Folge am Ende der Stichprobe zählt nicht
    if (isUtf8IgnoringTail(sample)) return 'utf-8'
  }
  let cp850 = 0
  let cp1252 = 0
  for (const byte of sample) {
    if (CP850_UMLAUTS.has(byte)) cp850++
    if (CP1252_UMLAUTS.has(byte)) cp1252++
  }
  return cp1252 > cp850 ? 'windows-1252' : 'cp850'
}

/** Gültiges UTF-8 bis auf eine am Ende abgeschnittene Mehrbyte-Folge (Leitbyte + höchstens 2 Folgebytes)? */
function isUtf8IgnoringTail(sample: Uint8Array): boolean {
  let lead = sample.length - 1
  while (lead > 0 && lead >= sample.length - 3 && (sample[lead]! & 0xc0) === 0x80) lead--
  const byte = sample[lead]!
  const expected = byte >= 0xf0 && byte <= 0xf4 ? 4 : byte >= 0xe0 ? 3 : byte >= 0xc2 && byte < 0xe0 ? 2 : 0
  if (expected === 0 || sample.length - lead >= expected) return false
  try {
    new TextDecoder('utf-8', { fatal: true }).decode(sample.subarray(0, lead))
    return true
  } catch {
    return false
  }
}

/**
 * Dekodierer für eine Datei in Stücken. UTF-8 und Windows-1252 über `TextDecoder` (stream), CP850 eigen.
 * `decode(chunk)` für jedes Stück, am Ende `decode()` ohne Argument.
 */
export function createDatanormDecoder(encoding: DatanormEncoding): { decode(chunk?: Uint8Array): string } {
  if (encoding === 'cp850') return { decode: (chunk) => (chunk ? decodeCp850(chunk) : '') }
  const decoder = new TextDecoder(encoding)
  return { decode: (chunk) => (chunk ? decoder.decode(chunk, { stream: true }) : decoder.decode()) }
}

// ---------- Sätze ----------

export type DatanormAction = 'new' | 'change' | 'delete'

export interface DatanormHeader {
  kind: 'header'
  /** Datum des Datenbestands (ISO `JJJJ-MM-TT`), falls lesbar. */
  date: string | null
  /** Infotext, z. B. „Artikelstamm per 17.11.2026“. */
  info: string
  /** Version, z. B. `04`. */
  version: string | null
  currency: string | null
}

export interface DatanormArticleRecord {
  kind: 'article'
  action: DatanormAction
  articleNo: string
  textFlag: string
  shortText1: string
  shortText2: string
  /** `list` = Listenpreis (Preiskennzeichen 1), `net` = Nettopreis (2). */
  priceKind: 'list' | 'net'
  /** Menge, für die der Preis gilt (1, 10, 100, 1000). */
  priceUnit: number
  /** Mengeneinheit wie in der Datei, z. B. `Stk`, `lfm`. */
  unit: string
  /** Preis in Cent für `priceUnit` Mengeneinheiten. */
  priceCents: number
  discountGroup: string
  mainGroup: string
  longTextKey: string
}

export interface DatanormExtraRecord {
  kind: 'extra'
  action: DatanormAction
  articleNo: string
  matchcode: string
  alternativeNo: string
  ean: string | null
  productGroup: string
}

export interface DatanormArticleTextRecord {
  kind: 'articleText'
  action: DatanormAction
  articleNo: string
  lines: { no: number; text: string }[]
}

export interface DatanormLongTextRecord {
  kind: 'longText'
  action: DatanormAction
  key: string
  lines: { no: number; text: string }[]
}

export interface DatanormPromoRecord {
  kind: 'promo'
  action: DatanormAction
  articleNo: string
  label: string
  priceKind: 'list' | 'net'
  priceCents: number
  /** ISO-Datum oder null. */
  validFrom: string | null
  validTo: string | null
}

export interface DatanormGroupRecord {
  kind: 'group'
  mainGroup: string
  /** Leer bei einer Hauptwarengruppe. */
  group: string
  name: string
}

export interface DatanormDiscountRecord {
  kind: 'discount'
  action: DatanormAction
  discountGroup: string
  /** Rabatt in Prozent (z. B. 30 oder 32.5). */
  percent: number
  label: string
}

export interface DatanormPriceItem {
  articleNo: string
  /** `list` = neuer Listenpreis, `net` = Nettopreis (meist der persönliche Preis des Installateurs). */
  priceKind: 'list' | 'net'
  /** Preis in Cent für die Preiseinheit des Artikels. */
  priceCents: number
  /** Rabattgruppe des Artikels (Rabattkennzeichen 0), z. B. bei Holter; sonst leer. */
  discountGroup?: string
}

export interface DatanormPricesRecord {
  kind: 'prices'
  action: DatanormAction
  items: DatanormPriceItem[]
}

export type DatanormRecord =
  | DatanormHeader
  | DatanormDiscountRecord
  | DatanormPricesRecord
  | DatanormArticleRecord
  | DatanormExtraRecord
  | DatanormArticleTextRecord
  | DatanormLongTextRecord
  | DatanormPromoRecord
  | DatanormGroupRecord

/** Fehler in einer Datanorm-Zeile (mit Zeilennummer, falls bekannt). */
export class DatanormError extends Error {
  constructor(
    message: string,
    readonly lineNo?: number,
  ) {
    super(lineNo === undefined ? message : `Zeile ${lineNo}: ${message}`)
    this.name = 'DatanormError'
  }
}

const PRICE_UNITS: Record<string, number> = { '0': 1, '': 1, '1': 10, '2': 100, '3': 1000 }

function action(flag: string | undefined): DatanormAction {
  switch ((flag ?? '').trim().toUpperCase()) {
    case 'L':
      return 'delete'
    case 'A':
      return 'change'
    default:
      return 'new'
  }
}

function cents(raw: string | undefined, what: string): number {
  const value = (raw ?? '').trim()
  if (value === '') return 0
  if (!/^-?\d+$/.test(value)) throw new DatanormError(`${what} „${value}“ ist keine Zahl`)
  return Number.parseInt(value, 10)
}

function priceKind(raw: string | undefined): 'list' | 'net' {
  return (raw ?? '').trim() === '2' ? 'net' : 'list'
}

/** `TTMMJJ` oder `TT.MM.JJ` / `TT.MM.JJJJ` → ISO-Datum (Jahre 00–79 → 20xx, 80–99 → 19xx). */
export function datanormDate(raw: string | undefined): string | null {
  const match = /^(\d{2})\.?(\d{2})\.?(\d{2}|\d{4})$/.exec((raw ?? '').trim())
  if (!match) return null
  const [, day, month, yearRaw] = match
  const year = yearRaw!.length === 4 ? Number(yearRaw) : Number(yearRaw) + (Number(yearRaw) < 80 ? 2000 : 1900)
  const iso = `${year}-${month}-${day}`
  const parsed = new Date(`${iso}T00:00:00Z`)
  if (Number.isNaN(parsed.getTime()) || parsed.toISOString().slice(0, 10) !== iso) return null
  return iso
}

const clean = (value: string | undefined) => (value ?? '').trim()

/** Textzeilen aus Feldern ab `start` in Dreiergruppen [Nr, Kennz., (leer), Text] bzw. [Nr, (leer), Text]. */
function textLines(fields: string[], first: [number, number], second: [number, number]) {
  const lines: { no: number; text: string }[] = []
  for (const [noIndex, textIndex] of [first, second]) {
    const no = Number.parseInt(clean(fields[noIndex]), 10)
    const text = (fields[textIndex] ?? '').trimEnd()
    if (Number.isFinite(no)) lines.push({ no, text })
  }
  return lines
}

/**
 * Liest eine Zeile. Leere Zeilen und unbekannte Satzarten ergeben `null` (werden übersprungen).
 * Wirft `DatanormError` bei kaputten Pflichtfeldern.
 */
export function parseDatanormLine(line: string, lineNo?: number): DatanormRecord | null {
  if (line.trim() === '') return null
  try {
    if (line.startsWith('V ')) return parseHeader(line)
    const fields = line.split(';')
    switch (fields[0]) {
      case 'A': {
        const articleNo = clean(fields[2])
        if (!articleNo) throw new DatanormError('A-Satz ohne Artikelnummer')
        const priceUnit = PRICE_UNITS[clean(fields[7])]
        if (priceUnit === undefined) throw new DatanormError(`unbekannte Preiseinheit „${clean(fields[7])}“`)
        return {
          kind: 'article',
          action: action(fields[1]),
          articleNo,
          textFlag: clean(fields[3]),
          shortText1: clean(fields[4]),
          shortText2: clean(fields[5]),
          priceKind: priceKind(fields[6]),
          priceUnit,
          unit: clean(fields[8]),
          priceCents: cents(fields[9], 'Preis'),
          discountGroup: clean(fields[10]),
          mainGroup: clean(fields[11]),
          longTextKey: clean(fields[12]),
        }
      }
      case 'B': {
        const ean = clean(fields[9])
        return {
          kind: 'extra',
          action: action(fields[1]),
          articleNo: clean(fields[2]),
          matchcode: clean(fields[3]),
          alternativeNo: clean(fields[4]),
          ean: /^\d{8,14}$/.test(ean) && !/^0+$/.test(ean) ? ean : null,
          productGroup: clean(fields[11]),
        }
      }
      case 'D':
        return { kind: 'articleText', action: action(fields[1]), articleNo: clean(fields[2]), lines: textLines(fields, [3, 6], [7, 10]) }
      case 'T':
        return { kind: 'longText', action: action(fields[1]), key: clean(fields[2]), lines: textLines(fields, [4, 6], [7, 9]) }
      case 'Z':
        return {
          kind: 'promo',
          action: action(fields[1]),
          articleNo: clean(fields[2]),
          label: clean(fields[6]),
          priceKind: priceKind(fields[7]),
          priceCents: cents(fields[8], 'Aktionspreis'),
          validFrom: datanormDate(fields[9]),
          validTo: datanormDate(fields[10]),
        }
      case 'S':
        return { kind: 'group', mainGroup: clean(fields[2]), group: clean(fields[4]), name: clean(fields[3]) || clean(fields[5]) }
      case 'R':
        return parseDiscount(fields)
      case 'P':
        return parsePrices(fields)
      default:
        return null
    }
  } catch (error) {
    if (error instanceof DatanormError && lineNo !== undefined && error.lineNo === undefined) throw new DatanormError(error.message, lineNo)
    throw error
  }
}

function parseDiscount(fields: string[]): DatanormDiscountRecord {
  const discountGroup = clean(fields[2])
  if (!discountGroup) throw new DatanormError('R-Satz ohne Rabattgruppe')
  const flag = clean(fields[3])
  // Andere Kennzeichen (Faktor, Teuerungszuschlag) kamen in keiner Händlerdatei vor – lieber melden als raten.
  if (flag !== '1') throw new DatanormError(`Rabattkennzeichen „${flag}“ wird nicht unterstützt (nur 1 = Prozent)`)
  const percent = cents(fields[4], 'Rabatt') / 100
  if (percent < 0 || percent > 100) throw new DatanormError(`Rabatt ${percent} % liegt nicht zwischen 0 und 100`)
  return { kind: 'discount', action: action(fields[1]), discountGroup, percent, label: clean(fields[5]) }
}

/** Ein P-Satz enthält bis zu drei Artikel zu je neun Feldern (ab Feld 2). */
function parsePrices(fields: string[]): DatanormPricesRecord {
  const items: DatanormPriceItem[] = []
  for (let start = 2; start + 2 < fields.length; start += 9) {
    const articleNo = clean(fields[start])
    if (!articleNo) continue
    // Up to three pairs (Rabattkennzeichen; Wert): 0 = the article's discount group, 1–3 = discounts on the article
    // itself (percent, multiplier, surcharge) – those are not supported.
    let discountGroup: string | undefined
    for (const k of [3, 5, 7]) {
      const flag = clean(fields[start + k])
      const value = clean(fields[start + k + 1])
      if (value === '' || /^0+$/.test(value)) continue
      if (flag === '0' && discountGroup === undefined) discountGroup = value
      else throw new DatanormError(`P-Satz mit Artikelrabatt (${articleNo}) wird nicht unterstützt`)
    }
    items.push({
      articleNo,
      priceKind: priceKind(fields[start + 1]),
      priceCents: cents(fields[start + 2], 'Preis'),
      ...(discountGroup ? { discountGroup } : {}),
    })
  }
  if (!items.length) throw new DatanormError('P-Satz ohne Artikelnummer')
  return { kind: 'prices', action: action(fields[1]), items }
}

function parseHeader(line: string): DatanormHeader {
  const tail = /(\d{2})([A-Z]{3})\s*$/.exec(line)
  const body = tail ? line.slice(0, tail.index) : line
  return {
    kind: 'header',
    date: datanormDate(line.slice(2, 8)),
    info: body.slice(8).replace(/\s+/g, ' ').trim(),
    version: tail?.[1] ?? null,
    currency: tail?.[2] ?? null,
  }
}

// ---------- Artikel zusammensetzen ----------

/** Ein vollständiger Artikel (A + B + D + Z) für den Import. */
export interface DatanormArticle {
  action: DatanormAction
  articleNo: string
  shortText1: string
  shortText2: string
  /** Zusätzlicher Artikeltext aus D-Sätzen (Zeilen mit `\n`). */
  extraText: string
  longTextKey: string
  priceKind: 'list' | 'net'
  priceUnit: number
  unit: string
  priceCents: number
  discountGroup: string
  mainGroup: string
  productGroup: string
  matchcode: string
  ean: string | null
  promo: { label: string; priceKind: 'list' | 'net'; priceCents: number; validFrom: string | null; validTo: string | null } | null
}

export interface DatanormLongText {
  key: string
  action: DatanormAction
  lines: { no: number; text: string }[]
}

export interface DatanormSink {
  header?(header: DatanormHeader): void
  article(article: DatanormArticle): void
  /** Aktionspreis ohne vorangehenden A-Satz (Änderungsdateien): `promo` null = Aktion entfernt. */
  promo?(update: { articleNo: string; promo: DatanormArticle['promo'] }): void
  longText?(text: DatanormLongText): void
  group?(group: DatanormGroupRecord): void
  /** Rabattsatz (R) für eine Rabattgruppe. */
  discount?(discount: DatanormDiscountRecord): void
  /** Preissatz (P): neuer Listen- oder Nettopreis je Artikel. */
  price?(price: DatanormPriceItem & { action: DatanormAction }): void
}

/** Longest line that is read (real lines have a few hundred characters); longer ones are skipped, never collected. */
export const MAX_DATANORM_LINE = 64 * 1024
/** Most lines of one long text and most characters of one article's additional text (guards against broken files). */
const MAX_TEXT_LINES = 10_000
const MAX_EXTRA_TEXT = 64 * 1024

/**
 * Liest eine Datanorm-Datei als Textstücke beliebiger Größe (z. B. aus einem Stream) und meldet fertige Artikel an
 * `sink`. B-, D- und Z-Sätze gehören zum unmittelbar vorangehenden A-Satz (so liefern es die Händler). T-Sätze werden
 * je Schlüssel gesammelt und gemeldet, sobald ein anderer Schlüssel beginnt.
 */
export class DatanormReader {
  private rest = ''
  /** Inside a line that is too long: everything up to the next line break is dropped. */
  private skipping = false
  private lineNo = 0
  private current: DatanormArticle | null = null
  private currentText: DatanormLongText | null = null
  /** Zeilen, die nicht gelesen werden konnten (höchstens 100 gespeichert). */
  readonly errors: string[] = []
  errorCount = 0
  header: DatanormHeader | null = null

  constructor(private readonly sink: DatanormSink) {}

  push(chunk: string): void {
    let start = 0
    if (this.skipping) {
      const end = chunk.indexOf('\n')
      if (end === -1) return
      this.skipping = false
      start = end + 1
    }
    const text = this.rest + chunk
    let newline = text.indexOf('\n', start)
    while (newline !== -1) {
      this.line(text.slice(start, newline > start && text[newline - 1] === '\r' ? newline - 1 : newline))
      start = newline + 1
      newline = text.indexOf('\n', start)
    }
    this.rest = text.slice(start)
    if (this.rest.length > MAX_DATANORM_LINE) {
      this.line(this.rest)
      this.rest = ''
      this.skipping = true
    }
  }

  /** Ende der Datei: letzte Zeile und offenen Artikel/Text melden. */
  end(): void {
    if (this.rest) this.line(this.rest.replace(/\r$/, ''))
    this.rest = ''
    this.flushArticle()
    this.flushText()
  }

  private line(line: string) {
    this.lineNo++
    // Steuerzeichen am Dateiende (DOS-EOF 0x1A) ignorieren
    if (line === '\u001a') return
    if (line.length > MAX_DATANORM_LINE) {
      // Other files in a ZIP (PDF, pictures) have no real lines: only Datanorm records count as an error.
      if (/^(?:[ABDTZSRP];|V )/.test(line)) this.error(`Zeile ${this.lineNo}: zu lang (über ${MAX_DATANORM_LINE} Zeichen)`)
      return
    }
    let record: DatanormRecord | null
    try {
      record = parseDatanormLine(line, this.lineNo)
    } catch (error) {
      this.error(error instanceof Error ? error.message : String(error))
      return
    }
    if (!record) return
    switch (record.kind) {
      case 'header':
        this.header = record
        this.sink.header?.(record)
        break
      case 'article':
        this.flushArticle()
        this.current = {
          action: record.action,
          articleNo: record.articleNo,
          shortText1: record.shortText1,
          shortText2: record.shortText2,
          extraText: '',
          longTextKey: record.longTextKey,
          priceKind: record.priceKind,
          priceUnit: record.priceUnit,
          unit: record.unit,
          priceCents: record.priceCents,
          discountGroup: record.discountGroup,
          mainGroup: record.mainGroup,
          productGroup: '',
          matchcode: '',
          ean: null,
          promo: null,
        }
        break
      case 'extra':
        if (this.current?.articleNo === record.articleNo) {
          this.current.matchcode = record.matchcode
          this.current.ean = record.ean
          this.current.productGroup = record.productGroup
        }
        break
      case 'articleText':
        if (this.current?.articleNo === record.articleNo) {
          const added = record.lines.filter((l) => l.text.trim() !== '').map((l) => l.text.trim())
          if (added.length && this.current.extraText.length < MAX_EXTRA_TEXT)
            this.current.extraText = [this.current.extraText, ...added].filter(Boolean).join('\n')
        }
        break
      case 'promo': {
        const promo =
          record.action === 'delete'
            ? null
            : {
                label: record.label,
                priceKind: record.priceKind,
                priceCents: record.priceCents,
                validFrom: record.validFrom,
                validTo: record.validTo,
              }
        if (this.current?.articleNo === record.articleNo) this.current.promo = promo
        else this.sink.promo?.({ articleNo: record.articleNo, promo })
        break
      }
      case 'longText':
        if (this.currentText && this.currentText.key !== record.key) this.flushText()
        if (!this.currentText) this.currentText = { key: record.key, action: record.action, lines: [] }
        if (this.currentText.lines.length < MAX_TEXT_LINES) this.currentText.lines.push(...record.lines)
        break
      case 'group':
        this.sink.group?.(record)
        break
      case 'discount':
        this.sink.discount?.(record)
        break
      case 'prices':
        for (const item of record.items) this.sink.price?.({ ...item, action: record.action })
        break
    }
  }

  private error(message: string) {
    this.errorCount++
    if (this.errors.length < 100) this.errors.push(message)
  }

  private flushArticle() {
    if (this.current) this.sink.article(this.current)
    this.current = null
  }

  private flushText() {
    if (this.currentText) this.sink.longText?.(this.currentText)
    this.currentText = null
  }
}

/** Langtext-Zeilen nach Zeilennummer zu einem Text zusammenfügen (Leerzeilen am Ende entfernt). */
export function joinTextLines(lines: { no: number; text: string }[]): string {
  return [...lines]
    .sort((a, b) => a.no - b.no)
    .map((l) => l.text.trimEnd())
    .join('\n')
    .replace(/\n+$/, '')
}

// ---------- Preise und Einheiten ----------

/** An exact amount in cents, not rounded. */
export interface ExactCents {
  num: bigint
  den: bigint
}

export function compareExactCents(a: ExactCents, b: ExactCents): number {
  const difference = a.num * b.den - b.num * a.den
  return difference < 0n ? -1 : difference > 0n ? 1 : 0
}

/** Rounding to whole cents may change a unit price by at most 1/200 (0.5 %, as half a cent does at 1 €). */
const MAX_ROUNDING = 200n

function isFaithful({ num, den }: ExactCents): boolean {
  const error = roundDiv(num, den) * den - num
  return (error < 0n ? -error : error) * MAX_ROUNDING <= num
}

export interface CatalogPriceInput {
  /** Catalog price in cents for `priceUnit` units; 0 = unknown. */
  priceCents: number
  /** Units the prices are for (1, 10, 100, 1000). */
  priceUnit: number
  priceKind: 'list' | 'net'
  /** Personal net price for `priceUnit` units (wins over the discount). */
  netPriceCents?: number | null
  /** Discount off the list price in percent; null = not configured. */
  discountPercent?: number | null
  promoPriceCents?: number | null
}

export interface CatalogPrices {
  /**
   * How many catalog units the prices below are for: 1, or the price unit of the file (e.g. 100) when the price of one
   * unit cannot be given in whole cents without a relevant error (4.50 € per 1000 = 0.45 cents).
   */
  unitQuantity: number
  /** 0 = unknown. */
  catalogPriceCents: number
  netPriceCents: number | null
  purchasePriceCents: number | null
  promoPriceCents: number | null
  /** Per single catalog unit, for comparing suppliers; null = unknown. */
  exactCatalogPrice: ExactCents | null
  exactPurchasePrice: ExactCents | null
}

/** Prices of a catalog article: discount first, divided and rounded only at the end. A price of 0 counts as unknown. */
export function catalogPrices(input: CatalogPriceInput): CatalogPrices {
  const unit = BigInt(input.priceUnit)
  const exact = (cents: number | null | undefined): ExactCents | null => (cents && cents > 0 ? { num: BigInt(cents), den: unit } : null)
  const catalog = exact(input.priceCents)
  const net = exact(input.netPriceCents)
  const promo = exact(input.promoPriceCents)
  const discounted =
    catalog && input.discountPercent !== null && input.discountPercent !== undefined
      ? { num: catalog.num * (10_000n - percentToBasisPoints(input.discountPercent)), den: catalog.den * 10_000n }
      : null
  const purchase = net ?? (input.priceKind === 'net' ? catalog : discounted)
  const faithful = [catalog, net, promo, purchase].every((price) => price === null || isFaithful(price))
  const unitQuantity = faithful ? 1 : input.priceUnit
  const cents = (price: ExactCents | null) => (price ? Number(roundDiv(price.num * BigInt(unitQuantity), price.den)) : null)
  return {
    unitQuantity,
    catalogPriceCents: cents(catalog) ?? 0,
    netPriceCents: cents(net),
    purchasePriceCents: cents(purchase),
    promoPriceCents: cents(promo),
    exactCatalogPrice: catalog,
    exactPurchasePrice: purchase,
  }
}

/** Price for `to` units from a price for `from` units; null when it cannot be given in whole cents (see above). */
export function convertUnitPrice(cents: number, from: number, to: number): number | null {
  if (from === to) return cents
  const exact = { num: BigInt(cents) * BigInt(to), den: BigInt(from) }
  return cents === 0 || isFaithful(exact) ? Number(roundDiv(exact.num, exact.den)) : null
}

/** Unit as offered: `Stk`, or `100 Stk` when the prices are for 100. */
export function offeredUnit(unit: string, unitQuantity: number): string {
  return unitQuantity > 1 ? `${unitQuantity} ${unit || 'Einheiten'}` : unit
}

/** Ist ein Aktionspreis am Stichtag (ISO-Datum) gültig? */
export function promoActive(promo: { validFrom: string | null; validTo: string | null } | null, today: string): boolean {
  if (!promo) return false
  return (!promo.validFrom || promo.validFrom <= today) && (!promo.validTo || today <= promo.validTo)
}

/** Datanorm-Mengeneinheit → Einheit der App (unbekannte → `UNIT`). */
export function datanormUnit(raw: string): Unit {
  const unit = raw.trim().toLowerCase().replace(/\.$/, '')
  if (['stk', 'st', 'stück', 'stck', 'pce', 'pc'].includes(unit)) return 'PIECES'
  if (['m', 'lfm', 'lfdm', 'mtr'].includes(unit)) return 'METERS'
  if (['l', 'ltr', 'liter'].includes(unit)) return 'LITRES'
  if (['set', 'satz'].includes(unit)) return 'SET'
  if (['h', 'std'].includes(unit)) return 'HOURS'
  return 'UNIT'
}

// Datumshilfen. Kalenderdaten sind ISO-Strings `YYYY-MM-DD` (ohne Zeitzone),
// Zeitstempel ISO-8601 mit Zeitzone (`2027-03-12T08:15:00.000Z`).

export const DEFAULT_TIME_ZONE = 'Europe/Vienna'

const ISO_DATE = /^(\d{4})-(\d{2})-(\d{2})$/
const AT_DATE = /^\s*(\d{1,2})\.(\d{1,2})\.(\d{4})\s*$/

function isValidYmd(year: number, month: number, day: number): boolean {
  // Jahre unter 1000 sind Tippfehler („0206“) und ergäben kein gültiges ISO-Datum.
  if (year < 1000) return false
  if (month < 1 || month > 12 || day < 1) return false
  const daysInMonth = new Date(Date.UTC(year, month, 0)).getUTCDate()
  return day <= daysInMonth
}

/** `2027-03-12` → `12.03.2027`. */
export function formatDate(isoDate: string): string {
  const match = ISO_DATE.exec(isoDate)
  if (!match) throw new RangeError(`Ungültiges Datum: ${isoDate}`)
  return `${match[3]}.${match[2]}.${match[1]}`
}

/** `12.03.2027` (auch `1.3.2027`) → `2027-03-12`; `null` bei ungültiger Eingabe. */
export function parseDate(text: string): string | null {
  const match = AT_DATE.exec(text)
  if (!match) return null
  const day = Number(match[1])
  const month = Number(match[2])
  const year = Number(match[3])
  if (!isValidYmd(year, month, day)) return null
  return `${year}-${String(month).padStart(2, '0')}-${String(day).padStart(2, '0')}`
}

/** Jahr eines ISO-Datums. */
export function yearOf(isoDate: string): number {
  return Number(isoDate.slice(0, 4))
}

/** Kalenderdatum eines Zeitpunkts in einer Zeitzone (Standard: Wien). */
export function isoDateInTimeZone(instant: Date | number | string, timeZone = DEFAULT_TIME_ZONE): string {
  const date = instant instanceof Date ? instant : new Date(instant)
  if (Number.isNaN(date.getTime())) throw new RangeError(`Ungültiger Zeitpunkt: ${String(instant)}`)
  const parts = new Intl.DateTimeFormat('en-CA', {
    timeZone,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).formatToParts(date)
  const get = (type: string) => parts.find((part) => part.type === type)?.value ?? ''
  return `${get('year')}-${get('month')}-${get('day')}`
}

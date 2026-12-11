// Download adapters of the automatic fetch (docs/lieferanten.md): each one knows where a supplier offers its current
// Datanorm files. The fetch (`supplierFetch.ts`) asks the adapter for the list, downloads only new versions and imports
// them. Public HTTP sources need no login; portal adapters (GC, Weinmann & Schanz, Buderus, Heinze) follow and use the
// stored login (`supplierAccounts.ts`), which they can also test.
import { isoDateInTimeZone } from '@hte/shared'

export interface RemoteFile {
  /** Stable address of the file (its URL without changing tokens). */
  key: string
  /** Name in the import log. */
  name: string
  url: string
  mode: 'full' | 'changes' | 'auto'
  /**
   * Initial full file: taken only while the supplier has no article file yet (e.g. Holter's 165 MB Artikelstamm);
   * afterwards the change files keep the catalog current. Other files of the same run are then contained in it.
   */
  initial?: boolean
}

export interface SourceEnv {
  fetch: typeof fetch
  now: Date
  credentials?: { loginUrl: string; username: string; password: string } | null
}

export interface SourceAdapter {
  id: string
  label: string
  /** One line for the settings: what is fetched, how often. */
  description: string
  needsLogin: boolean
  /** Files currently offered, in import order (full file first). */
  listFiles(env: SourceEnv): Promise<RemoteFile[]>
  /** Signs in with the given login; resolves with a short confirmation, throws with the reason. */
  testLogin?(env: SourceEnv & { credentials: NonNullable<SourceEnv['credentials']> }): Promise<string>
}

const TIME_ZONE = 'Europe/Vienna'
const PAGE_TIMEOUT_MS = 30_000

const yymm01 = (date: Date) => `${date.getUTCFullYear() % 100}`.padStart(2, '0') + `${date.getUTCMonth() + 1}`.padStart(2, '0') + '01'

/** First day of this and the previous month (Vienna time) – maintenance files appear on the 1st. */
function lastTwoMonths(now: Date): Date[] {
  const [y, m] = isoDateInTimeZone(now, TIME_ZONE).split('-').map(Number) as [number, number]
  return [new Date(Date.UTC(y, m - 2, 1)), new Date(Date.UTC(y, m - 1, 1))]
}

async function exists(env: SourceEnv, url: string): Promise<boolean> {
  const res = await env.fetch(url, { method: 'HEAD', signal: AbortSignal.timeout(PAGE_TIMEOUT_MS) })
  return res.ok
}

const HOLTER = 'https://online.holter.at/HO/PREIWA'

/** HOLTER Online: full file and monthly maintenance (changes + price file) on fixed addresses, no login. */
const holter: SourceAdapter = {
  id: 'holter',
  label: 'Holter (HOLTER Online, ohne Login)',
  description: 'Monatliche Wartung zum Monatsersten (Änderungen und Preise); der Artikelstamm (165 MB) nur beim ersten Mal.',
  needsLogin: false,
  async listFiles(env) {
    const files: RemoteFile[] = [
      {
        key: `${HOLTER}/ONLINE/PL3/V40/DATANORM.001`,
        name: 'Holter Artikelstamm DATANORM.001',
        url: `${HOLTER}/ONLINE/PL3/V40/DATANORM.001`,
        mode: 'full',
        initial: true,
      },
    ]
    for (const month of lastTwoMonths(env.now)) {
      const dir = `${HOLTER}/W${yymm01(month)}/PL3/V40`
      if (!(await exists(env, `${dir}/DATANORM.001`))) continue
      files.push({
        key: `${dir}/DATANORM.001`,
        name: `Holter Wartung W${yymm01(month)} DATANORM.001`,
        url: `${dir}/DATANORM.001`,
        mode: 'changes',
      })
      files.push({
        key: `${dir}/DATPREIS.002`,
        name: `Holter Wartung W${yymm01(month)} DATPREIS.002`,
        url: `${dir}/DATPREIS.002`,
        mode: 'changes',
      })
    }
    return files
  },
}

const IMPEX_PAGE = 'https://www.impex.at/downloads/'

/** IMPEX: the public downloads page links „Artikelstamm-per-TT.MM.JJJJ.zip“ and „Aenderungen-per-TT.MM.JJJJ.zip“. */
const impex: SourceAdapter = {
  id: 'impex',
  label: 'IMPEX (impex.at/downloads, ohne Login)',
  description: 'Änderungen, sobald IMPEX einen neuen Stand veröffentlicht (etwa monatlich); der Artikelstamm nur beim ersten Mal.',
  needsLogin: false,
  async listFiles(env) {
    const res = await env.fetch(IMPEX_PAGE, { signal: AbortSignal.timeout(PAGE_TIMEOUT_MS) })
    if (!res.ok) throw new Error(`Download-Seite von IMPEX antwortet mit ${res.status}.`)
    const html = await res.text()
    const links = [
      ...new Set([...html.matchAll(/href="([^"]+\/(Artikelstamm|Aenderungen)-per-(\d{2})\.(\d{2})\.(\d{4})\.zip)"/gi)].map((m) => m[1]!)),
    ]
    const dated = links.map((url) => {
      const m = /(Artikelstamm|Aenderungen)-per-(\d{2})\.(\d{2})\.(\d{4})\.zip$/i.exec(url)!
      return { url, full: /artikelstamm/i.test(m[1]!), date: `${m[4]}-${m[3]}-${m[2]}`, name: url.slice(url.lastIndexOf('/') + 1) }
    })
    if (!dated.length) throw new Error('Auf der Download-Seite von IMPEX ist keine Datanorm-Datei verlinkt (Seite umgebaut?).')
    dated.sort((a, b) => Number(b.full) - Number(a.full) || a.date.localeCompare(b.date))
    return dated.map((d) => ({
      key: d.url,
      name: `IMPEX ${d.name}`,
      url: d.url,
      mode: d.full ? 'full' : 'changes',
      ...(d.full ? { initial: true } : {}),
    }))
  },
}

/** Hargassner: yearly price list, devices (VK) and spare parts (ET) as Datanorm ZIPs under a fixed address per year. */
const hargassner: SourceAdapter = {
  id: 'hargassner',
  label: 'Hargassner (Preisliste, ohne Login)',
  description: 'Jährliche Preisliste (meist Mai): Geräte als Artikelstamm, Ersatzteile dazu.',
  needsLogin: false,
  async listFiles(env) {
    const year = Number(isoDateInTimeZone(env.now, TIME_ZONE).slice(0, 4))
    for (const y of [year, year - 1]) {
      const base = `https://downloads.hargassner.at/preisliste-${y}`
      if (!(await exists(env, `${base}/VK-DATANORM_${y}.zip`))) continue
      const files: RemoteFile[] = [
        { key: `${base}/VK-DATANORM_${y}.zip`, name: `Hargassner VK-DATANORM_${y}.zip`, url: `${base}/VK-DATANORM_${y}.zip`, mode: 'full' },
      ]
      // Spare parts add to the devices (as changes, so the device list is not replaced).
      if (await exists(env, `${base}/ET-DATANORM_${y}.zip`)) {
        files.push({
          key: `${base}/ET-DATANORM_${y}.zip`,
          name: `Hargassner ET-DATANORM_${y}.zip`,
          url: `${base}/ET-DATANORM_${y}.zip`,
          mode: 'changes',
        })
      }
      return files
    }
    throw new Error(`Keine Hargassner-Preisliste für ${year} oder ${year - 1} gefunden.`)
  },
}

export const SOURCE_ADAPTERS: readonly SourceAdapter[] = [holter, impex, hargassner]

export function sourceAdapter(id: string | null | undefined): SourceAdapter | undefined {
  return SOURCE_ADAPTERS.find((a) => a.id === id)
}

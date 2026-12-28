// Settings → Import: documents from the old app (export file, trial run first) and Datanorm catalogs of the suppliers
// with their discount groups. Everything here is administration; the API checks the rights again.
import { DOCUMENT_TYPE_LABELS } from '@hte/shared'
import { useQueryClient } from '@tanstack/react-query'
import { FileUp } from 'lucide-react'
import { useEffect, useRef, useState } from 'react'
import { toast } from 'sonner'
import { isApiError } from '@/api/client'
import { useCatalogImports, useDiscountGroups, useImportMutations, useSuppliers } from '@/api/queries'
import type { CatalogImport, LegacyImportReport } from '@/api/types'
import { Button } from '@/components/ui/button'
import { Checkbox } from '@/components/ui/checkbox'
import { Choice } from '@/components/ui/choice'
import { Input } from '@/components/ui/input'
import { Textarea } from '@/components/ui/textarea'
import { formatDate, formatDateTime, formatMoney } from '@/lib/format'

const LEGACY_MAX_MB = 50

const errorText = (error: unknown) => (isApiError(error) || error instanceof Error ? error.message : 'Unbekannter Fehler.')

export function ImportSection({ readOnly }: { readOnly: boolean }) {
  return (
    <>
      <h1 className="h m-0 text-[21px]">Import</h1>
      <LegacyImport readOnly={readOnly} />
      <CatalogImportForm readOnly={readOnly} />
      <CatalogImportLog />
      <DiscountGroups readOnly={readOnly} />
    </>
  )
}

/** A button that opens the file dialog; the chosen file's name next to it. */
function FilePick({
  label,
  accept,
  file,
  disabled,
  onPick,
}: {
  label: string
  accept: string
  file: File | null
  disabled?: boolean
  onPick: (file: File) => void
}) {
  const input = useRef<HTMLInputElement>(null)
  return (
    <div className="flex min-w-0 items-center gap-2.5">
      <input
        ref={input}
        type="file"
        accept={accept}
        className="hidden"
        aria-label={label}
        onChange={(e) => {
          const picked = e.target.files?.[0]
          e.target.value = ''
          if (picked) onPick(picked)
        }}
      />
      <Button type="button" disabled={disabled} onClick={() => input.current?.click()}>
        <FileUp />
        {label}
      </Button>
      {file && (
        <span className="say min-w-0 truncate" title={file.name}>
          {file.name} · {formatSize(file.size)}
        </span>
      )}
    </div>
  )
}

function formatSize(bytes: number): string {
  if (bytes >= 1024 * 1024) return `${(bytes / 1024 / 1024).toLocaleString('de-AT', { maximumFractionDigits: 1 })} MB`
  return `${Math.max(1, Math.round(bytes / 1024))} KB`
}

// ---------- Old documents ----------

function LegacyImport({ readOnly }: { readOnly: boolean }) {
  const { legacy } = useImportMutations()
  const [file, setFile] = useState<File | null>(null)
  const [dump, setDump] = useState<unknown>(null)
  const [preview, setPreview] = useState<LegacyImportReport | null>(null)
  const [result, setResult] = useState<LegacyImportReport | null>(null)
  const [error, setError] = useState<string | null>(null)

  const reset = () => {
    setFile(null)
    setDump(null)
    setPreview(null)
    setResult(null)
    setError(null)
  }

  const check = async (picked: File) => {
    reset()
    setFile(picked)
    if (picked.size > LEGACY_MAX_MB * 1024 * 1024) return setError(`Die Datei ist größer als ${LEGACY_MAX_MB} MB.`)
    let parsed: unknown
    try {
      parsed = JSON.parse(await picked.text())
    } catch {
      return setError('Das ist keine gültige Export-Datei (JSON).')
    }
    setDump(parsed)
    legacy.mutate({ dump: parsed, dryRun: true }, { onSuccess: setPreview, onError: (e) => setError(errorText(e)) })
  }

  const apply = () =>
    legacy.mutate(
      { dump, dryRun: false },
      {
        onSuccess: (report) => {
          setResult(report)
          setPreview(null)
          toast.success(`${report.imported.length} Belege übernommen`)
        },
        onError: (e) => setError(errorText(e)),
      },
    )

  const shown = result ?? preview
  return (
    <section className="sx" aria-label="Altdaten importieren">
      <h2>Altdaten aus der alten Rechnungs-App</h2>
      <div className="say">
        Export-Datei der alten App (JSON, bis {LEGACY_MAX_MB} MB). Zuerst kommt ein Probelauf: Gespeichert wird erst mit „Übernehmen“. Schon
        vorhandene Belege werden übersprungen, die Nummern bleiben. Die Kundenangaben stehen im jeweiligen Beleg; in der Kundenliste werden
        keine Kunden angelegt.
      </div>
      <FilePick
        label="Export-Datei wählen"
        accept=".json,application/json"
        file={file}
        disabled={readOnly || legacy.isPending}
        onPick={(f) => void check(f)}
      />
      {legacy.isPending && <div className="say">{preview ? 'Übernehme …' : 'Prüfe die Datei …'}</div>}
      {error && <div className="rounded-lg bg-danger-soft px-3 py-2 text-danger">{error}</div>}
      {shown && <LegacyReportView report={shown} />}
      {preview && !result && (
        <div className="flex justify-end gap-2">
          <Button type="button" onClick={reset} disabled={legacy.isPending}>
            Verwerfen
          </Button>
          <Button type="button" variant="primary" disabled={readOnly || legacy.isPending || preview.imported.length === 0} onClick={apply}>
            {preview.imported.length === 1 ? '1 Beleg übernehmen' : `${preview.imported.length} Belege übernehmen`}
          </Button>
        </div>
      )}
    </section>
  )
}

function LegacyReportView({ report }: { report: LegacyImportReport }) {
  const offers = report.imported.filter((d) => d.type === 'OFFER').length
  const invoices = report.imported.length - offers
  const withWarnings = report.imported.filter((d) => d.warnings.length > 0)
  const gross = report.imported.reduce((sum, d) => sum + d.grossCents, 0)
  const label = (d: { type: 'OFFER' | 'INVOICE'; number: string | null }) =>
    `${DOCUMENT_TYPE_LABELS[d.type]} ${d.number ?? '(ohne Nummer)'}`
  return (
    <div className="flex flex-col gap-2" aria-label={report.dryRun ? 'Probelauf' : 'Ergebnis'}>
      <div className={report.dryRun ? 'rounded-lg bg-muted-bg px-3 py-2' : 'rounded-lg bg-brand-soft px-3 py-2'}>
        <b>{report.dryRun ? 'Probelauf – noch nichts gespeichert.' : 'Übernommen.'}</b> {report.total} Belege in der Datei;{' '}
        {report.dryRun ? 'übernommen würden' : 'übernommen wurden'} {report.imported.length} ({offers} Angebote, {invoices} Rechnungen,
        zusammen {formatMoney(gross)} brutto).
      </div>
      <ul className="m-0 flex list-none flex-col gap-0.5 p-0">
        {report.numberConflicts.length > 0 && <li>{report.numberConflicts.length} ohne Nummer, weil die Nummer schon vergeben ist</li>}
        {report.skipped.length > 0 && <li>{report.skipped.length} übersprungen</li>}
        {withWarnings.length > 0 && <li>{withWarnings.length} mit Hinweisen (z. B. gerundete Preise, fehlende Angaben)</li>}
      </ul>
      {report.skipped.length > 0 && (
        <details>
          <summary className="say">Übersprungen</summary>
          <ul className="say m-0 mt-1 pl-5">
            {report.skipped.map((s) => (
              <li key={`${s.index}-${s.legacyId}`}>
                {s.number ?? `Eintrag ${s.index + 1}`}: {s.reason}
              </li>
            ))}
          </ul>
        </details>
      )}
      {report.numberConflicts.length > 0 && (
        <details>
          <summary className="say">Nummer schon vergeben</summary>
          <ul className="say m-0 mt-1 pl-5">
            {report.numberConflicts.map((c) => (
              <li key={c.id}>{c.message}</li>
            ))}
          </ul>
        </details>
      )}
      {withWarnings.length > 0 && (
        <details>
          <summary className="say">Hinweise</summary>
          <ul className="say m-0 mt-1 pl-5">
            {withWarnings.map((d) => (
              <li key={d.id}>
                {label(d)}: {d.warnings.join(' ')}
              </li>
            ))}
          </ul>
        </details>
      )}
    </div>
  )
}

// ---------- Datanorm ----------

const NEW_SUPPLIER = '__new'
const MODES = [
  { value: 'auto', label: 'Automatisch (aus der Datei)' },
  { value: 'full', label: 'Vollstand (ganzer Katalog)' },
  { value: 'changes', label: 'Änderungsdatei' },
] as const
type Mode = (typeof MODES)[number]['value']

function CatalogImportForm({ readOnly }: { readOnly: boolean }) {
  const suppliers = useSuppliers()
  const { createSupplier, catalog } = useImportMutations()
  const list = suppliers.data?.items ?? []
  const [supplierId, setSupplierId] = useState('')
  const [newName, setNewName] = useState('')
  const [mode, setMode] = useState<Mode>('auto')
  const [file, setFile] = useState<File | null>(null)
  useEffect(() => {
    if (!supplierId && suppliers.data) setSupplierId(suppliers.data.items[0]?.id ?? NEW_SUPPLIER)
  }, [supplierId, suppliers.data])

  const busy = createSupplier.isPending || catalog.isPending
  const ready = file && (supplierId === NEW_SUPPLIER ? newName.trim() : supplierId)

  const start = async () => {
    if (!file) return
    try {
      const id = supplierId === NEW_SUPPLIER ? (await createSupplier.mutateAsync(newName.trim())).id : supplierId
      setSupplierId(id)
      setNewName('')
      await catalog.mutateAsync({ supplierId: id, file, mode })
      setFile(null)
      toast.success('Import läuft im Hintergrund')
    } catch (error) {
      toast.error(errorText(error))
    }
  }

  return (
    <section className="sx" aria-label="Katalog importieren">
      <h2>Datanorm-Katalog</h2>
      <div className="say">
        ZIP oder Datanorm-Datei (Datanorm 4) eines Lieferanten: Artikelstamm, Änderungen, Rabattdatei („.rab“) oder Preisdatei („Datpreis“).
        Der Import läuft im Hintergrund; ein ganzer Katalog dauert ein bis zwei Minuten. Bei „Automatisch“ erkennt die App Vollstand oder
        Änderungsdatei selbst; eine Rabatt- oder Nettopreisliste ersetzt die bisherige.
      </div>
      <div className="grid grid-cols-2 gap-3 max-[700px]:grid-cols-1">
        <div className="fld">
          <span className="lbl">Lieferant</span>
          <Choice
            className="inp"
            aria-label="Lieferant"
            value={supplierId}
            disabled={readOnly || busy}
            onChange={setSupplierId}
            options={[...list.map((s) => ({ value: s.id, label: s.name })), { value: NEW_SUPPLIER, label: 'Neuer Lieferant …' }]}
          />
        </div>
        {supplierId === NEW_SUPPLIER ? (
          <div className="fld">
            <label className="lbl" htmlFor="import-supplier-name">
              Name des Lieferanten
            </label>
            <Input
              id="import-supplier-name"
              value={newName}
              placeholder="z. B. Holter"
              disabled={readOnly || busy}
              onChange={(e) => setNewName(e.target.value)}
            />
          </div>
        ) : (
          <div className="fld">
            <span className="lbl">Art</span>
            <Choice
              className="inp"
              aria-label="Art des Imports"
              value={mode}
              disabled={readOnly || busy}
              onChange={setMode}
              options={MODES}
            />
          </div>
        )}
      </div>
      <div className="flex flex-wrap items-center justify-between gap-2">
        <FilePick
          label="Datei wählen"
          accept=".zip,.001,.002,.003,.rab,.dat,.txt,application/zip"
          file={file}
          disabled={readOnly || busy}
          onPick={setFile}
        />
        <Button type="button" variant="primary" disabled={readOnly || busy || !ready} onClick={() => void start()}>
          {busy ? 'Lädt hoch …' : 'Import starten'}
        </Button>
      </div>
    </section>
  )
}

const STATUS_LABELS: Record<CatalogImport['status'], string> = { running: 'läuft …', done: 'fertig', failed: 'fehlgeschlagen' }

function CatalogImportLog() {
  const imports = useCatalogImports()
  const suppliers = useSuppliers()
  const names = new Map((suppliers.data?.items ?? []).map((s) => [s.id, s.name]))
  const items = imports.data?.items ?? []
  // a finished import changes article counts and search results
  const running = items.some((i) => i.status === 'running')
  const client = useQueryClient()
  const wasRunning = useRef(running)
  useEffect(() => {
    if (wasRunning.current && !running) void client.invalidateQueries({ queryKey: ['catalog'] })
    wasRunning.current = running
  }, [running, client])

  if (items.length === 0) return null
  return (
    <section className="sx" aria-label="Letzte Importe">
      <h2>Letzte Importe</h2>
      <ul className="m-0 flex list-none flex-col divide-y divide-line p-0">
        {items.slice(0, 10).map((i) => (
          <li key={i.id} className="flex flex-col gap-0.5 py-2">
            <div className="flex min-w-0 items-baseline gap-2">
              <b className="truncate">{names.get(i.supplierId) ?? 'Lieferant'}</b>
              <span className="say min-w-0 flex-1 truncate" title={i.fileName}>
                {i.fileName}
              </span>
              <span className={i.status === 'failed' ? 'text-danger' : i.status === 'running' ? 'text-brand-strong' : 'say'}>
                {STATUS_LABELS[i.status]}
              </span>
            </div>
            <div className="say">
              {formatDateTime(i.startedAt)}
              {i.mode && ` · ${i.mode === 'full' ? 'Vollstand' : 'Änderungen'}`}
              {i.catalogDate && ` · Stand ${formatDate(i.catalogDate)}`}
              {i.stats && ` · ${importSummary(i.stats)}`}
            </div>
            {i.info && <div className="say">{i.info}</div>}
            {i.errors.length > 0 && (
              <details>
                <summary className="say text-danger">{i.errors.length === 1 ? '1 Fehler' : `${i.errors.length} Fehler`}</summary>
                <ul className="say m-0 mt-1 pl-5">
                  {i.errors.slice(0, 20).map((e, n) => (
                    <li key={n}>{e}</li>
                  ))}
                </ul>
              </details>
            )}
          </li>
        ))}
      </ul>
    </section>
  )
}

// ---------- Discount groups ----------

const n = (value: number) => value.toLocaleString('de-AT')

/** „723.531 Artikel, 12 entfallen“ bzw. „1.269 Rabattgruppen“ / „16.597 Nettopreise“ – nur was die Datei enthielt. */
function importSummary(s: NonNullable<CatalogImport['stats']>): string {
  const parts = [
    s.articles || s.deleted || !(s.discountGroups || s.netPrices || s.listPrices) ? `${n(s.articles)} Artikel` : null,
    s.deleted ? `${n(s.deleted)} entfallen` : null,
    s.discountGroups ? `${n(s.discountGroups)} Rabattgruppen` : null,
    s.discountGroupsRemoved ? `${n(s.discountGroupsRemoved)} Rabattgruppen entfernt` : null,
    s.netPrices ? `${n(s.netPrices)} Nettopreise` : null,
    s.netPricesRemoved ? `${n(s.netPricesRemoved)} Nettopreise entfernt` : null,
    s.listPrices ? `${n(s.listPrices)} Listenpreise` : null,
    s.errors ? `${s.errors} Fehler` : null,
  ]
  return parts.filter(Boolean).join(', ')
}

function DiscountGroups({ readOnly }: { readOnly: boolean }) {
  const suppliers = useSuppliers()
  const list = suppliers.data?.items ?? []
  const [supplierId, setSupplierId] = useState('')
  const [text, setText] = useState('')
  const [replace, setReplace] = useState(false)
  const { discountGroups } = useImportMutations()
  const groups = useDiscountGroups(supplierId || null)
  useEffect(() => {
    const first = suppliers.data?.items[0]
    if (!supplierId && first) setSupplierId(first.id)
  }, [supplierId, suppliers.data])
  if (list.length === 0) return null

  const save = () =>
    discountGroups.mutate(
      { supplierId, text, replace },
      {
        onSuccess: (data) => {
          setText('')
          toast.success(`${data.items.length} Rabattgruppen hinterlegt`)
        },
        onError: (e) => toast.error(errorText(e)),
      },
    )

  const count = groups.data?.items.length ?? 0
  return (
    <section className="sx" aria-label="Rabattgruppen">
      <h2>Rabattgruppen</h2>
      <div className="say">
        Deine Konditionen je Lieferant: eine Zeile je Gruppe, „Rabattgruppe;Prozent;Bezeichnung“ – auch direkt aus Excel eingefügt. Daraus
        rechnet die App den Einkaufspreis. Schickt der Händler eine Rabattdatei („.rab“), lies sie oben beim Katalog ein.
      </div>
      <div className="flex flex-wrap items-center gap-3">
        <Choice
          className="inp w-[240px]"
          aria-label="Lieferant der Rabattgruppen"
          value={supplierId}
          disabled={readOnly}
          onChange={setSupplierId}
          options={list.map((s) => ({ value: s.id, label: s.name }))}
        />
        <span className="say">{groups.isLoading ? 'Lädt …' : count === 1 ? '1 Gruppe hinterlegt' : `${count} Gruppen hinterlegt`}</span>
      </div>
      <Textarea
        aria-label="Rabattgruppen"
        rows={5}
        value={text}
        disabled={readOnly}
        placeholder={'A1;42;Rohre\nB2;35,5;Armaturen'}
        className="font-mono text-[12.5px]"
        onChange={(e) => setText(e.target.value)}
      />
      <div className="flex flex-wrap items-center justify-between gap-2">
        <label className="say flex items-center gap-2">
          <Checkbox checked={replace} disabled={readOnly} onCheckedChange={(v) => setReplace(v === true)} />
          Bisherige Gruppen ersetzen (sonst ergänzen bzw. ändern)
        </label>
        <Button type="button" variant="primary" disabled={readOnly || !text.trim() || discountGroups.isPending} onClick={save}>
          Übernehmen
        </Button>
      </div>
    </section>
  )
}

// U-Editor: the document tab in edit mode. Fields are edited inline; changes are saved automatically 1.5 s after the
// last change (or with Strg S), undo/redo with Strg Z / Strg ⇧ Z.
import { INVOICE_STATUS_LABELS, OFFER_STATUS_LABELS } from '@hte/shared'
import {
  AlertTriangle,
  ArrowDown,
  ArrowRightToLine,
  ArrowUp,
  Check,
  ChevronDown,
  ChevronRight,
  Copy,
  CornerDownRight,
  Download,
  Eye,
  FolderPlus,
  Layers,
  Lock,
  Mail,
  MoreHorizontal,
  Package,
  Plus,
  Redo2,
  Save,
  ShoppingCart,
  Trash2,
  Type,
  Undo2,
  User,
} from 'lucide-react'
import { memo, useEffect, useRef, useState } from 'react'
import { toast } from 'sonner'
import { useMe } from '@/api/queries'
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from '@/components/ui/alert-dialog'
import { Button } from '@/components/ui/button'
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuShortcut,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'
import { DeleteDocumentsDialog, documentTabTitle, useDocumentActions } from '@/features/documents/actions'
import { openConvertDialog } from '@/features/documents/convert'
import { previewUrl } from '@/features/documents/common'
import { openIssueDialog } from '@/features/documents/IssueDialog'
import { openSendMailDialog } from '@/features/documents/SendMailDialog'
import { errorMessage } from '@/lib/errors'
import { cn } from '@/lib/utils'
import { useDebounced } from '@/lib/useDebounced'
import { useTab } from '@/workspace/TabContext'
import { WorkspaceLink } from '@/workspace/links'
import { workspaceStore } from '@/workspace/store'
import { addAlternativeTo, addGroup, addPosition, duplicate, move, remove, toGroups } from './commands'
import { useEditor, useEditorView } from './context'
import { useEditorState } from './editorStore'
import type { EditorController } from './editorStore'
import { HeaderFields } from './HeaderFields'
import { fieldId } from './live'
import { ItemsEditor } from './ItemsEditor'
import { LineDiscountButton, TotalsBar } from './Discounts'
import { findItem, hasGroups, shortPos } from './model'
import { PAGE_SCROLL_CLASS, usePageScroll } from '@/components/PageScroll'
import { Choice } from '@/components/ui/choice'

/** Memoized: the parts that show live totals/checks subscribe themselves, the rest doesn't re-render per keystroke. */
export const DocumentEditor = memo(function DocumentEditor() {
  const scrollRef = usePageScroll()
  const editor = useEditor()
  const { tabId } = useTab()
  const title = useEditorState(editor, (s) => documentTabTitle(s.draft))
  const issuedAt = useEditorState(editor, (s) => s.base.issuedAt)
  const unlocked = useEditorState(editor, (s) => s.unlocked)
  const root = useRef<HTMLDivElement>(null)

  useEffect(() => {
    workspaceStore.getState().setTitle(tabId, title)
  }, [tabId, title])

  // Shortcuts while the focus is in this editor (or nowhere, e.g. after a button got disabled, and this tab is active).
  useEffect(() => {
    const onKeyDown = (e: globalThis.KeyboardEvent) => {
      if (e.defaultPrevented) return
      const target = e.target as Node | null
      const inside = Boolean(target && root.current?.contains(target))
      const idle = (target === document.body || target === null) && workspaceStore.getState().activeTabId === tabId
      if (inside || idle) handleShortcut(e)
    }
    const handleShortcut = (e: globalThis.KeyboardEvent) => {
      const mod = e.ctrlKey || e.metaKey
      const key = e.key.toLowerCase()
      if (mod && e.key === 'Enter') {
        e.preventDefault()
        addPosition(editor)
      } else if (e.altKey && !mod && (e.key === 'ArrowUp' || e.key === 'ArrowDown')) {
        e.preventDefault()
        const focused = document.activeElement as HTMLElement | null
        move(editor, e.key === 'ArrowUp' ? -1 : 1)
        // Moving rows can blur the field: keep typing where you were.
        requestAnimationFrame(() => {
          if (focused?.isConnected && document.activeElement !== focused) focused.focus()
          focused?.scrollIntoView({ block: 'nearest' })
        })
      } else if (mod && key === 'z' && !e.shiftKey) {
        e.preventDefault()
        editor.undo()
      } else if (mod && ((key === 'z' && e.shiftKey) || key === 'y')) {
        e.preventDefault()
        editor.redo()
      } else if (mod && key === 's') {
        e.preventDefault()
        void editor.save()
      }
    }
    window.addEventListener('keydown', onKeyDown)
    return () => window.removeEventListener('keydown', onKeyDown)
  }, [editor, tabId])

  return (
    <div ref={root} className="@container/ed flex min-h-0 flex-1 flex-col" data-editor={editor.id}>
      {/* Title, actions and header fields scroll away with the positions (more room for them); the command bar stays on
          top while scrolling, the totals at the bottom. */}
      <div ref={scrollRef} className={PAGE_SCROLL_CLASS} data-editor-scroll>
        <EditorHeader />
        {issuedAt && unlocked && (
          <div className="navnote border-warn-soft bg-warn-soft text-warn" role="status">
            <AlertTriangle className="size-4" aria-hidden="true" />
            Ausgestellte Rechnung wird bearbeitet – das fixierte PDF bleibt unverändert. Für den Kunden gilt weiterhin das ausgestellte PDF.
            <span className="flex-1" />
            <Button variant="ghost" size="sm" onClick={() => editor.setView({ unlocked: false })}>
              Bearbeiten beenden
            </Button>
          </div>
        )}
        <HeaderFields readOnly={false} />
        <CommandBar />
        <div className="px-3 pt-1 pb-8 @container/doc" data-editor-body>
          <TextBlock field="headerText" label="Einleitung" placeholder="Text über den Positionen (optional)" />
          <ItemsEditor />
          <TextBlock field="footerText" label="Schlusstext" placeholder="Text unter der Summe (optional)" />
        </div>
      </div>
      <TotalsBar readOnly={false} />
      <SaveDialogs />
    </div>
  )
})

function TextBlock({ field, label, placeholder }: { field: 'headerText' | 'footerText'; label: string; placeholder: string }) {
  const editor = useEditor()
  const value = useEditorState(editor, (s) => s.draft[field])
  return (
    <div className={cn('flex flex-col gap-0.5 px-2', field === 'headerText' ? 'pb-3' : 'pt-5')}>
      <label className="sec" htmlFor={`${editor.id}-${field}`}>
        {label}
      </label>
      <textarea
        id={`${editor.id}-${field}`}
        className="ed -mx-1.5 my-0 w-[calc(100%+12px)] text-ink-2"
        rows={2}
        value={value}
        placeholder={placeholder}
        onChange={(e) => editor.edit((d) => ({ ...d, [field]: e.target.value }), { key: field })}
      />
    </div>
  )
}

function SaveState() {
  const editor = useEditor()
  const saving = useEditorState(editor, (s) => s.saving)
  const dirty = useEditorState(editor, (s) => s.dirty)
  const error = useEditorState(editor, (s) => s.error)
  const savedAt = useEditorState(editor, (s) => s.savedAt)
  const updatedAt = useEditorState(editor, (s) => s.base.updatedAt)
  // „Speichert …“ only for saves that take a moment – a quick autosave would just flash it
  const slowSave = useDebounced(saving, 400) && saving
  const line = 'say inline-flex min-w-0 items-center gap-1 whitespace-nowrap'
  if (error?.kind === 'failed')
    return (
      <span className={cn(line, 'gap-1.5 text-danger')} role="status" title={error.message}>
        <AlertTriangle className="size-3.5 flex-none" aria-hidden="true" />
        <span className="truncate">Nicht gespeichert: {error.message}</span>
        <button
          type="button"
          className="flex-none border-0 bg-transparent p-0 font-semibold text-danger underline"
          onClick={() => void editor.save()}
        >
          Erneut versuchen
        </button>
      </span>
    )
  if (error)
    return (
      <span className={cn(line, 'text-danger')}>
        <span className="truncate">
          {error.kind === 'confirm' ? 'Nicht gespeichert – Bestätigung nötig' : 'Nicht gespeichert – Konflikt'}
        </span>
      </span>
    )
  if (slowSave)
    return (
      <span className={line} role="status">
        <span className="truncate">Speichert …</span>
      </span>
    )
  if (dirty || saving)
    return (
      <span className={line} role="status" title="Ungespeicherte Änderungen – werden gleich automatisch gespeichert">
        <span className="truncate">Ungespeichert</span>
      </span>
    )
  const time = new Intl.DateTimeFormat('de-AT', { hour: '2-digit', minute: '2-digit', timeZone: 'Europe/Vienna' }).format(
    savedAt ?? new Date(updatedAt),
  )
  return (
    <span className={line} role="status">
      <Check className="size-3.5 flex-none text-ok" aria-hidden="true" />
      <span className="truncate">gespeichert {time}</span>
    </span>
  )
}

/**
 * Preview, download and copy work on the saved document: saves first and does nothing (but says so) if that fails –
 * otherwise they would silently show the state without the last changes.
 */
async function whenSaved(editor: EditorController, action: () => unknown): Promise<void> {
  if (await editor.flush()) {
    await action()
    return
  }
  const error = editor.state.error
  // Conflict and confirmation open their own dialog.
  if (error?.kind === 'conflict' || error?.kind === 'confirm') return
  toast.error('Nicht ausgeführt – die letzten Änderungen sind nicht gespeichert', { id: 'not-saved', description: error?.message })
}

function download(url: string): void {
  const link = document.createElement('a')
  link.href = url
  link.download = ''
  link.click()
}

function EditorHeader() {
  const editor = useEditor()
  const draft = useEditorState(editor, (s) => s.draft)
  const base = useEditorState(editor, (s) => s.base)
  const canUndo = useEditorState(editor, (s) => s.past.length > 0)
  const canRedo = useEditorState(editor, (s) => s.future.length > 0)
  const dirty = useEditorState(editor, (s) => s.dirty || s.error !== null)
  const actions = useDocumentActions()
  const [deleting, setDeleting] = useState(false)
  const isOffer = draft.type === 'OFFER'
  const labels: Record<string, string> = isOffer ? OFFER_STATUS_LABELS : INVOICE_STATUS_LABELS
  const name = isOffer ? 'Angebot' : 'Rechnung'

  return (
    <div className="ph pb-3">
      <WorkspaceLink className="ed-xl say border-0 bg-transparent p-0 hover:text-ink" target={{ page: 'documents' }}>
        Angebote &amp; Rechnungen
      </WorkspaceLink>
      <ChevronRight className="ed-xl size-4 text-ink-3" aria-hidden="true" />
      <h1>
        {name} {draft.number ?? (isOffer ? '' : '(Entwurf)')}
      </h1>
      <Choice
        className="st h-7 rounded-md border border-transparent bg-transparent px-1 hover:border-line-2"
        aria-label="Status"
        id={fieldId(editor.id, 'status')}
        value={draft.status}
        onChange={(v) => editor.edit((d) => ({ ...d, status: v as typeof d.status }))}
        options={Object.entries(labels).map(([value, label]) => ({ value, label }))}
      />
      {base.issuedAt && (
        <span className="tag">
          <Lock className="mr-1 size-3" aria-hidden="true" />
          ausgestellt
        </span>
      )}
      {/* takes the free space and never more (basis 0): a longer status can't push the header onto a second line */}
      <span className="flex min-w-0 flex-[1_1_0]">
        <SaveState />
      </span>
      <Button disabled={!canUndo} onClick={() => editor.undo()} title="Rückgängig (Strg Z)" aria-label="Rückgängig">
        <Undo2 aria-hidden="true" />
        <span className="ed-xl">Rückgängig</span>
      </Button>
      <Tooltip>
        <TooltipTrigger asChild>
          <Button size="icon" variant="ghost" disabled={!canRedo} onClick={() => editor.redo()} aria-label="Wiederholen (Strg ⇧ Z)">
            <Redo2 />
          </Button>
        </TooltipTrigger>
        <TooltipContent>Wiederholen (Strg ⇧ Z)</TooltipContent>
      </Tooltip>
      <Tooltip>
        <TooltipTrigger asChild>
          <Button size="icon" variant="ghost" disabled={!dirty} onClick={() => void editor.save()} aria-label="Speichern (Strg S)">
            <Save />
          </Button>
        </TooltipTrigger>
        <TooltipContent>Speichern (Strg S) – sonst automatisch nach 1,5 s</TooltipContent>
      </Tooltip>
      <span className="inline-flex">
        {isOffer ? (
          <Button variant="primary" className="rounded-r-none" onClick={() => openConvertDialog(editor.id)}>
            <ArrowRightToLine aria-hidden="true" />
            Rechnung erstellen
          </Button>
        ) : (
          <Button variant="primary" className="rounded-r-none" onClick={() => openIssueDialog(editor.id)}>
            <Lock aria-hidden="true" />
            {base.issuedAt ? 'Erneut ausstellen' : 'Rechnung ausstellen'}
          </Button>
        )}
        <DropdownMenu>
          <DropdownMenuTrigger asChild>
            <Button variant="primary" size="icon" className="rounded-l-none border-l-white/35" aria-label="Weitere Aktionen">
              <ChevronDown />
            </Button>
          </DropdownMenuTrigger>
          <DropdownMenuContent align="end" className="w-64">
            <DropdownMenuItem onSelect={() => void whenSaved(editor, () => window.open(previewUrl(editor.id), '_blank', 'noopener'))}>
              <Eye /> PDF-Vorschau öffnen
            </DropdownMenuItem>
            <DropdownMenuItem onSelect={() => void whenSaved(editor, () => download(`${previewUrl(editor.id)}?download=true`))}>
              <Download /> Vorschau-PDF herunterladen
            </DropdownMenuItem>
            {base.issuedAt && (
              <DropdownMenuItem asChild>
                <a href={`/api/documents/${encodeURIComponent(editor.id)}/pdf`} target="_blank" rel="noopener">
                  <Lock /> Ausgestelltes PDF
                </a>
              </DropdownMenuItem>
            )}
            <DropdownMenuItem onSelect={() => openSendMailDialog(editor.id)}>
              <Mail /> Per E-Mail senden …
            </DropdownMenuItem>
            <DropdownMenuSeparator />
            <DropdownMenuItem disabled={actions.busy} onSelect={() => void whenSaved(editor, () => actions.duplicate(editor.id))}>
              <Copy /> Duplizieren
            </DropdownMenuItem>
            {draft.customerId && (
              <DropdownMenuItem
                onSelect={() =>
                  workspaceStore
                    .getState()
                    .openTab({ page: 'customer', id: draft.customerId! }, { title: `Kunde · ${draft.customer.name}` })
                }
              >
                <User /> Kunde öffnen
              </DropdownMenuItem>
            )}
            <DropdownMenuSeparator />
            <DropdownMenuItem variant="destructive" onSelect={() => setDeleting(true)}>
              <Trash2 /> Löschen
            </DropdownMenuItem>
          </DropdownMenuContent>
        </DropdownMenu>
      </span>
      <DeleteDocumentsDialog documents={deleting ? [{ ...base, ...draft, id: base.id }] : null} onClose={() => setDeleting(false)} />
    </div>
  )
}

function CommandBar() {
  const { editor, positions, groups } = useEditorView()
  const selectedId = useEditorState(editor, (s) => s.selectedId)
  const items = useEditorState(editor, (s) => s.draft.items)
  const showPurchase = useEditorState(editor, (s) => s.showPurchase)
  const collapsed = useEditorState(editor, (s) => s.collapsed)
  const found = selectedId ? findItem(items, selectedId) : null
  const grouped = hasGroups(items)
  const label =
    found?.kind === 'position'
      ? `Position ${shortPos(positions.get(found.position.id)?.pos)}`
      : found?.kind === 'group'
        ? `Gruppe ${shortPos(groups.get(found.group.id)?.pos)}`
        : found?.kind === 'alternative'
          ? `Alternative ${positions.get(found.position.id)?.alternatives[found.altIndex]?.letter ?? ''} zu ${shortPos(positions.get(found.position.id)?.pos)}`
          : null
  const groupIds = items.filter((i) => i.type === 'GROUP').map((i) => i.id)
  const focusText = () => requestAnimationFrame(() => document.querySelector<HTMLElement>(`[data-text-for="${selectedId}"]`)?.focus())
  const allCollapsed = groupIds.length > 0 && groupIds.every((id) => collapsed[id])

  return (
    <div className="cb" role="toolbar" aria-label={label ? `Befehle für ${label}` : 'Befehle für den Beleg'} data-sticky>
      <span className={label ? 'ctx' : 'ctx idle'}>{label ?? 'Kein Element gewählt'}</span>
      <button type="button" className="cmd" onClick={() => addPosition(editor)}>
        <Plus />
        Position<span className="k ed-wide">Strg ↵</span>
      </button>
      <button
        type="button"
        className="cmd"
        title="Alternative"
        disabled={!found || found.kind === 'group'}
        onClick={() => addAlternativeTo(editor)}
      >
        <CornerDownRight />
        <span className="cl">Alternative</span>
      </button>
      <button type="button" className="cmd" title="Gruppe" onClick={() => addGroup(editor)}>
        <FolderPlus />
        <span className="cl">Gruppe</span>
      </button>
      <button
        type="button"
        className="cmd cb-low"
        title="Neue Zeile – in der Bezeichnung tippen sucht in Katalogen und eigenen Belegen"
        onClick={() => addPosition(editor)}
      >
        <Package />
        Aus Katalog
      </button>
      <span className="v" />
      <LineDiscountButton lineId={found && found.kind !== 'group' ? selectedId : null} readOnly={false} />
      <button type="button" className="cmd cb-low" disabled={!found || found.kind === 'group'} onClick={focusText}>
        <Type />
        Zusatztext
      </button>
      <button
        type="button"
        className="cmd"
        aria-pressed={showPurchase}
        title="Einkaufspreis, Lieferant und Aufschlag (intern, nicht im PDF)"
        onClick={() => editor.setView({ showPurchase: !showPurchase })}
      >
        <ShoppingCart />
        <span className="cl">Einkauf</span>
      </button>
      <span className="v" />
      <button
        type="button"
        className="cmd"
        disabled={!found}
        aria-label="Nach oben (Alt Pfeil hoch)"
        title="Nach oben (Alt ↑)"
        onClick={() => move(editor, -1)}
      >
        <ArrowUp />
      </button>
      <button
        type="button"
        className="cmd"
        disabled={!found}
        aria-label="Nach unten (Alt Pfeil runter)"
        title="Nach unten (Alt ↓)"
        onClick={() => move(editor, 1)}
      >
        <ArrowDown />
      </button>
      <DropdownMenu>
        <DropdownMenuTrigger asChild>
          <button type="button" className="cmd" aria-label="Weitere: Katalog, Zusatztext, Duplizieren, Löschen, Gruppen">
            <MoreHorizontal />
          </button>
        </DropdownMenuTrigger>
        <DropdownMenuContent align="start" className="w-64">
          <DropdownMenuItem onSelect={() => addPosition(editor)}>
            <Package /> Aus Katalog (neue Zeile)
          </DropdownMenuItem>
          <DropdownMenuItem disabled={!found || found.kind === 'group'} onSelect={focusText}>
            <Type /> Zusatztext
          </DropdownMenuItem>
          <DropdownMenuSeparator />
          <DropdownMenuItem disabled={!found} onSelect={() => duplicate(editor)}>
            <Copy /> Duplizieren
          </DropdownMenuItem>
          <DropdownMenuItem disabled={grouped || !items.length} onSelect={() => toGroups(editor)}>
            <Layers /> In Gruppen umwandeln
          </DropdownMenuItem>
          {grouped && (
            <DropdownMenuItem onSelect={() => editor.setCollapsedAll(groupIds, !allCollapsed)}>
              <ChevronDown /> {allCollapsed ? 'Alle Gruppen aufklappen' : 'Alle Gruppen zuklappen'}
            </DropdownMenuItem>
          )}
          <DropdownMenuSeparator />
          <DropdownMenuItem variant="destructive" disabled={!found} onSelect={() => remove(editor)}>
            <Trash2 /> {found?.kind === 'group' ? 'Gruppe mit Positionen löschen' : 'Löschen'}
            <DropdownMenuShortcut>Strg Z = zurück</DropdownMenuShortcut>
          </DropdownMenuItem>
        </DropdownMenuContent>
      </DropdownMenu>
    </div>
  )
}

/** Version conflict and renumbering confirmation. */
export function SaveDialogs() {
  const editor = useEditor()
  const error = useEditorState(editor, (s) => s.error)
  const number = useEditorState(editor, (s) => s.draft.number)
  const me = useMe()
  const [busy, setBusy] = useState(false)
  const [failure, setFailure] = useState<string | null>(null)
  const run = async (fn: () => Promise<unknown>) => {
    setBusy(true)
    setFailure(null)
    try {
      await fn()
    } catch (e) {
      // The latest version could not be loaded: the dialog stays open and says why.
      setFailure(errorMessage(e))
    } finally {
      setBusy(false)
    }
  }
  return (
    <>
      <AlertDialog open={error?.kind === 'conflict'}>
        <AlertDialogContent onEscapeKeyDown={(e) => e.preventDefault()}>
          <AlertDialogHeader>
            <AlertDialogTitle>Der Beleg wurde inzwischen geändert</AlertDialogTitle>
            <AlertDialogDescription asChild>
              <div className="flex flex-col gap-2 text-ink-2">
                <span>
                  Während Sie bearbeitet haben, wurde eine neuere Fassung gespeichert (anderer Tab, anderes Gerät oder der Assistent). Ihre
                  letzten Änderungen sind noch <b>nicht gespeichert</b>.
                </span>
                <span className="say">
                  „Neu laden“ übernimmt die neuere Fassung (Ihre Änderungen lassen sich mit Rückgängig zurückholen). „Überschreiben“
                  speichert Ihre geänderten Felder über die neuere Fassung.
                </span>
                {failure && (
                  <span role="alert" className="rounded-md bg-danger-soft px-3 py-2 text-danger">
                    Das hat nicht geklappt: {failure}
                  </span>
                )}
              </div>
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel disabled={busy} onClick={(e) => (e.preventDefault(), void run(() => editor.reload()))}>
              Neu laden
            </AlertDialogCancel>
            <AlertDialogAction disabled={busy} onClick={(e) => (e.preventDefault(), void run(() => editor.overwrite()))}>
              Überschreiben
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
      <AlertDialog open={error?.kind === 'confirm'}>
        <AlertDialogContent onEscapeKeyDown={(e) => e.preventDefault()}>
          <AlertDialogHeader>
            <AlertDialogTitle>Ausgestellte Rechnung umnummerieren?</AlertDialogTitle>
            <AlertDialogDescription asChild>
              <div className="flex flex-col gap-2 text-ink-2">
                {error?.kind === 'confirm' && error.checks.map((c) => <span key={c.code}>{c.message}</span>)}
                <span className="say">
                  Neue Nummer: {number ?? '(keine)'}. Die alte Nummer bleibt gesperrt, die Änderung wird protokolliert.
                </span>
                {me.data?.role !== 'admin' && (
                  <span className="say text-danger">Nur Administratoren dürfen ausgestellte Rechnungen umnummerieren.</span>
                )}
              </div>
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel disabled={busy} onClick={(e) => (e.preventDefault(), void run(() => editor.resolveConfirm(false)))}>
              Nummer zurücksetzen
            </AlertDialogCancel>
            {me.data?.role === 'admin' && (
              <AlertDialogAction
                variant="destructive"
                disabled={busy}
                onClick={(e) => (e.preventDefault(), void run(() => editor.resolveConfirm(true)))}
              >
                Trotzdem umnummerieren
              </AlertDialogAction>
            )}
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </>
  )
}

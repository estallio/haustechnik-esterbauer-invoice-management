// Right context pane (Details | Vorschau | Assistent) for the active tab and its selection.
import { PanelRightClose, Sparkles } from 'lucide-react'
import type { ReactNode } from 'react'
import { Button } from '@/components/ui/button'
import { ArticleDetails } from '@/features/articles/ArticleDetails'
import { CustomerSummary } from '@/features/customers/CustomerSummary'
import { DocumentDetails, SelectionSummary } from '@/features/documents/DocumentDetails'
import { previewUrl } from '@/features/documents/DocumentsPage'
import { selectActiveTab, useWorkspace } from '@/workspace/store'
import type { WorkspaceTab } from '@/workspace/store'
import { useUi } from '@/workspace/ui'
import type { ContextTab, Selection } from '@/workspace/ui'

const TABS: [ContextTab, string][] = [
  ['details', 'Details'],
  ['preview', 'Vorschau'],
  ['assistant', 'Assistent'],
]

/** The document the context pane refers to (document tab, or the current row of the list). */
function contextDocumentId(tab: WorkspaceTab, selection: Selection | undefined): string | null {
  if (tab.target.page === 'document') return tab.target.id
  if (selection?.kind === 'documents') return selection.currentId ?? (selection.ids.length === 1 ? selection.ids[0]! : null)
  return null
}

export function ContextPane() {
  const active = useWorkspace(selectActiveTab)
  const selection = useUi((s) => s.selection[active.id])
  const contextTab = useUi((s) => s.contextTab)
  const setContextTab = useUi((s) => s.setContextTab)
  const setContextOpen = useUi((s) => s.setContextOpen)
  const documentId = contextDocumentId(active, selection)

  return (
    <aside
      className="flex w-[320px] min-w-0 flex-none flex-col border-l border-line bg-white max-[1100px]:hidden"
      aria-label="Kontextbereich"
    >
      <div className="pt" role="tablist" aria-label="Kontextbereich">
        {TABS.map(([id, label]) => (
          <button key={id} type="button" role="tab" aria-selected={contextTab === id} onClick={() => setContextTab(id)}>
            {id === 'assistant' && <Sparkles className="size-3.5" aria-hidden="true" />}
            {label}
          </button>
        ))}
        <span className="flex-1" />
        <Button
          variant="ghost"
          size="icon-sm"
          className="self-center"
          aria-label="Kontextbereich schließen"
          onClick={() => setContextOpen(false)}
        >
          <PanelRightClose />
        </Button>
      </div>
      {contextTab === 'details' && (
        <div className="flex min-h-0 flex-1 flex-col gap-3.5 overflow-auto px-[18px] py-4">
          <Details tab={active} selection={selection} documentId={documentId} />
        </div>
      )}
      {contextTab === 'preview' && <Preview documentId={documentId} />}
      {contextTab === 'assistant' && <AssistantPlaceholder />}
    </aside>
  )
}

function Hint({ children }: { children: ReactNode }) {
  return <div className="say">{children}</div>
}

function Details({ tab, selection, documentId }: { tab: WorkspaceTab; selection: Selection | undefined; documentId: string | null }) {
  switch (tab.target.page) {
    case 'documents': {
      if (selection?.kind === 'documents' && selection.ids.length > 1 && selection.docs) return <SelectionSummary docs={selection.docs} />
      return documentId ? (
        <DocumentDetails id={documentId} showOpen />
      ) : (
        <Hint>Beleg in der Liste auswählen, um Summen, Prüfungen und Verlauf zu sehen.</Hint>
      )
    }
    case 'document':
      return <DocumentDetails id={tab.target.id} showOpen={false} />
    case 'customers':
      return tab.target.id ? <CustomerSummary id={tab.target.id} /> : <Hint>Kunden in der Liste auswählen.</Hint>
    case 'customer':
      return <CustomerSummary id={tab.target.id} />
    case 'catalog':
      return selection?.kind === 'article' ? (
        <ArticleDetails supplierId={selection.supplierId} articleNo={selection.articleNo} />
      ) : (
        <Hint>Artikel suchen und auswählen: Langtext, Einkaufspreis und Preisvergleich erscheinen hier.</Hint>
      )
    case 'settings':
      return <Hint>Einstellungen gelten für neue Belege. Nur Administratoren können sie ändern.</Hint>
  }
}

function Preview({ documentId }: { documentId: string | null }) {
  if (!documentId) return <div className="say px-[18px] py-4">Beleg auswählen, um die PDF-Vorschau zu sehen.</div>
  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <iframe
        key={documentId}
        title="PDF-Vorschau"
        src={`${previewUrl(documentId)}#toolbar=0&view=FitH`}
        className="min-h-0 flex-1 border-0 bg-side"
      />
      <div className="say flex items-center gap-2 border-t border-line px-3 py-2">
        Vorschau des aktuellen Stands – kein Ausstellen.
        <a className="ml-auto text-brand-strong" href={previewUrl(documentId)} target="_blank" rel="noopener">
          Groß öffnen
        </a>
      </div>
    </div>
  )
}

function AssistantPlaceholder() {
  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <div className="flex flex-1 flex-col gap-3 overflow-auto px-4 py-3.5">
        <span className="tag ai self-start">KI-Assistent · kommt bald</span>
        <div className="h text-[16px]">Fragen, sprechen oder Auftrag geben</div>
        <div className="say leading-relaxed">
          Der Assistent wird hier Fragen beantworten, Tabs öffnen und vergleichen, Filter setzen und Änderungen vorschlagen. Jede Änderung
          bestätigen Sie selbst.
        </div>
        <ul className="m-0 flex list-disc flex-col gap-1 pl-4 text-[12.5px] text-ink-2">
          <li>„Zeig mir alle offenen Rechnungen von Huber.“</li>
          <li>„Vergleich die letzten zwei Angebote für Badsanierung.“</li>
          <li>„Fehlen heuer Rechnungsnummern?“</li>
        </ul>
      </div>
      <div className="m-3 flex flex-col gap-2 rounded-2xl border border-line-2 px-3.5 pt-2.5 pb-2 opacity-60">
        <textarea
          rows={2}
          disabled
          aria-label="Nachricht an den Assistenten"
          placeholder="Fragen, sprechen oder Auftrag geben …"
          className="resize-none border-0 bg-transparent outline-none"
        />
      </div>
    </div>
  )
}

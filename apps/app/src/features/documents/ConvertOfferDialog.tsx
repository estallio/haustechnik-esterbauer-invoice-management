// Offer → invoice: per position with alternatives choose the original or an alternative, then create the invoice
// draft and open it.
import { formatMoney } from '@hte/shared'
import type { Offer } from '@hte/shared'
import { useEffect, useMemo, useState } from 'react'
import { toast } from 'sonner'
import { useConvertOffer, useDocument } from '@/api/queries'
import { Button } from '@/components/ui/button'
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog'
import { getEditor, useEditorState } from '@/features/editor/editorStore'
import type { EditorController } from '@/features/editor/editorStore'
import { draftDocument } from '@/features/editor/model'
import { workspaceStore } from '@/workspace/store'
import { documentTabTitle } from './actions'
import { closeConvertDialog, conversionChoices, conversionTotals, selectionForApi, useConvertDialog } from './convert'
import { RadioGroup, RadioGroupItem } from '@/components/ui/radio-group'

/** Radio value for „keep the original position“ (Radix needs a non-empty value). */
const ORIGINAL = '__original__'

export function ConvertOfferDialog() {
  const offerId = useConvertDialog()
  if (!offerId) return null
  const editor = getEditor(offerId)
  return editor ? <WithEditor key={offerId} editor={editor} /> : <WithQuery key={offerId} id={offerId} />
}

/** Open in the editor: the current (maybe unsaved) state; it is saved before converting. */
function WithEditor({ editor }: { editor: EditorController }) {
  const base = useEditorState(editor, (s) => s.base)
  const draft = useEditorState(editor, (s) => s.draft)
  const offer = useMemo(() => draftDocument(base, draft), [base, draft])
  return offer.type === 'OFFER' ? <ConvertDialogBody offer={offer} number={base.number} id={base.id} editor={editor} /> : null
}

function WithQuery({ id }: { id: string }) {
  const query = useDocument(id)
  const doc = query.data?.document
  if (!doc) return null
  if (doc.type !== 'OFFER') return null
  return <ConvertDialogBody offer={doc} number={doc.number} id={doc.id} />
}

function ConvertDialogBody({ offer, number, id, editor }: { offer: Offer; number: string | null; id: string; editor?: EditorController }) {
  const convert = useConvertOffer()
  const choices = useMemo(() => conversionChoices(offer), [offer])
  const [selection, setSelection] = useState<Record<string, string | null>>({})
  useEffect(() => setSelection({}), [id])
  const totals = useMemo(() => {
    try {
      return conversionTotals(offer, selection)
    } catch {
      return null
    }
  }, [offer, selection])

  const submit = async () => {
    if (editor && !(await editor.flush())) {
      toast.error('Das Angebot konnte nicht gespeichert werden – bitte zuerst speichern.')
      return
    }
    try {
      const { invoice } = await convert.mutateAsync({ id, selection: selectionForApi(selection) })
      closeConvertDialog()
      workspaceStore.getState().openTab({ page: 'document', id: invoice.id }, { title: documentTabTitle(invoice) })
      toast.success(`Rechnungsentwurf aus Angebot ${number ?? ''} erstellt`)
    } catch {
      // toast by the mutation cache
    }
  }

  return (
    <Dialog open onOpenChange={(open) => !open && closeConvertDialog()}>
      <DialogContent className="sm:max-w-[620px]">
        <DialogHeader>
          <DialogTitle className="h text-lg">Rechnung aus Angebot {number ?? ''} erstellen</DialogTitle>
          <DialogDescription>
            {choices.length > 0
              ? 'Je Position mit Alternativen auswählen, was der Kunde beauftragt hat. Die gewählte Alternative ersetzt die Position; die Rechnung enthält keine Alternativen.'
              : 'Alle Positionen werden übernommen. Die Rechnung ist ein Entwurf ohne Nummer – die Nummer kommt beim Ausstellen.'}
          </DialogDescription>
        </DialogHeader>
        {choices.length > 0 && (
          <div className="flex max-h-[50vh] flex-col gap-3 overflow-auto pr-1">
            {choices.map((choice) => {
              const current = selection[choice.positionId] ?? null
              const name = `conv-${choice.positionId}`
              return (
                <fieldset key={choice.positionId} className="m-0 flex flex-col gap-1 rounded-lg border border-line px-3 py-2.5">
                  <legend className="px-1 text-[12.5px] font-semibold text-ink-2">
                    Position {choice.pos} · {choice.title || 'ohne Bezeichnung'}
                  </legend>
                  <RadioGroup
                    aria-label={`Position ${choice.pos}`}
                    value={current ?? ORIGINAL}
                    onValueChange={(v) => setSelection((s) => ({ ...s, [choice.positionId]: v === ORIGINAL ? null : v }))}
                  >
                    <label className="flex items-baseline gap-2">
                      <RadioGroupItem value={ORIGINAL} id={`${name}-orig`} />
                      <span className="flex-1">Ursprüngliche Position</span>
                      <span className="tnum">{formatMoney(choice.lineTotalCents)}</span>
                    </label>
                    {choice.options.map((option) => (
                      <label key={option.alternativeId} className="flex items-baseline gap-2">
                        <RadioGroupItem value={option.alternativeId} />
                        <span className="min-w-0 flex-1">
                          Alternative {option.letter}: {option.title || 'ohne Bezeichnung'}
                        </span>
                        <span className="tnum">
                          {formatMoney(option.lineTotalCents)}{' '}
                          <span className="say">({formatMoney(option.differenceCents, { sign: true })})</span>
                        </span>
                      </label>
                    ))}
                  </RadioGroup>
                </fieldset>
              )
            })}
          </div>
        )}
        {totals && (
          <div className="tot ml-auto w-[300px] text-[13px]">
            <span className="text-ink-3">Rechnung netto</span>
            <span className="r">{formatMoney(totals.netCents)}</span>
            <span className="font-semibold">Gesamt</span>
            <span className="r font-semibold">{formatMoney(totals.grossCents)}</span>
          </div>
        )}
        <DialogFooter>
          <Button onClick={closeConvertDialog}>Abbrechen</Button>
          <Button variant="primary" disabled={convert.isPending} onClick={() => void submit()}>
            {convert.isPending ? 'Erstellt …' : 'Rechnung erstellen'}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}

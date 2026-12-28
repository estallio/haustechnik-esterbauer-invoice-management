// What the assistant's questions and actions look like in the chat:
// - `ask_user`: the question with answer buttons (the answer can also be typed or spoken);
// - actions that ran directly: one compact line (what was done, link to it, „Rückgängig“);
// - actions that need a confirmation (issue, delete): an approval card with „Ausführen“ / „Abbrechen“.
import { ASSISTANT_ACTIONS, isAssistantAction } from '@hte/shared'
import type { ActionOutcome, AppTarget, AskUserOutcome } from '@hte/shared'
import { Check, CircleHelp, Loader2, Pencil, TriangleAlert, Undo2, X } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { ChecksList } from '@/features/documents/ChecksList'
import { WorkspaceLink } from '@/workspace/links'
import { pending, usePending } from './pending'
import type { PendingEntry } from './pending'
import { RichText } from './RichText'

interface CardProps {
  toolCallId: string
  name: string
  input: unknown
  /** AI SDK state of the tool part. */
  state: string
  output?: unknown
}

export function AskUserCard({ toolCallId, input, output }: CardProps) {
  const entry = usePending((s) => s.entries[toolCallId])
  const question = (input as { question?: string } | undefined)?.question ?? ''
  const choices = (input as { choices?: string[] } | undefined)?.choices ?? []
  const outcome = (entry?.outcome ?? output) as AskUserOutcome | undefined
  const open = entry?.phase === 'ready'
  return (
    <div className={`as-card${open ? ' open' : ''}`} role="group" aria-label="Rückfrage des Assistenten">
      <div className="as-card-h">
        <CircleHelp className="size-4 text-brand-strong" aria-hidden="true" />
        <span className="flex-1 font-semibold">{question}</span>
      </div>
      {outcome ? (
        <div className="as-card-res">
          {'answer' in outcome ? (
            <>
              <Check className="size-3.5 text-ok" aria-hidden="true" />
              <span>{outcome.answer}</span>
            </>
          ) : (
            <span className="say">Übersprungen</span>
          )}
        </div>
      ) : open ? (
        <>
          {choices.length > 0 && (
            <div className="flex flex-wrap gap-1.5">
              {choices.map((choice) => (
                <button key={choice} type="button" className="pill h-auto border-solid py-1 text-left whitespace-normal" onClick={() => pending.answer(toolCallId, choice, 'choice')}>
                  {choice}
                </button>
              ))}
            </div>
          )}
          <div className="as-card-hint">
            <span className="flex-1">Antwort tippen oder sprechen (Leertaste halten)</span>
            <button type="button" className="as-card-skip" onClick={() => pending.reject(toolCallId)}>
              Überspringen
            </button>
          </div>
        </>
      ) : null}
    </div>
  )
}

/** Where the result of an action can be seen again. */
function targetOf(outcome: ActionOutcome): { target: AppTarget; label: string } | null {
  if (outcome.status !== 'executed') return null
  const o = outcome as Record<string, unknown>
  if (o.deleted) return null
  if (typeof o.documentId === 'string') return { target: { page: 'document', id: o.documentId }, label: 'Anzeigen' }
  if (typeof o.customerId === 'string') return { target: { page: 'customer', id: o.customerId, ...(typeof o.siteId === 'string' ? { tab: 'sites' as const } : {}) }, label: 'Anzeigen' }
  return null
}

function OutcomeLine({ outcome, entry }: { outcome: ActionOutcome; entry?: PendingEntry }) {
  const link = targetOf(outcome)
  const undo = entry?.undo
  const undone = undo?.state === 'done'
  const text =
    outcome.status === 'executed'
      ? outcome.summary
      : outcome.status === 'failed'
        ? `Nicht ausgeführt: ${outcome.error}`
        : outcome.status === 'change_requested'
          ? 'Nicht ausgeführt – stattdessen geantwortet.'
          : 'Abgebrochen'
  return (
    <>
      <div className="as-card-res" role="status">
        {outcome.status === 'executed' ? (
          <Check className="size-3.5 shrink-0 text-ok" aria-hidden="true" />
        ) : outcome.status === 'failed' ? (
          <TriangleAlert className="size-3.5 shrink-0 text-danger" aria-hidden="true" />
        ) : outcome.status === 'change_requested' ? (
          <Pencil className="size-3.5 shrink-0 text-ink-3" aria-hidden="true" />
        ) : (
          <X className="size-3.5 shrink-0 text-ink-3" aria-hidden="true" />
        )}
        <span className={`min-w-0 flex-1${undone ? ' line-through text-ink-3' : ''}`}>{text}</span>
        {link && !undone && (
          <WorkspaceLink className="as-link" target={link.target} tooltip="Öffnen (Mittelklick: im Hintergrund)">
            {link.label}
          </WorkspaceLink>
        )}
        {undo && (undo.state === 'available' || undo.state === 'running') && (
          <button type="button" className="as-undo" disabled={undo.state === 'running'} onClick={() => void pending.undo(entry!.id)}>
            {undo.state === 'running' ? <Loader2 className="as-spin-i size-3" aria-hidden="true" /> : <Undo2 className="size-3" aria-hidden="true" />}
            Rückgängig
          </button>
        )}
      </div>
      {undo?.message && (undo.state === 'done' || undo.state === 'failed') && (
        <div className={`as-card-res ${undo.state === 'failed' ? 'text-warn' : 'text-ink-3'}`}>
          <Undo2 className="size-3 shrink-0" aria-hidden="true" />
          <span className="min-w-0 flex-1">{undo.message}</span>
        </div>
      )}
    </>
  )
}

export function ActionCard({ toolCallId, name, state, output }: CardProps) {
  const entry = usePending((s) => s.entries[toolCallId])
  const label = isAssistantAction(name) ? ASSISTANT_ACTIONS[name].label : name
  const outcome = (entry?.outcome ?? output) as ActionOutcome | undefined
  const proposal = entry?.proposal
  const phase = entry?.phase

  if (outcome && 'status' in outcome) {
    return (
      <div className="as-card done" role="group" aria-label={`Aktion: ${label}`}>
        <OutcomeLine outcome={outcome} entry={entry} />
      </div>
    )
  }
  // The call broke off before it was complete (or the chat was reloaded meanwhile): nothing runs any more.
  if (!entry && state === 'output-error') {
    return (
      <div className="as-card done" role="group" aria-label={`Aktion: ${label}`}>
        <div className="as-card-res">
          <X className="size-3.5 shrink-0 text-ink-3" aria-hidden="true" />
          <span className="flex-1">{label}: abgebrochen</span>
        </div>
      </div>
    )
  }
  if (!entry || entry.mode === 'direct' || phase === 'preparing' || !proposal) {
    return (
      <div className="as-card done" role="group" aria-label={`Aktion: ${label}`} aria-busy="true">
        <div className="as-card-res">
          <Loader2 className="as-spin-i size-3.5 shrink-0 text-brand" aria-hidden="true" />
          <span className="flex-1">{label} …</span>
        </div>
      </div>
    )
  }
  const busy = phase === 'running'
  return (
    <div className="as-card open danger" role="group" aria-label={`Bestätigen: ${proposal.title}`}>
      <div className="as-card-h">
        <span className="flex-1 font-semibold">{proposal.title}</span>
        <span className="tag">Bestätigung nötig</span>
      </div>
      <div className="as-card-body">
        <RichText text={proposal.lines.join('\n')} />
      </div>
      {proposal.warnings.length > 0 && (
        <div className="as-card-warn">
          {proposal.warnings.map((w) => (
            <div key={w}>
              <TriangleAlert className="size-3.5 shrink-0" aria-hidden="true" />
              {w}
            </div>
          ))}
        </div>
      )}
      {proposal.checks && (proposal.checks.length > 0 ? <ChecksList checks={proposal.checks} /> : <div className="say text-ok">Keine Fehler oder Warnungen.</div>)}
      {proposal.blocked && <div className="as-card-blocked">{proposal.blocked}</div>}
      <div className="as-card-actions">
        {!proposal.blocked && (
          <Button size="sm" variant="destructive" disabled={busy} onClick={() => void pending.accept(toolCallId)}>
            {busy ? <Loader2 className="as-spin-i" aria-hidden="true" /> : <Check aria-hidden="true" />}
            {busy ? 'Wird ausgeführt …' : proposal.confirmLabel}
          </Button>
        )}
        <Button size="sm" disabled={busy} onClick={() => pending.reject(toolCallId)}>
          Abbrechen
        </Button>
      </div>
    </div>
  )
}

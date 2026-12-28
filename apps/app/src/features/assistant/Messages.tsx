// Message list: user bubbles, assistant text (streaming) and compact tool activity (repeated steps merged, longer runs
// folded into „N Schritte“), plus the live status line shown while the assistant works.
import { getToolName, isToolUIPart } from 'ai'
import type { UIMessage } from 'ai'
import { Check, ChevronRight, Loader2, X } from 'lucide-react'
import { memo, useEffect, useRef, useState } from 'react'
import { ASSISTANT_ACTIONS, isAssistantAction } from '@hte/shared'
import { previewUrl } from '@/features/documents/common'
import { WorkspaceLink } from '@/workspace/links'
import { AppTargetSchema } from '@/workspace/targets'
import type { AppTarget } from '@/workspace/targets'
import { ActionCard, AskUserCard } from './Cards'
import { RichText } from './RichText'
import { toolLabel } from './toolLabels'
import type { ToolState } from './toolLabels'

function toolState(state: string, output: unknown): ToolState {
  if (state === 'output-error' || state === 'output-denied') return 'failed'
  if (state === 'output-available') return (output as { ok?: boolean } | undefined)?.ok === false ? 'failed' : 'done'
  return 'running'
}

/** What a finished UI tool showed (navigate, highlight, a single tab): its step links there again. */
function shownTarget(name: string, input: unknown): AppTarget | undefined {
  const value = input as { target?: unknown; targets?: unknown[] } | undefined
  const raw = name === 'navigate' || name === 'highlight' ? value?.target : name === 'open_tabs' && value?.targets?.length === 1 ? value.targets[0] : undefined
  const parsed = raw === undefined ? null : AppTargetSchema.safeParse(raw)
  return parsed?.success ? parsed.data : undefined
}

interface Step {
  id: string
  label: string
  state: ToolState
  target?: AppTarget
  href?: string
  count?: number
}

/** More rows than this (after merging repeats) fold into „N Schritte“ once nothing runs any more. */
const FOLD_AFTER = 3

function Steps({ steps }: { steps: Step[] }) {
  const [open, setOpen] = useState(false)
  const running = steps.some((s) => s.state === 'running')
  const failed = steps.some((s) => s.state === 'failed')
  const total = steps.reduce((n, s) => n + (s.count ?? 1), 0)
  const folded = !running && !failed && steps.length > FOLD_AFTER && !open
  return (
    <div className="as-steps">
      {steps.length > FOLD_AFTER && !running && !failed && (
        <button type="button" className="as-fold" aria-expanded={open} onClick={() => setOpen((o) => !o)}>
          <Check className="ok size-3.5" aria-hidden="true" />
          {total} Schritte
          <ChevronRight className={`size-3.5 transition-transform ${open ? 'rotate-90' : ''}`} aria-hidden="true" />
        </button>
      )}
      {!folded &&
        steps.map((s) => (
          <div key={s.id} className={steps.length > FOLD_AFTER && !running && !failed ? 'pl-5' : undefined}>
            {s.state === 'running' ? (
              <Loader2 className="run size-3.5" aria-hidden="true" />
            ) : s.state === 'failed' ? (
              <X className="bad size-3.5" aria-hidden="true" />
            ) : (
              <Check className="ok size-3.5" aria-hidden="true" />
            )}
            {s.href ? (
              <a className="as-link" href={s.href} target="_blank" rel="noopener">
                {s.label}
              </a>
            ) : s.target ? (
              <WorkspaceLink className="as-link" target={s.target} tooltip="Öffnen (Mittelklick: im Hintergrund)">
                {s.label}
              </WorkspaceLink>
            ) : (
              s.label
            )}
            {s.count && s.count > 1 ? <span className="text-ink-3">({s.count}×)</span> : null}
          </div>
        ))}
    </div>
  )
}

/**
 * What the assistant is doing right now, for the live status line (like the S4E platform chat): the running tool,
 * else writing / evaluating / preparing. Never the model's private reasoning.
 */
export function activityLabel(message: UIMessage | undefined): string {
  if (!message || message.role !== 'assistant') return 'Antwort wird vorbereitet …'
  const parts = message.parts
  for (let i = parts.length - 1; i >= 0; i--) {
    const part = parts[i]!
    if (!isToolUIPart(part)) continue
    const p = part as { state: string; output?: unknown }
    if (p.state !== 'input-streaming' && p.state !== 'input-available') continue
    const name = getToolName(part)
    if (name === 'ask_user') return 'Wartet auf deine Antwort …'
    if (isAssistantAction(name)) return `${ASSISTANT_ACTIONS[name].label} …`
    return toolLabel(name, 'running', undefined)
  }
  const last = parts.at(-1)
  if (last?.type === 'text' && last.text.trim()) return 'Antwort wird geschrieben …'
  if (last?.type === 'reasoning') return 'Denkt nach …'
  return parts.some(isToolUIPart) ? 'Ergebnisse werden ausgewertet …' : 'Antwort wird vorbereitet …'
}

/** „12 Sek.“, „1 Min. 5 Sek.“ */
export function formatElapsed(ms: number): string {
  const s = Math.floor(ms / 1000)
  return s < 60 ? `${s} Sek.` : `${Math.floor(s / 60)} Min. ${s % 60} Sek.`
}

/**
 * Start time of the current run: from the first busy moment until it has been idle for a moment (the client tools'
 * round trips between two requests count as one run).
 */
export function useRunClock(active: boolean): number | null {
  const [start, setStart] = useState<number | null>(null)
  const idle = useRef<ReturnType<typeof setTimeout> | null>(null)
  useEffect(() => {
    if (active) {
      if (idle.current) clearTimeout(idle.current)
      idle.current = null
      setStart((s) => s ?? Date.now())
    } else if (!idle.current) {
      idle.current = setTimeout(() => {
        idle.current = null
        setStart(null)
      }, 1500)
    }
  }, [active])
  useEffect(() => () => void (idle.current && clearTimeout(idle.current)), [])
  return start
}

export function LiveStatus({ label, startedAt }: { label: string; startedAt: number }) {
  const [now, setNow] = useState(() => Date.now())
  useEffect(() => {
    const t = setInterval(() => setNow(Date.now()), 250)
    return () => clearInterval(t)
  }, [])
  const elapsed = now - startedAt
  return (
    <div className="as-live" role="status">
      <Loader2 className="run size-3.5 flex-none" aria-hidden="true" />
      <span key={label} className="as-live-label">
        <span className="as-shimmer">{label}</span>
      </span>
      {elapsed >= 1000 && <span className="as-live-time">{formatElapsed(elapsed)}</span>}
    </div>
  )
}

/** Memoized: while an answer streams in, the messages before it are not rendered again. */
export const MessageView = memo(function MessageView({ message }: { message: UIMessage; streaming: boolean }) {
  if (message.role === 'user') {
    const text = message.parts.map((p) => (p.type === 'text' ? p.text : '')).join('')
    return <div className="as-me">{text}</div>
  }
  // Consecutive tool parts are grouped into one compact „steps“ block.
  const groups: (
    | { kind: 'text'; text: string }
    | { kind: 'card'; name: string; part: { toolCallId: string; state: string; input?: unknown; output?: unknown } }
    | { kind: 'steps'; steps: Step[] }
  )[] = []
  for (const part of message.parts) {
    if (part.type === 'text') {
      if (part.text.trim()) groups.push({ kind: 'text', text: part.text })
    } else if (isToolUIPart(part)) {
      const p = part as { toolCallId: string; state: string; input?: unknown; output?: unknown }
      const name = getToolName(part)
      // Questions and actions are cards of their own.
      if (name === 'ask_user' || isAssistantAction(name)) {
        groups.push({ kind: 'card', name, part: p })
        continue
      }
      const state = toolState(p.state, p.output)
      const preview = name === 'open_preview' && state === 'done' ? (p.input as { documentId?: string } | undefined)?.documentId : undefined
      const step = {
        id: p.toolCallId,
        label: toolLabel(name, state, p.input, p.output),
        state,
        target: state === 'done' ? shownTarget(name, p.input) : undefined,
        href: preview ? previewUrl(preview) : undefined,
      }
      const last = groups.at(-1)
      if (last?.kind !== 'steps') groups.push({ kind: 'steps', steps: [step] })
      else {
        // The same finished step again („Positionen durchsucht“ ×6) is one row with a count.
        const prev = last.steps.at(-1)
        if (prev && prev.state === 'done' && step.state === 'done' && prev.label === step.label && !prev.target && !prev.href && !step.target && !step.href) {
          prev.count = (prev.count ?? 1) + 1
        } else last.steps.push(step)
      }
    }
  }
  if (groups.length === 0) return null
  return (
    <div className="as-ai">
      {groups.map((g, i) =>
        g.kind === 'text' ? (
          <RichText key={i} text={g.text} />
        ) : g.kind === 'card' ? (
          g.name === 'ask_user' ? (
            <AskUserCard key={g.part.toolCallId} toolCallId={g.part.toolCallId} name={g.name} input={g.part.input} state={g.part.state} output={g.part.output} />
          ) : (
            <ActionCard key={g.part.toolCallId} toolCallId={g.part.toolCallId} name={g.name} input={g.part.input} state={g.part.state} output={g.part.output} />
          )
        ) : (
          <Steps key={i} steps={g.steps} />
        ),
      )}
    </div>
  )
})

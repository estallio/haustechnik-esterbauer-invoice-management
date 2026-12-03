// Message list: user bubbles, assistant text (streaming) and compact tool activity.
import { getToolName, isToolUIPart } from 'ai'
import type { UIMessage } from 'ai'
import { Check, Loader2, X } from 'lucide-react'
import { isAssistantAction } from '@hte/shared'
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

export function MessageView({ message, streaming }: { message: UIMessage; streaming: boolean }) {
  if (message.role === 'user') {
    const text = message.parts.map((p) => (p.type === 'text' ? p.text : '')).join('')
    return <div className="as-me">{text}</div>
  }
  // Consecutive tool parts are grouped into one compact „steps“ block.
  const groups: (
    | { kind: 'text'; text: string }
    | { kind: 'card'; name: string; part: { toolCallId: string; state: string; input?: unknown; output?: unknown } }
    | { kind: 'steps'; steps: { id: string; label: string; state: ToolState; target?: AppTarget; href?: string }[] }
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
        label: toolLabel(name, state, p.input),
        state,
        target: state === 'done' ? shownTarget(name, p.input) : undefined,
        href: preview ? previewUrl(preview) : undefined,
      }
      const last = groups.at(-1)
      if (last?.kind === 'steps') last.steps.push(step)
      else groups.push({ kind: 'steps', steps: [step] })
    }
  }
  if (groups.length === 0) return streaming ? <div className="as-steps"><div><Loader2 className="run size-3.5" aria-hidden="true" />Denke nach …</div></div> : null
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
          <div key={i} className="as-steps">
            {g.steps.map((s) => (
              <div key={s.id}>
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
              </div>
            ))}
          </div>
        ),
      )}
    </div>
  )
}

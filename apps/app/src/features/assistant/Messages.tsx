// Message list: user bubbles, assistant text (streaming) and compact tool activity.
import { getToolName, isToolUIPart } from 'ai'
import type { UIMessage } from 'ai'
import { Check, Loader2, X } from 'lucide-react'
import { RichText } from './RichText'
import { toolLabel } from './toolLabels'
import type { ToolState } from './toolLabels'

function toolState(state: string, output: unknown): ToolState {
  if (state === 'output-error' || state === 'output-denied') return 'failed'
  if (state === 'output-available') return (output as { ok?: boolean } | undefined)?.ok === false ? 'failed' : 'done'
  return 'running'
}

export function MessageView({ message, streaming }: { message: UIMessage; streaming: boolean }) {
  if (message.role === 'user') {
    const text = message.parts.map((p) => (p.type === 'text' ? p.text : '')).join('')
    return <div className="as-me">{text}</div>
  }
  // Consecutive tool parts are grouped into one compact „steps“ block.
  const groups: ({ kind: 'text'; text: string } | { kind: 'steps'; steps: { id: string; label: string; state: ToolState }[] })[] = []
  for (const part of message.parts) {
    if (part.type === 'text') {
      if (part.text.trim()) groups.push({ kind: 'text', text: part.text })
    } else if (isToolUIPart(part)) {
      const p = part as { toolCallId: string; state: string; input?: unknown; output?: unknown }
      const state = toolState(p.state, p.output)
      const step = { id: p.toolCallId, label: toolLabel(getToolName(part), state, p.input), state }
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
                {s.label}
              </div>
            ))}
          </div>
        ),
      )}
    </div>
  )
}

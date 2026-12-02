// Composer (board UA-Nummern): textarea, Enter sends, Shift+Enter newline, microphone (disabled until voice follows),
// send / stop button.
import { ArrowUp, Mic, Square } from 'lucide-react'
import { useEffect, useRef, useState } from 'react'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'

export function Composer({ busy, onSend, onStop, focusKey }: { busy: boolean; onSend: (text: string) => void; onStop: () => void; focusKey?: unknown }) {
  const [text, setText] = useState('')
  const ref = useRef<HTMLTextAreaElement>(null)
  const composing = useRef(false)

  useEffect(() => {
    ref.current?.focus()
  }, [focusKey])

  // Grow with the content (max. 160 px, see CSS).
  useEffect(() => {
    const el = ref.current
    if (!el) return
    el.style.height = 'auto'
    el.style.height = `${el.scrollHeight}px`
  }, [text])

  const send = () => {
    const value = text.trim()
    if (!value || busy) return
    onSend(value)
    setText('')
  }

  return (
    <div className="as-comp">
      <textarea
        ref={ref}
        rows={2}
        value={text}
        aria-label="Nachricht an den Assistenten"
        placeholder="Fragen, sprechen oder Auftrag geben …"
        onChange={(e) => setText(e.target.value)}
        onCompositionStart={() => (composing.current = true)}
        onCompositionEnd={() => (composing.current = false)}
        onKeyDown={(e) => {
          if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing && !composing.current) {
            e.preventDefault()
            send()
          }
        }}
      />
      <div className="as-cbar">
        <span className="flex-1" />
        <Tooltip>
          <TooltipTrigger asChild>
            <span tabIndex={0} aria-label="Spracheingabe (Sprache folgt)">
              <button type="button" className="as-rb" disabled aria-label="Spracheingabe starten">
                <Mic className="size-3.5" aria-hidden="true" />
              </button>
            </span>
          </TooltipTrigger>
          <TooltipContent>Sprache folgt</TooltipContent>
        </Tooltip>
        {busy ? (
          <button type="button" className="as-rb go" aria-label="Antwort stoppen" onClick={onStop}>
            <Square className="size-3 fill-current" aria-hidden="true" />
          </button>
        ) : (
          <button type="button" className="as-rb go" aria-label="Nachricht senden" disabled={text.trim() === ''} onClick={send}>
            <ArrowUp className="size-4" aria-hidden="true" />
          </button>
        )}
      </div>
    </div>
  )
}

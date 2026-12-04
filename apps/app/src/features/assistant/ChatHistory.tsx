// „Verlauf“: the user's stored chats, newest first – open one to continue it, or delete it (with a second click).
import { MessageSquare, Trash2 } from 'lucide-react'
import { useEffect, useState } from 'react'
import { Button } from '@/components/ui/button'
import { chatStore } from './history'
import type { ChatSummary } from './history'

const when = (iso: string) => {
  const d = new Date(iso)
  const today = new Date().toDateString() === d.toDateString()
  return today
    ? `heute, ${d.toLocaleTimeString('de-AT', { hour: '2-digit', minute: '2-digit' })}`
    : d.toLocaleString('de-AT', { day: '2-digit', month: '2-digit', year: '2-digit', hour: '2-digit', minute: '2-digit' })
}

export function ChatHistory({ currentId, onOpen, onDeleted }: { currentId: string; onOpen: (id: string) => void; onDeleted: (id: string) => void }) {
  const [items, setItems] = useState<ChatSummary[] | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [confirm, setConfirm] = useState<string | null>(null)

  useEffect(() => {
    const store = chatStore()
    if (!store) return setItems([])
    let alive = true
    store.list().then(
      (list) => alive && setItems(list),
      () => alive && setError('Der Verlauf konnte nicht geladen werden.'),
    )
    return () => {
      alive = false
    }
  }, [])

  const remove = async (id: string) => {
    try {
      await chatStore()?.remove(id)
      setItems((list) => list?.filter((c) => c.id !== id) ?? null)
      onDeleted(id)
    } catch {
      setError('Der Chat konnte nicht gelöscht werden.')
    }
    setConfirm(null)
  }

  if (error) return <div className="as-err">{error}</div>
  if (!items) return <div className="say">Lade Verlauf …</div>
  if (items.length === 0) return <div className="say">Noch keine gespeicherten Chats.</div>
  return (
    <ul className="as-hist" aria-label="Gespeicherte Chats">
      {items.map((c) => (
        <li key={c.id} className={c.id === currentId ? 'current' : undefined}>
          <button type="button" className="as-hist-open" onClick={() => onOpen(c.id)}>
            <MessageSquare className="size-3.5 flex-none text-ink-3" aria-hidden="true" />
            <span className="min-w-0 flex-1">
              <span className="block truncate">{c.title}</span>
              <span className="block text-[11.5px] text-ink-3">
                {when(c.updatedAt)} · {c.messageCount} Nachrichten{c.id === currentId ? ' · aktuell' : ''}
              </span>
            </span>
          </button>
          {confirm === c.id ? (
            <span className="flex flex-none gap-1">
              <Button size="sm" variant="destructive" onClick={() => void remove(c.id)}>
                Löschen
              </Button>
              <Button size="sm" variant="ghost" onClick={() => setConfirm(null)}>
                Abbrechen
              </Button>
            </span>
          ) : (
            <button type="button" className="as-hist-del" aria-label={`Chat „${c.title}“ löschen`} onClick={() => setConfirm(c.id)}>
              <Trash2 className="size-3.5" aria-hidden="true" />
            </button>
          )}
        </li>
      ))}
    </ul>
  )
}

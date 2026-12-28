import { fireEvent, render, screen } from '@testing-library/react'
import type { UIMessage } from 'ai'
import { beforeEach, describe, expect, it } from 'vitest'
import { workspaceStore } from '@/workspace/store'
import { MessageView, activityLabel, formatElapsed } from './Messages'

const ws = () => workspaceStore.getState()

const message = (parts: unknown[]): UIMessage => ({ id: 'm1', role: 'assistant', parts }) as UIMessage

describe('assistant steps', () => {
  beforeEach(() => ws().reset())

  it('a step that showed something links there again – middle click opens it in the background', () => {
    const current = ws().openTab({ page: 'document', id: 'a' })
    render(
      <MessageView
        streaming={false}
        message={message([
          {
            type: 'tool-highlight',
            toolCallId: 't1',
            state: 'output-available',
            input: { target: { page: 'customer', id: 'k1' } },
            output: { ok: true },
          },
          { type: 'tool-search_documents', toolCallId: 't2', state: 'output-available', input: { q: 'x' }, output: { ok: true } },
        ])}
      />,
    )
    // only the step that showed a target is a link
    expect(screen.getAllByRole('button')).toHaveLength(1)
    const link = screen.getByRole('button', { name: 'Position gezeigt' })
    fireEvent(link, new MouseEvent('auxclick', { bubbles: true, cancelable: true, button: 1 }))
    expect(ws().tabs.map((t) => t.target)).toContainEqual({ page: 'customer', id: 'k1' })
    expect(ws().activeTabId).toBe(current)
    fireEvent.click(link)
    expect(ws().tabs.find((t) => t.id === ws().activeTabId)?.target).toEqual({ page: 'customer', id: 'k1' })
  })
})

describe('progress', () => {
  const done = (id: string, name: string) => ({ type: `tool-${name}`, toolCallId: id, state: 'output-available', input: {}, output: { ok: true } })

  it('merges repeated steps and folds longer runs into „N Schritte“', () => {
    render(
      <MessageView
        streaming={false}
        message={message([
          done('a', 'get_company_settings'),
          ...['b', 'c', 'd', 'e', 'f', 'g'].map((id) => done(id, 'search_items')),
          done('h', 'search_documents'),
          done('i', 'get_document'),
          done('j', 'search_customers'),
        ])}
      />,
    )
    const fold = screen.getByRole('button', { name: /10 Schritte/ })
    expect(screen.queryByText('Positionen durchsucht')).toBeNull()
    fireEvent.click(fold)
    expect(screen.getByText('Positionen durchsucht')).toBeTruthy()
    expect(screen.getByText('(6×)')).toBeTruthy()
  })

  it('an action whose call broke off is not shown as running', () => {
    render(<MessageView streaming={false} message={message([{ type: 'tool-create_customer', toolCallId: 'x1', state: 'output-error', errorText: 'Abgebrochen.' }])} />)
    expect(screen.getByRole('group', { name: 'Aktion: Neuer Kunde' })).not.toHaveAttribute('aria-busy')
    expect(screen.getByText('Neuer Kunde: abgebrochen')).toBeTruthy()
  })

  it('names what is happening right now', () => {
    expect(activityLabel(undefined)).toBe('Antwort wird vorbereitet …')
    expect(activityLabel(message([{ type: 'tool-search_items', toolCallId: 't', state: 'input-available', input: {} }]))).toBe('Suche Positionen …')
    expect(activityLabel(message([done('t', 'search_items')]))).toBe('Ergebnisse werden ausgewertet …')
    expect(activityLabel(message([done('t', 'search_items'), { type: 'text', text: 'Es gibt' }]))).toBe('Antwort wird geschrieben …')
    expect(activityLabel(message([{ type: 'tool-update_document', toolCallId: 't', state: 'input-available', input: {} }]))).toBe('Beleg ändern …')
    expect(formatElapsed(65_000)).toBe('1 Min. 5 Sek.')
  })
})

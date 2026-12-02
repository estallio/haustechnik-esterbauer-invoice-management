import { fireEvent, render, screen } from '@testing-library/react'
import type { UIMessage } from 'ai'
import { beforeEach, describe, expect, it } from 'vitest'
import { workspaceStore } from '@/workspace/store'
import { MessageView } from './Messages'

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

import { fireEvent, render, screen } from '@testing-library/react'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { linkHandlers, openIntent, openOnKey, rowLink, WorkspaceLink } from './links'
import { HOME_TAB_ID, workspaceStore } from './store'

const ws = () => workspaceStore.getState()
const auxClick = (el: Element, init: MouseEventInit = {}) =>
  fireEvent(el, new MouseEvent('auxclick', { bubbles: true, cancelable: true, button: 1, ...init }))
const titles = () => ws().tabs.map((t) => t.title)

describe('workspace links', () => {
  beforeEach(() => ws().reset())

  it('middle click and Ctrl/⌘ click mean „new tab in the background“, with Shift in front', () => {
    const plain = { ctrlKey: false, metaKey: false, shiftKey: false }
    expect(openIntent({ ...plain, button: 0 })).toBe('default')
    expect(openIntent({ ...plain, button: 1 })).toBe('background')
    expect(openIntent({ ...plain, button: 0, ctrlKey: true })).toBe('background')
    expect(openIntent({ ...plain, button: 0, metaKey: true })).toBe('background')
    expect(openIntent({ ...plain, button: 0, metaKey: true, shiftKey: true })).toBe('foreground')
    // where Ctrl/⌘ click selects rows, only the middle click opens
    expect(openIntent({ ...plain, button: 0, ctrlKey: true }, false)).toBe('default')
    expect(openIntent({ ...plain, button: 1 }, false)).toBe('background')
  })

  it('a click opens and focuses the tab; a middle click opens it in the background without auto-scroll', () => {
    const current = ws().openTab({ page: 'document', id: 'a' }, { title: 'Angebot A' })
    render(
      <WorkspaceLink target={{ page: 'customer', id: 'k1' }} title="Kunde · Huber">
        Huber
      </WorkspaceLink>,
    )
    const link = screen.getByRole('button', { name: 'Huber' })
    // the browser's auto-scroll (middle button pressed) is prevented
    expect(fireEvent.mouseDown(link, { button: 1 })).toBe(false)
    expect(fireEvent.mouseDown(link, { button: 0 })).toBe(true)
    expect(auxClick(link)).toBe(false)
    expect(titles()).toContain('Kunde · Huber')
    expect(ws().activeTabId).toBe(current)
    // right click (auxclick with button 2) does nothing
    auxClick(link, { button: 2 })
    expect(ws().tabs).toHaveLength(3)
    // a normal click focuses it (the same tab, not a second one)
    fireEvent.click(link)
    expect(ws().tabs).toHaveLength(3)
    expect(ws().tabs.find((t) => t.id === ws().activeTabId)?.title).toBe('Kunde · Huber')
  })

  it('Ctrl/⌘ click opens in the background, Ctrl/⌘ Shift click in front – instead of the normal action', () => {
    const current = ws().openTab({ page: 'document', id: 'a' })
    const onClick = vi.fn()
    render(
      <>
        <WorkspaceLink target={{ page: 'document', id: 'b' }} title="Angebot B" onClick={onClick}>
          B
        </WorkspaceLink>
        <WorkspaceLink target={{ page: 'document', id: 'c' }} title="Angebot C" onClick={onClick}>
          C
        </WorkspaceLink>
      </>,
    )
    fireEvent.click(screen.getByRole('button', { name: 'B' }), { ctrlKey: true })
    expect(onClick).not.toHaveBeenCalled()
    expect(ws().activeTabId).toBe(current)
    expect(titles()).toContain('Angebot B')
    fireEvent.click(screen.getByRole('button', { name: 'C' }), { metaKey: true, shiftKey: true })
    expect(ws().tabs.find((t) => t.id === ws().activeTabId)?.title).toBe('Angebot C')
    fireEvent.click(screen.getByRole('button', { name: 'B' }))
    expect(onClick).toHaveBeenCalledTimes(1)
  })

  it('several middle clicks open the tabs in order after the current one (like a browser)', () => {
    const current = ws().openTab({ page: 'document', id: 'a' }, { title: 'A' })
    render(
      <>
        {['1', '2', '3'].map((id) => (
          <button key={id} type="button" {...linkHandlers({ page: 'document', id }, { title: `Beleg ${id}` })}>
            {id}
          </button>
        ))}
      </>,
    )
    for (const id of ['1', '2', '3']) auxClick(screen.getByRole('button', { name: id }))
    expect(titles()).toEqual(['Angebote & Rechnungen', 'A', 'Beleg 1', 'Beleg 2', 'Beleg 3'])
    expect(ws().activeTabId).toBe(current)
  })

  it('rows: a click selects, a double click opens, a middle click opens in the background, Ctrl/⌘ click is left alone', () => {
    const select = vi.fn()
    render(
      <table>
        <tbody>
          <tr onClick={select} {...rowLink({ page: 'document', id: 'r' }, 'Rechnung R')}>
            <td>Zeile</td>
          </tr>
        </tbody>
      </table>,
    )
    const row = screen.getByText('Zeile')
    fireEvent.click(row, { ctrlKey: true })
    expect(select).toHaveBeenCalledTimes(1)
    expect(ws().tabs).toHaveLength(1)
    auxClick(row)
    expect(titles()).toContain('Rechnung R')
    expect(ws().activeTabId).toBe(HOME_TAB_ID)
    fireEvent.doubleClick(row)
    expect(ws().tabs.find((t) => t.id === ws().activeTabId)?.title).toBe('Rechnung R')
  })

  it('lists (navigation, saved views) go to the home tab without switching to it', () => {
    const current = ws().openTab({ page: 'document', id: 'a' })
    const navigate = vi.fn()
    render(
      <button type="button" {...linkHandlers({ page: 'documents', filter: { view: 'drafts' } }, { onClick: navigate })}>
        Entwürfe
      </button>,
    )
    auxClick(screen.getByRole('button', { name: 'Entwürfe' }))
    expect(navigate).not.toHaveBeenCalled()
    expect(ws().activeTabId).toBe(current)
    expect(ws().tabs[0]!.target).toEqual({ page: 'documents', filter: { view: 'drafts' } })
  })

  it('Ctrl/⌘ Enter on a row opens it in the background', () => {
    const current = ws().openTab({ page: 'document', id: 'a' })
    const event = { key: 'Enter', ctrlKey: true, metaKey: false, shiftKey: false, preventDefault: vi.fn() }
    expect(openOnKey(event as never, { page: 'document', id: 'k' }, 'Angebot K')).toBe(true)
    expect(titles()).toContain('Angebot K')
    expect(ws().activeTabId).toBe(current)
    expect(openOnKey({ ...event, ctrlKey: false } as never, { page: 'document', id: 'k' })).toBe(false)
  })
})

// Links to workspace targets that behave like links in a browser: a normal click does what the place in the app
// always did (open/focus the tab, show the list, select …), a middle click or Ctrl/⌘ click opens the target in a new
// tab in the background (the current tab stays in front; with Shift it comes to the front). Never a real browser tab,
// and the middle click doesn't start the browser's auto-scroll.
//
// Detail targets (a document, a customer) get their own tab (an open one is reused, never twice); list pages live in
// the home tab, so a list opened „in the background“ is shown there without switching to it.
import type { ButtonHTMLAttributes, KeyboardEvent, MouseEvent } from 'react'
import { workspaceStore } from './store'
import type { AppTarget } from './targets'

/** How a click or key press opens a target. */
export type OpenIntent = 'default' | 'background' | 'foreground'

interface Modifiers {
  button?: number
  ctrlKey: boolean
  metaKey: boolean
  shiftKey: boolean
}

/**
 * Middle click, Ctrl/⌘ click (or Ctrl/⌘ Enter): new tab in the background, with Shift in the foreground; otherwise the
 * place's normal behaviour. `modifiers: false` where Ctrl/⌘ click already means something else (multi-select).
 */
export function openIntent(event: Modifiers, modifiers = true): OpenIntent {
  const middle = event.button === 1
  if (!middle && !(modifiers && (event.ctrlKey || event.metaKey))) return 'default'
  return event.shiftKey ? 'foreground' : 'background'
}

/** Opens the target in a new tab (or the open tab of that document/customer), in the background unless `foreground`. */
export function openInNewTab(target: AppTarget, options: { title?: string; foreground?: boolean } = {}): string {
  return workspaceStore.getState().openTab(target, { title: options.title, background: !options.foreground })
}

/** Default action of a link: open (or focus) the target's tab. */
export const openTarget = (target: AppTarget, title?: string) => workspaceStore.getState().openTab(target, { title })

export interface LinkOptions {
  /** Tab title until the content is loaded (e.g. „Angebot 2026-018 · Berger“). */
  title?: string
  /** Normal click; default: open/focus the target's tab. */
  onClick?: (event: MouseEvent<HTMLElement>) => void
  /** Ctrl/⌘ click opens a new tab as well (default). Off where Ctrl/⌘ click selects several rows. */
  modifiers?: boolean
}

export interface LinkHandlers {
  onClick: (event: MouseEvent<HTMLElement>) => void
  onAuxClick: (event: MouseEvent<HTMLElement>) => void
  onMouseDown: (event: MouseEvent<HTMLElement>) => void
}

/**
 * Event handlers for anything that opens a target (button, table row, list item): spread them onto the element.
 * `target` may be a function (evaluated on click).
 */
export function linkHandlers(target: AppTarget | (() => AppTarget), options: LinkOptions = {}): LinkHandlers {
  const resolve = () => (typeof target === 'function' ? target() : target)
  const openNew = (intent: OpenIntent) => openInNewTab(resolve(), { title: options.title, foreground: intent === 'foreground' })
  return {
    onClick: (event) => {
      const intent = openIntent(event, options.modifiers ?? true)
      if (intent !== 'default') {
        event.preventDefault()
        event.stopPropagation()
        openNew(intent)
      } else if (options.onClick) options.onClick(event)
      else openTarget(resolve(), options.title)
    },
    onAuxClick: (event) => {
      if (event.button !== 1) return
      event.preventDefault()
      event.stopPropagation()
      openNew(openIntent(event))
    },
    // The middle button would start the browser's auto-scroll (and on Linux paste the selection).
    onMouseDown: (event) => {
      if (event.button === 1) event.preventDefault()
    },
  }
}

/**
 * A row that opens the target on double click (a single click selects it): a middle click opens it in a background tab.
 */
export function rowLink(target: AppTarget, title?: string) {
  const { onAuxClick, onMouseDown } = linkHandlers(target, { title, modifiers: false })
  return { onDoubleClick: () => void openTarget(target, title), onAuxClick, onMouseDown }
}

/** Ctrl/⌘ Enter on a focused row: new tab in the background (Shift: in front). Returns whether it handled the key. */
export function openOnKey(event: KeyboardEvent, target: AppTarget, title?: string): boolean {
  if (event.key !== 'Enter' || !(event.ctrlKey || event.metaKey)) return false
  event.preventDefault()
  openInNewTab(target, { title, foreground: event.shiftKey })
  return true
}

type WorkspaceLinkProps = Omit<ButtonHTMLAttributes<HTMLButtonElement>, 'onClick' | 'onAuxClick' | 'target' | 'title'> &
  LinkOptions & {
    target: AppTarget
    /** Tooltip (`title` is the tab title). */
    tooltip?: string
  }

/** A button that opens a workspace target – middle click / Ctrl/⌘ click open it in a background tab. */
export function WorkspaceLink({ target, title, onClick, modifiers, tooltip, onMouseDown, ...props }: WorkspaceLinkProps) {
  const handlers = linkHandlers(target, { title, onClick, modifiers })
  return (
    <button
      type="button"
      title={tooltip}
      {...props}
      onClick={handlers.onClick}
      onAuxClick={handlers.onAuxClick}
      onMouseDown={(e) => {
        handlers.onMouseDown(e)
        onMouseDown?.(e)
      }}
    />
  )
}

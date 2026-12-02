import { createContext, useContext } from 'react'
import type { AppTarget } from './targets'

export interface TabContextValue {
  tabId: string
  target: AppTarget
  /** Shown in a split pane next to another tab. */
  inSplit: boolean
}

export const TabContext = createContext<TabContextValue | null>(null)

export function useTab(): TabContextValue {
  const value = useContext(TabContext)
  if (!value) throw new Error('useTab() outside of a workspace tab')
  return value
}

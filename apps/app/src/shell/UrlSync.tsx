import { useMatches, useRouter } from '@tanstack/react-router'
import { useEffect } from 'react'
import { selectActiveTab, useWorkspace, workspaceStore } from '@/workspace/store'
import { locationToTarget, sameTarget, targetKey, targetToLocation } from '@/workspace/targets'

/**
 * Keeps the URL and the workspace in step: the URL shows the active tab (deep links, back/forward); opening a URL
 * opens/focuses the matching tab.
 */
export function UrlSync() {
  const router = useRouter()
  const matches = useMatches()
  const leaf = matches[matches.length - 1]
  const urlTarget = leaf
    ? locationToTarget(leaf.fullPath, leaf.params as Record<string, string>, leaf.search as Record<string, unknown>)
    : null
  const urlKey = urlTarget ? JSON.stringify(urlTarget) : ''
  const activeTarget = useWorkspace((s) => selectActiveTab(s).target)

  // URL → workspace (typed URL, back button, deep link)
  useEffect(() => {
    if (!urlTarget) return
    const state = workspaceStore.getState()
    const active = selectActiveTab(state)
    if (sameTarget(active.target, urlTarget)) return
    if (targetKey(active.target) === targetKey(urlTarget)) state.updateTarget(active.id, urlTarget)
    else state.openTab(urlTarget)
    // eslint-disable-next-line react-hooks/exhaustive-deps -- urlKey is the serialized urlTarget
  }, [urlKey])

  // workspace → URL. Reads the live state (not the rendered value): on the first render the opened URL wins over the
  // restored workspace, and StrictMode's second effect run must not navigate back to a stale target.
  useEffect(() => {
    const live = selectActiveTab(workspaceStore.getState()).target
    const current = urlKey ? (JSON.parse(urlKey) as typeof urlTarget) : null
    if (current && sameTarget(current, live)) return
    const samePage = current !== null && targetKey(current) === targetKey(live)
    void router.navigate({ ...(targetToLocation(live) as object), replace: samePage } as never)
    // eslint-disable-next-line react-hooks/exhaustive-deps -- only when the active tab's target changes
  }, [activeTarget])

  return null
}

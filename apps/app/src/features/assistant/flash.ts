// Highlights what the assistant just changed, where it happens: rows, fields, sections get `data-flash` (CSS: brand-soft
// background fading out, small „vom Assistenten“ marker) for a few seconds. The elements may render only after the
// change (a new row, a freshly opened tab), so it retries briefly. The attribute is not managed by React and survives
// re-renders of the element.
const DURATION_MS = 4500
const RETRY_MS = 100
const RETRIES = 30

export function flash(selectors: string[], root: ParentNode = document): void {
  if (selectors.length === 0 || typeof document === 'undefined') return
  const done = new Set<Element>()
  let tries = 0
  const run = () => {
    let missing = false
    for (const selector of selectors) {
      let found: Element[]
      try {
        found = [...root.querySelectorAll(selector)]
      } catch {
        continue // invalid selector: nothing to highlight
      }
      if (found.length === 0) missing = true
      for (const el of found) {
        if (done.has(el)) continue
        done.add(el)
        el.setAttribute('data-flash', '')
        setTimeout(() => el.removeAttribute('data-flash'), DURATION_MS)
      }
    }
    if (missing && ++tries < RETRIES) setTimeout(run, RETRY_MS)
  }
  setTimeout(run, 0)
}

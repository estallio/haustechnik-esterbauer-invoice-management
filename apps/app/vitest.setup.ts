import '@testing-library/jest-dom/vitest'
import { cleanup } from '@testing-library/react'
import { afterEach } from 'vitest'

// jsdom has no scrolling (TanStack Router calls it on navigation).
window.scrollTo = () => {}
// jsdom has no ResizeObserver (Radix tooltips/popovers measure their size with it).
globalThis.ResizeObserver ??= class {
  observe() {}
  unobserve() {}
  disconnect() {}
}

afterEach(() => {
  cleanup()
  try {
    localStorage.clear()
  } catch {
    // storage unavailable
  }
})

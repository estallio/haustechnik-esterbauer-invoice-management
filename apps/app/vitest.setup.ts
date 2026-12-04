import '@testing-library/jest-dom/vitest'
import { cleanup } from '@testing-library/react'
import { afterEach } from 'vitest'
import { setChatStore } from './src/features/assistant/history'

// Stored assistant chats: off by default (tests that need them set an in-memory store).
setChatStore(null)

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
  setChatStore(null)
  try {
    localStorage.clear()
  } catch {
    // storage unavailable
  }
})

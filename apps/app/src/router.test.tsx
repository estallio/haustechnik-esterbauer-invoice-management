import { RouterProvider, createMemoryHistory, createRootRoute, createRouter } from '@tanstack/react-router'
import { render, screen } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { ApiError } from '@/api/client'
import { RouteError } from './router'

function renderFailing(error: Error) {
  vi.spyOn(console, 'error').mockImplementation(() => {})
  vi.spyOn(console, 'warn').mockImplementation(() => {})
  const root = createRootRoute({
    component: () => {
      throw error
    },
    errorComponent: RouteError,
  })
  const router = createRouter({ routeTree: root, history: createMemoryHistory() })
  render(<RouterProvider router={router as never} />)
}

afterEach(() => vi.restoreAllMocks())

describe('RouteError', () => {
  it('an error in the app is not reported as a network problem', async () => {
    renderFailing(new RangeError('Ungültiges Datum: 206-03-12'))
    expect(await screen.findByText('Die Seite konnte nicht geladen werden')).toBeInTheDocument()
    expect(screen.queryByText('Server nicht erreichbar')).toBeNull()
  })

  it('an unreachable server is', async () => {
    renderFailing(new ApiError(0, { error: 'network_error', message: 'offline' }))
    expect(await screen.findByText('Server nicht erreichbar')).toBeInTheDocument()
  })
})

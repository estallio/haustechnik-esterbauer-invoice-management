import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { RouterProvider, createMemoryHistory } from '@tanstack/react-router'
import { render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { createAppRouter } from '@/router'

const json = (status: number, body: unknown) =>
  new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } })

function setup() {
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  const router = createAppRouter(queryClient, createMemoryHistory({ initialEntries: ['/belege'] }))
  render(
    <QueryClientProvider client={queryClient}>
      <RouterProvider router={router} />
    </QueryClientProvider>,
  )
  return { router }
}

describe('LoginPage', () => {
  afterEach(() => vi.unstubAllGlobals())

  it('redirects to the login without a session and shows a German error for wrong credentials', async () => {
    const fetchMock = vi.fn(async (input: RequestInfo | URL, _init?: RequestInit) => {
      const url = String(input)
      if (url.startsWith('/api/auth/get-session')) return json(200, null)
      if (url.startsWith('/api/auth/sign-in/email'))
        return json(401, { code: 'INVALID_EMAIL_OR_PASSWORD', message: 'Invalid email or password' })
      return json(404, { error: 'not_found', message: 'Nicht gefunden' })
    })
    vi.stubGlobal('fetch', fetchMock)
    const { router } = setup()

    expect(await screen.findByRole('heading', { name: 'Anmelden' })).toBeInTheDocument()
    expect(router.state.location.pathname).toBe('/login')
    expect(router.state.location.search).toEqual({ redirect: '/belege' })

    const user = userEvent.setup()
    await user.type(screen.getByLabelText('E-Mail'), 'dev@example.at')
    await user.type(screen.getByLabelText('Passwort'), 'falsch-falsch')
    await user.click(screen.getByRole('button', { name: 'Anmelden' }))

    expect(await screen.findByRole('alert')).toHaveTextContent('E-Mail oder Passwort ist falsch.')
    const signIn = fetchMock.mock.calls.find(([url]) => String(url).startsWith('/api/auth/sign-in/email'))
    expect(JSON.parse(String((signIn?.[1] as RequestInit).body))).toEqual({
      email: 'dev@example.at',
      password: 'falsch-falsch',
      rememberMe: true,
    })
  })
})

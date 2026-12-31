import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { RouterProvider, createMemoryHistory } from '@tanstack/react-router'
import { render, screen, waitFor } from '@testing-library/react'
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

  /** Fake Better Auth: the code 246810 is right. */
  function server(send: () => Response = () => json(200, { success: true })) {
    let signedIn = false
    const posts: { path: string; body: unknown }[] = []
    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
        const path = String(input)
        if (path.startsWith('/api/auth/get-session')) return json(200, signedIn ? { user: { id: 'u1' } } : null)
        if (path.startsWith('/api/me')) return json(200, { id: 'u1', email: 'dev@example.at', name: 'Dev', role: 'admin', authMethod: 'session' })
        if (init?.method === 'POST') {
          const body = JSON.parse(String(init.body)) as { otp?: string }
          posts.push({ path, body })
          if (path === '/api/auth/email-otp/send-verification-otp') return send()
          if (path === '/api/auth/sign-in/email-otp') {
            if (body.otp !== '246810') return json(400, { code: 'INVALID_OTP', message: 'Invalid OTP' })
            signedIn = true
            return json(200, { token: 't' })
          }
        }
        return json(404, { error: 'not_found', message: 'Nicht gefunden' })
      }),
    )
    return posts
  }

  it('redirects to the login, sends a code and signs in as soon as the 6 digits are there', async () => {
    const posts = server()
    const { router } = setup()
    expect(await screen.findByRole('heading', { name: 'Anmelden' })).toBeInTheDocument()
    expect(router.state.location.pathname).toBe('/login')
    expect(router.state.location.search).toEqual({ redirect: '/belege' })

    const user = userEvent.setup()
    await user.type(screen.getByLabelText('E-Mail'), 'dev@example.at{Enter}')
    const code = await screen.findByLabelText('Code')
    expect(screen.getByRole('status')).toHaveTextContent('Falls dev@example.at ein Zugang ist')
    expect(screen.getByRole('button', { name: /Neuer Code in \d+ s/ })).toBeDisabled()

    // Wrong code: German message, empty field for the next try, nothing sent again.
    await user.type(code, '111111')
    expect(await screen.findByRole('alert')).toHaveTextContent('Der Code stimmt nicht.')
    expect(code).toHaveValue('')

    // Pasted with a space, without pressing „Anmelden“.
    await user.click(code)
    await user.paste('246 810')
    await waitFor(() => expect(router.state.location.pathname).toBe('/belege'))
    expect(posts).toEqual([
      { path: '/api/auth/email-otp/send-verification-otp', body: { email: 'dev@example.at', type: 'sign-in' } },
      { path: '/api/auth/sign-in/email-otp', body: { email: 'dev@example.at', otp: '111111' } },
      { path: '/api/auth/sign-in/email-otp', body: { email: 'dev@example.at', otp: '246810' } },
    ])
  })

  it('a code from the administrator works without sending one; the address can be changed', async () => {
    const posts = server()
    setup()
    const user = userEvent.setup()
    await user.type(await screen.findByLabelText('E-Mail'), 'dev@example.at')
    await user.click(screen.getByRole('button', { name: 'Ich habe schon einen Code' }))
    expect(await screen.findByLabelText('Code')).toBeInTheDocument()
    expect(posts).toEqual([])
    await user.click(screen.getByRole('button', { name: 'Andere E-Mail' }))
    expect(await screen.findByLabelText('E-Mail')).toHaveValue('dev@example.at')
    expect(posts).toEqual([])
  })

  it('says why no code could be sent', async () => {
    server(() => json(503, { code: 'MAIL_NOT_CONFIGURED', message: 'x' }))
    setup()
    const user = userEvent.setup()
    await user.type(await screen.findByLabelText('E-Mail'), 'dev@example.at{Enter}')
    expect(await screen.findByRole('alert')).toHaveTextContent('Der E-Mail-Versand ist auf dem Server nicht eingerichtet.')
    expect(screen.getByLabelText('E-Mail')).toBeInTheDocument()
  })
})

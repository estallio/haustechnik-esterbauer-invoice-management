// Authentication: the agent server has no users of its own. It forwards the caller's credentials (session cookie or
// bearer token, or API key) to the API: `GET /api/me` proves who it is, and the same credentials go to `/mcp`, so the
// API's own rules (agent rules, permissions) apply to everything the assistant does.
export interface AgentUser {
  id: string
  name: string
  email: string
  role: 'admin' | 'user'
}

/** Headers forwarded to the API (nothing else from the browser request is passed on). */
export function forwardedAuthHeaders(headers: Headers): Record<string, string> {
  const out: Record<string, string> = {}
  for (const name of ['cookie', 'authorization', 'x-api-key']) {
    const value = headers.get(name)
    if (value) out[name] = value
  }
  return out
}

export class AuthError extends Error {
  readonly status: number
  constructor(status: number, message: string) {
    super(message)
    this.name = 'AuthError'
    this.status = status
  }
}

export async function authenticate(apiUrl: string, headers: Headers, fetchImpl: typeof fetch = fetch): Promise<{ user: AgentUser; forward: Record<string, string> }> {
  const forward = forwardedAuthHeaders(headers)
  if (Object.keys(forward).length === 0) throw new AuthError(401, 'Nicht angemeldet.')
  let response: Response
  try {
    response = await fetchImpl(`${apiUrl}/api/me`, { headers: { ...forward, accept: 'application/json' }, signal: AbortSignal.timeout(10_000) })
  } catch {
    throw new AuthError(502, 'Die API ist nicht erreichbar.')
  }
  if (response.status === 401 || response.status === 403) throw new AuthError(401, 'Nicht angemeldet.')
  if (!response.ok) throw new AuthError(502, 'Die API hat die Anmeldung nicht bestätigt.')
  const me = (await response.json().catch(() => null)) as Partial<AgentUser> | null
  if (!me || typeof me.id !== 'string') throw new AuthError(502, 'Unerwartete Antwort der API.')
  return { user: { id: me.id, name: me.name ?? '', email: me.email ?? '', role: me.role === 'admin' ? 'admin' : 'user' }, forward }
}

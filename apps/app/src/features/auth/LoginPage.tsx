// U-Login: e-mail + password (Better Auth). There is no sign-up – users are created by the administrator (CLI).
import { useNavigate, useSearch } from '@tanstack/react-router'
import { useState } from 'react'
import type { FormEvent } from 'react'
import { isApiError } from '@/api/client'
import { useSignIn } from '@/api/queries'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Checkbox } from '@/components/ui/checkbox'

function loginError(error: unknown): string {
  if (isApiError(error)) {
    if (error.status === 401 || error.code === 'INVALID_EMAIL_OR_PASSWORD') return 'E-Mail oder Passwort ist falsch.'
    if (error.status === 429) return 'Zu viele Versuche – bitte kurz warten.'
    if (error.status === 0) return error.message
    return `Anmeldung fehlgeschlagen: ${error.message}`
  }
  return 'Anmeldung fehlgeschlagen.'
}

/** Only same-app paths are followed after the login (no open redirect). */
function safeRedirect(target: string | undefined): string {
  return target && target.startsWith('/') && !target.startsWith('//') && !target.startsWith('/login') ? target : '/'
}

export function LoginPage() {
  const search = useSearch({ from: '/login' })
  const navigate = useNavigate()
  const signIn = useSignIn()
  const [email, setEmail] = useState('')
  const [password, setPassword] = useState('')
  const [remember, setRemember] = useState(true)

  const submit = (e: FormEvent) => {
    e.preventDefault()
    signIn.mutate(
      { email: email.trim(), password, rememberMe: remember },
      { onSuccess: () => void navigate({ href: safeRedirect(search.redirect), replace: true }) },
    )
  }

  return (
    <div className="flex h-full min-h-0 bg-white">
      <section className="flex flex-[1_1_50%] flex-col items-center justify-center p-8" aria-label="Anmelden">
        <form className="flex w-[380px] max-w-full flex-col gap-4" onSubmit={submit} noValidate>
          <div className="mb-2 flex items-center gap-2.5">
            <span className="mark size-[34px]! text-[18px]!" aria-hidden="true">
              E
            </span>
            <span className="font-heading text-[17px] font-semibold">Haustechnik Esterbauer</span>
          </div>
          <div>
            <h1 className="h m-0 text-2xl">Anmelden</h1>
            <div className="mt-1 text-ink-3">Angebote und Rechnungen</div>
          </div>
          <div className="fld">
            <label className="lbl" htmlFor="login-email">
              E-Mail
            </label>
            <Input
              id="login-email"
              type="email"
              autoComplete="username"
              required
              value={email}
              onChange={(e) => setEmail(e.target.value)}
              className="h-[38px]"
              autoFocus
            />
          </div>
          <div className="fld">
            <label className="lbl" htmlFor="login-password">
              Passwort
            </label>
            <Input
              id="login-password"
              type="password"
              autoComplete="current-password"
              required
              value={password}
              onChange={(e) => setPassword(e.target.value)}
              className="h-[38px]"
              aria-invalid={signIn.isError}
            />
          </div>
          <label className="flex items-center gap-2 text-[12.5px]">
            <Checkbox checked={remember} onCheckedChange={(v) => setRemember(v === true)} />
            Angemeldet bleiben (30 Tage)
          </label>
          {signIn.isError && (
            <div role="alert" className="rounded-md bg-danger-soft px-3 py-2 text-[12.5px] text-danger">
              {loginError(signIn.error)}
            </div>
          )}
          <Button type="submit" variant="primary" size="lg" disabled={signIn.isPending || !email || !password}>
            {signIn.isPending ? 'Anmelden …' : 'Anmelden'}
          </Button>
          <div className="say">Kein Zugang? Benutzer legt der Administrator an.</div>
        </form>
      </section>
      <section
        className="flex flex-[1_1_50%] flex-col justify-center gap-[18px] border-l border-line bg-brand-softer px-16 py-12 max-[1100px]:hidden"
        aria-label="Neu in dieser Version"
      >
        <div className="sec tracking-[.04em]">NEU IN VERSION 2</div>
        <div className="h max-w-[460px] text-[26px] leading-[1.25]">Alles wie gewohnt – nur übersichtlicher.</div>
        <div className="flex max-w-[460px] flex-col gap-3">
          <div className="flex gap-2.5">
            <span className="kb h-5">Strg K</span>
            <span>Jeden Beleg, Kunden oder Befehl finden</span>
          </div>
          <div className="flex gap-2.5">
            <span className="tag br">Tabs</span>
            <span>Mehrere Belege und Kunden offen, zwei nebeneinander vergleichen</span>
          </div>
          <div className="flex gap-2.5">
            <span className="tag br">Rabatt</span>
            <span>Rabatte auf Positionen und auf das ganze Angebot</span>
          </div>
          <div className="flex gap-2.5">
            <span className="tag br">Assistent</span>
            <span>Fragen stellen, Material suchen lassen</span>
          </div>
        </div>
      </section>
    </div>
  )
}

// U-Login: e-mail address → 6-digit code from the e-mail (Better Auth). No passwords and no sign-up – users are created by
// the administrator (CLI). A session lasts 30 days and is extended while the app is used.
import { useNavigate, useSearch } from '@tanstack/react-router'
import { useEffect, useRef, useState } from 'react'
import type { FormEvent } from 'react'
import { isApiError } from '@/api/client'
import { useRequestLoginCode, useSignIn } from '@/api/queries'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'

const CODE_LENGTH = 6
/** Pause before another code can be requested. */
const RESEND_SECONDS = 30

const MESSAGES: Record<string, string> = {
  INVALID_OTP: 'Der Code stimmt nicht.',
  OTP_EXPIRED: 'Der Code ist abgelaufen. Bitte einen neuen anfordern.',
  TOO_MANY_ATTEMPTS: 'Zu viele falsche Versuche. Bitte einen neuen Code anfordern.',
  INVALID_EMAIL: 'Diese E-Mail-Adresse ist ungültig.',
  TOO_MANY_CODES: 'Zu viele Codes angefordert. Bitte in einer Stunde noch einmal versuchen.',
  MAIL_NOT_CONFIGURED: 'Der E-Mail-Versand ist auf dem Server nicht eingerichtet. Einen Code kann der Administrator am Server erzeugen.',
}

function loginError(error: unknown): string {
  if (!isApiError(error)) return 'Anmeldung fehlgeschlagen.'
  if (MESSAGES[error.code]) return MESSAGES[error.code]!
  if (error.status === 429) return 'Zu viele Versuche – bitte kurz warten.'
  if (error.status === 0) return error.message
  return `Anmeldung fehlgeschlagen: ${error.message}`
}

/** Only same-app paths are followed after the login (no open redirect). */
function safeRedirect(target: string | undefined): string {
  return target && target.startsWith('/') && !target.startsWith('//') && !target.startsWith('/login') ? target : '/'
}

export function LoginPage() {
  const search = useSearch({ from: '/login' })
  const navigate = useNavigate()
  const requestCode = useRequestLoginCode()
  const signIn = useSignIn()
  const [email, setEmail] = useState('')
  const [code, setCode] = useState('')
  const [step, setStep] = useState<'email' | 'code'>('email')
  /** A code was sent (not: „Ich habe schon einen Code“). */
  const [sent, setSent] = useState(false)
  const [wait, setWait] = useState(0)
  const codeRef = useRef<HTMLInputElement>(null)
  const address = email.trim()
  const error = step === 'email' || requestCode.isError ? requestCode.error : signIn.error

  useEffect(() => {
    if (wait <= 0) return
    const timer = setTimeout(() => setWait(wait - 1), 1000)
    return () => clearTimeout(timer)
  }, [wait])

  const toCode = (wasSent: boolean) => {
    setCode('')
    setSent(wasSent)
    setStep('code')
    requestAnimationFrame(() => codeRef.current?.focus())
  }

  const send = () => {
    signIn.reset()
    requestCode.mutate(address, {
      onSuccess: () => {
        setWait(RESEND_SECONDS)
        toCode(true)
      },
    })
  }

  const enter = (otp: string) => {
    if (signIn.isPending) return
    requestCode.reset()
    signIn.mutate(
      { email: address, otp },
      {
        onSuccess: () => void navigate({ href: safeRedirect(search.redirect), replace: true }),
        onError: () => {
          setCode('')
          requestAnimationFrame(() => codeRef.current?.focus())
        },
      },
    )
  }

  const changeCode = (value: string) => {
    const digits = value.replace(/\D/g, '').slice(0, CODE_LENGTH)
    setCode(digits)
    if (digits.length === CODE_LENGTH && digits !== code) enter(digits)
  }

  const back = () => {
    requestCode.reset()
    signIn.reset()
    setStep('email')
  }

  const submit = (e: FormEvent) => {
    e.preventDefault()
    if (step === 'email') send()
    else if (code.length === CODE_LENGTH) enter(code)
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
            <h1 className="h m-0 text-2xl">{step === 'email' ? 'Anmelden' : 'Code eingeben'}</h1>
            <div className="mt-1 text-ink-3" role={step === 'code' ? 'status' : undefined}>
              {step === 'email'
                ? 'Angebote und Rechnungen'
                : sent
                  ? `Falls ${address} ein Zugang ist, kommt gleich eine E-Mail mit einem 6-stelligen Code. Er gilt 10 Minuten.`
                  : `6-stelliger Code für ${address}`}
            </div>
          </div>
          {step === 'email' ? (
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
          ) : (
            <div className="fld">
              <label className="lbl" htmlFor="login-code">
                Code
              </label>
              <Input
                ref={codeRef}
                id="login-code"
                inputMode="numeric"
                autoComplete="one-time-code"
                required
                value={code}
                onChange={(e) => changeCode(e.target.value)}
                className="h-[46px] text-center text-[22px] tracking-[.35em] tabular-nums"
                aria-invalid={signIn.isError}
                readOnly={signIn.isPending}
              />
            </div>
          )}
          {error && (
            <div role="alert" className="rounded-md bg-danger-soft px-3 py-2 text-[12.5px] text-danger">
              {loginError(error)}
            </div>
          )}
          {step === 'email' ? (
            <>
              <Button type="submit" variant="primary" size="lg" disabled={requestCode.isPending || !address}>
                {requestCode.isPending ? 'Wird gesendet …' : 'Code senden'}
              </Button>
              <Button type="button" variant="ghost" size="sm" className="self-center" disabled={!address} onClick={() => toCode(false)}>
                Ich habe schon einen Code
              </Button>
              <div className="say">Kein Zugang? Benutzer legt der Administrator an.</div>
            </>
          ) : (
            <>
              <Button type="submit" variant="primary" size="lg" disabled={signIn.isPending || code.length !== CODE_LENGTH}>
                {signIn.isPending ? 'Anmelden …' : 'Anmelden'}
              </Button>
              <div className="flex justify-between">
                <Button type="button" variant="ghost" size="sm" onClick={back}>
                  Andere E-Mail
                </Button>
                <Button type="button" variant="ghost" size="sm" disabled={wait > 0 || requestCode.isPending} onClick={send}>
                  {wait > 0 ? `Neuer Code in ${wait} s` : 'Neuen Code senden'}
                </Button>
              </div>
              {sent && <div className="say">Nichts angekommen? Bitte auch im Spam-Ordner nachsehen.</div>}
            </>
          )}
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

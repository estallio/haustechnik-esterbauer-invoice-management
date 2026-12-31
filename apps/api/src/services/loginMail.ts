// Sends the sign-in codes by e-mail (SMTP). Without SMTP settings nobody can request a code by e-mail; the CLI
// `user:code` still issues one on the server.
import { createTransport } from 'nodemailer'
import type { Env } from '../env.ts'

export type SendLoginCode = (email: string, code: string) => Promise<void>

/** Lifetime of a sign-in code. */
export const LOGIN_CODE_MINUTES = 10

export type SmtpConfig = Pick<Env, 'SMTP_HOST' | 'SMTP_PORT' | 'SMTP_USER' | 'SMTP_PASSWORD' | 'SMTP_FROM' | 'BETTER_AUTH_URL'>

const isLoopback = (host: string) => ['localhost', '127.0.0.1', '::1'].includes(host)

export function loginCodeMail(code: string, appUrl: string): { subject: string; text: string } {
  return {
    subject: `Anmeldecode: ${code}`,
    text: [
      `Der Code für die Anmeldung bei ${new URL(appUrl).host} lautet:`,
      '',
      code,
      '',
      `Er gilt ${LOGIN_CODE_MINUTES} Minuten und nur einmal.`,
      'Den Code niemandem weitergeben. Wurde keine Anmeldung gestartet, kann diese E-Mail ignoriert werden.',
    ].join('\n'),
  }
}

/** `null` without SMTP settings. */
export function createLoginMailer(config: SmtpConfig): SendLoginCode | null {
  const { SMTP_HOST: host, SMTP_PORT: port, SMTP_USER: user, SMTP_PASSWORD: pass, SMTP_FROM: from } = config
  if (!host || !from) return null
  const transport = createTransport({
    host,
    port,
    secure: port === 465,
    // The code and the SMTP password never go out unencrypted.
    requireTLS: port !== 465 && !isLoopback(host),
    ...(user ? { auth: { user, pass: pass ?? '' } } : {}),
    connectionTimeout: 15_000,
    greetingTimeout: 15_000,
    socketTimeout: 30_000,
  })
  return async (email, code) => {
    await transport.sendMail({ from, to: email, ...loginCodeMail(code, config.BETTER_AUTH_URL), headers: { 'Auto-Submitted': 'auto-generated' } })
  }
}

import { isApiError } from '@/api/client'

/** German message for any error (API errors carry one from the server). */
export function errorMessage(error: unknown): string {
  if (isApiError(error)) {
    const issue = error.issues?.[0]
    return issue && !error.message.includes(issue.message) ? `${error.message} ${issue.message}` : error.message
  }
  if (error instanceof Error && error.name === 'AbortError') return 'Abgebrochen.'
  return 'Unerwarteter Fehler. Bitte noch einmal versuchen.'
}

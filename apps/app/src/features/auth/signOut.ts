// „Abmelden“: saves open documents first; the session ends only if nothing would be left behind – or the user insists.
import type { QueryClient } from '@tanstack/react-query'
import { toast } from 'sonner'
import { signOut } from '@/api/queries'
import { flushEditors } from '@/features/editor/editorStore'
import { errorMessage } from '@/lib/errors'
import { hasUnsavedForms } from '@/workspace/formDrafts'

const TOAST = 'sign-out'

/** Signs out and calls `onSignedOut`; otherwise stays signed in and says why. */
export async function signOutSafely(client: QueryClient, onSignedOut: () => unknown, force = false): Promise<void> {
  const saved = await flushEditors()
  if (!force && (!saved || hasUnsavedForms())) {
    toast.error('Nicht abgemeldet – es gibt ungespeicherte Änderungen', {
      id: TOAST,
      description: 'Bitte zuerst in den markierten Tabs (Punkt neben dem Titel) speichern.',
      duration: Infinity,
      className: 'toast-wide',
      action: { label: 'Trotzdem abmelden', onClick: () => void signOutSafely(client, onSignedOut, true) },
    })
    return
  }
  try {
    await signOut(client)
  } catch (error) {
    toast.error('Abmelden fehlgeschlagen – Sie sind weiterhin angemeldet', { id: TOAST, description: errorMessage(error) })
    return
  }
  toast.dismiss(TOAST)
  await onSignedOut()
}

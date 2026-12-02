// Client of POST /agent/transcribe (same origin, session cookie). The server answers { text } or { error, message }.
export async function transcribeAudio(audio: Blob, signal: AbortSignal, durationSeconds: number): Promise<string> {
  const form = new FormData()
  form.append('audio', audio, 'aufnahme')
  form.append('duration', durationSeconds.toFixed(1))
  let response: Response
  try {
    response = await fetch('/agent/transcribe', { method: 'POST', body: form, credentials: 'include', signal })
  } catch (error) {
    if (signal.aborted) throw error
    throw new Error('Der Assistent ist nicht erreichbar. Bitte prüfe die Verbindung.', { cause: error })
  }
  const body = (await response.json().catch(() => null)) as { text?: unknown; message?: unknown } | null
  if (!response.ok) {
    throw new Error(response.status === 401 ? 'Du bist nicht angemeldet.' : typeof body?.message === 'string' ? body.message : 'Die Spracherkennung ist fehlgeschlagen.')
  }
  return typeof body?.text === 'string' ? body.text : ''
}

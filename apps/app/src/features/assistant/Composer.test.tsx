import { act, render, renderHook, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { TooltipProvider } from '@/components/ui/tooltip'
import { Composer } from './Composer'
import { transcribeAudio } from './transcribe'
import { useTranscription } from './use-transcription'
import { FakeRecorder, installVoiceMocks } from './voiceTestKit'

afterEach(() => {
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})

function setup(transcribe = vi.fn(async () => 'Zwei Pressfitting Bögen')) {
  const onSend = vi.fn()
  const view = render(
    <TooltipProvider>
      <Composer busy={false} onSend={onSend} onStop={() => {}} transcribe={transcribe} />
    </TooltipProvider>,
  )
  return { onSend, transcribe, ...view }
}
const box = () => screen.getByRole('textbox', { name: 'Nachricht an den Assistenten' }) as HTMLTextAreaElement

describe('Composer voice input', () => {
  beforeEach(() => installVoiceMocks())

  it('click starts, click again stops; the transcript is inserted and not sent', async () => {
    const user = userEvent.setup()
    const { onSend, transcribe } = setup()
    await user.click(screen.getByRole('button', { name: 'Spracheingabe starten' }))
    const stop = await screen.findByRole('button', { name: 'Aufnahme beenden' })
    expect(screen.getByRole('timer')).toHaveTextContent('0:00')
    await user.click(stop)
    await waitFor(() => expect(box()).toHaveValue('Zwei Pressfitting Bögen'))
    expect(transcribe).toHaveBeenCalledTimes(1)
    const [blob, , seconds] = transcribe.mock.calls[0] as unknown as [Blob, AbortSignal, number]
    expect(blob.type).toBe('audio/webm;codecs=opus')
    expect(seconds).toBeGreaterThanOrEqual(0)
    expect(onSend).not.toHaveBeenCalled()
    expect(screen.getByRole('button', { name: 'Nachricht senden' })).toBeEnabled()
  })

  it('appends to an existing draft', async () => {
    const user = userEvent.setup()
    setup()
    await user.type(box(), 'Bitte')
    await user.click(screen.getByRole('button', { name: 'Spracheingabe starten' }))
    await user.click(await screen.findByRole('button', { name: 'Aufnahme beenden' }))
    await waitFor(() => expect(box()).toHaveValue('Bitte Zwei Pressfitting Bögen'))
  })

  it('shows "Transkribiere …" while waiting', async () => {
    const user = userEvent.setup()
    let resolve!: (text: string) => void
    setup(vi.fn(() => new Promise<string>((r) => (resolve = r))))
    await user.click(screen.getByRole('button', { name: 'Spracheingabe starten' }))
    await user.click(await screen.findByRole('button', { name: 'Aufnahme beenden' }))
    expect(await screen.findByRole('status')).toHaveTextContent('Transkribiere …')
    await act(async () => resolve('fertig'))
    await waitFor(() => expect(box()).toHaveValue('fertig'))
    expect(screen.queryByRole('status')).toBeNull()
  })

  it('Enter in the textarea ends the recording instead of sending', async () => {
    const user = userEvent.setup()
    const { onSend } = setup()
    await user.click(screen.getByRole('button', { name: 'Spracheingabe starten' }))
    await screen.findByRole('timer')
    await user.type(box(), 'Hallo{Enter}')
    await waitFor(() => expect(box()).toHaveValue('Hallo Zwei Pressfitting Bögen'))
    expect(onSend).not.toHaveBeenCalled()
  })

  it('Escape cancels the recording: no request, back to idle', async () => {
    const user = userEvent.setup()
    const { transcribe } = setup()
    await user.click(screen.getByRole('button', { name: 'Spracheingabe starten' }))
    await screen.findByRole('timer')
    await user.keyboard('{Escape}')
    expect(await screen.findByRole('button', { name: 'Spracheingabe starten' })).toBeInTheDocument()
    expect(transcribe).not.toHaveBeenCalled()
    expect(box()).toHaveValue('')
  })

  it('sends right away when "automatisch senden" is on (and remembers the choice)', async () => {
    const user = userEvent.setup()
    const { onSend } = setup()
    await user.click(screen.getByRole('checkbox', { name: /automatisch senden/i }))
    await user.click(screen.getByRole('button', { name: 'Spracheingabe starten' }))
    await user.click(await screen.findByRole('button', { name: 'Aufnahme beenden' }))
    await waitFor(() => expect(onSend).toHaveBeenCalledWith('Zwei Pressfitting Bögen'))
    expect(box()).toHaveValue('')
    expect(localStorage.getItem('hte.assistant.autoSend')).toBe('1')
  })

  it('hold Ctrl+Space records, release stops', async () => {
    const user = userEvent.setup()
    setup()
    await user.keyboard('{Control>}[Space>]')
    await screen.findByRole('timer')
    await user.keyboard('[/Space]{/Control}')
    await waitFor(() => expect(box()).toHaveValue('Zwei Pressfitting Bögen'))
  })

  it('shows a German hint when the microphone is blocked', async () => {
    installVoiceMocks({ getUserMedia: () => Promise.reject(new DOMException('no', 'NotAllowedError')) })
    const user = userEvent.setup()
    setup()
    await user.click(screen.getByRole('button', { name: 'Spracheingabe starten' }))
    expect(await screen.findByRole('alert')).toHaveTextContent('Zugriff auf das Mikrofon ist blockiert')
    expect(screen.getByRole('button', { name: 'Spracheingabe starten' })).toBeEnabled()
  })

  it('shows the server message when transcription fails and keeps the draft', async () => {
    const user = userEvent.setup()
    setup(vi.fn(async () => Promise.reject(new Error('Die Spracherkennung ist gerade nicht erreichbar.'))))
    await user.type(box(), 'Entwurf')
    await user.click(screen.getByRole('button', { name: 'Spracheingabe starten' }))
    await user.click(await screen.findByRole('button', { name: 'Aufnahme beenden' }))
    expect(await screen.findByRole('alert')).toHaveTextContent('Die Spracherkennung ist gerade nicht erreichbar.')
    expect(box()).toHaveValue('Entwurf')
  })
})

describe('useTranscription', () => {
  beforeEach(() => installVoiceMocks())

  it('picks WebM/Opus when available, MP4 for Safari-like browsers', async () => {
    const run = async () => {
      const { result } = renderHook(() => useTranscription(async () => 'x', () => {}))
      await act(async () => result.current.start())
      await waitFor(() => expect(result.current.status).toBe('recording'))
      return FakeRecorder.instances.at(-1)!.options?.mimeType
    }
    expect(await run()).toBe('audio/webm;codecs=opus')
    FakeRecorder.supported = ['audio/mp4']
    expect(await run()).toBe('audio/mp4')
  })

  it('reports "unsupported" without MediaRecorder', async () => {
    vi.stubGlobal('MediaRecorder', undefined)
    const { result } = renderHook(() => useTranscription(async () => 'x', () => {}))
    await act(async () => result.current.start())
    expect(result.current.error).toBe('unsupported')
  })

  it('releases the microphone after stop', async () => {
    const mocks = installVoiceMocks()
    const { result } = renderHook(() => useTranscription(async () => 'x', () => {}))
    await act(async () => result.current.start())
    await waitFor(() => expect(result.current.status).toBe('recording'))
    await act(async () => result.current.stop())
    await waitFor(() => expect(mocks.track.stop).toHaveBeenCalled())
  })
})

describe('transcribeAudio', () => {
  it('posts multipart audio with the cookie and returns the text', async () => {
    const fetchMock = vi.fn(async (_url: string, _init: RequestInit) => Response.json({ text: 'Hallo' }))
    vi.stubGlobal('fetch', fetchMock)
    const text = await transcribeAudio(new Blob(['a'], { type: 'audio/webm' }), new AbortController().signal, 3.2)
    expect(text).toBe('Hallo')
    const [url, init] = fetchMock.mock.calls[0]!
    expect(url).toBe('/agent/transcribe')
    expect(init.credentials).toBe('include')
    expect((init.body as FormData).get('duration')).toBe('3.2')
    expect((init.body as FormData).get('audio')).toBeInstanceOf(File)
  })

  it('throws the server message', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => Response.json({ message: 'Die Aufnahme ist zu lang (höchstens 2 Minuten).' }, { status: 413 })))
    await expect(transcribeAudio(new Blob(['a']), new AbortController().signal, 1)).rejects.toThrow('zu lang')
  })
})

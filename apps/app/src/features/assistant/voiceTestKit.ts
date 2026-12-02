// Test doubles for voice input: MediaRecorder, getUserMedia, AudioContext (jsdom has none of them).
import { vi } from 'vitest'

export class FakeRecorder {
  static instances: FakeRecorder[] = []
  static supported = ['audio/webm;codecs=opus', 'audio/webm', 'audio/mp4']
  static isTypeSupported = (type: string) => FakeRecorder.supported.includes(type)
  state: 'inactive' | 'recording' = 'inactive'
  mimeType: string
  options: MediaRecorderOptions | undefined
  ondataavailable: ((event: { data: Blob }) => void) | null = null
  onstop: (() => void) | null = null
  constructor(_stream: MediaStream, options?: MediaRecorderOptions) {
    this.options = options
    this.mimeType = options?.mimeType ?? ''
    FakeRecorder.instances.push(this)
  }
  start() {
    this.state = 'recording'
  }
  stop() {
    if (this.state === 'inactive') return
    this.state = 'inactive'
    this.ondataavailable?.({ data: new Blob(['audio-bytes']) })
    this.onstop?.()
  }
}

export function installVoiceMocks(options: { getUserMedia?: () => Promise<MediaStream> } = {}) {
  FakeRecorder.instances = []
  FakeRecorder.supported = ['audio/webm;codecs=opus', 'audio/webm', 'audio/mp4']
  // Every reading of the clock is one second later: recordings count as long enough (the hook drops takes under 0.4 s).
  let now = 0
  vi.spyOn(Date, 'now').mockImplementation(() => (now += 1000))
  const track = { stop: vi.fn() }
  const stream = { getTracks: () => [track] } as unknown as MediaStream
  const getUserMedia = vi.fn(options.getUserMedia ?? (async () => stream))
  vi.stubGlobal('MediaRecorder', FakeRecorder)
  vi.stubGlobal('AudioContext', class {
    createMediaStreamSource() {
      return { connect() {} }
    }
    createAnalyser() {
      return { fftSize: 2048, getByteTimeDomainData() {} }
    }
    close() {
      return Promise.resolve()
    }
  })
  Object.defineProperty(navigator, 'mediaDevices', { value: { getUserMedia }, configurable: true })
  // The waveform draws on a canvas; jsdom has no 2d context (getContext returns null there, which the component tolerates).
  return { track, stream, getUserMedia }
}

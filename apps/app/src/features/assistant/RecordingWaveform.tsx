// Live amplitude waveform of the recording bar (port of s4e-platform RecordingWaveform): a rolling buffer of the mic's peak
// amplitude from the hook's AnalyserNode, drawn on a DPR-aware canvas and scrolled left by time (not by frame).
import { memo, useEffect, useRef } from 'react'

const BAR_WIDTH = 2
const BAR_GAP = 3
const BAR_SPACING = BAR_WIDTH + BAR_GAP
const BAR_MIN_HEIGHT = 2
const PIXELS_PER_SECOND = 48
const BUFFER_SIZE = 320
/** Amplitude above which a bar counts as voice (board: filled brand colour) instead of the quiet baseline (brand-line). */
const ACTIVE_THRESHOLD = 0.08

export const RecordingWaveform = memo(function RecordingWaveform({ analyserRef, active }: { analyserRef: React.RefObject<AnalyserNode | null>; active: boolean }) {
  const canvasRef = useRef<HTMLCanvasElement | null>(null)
  const quietRef = useRef<HTMLSpanElement | null>(null)
  const activeRef = useRef<HTMLSpanElement | null>(null)

  useEffect(() => {
    const canvas = canvasRef.current
    const ctx = canvas?.getContext('2d')
    if (!canvas || !ctx) return undefined

    const buffer = new Array<number>(BUFFER_SIZE).fill(0)
    const timeData = new Uint8Array(2048)
    let dpr = 1
    let quietColor = '#a9d3df'
    let activeColor = '#2e91ad'
    const resize = () => {
      const rect = canvas.getBoundingClientRect()
      dpr = window.devicePixelRatio || 1
      canvas.width = Math.max(1, Math.floor(rect.width * dpr))
      canvas.height = Math.max(1, Math.floor(rect.height * dpr))
      if (quietRef.current) quietColor = getComputedStyle(quietRef.current).color
      if (activeRef.current) activeColor = getComputedStyle(activeRef.current).color
    }
    resize()
    const observer = new ResizeObserver(resize)
    observer.observe(canvas)

    let raf = 0
    let pixelOffset = 0
    let smoothed = 0
    let last = 0
    const draw = (now: number) => {
      // Time-based scrolling; capped after a pause (inactive tab) so no burst of bars appears.
      const dt = last ? Math.min((now - last) / 1000, 0.05) : 0
      last = now
      const w = canvas.width / dpr
      const h = canvas.height / dpr
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0)
      ctx.clearRect(0, 0, w, h)

      let amplitude = 0
      const analyser = analyserRef.current
      if (analyser && active) {
        const size = Math.min(timeData.length, analyser.fftSize)
        analyser.getByteTimeDomainData(timeData.subarray(0, size))
        for (let i = 0; i < size; i += 1) amplitude = Math.max(amplitude, Math.abs((timeData[i]! - 128) / 128))
      }
      smoothed = smoothed * 0.6 + amplitude * 0.4

      pixelOffset += PIXELS_PER_SECOND * dt
      while (pixelOffset >= BAR_SPACING) {
        buffer.shift()
        buffer.push(smoothed)
        pixelOffset -= BAR_SPACING
      }

      const centerY = h / 2
      const visible = Math.ceil(w / BAR_SPACING) + 2
      const startIdx = Math.max(0, BUFFER_SIZE - visible)
      // Two passes (quiet baseline, voice), one path and one fill each.
      for (const [color, isVoice] of [[quietColor, false], [activeColor, true]] as const) {
        ctx.fillStyle = color
        ctx.beginPath()
        for (let i = 0; i < visible; i += 1) {
          const value = buffer[startIdx + i] ?? 0
          if (value >= ACTIVE_THRESHOLD !== isVoice) continue
          const x = i * BAR_SPACING - pixelOffset - BAR_WIDTH / 2
          if (x + BAR_WIDTH < 0 || x > w) continue
          const barHeight = Math.max(BAR_MIN_HEIGHT, Math.min(1, value * 3.6) * h * 0.95)
          ctx.roundRect(x, centerY - barHeight / 2, BAR_WIDTH, barHeight, BAR_WIDTH / 2)
        }
        ctx.fill()
      }
      raf = requestAnimationFrame(draw)
    }
    raf = requestAnimationFrame(draw)
    return () => {
      cancelAnimationFrame(raf)
      observer.disconnect()
    }
  }, [active, analyserRef])

  return (
    <div className="as-wave" aria-hidden="true">
      <span ref={quietRef} className="as-wave-key" style={{ color: 'var(--color-brand-line)' }} />
      <span ref={activeRef} className="as-wave-key" style={{ color: 'var(--color-brand)' }} />
      <canvas ref={canvasRef} />
    </div>
  )
})

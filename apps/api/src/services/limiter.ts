// Bounds concurrent PDF renders (export + preview): at most `concurrency` at once, up to `maxQueue` callers wait
// (at most `maxWaitMs`); beyond that the call fails fast with `busy` (HTTP 503) instead of piling up.
import { ServiceError } from './errors.ts'

export interface RenderLimiterOptions {
  concurrency: number
  /** Waiting callers (default: 2 × concurrency). */
  maxQueue?: number
  /** Longest wait for a slot in ms (default 10 s). */
  maxWaitMs?: number
}

const busy = () =>
  new ServiceError('busy', 'Der PDF-Dienst ist gerade ausgelastet. Bitte in ein paar Sekunden erneut versuchen.')

export class RenderLimiter {
  readonly concurrency: number
  readonly maxQueue: number
  readonly maxWaitMs: number
  #active = 0
  #waiting: (() => void)[] = []

  constructor(options: RenderLimiterOptions) {
    this.concurrency = options.concurrency
    this.maxQueue = options.maxQueue ?? options.concurrency * 2
    this.maxWaitMs = options.maxWaitMs ?? 10_000
  }

  get active(): number {
    return this.#active
  }

  async run<T>(task: () => Promise<T>): Promise<T> {
    await this.#acquire()
    try {
      return await task()
    } finally {
      this.#release()
    }
  }

  async #acquire(): Promise<void> {
    if (this.#active < this.concurrency) {
      this.#active++
      return
    }
    if (this.#waiting.length >= this.maxQueue) throw busy()
    await new Promise<void>((resolve, reject) => {
      const wake = () => {
        clearTimeout(timer)
        resolve()
      }
      const timer = setTimeout(() => {
        this.#waiting = this.#waiting.filter((w) => w !== wake)
        reject(busy())
      }, this.maxWaitMs)
      this.#waiting.push(wake)
    })
    // The releasing caller handed its slot over (`#active` unchanged).
  }

  #release(): void {
    const next = this.#waiting.shift()
    if (next) next()
    else this.#active--
  }
}

/** Shared default for service calls without an explicit limiter. */
export const defaultRenderLimiter = new RenderLimiter({ concurrency: 4 })

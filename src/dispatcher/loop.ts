import type { LogTarget } from "../log"
import { safeLog, formatError } from "../log"

interface Sleeper {
  wake: () => void
  timer?: NodeJS.Timeout
}

export class Loop {
  static TICK = 1
  static LATE = 0.1

  private readonly _configuration: LogTarget
  private _live: boolean
  private readonly _sleepers: Set<Sleeper>

  constructor(configuration: LogTarget) {
    this._configuration = configuration
    this._live = true
    this._sleepers = new Set()
  }

  get live(): boolean {
    return this._live
  }

  async cycle(pass: (late: boolean) => unknown): Promise<void> {
    let late = false
    while (this._live) {
      await this.guard(() => pass(late))
      const due = performance.now() + Loop.TICK * 1000
      await this.pause()
      late = performance.now() - due > Loop.LATE * 1000
    }
  }

  halt(): void {
    this._live = false
    for (const sleeper of this._sleepers) {
      clearTimeout(sleeper.timer)
      sleeper.wake()
    }
    this._sleepers.clear()
  }

  pause(seconds: number = Loop.TICK): Promise<void> | undefined {
    if (!this._live) return

    return new Promise<void>((resolve) => {
      const sleeper: Sleeper = { wake: resolve }
      sleeper.timer = setTimeout(() => {
        this._sleepers.delete(sleeper)
        resolve()
      }, seconds * 1000).unref()
      this._sleepers.add(sleeper)
    })
  }

  async guard(fn: () => unknown): Promise<void> {
    try {
      await fn()
    } catch (error) {
      safeLog(
        this._configuration.logger,
        "error",
        `[HireFire] ${formatError(error)}`,
      )
    }
  }

  static join(running: Promise<unknown>, seconds: number): Promise<boolean> {
    return new Promise((resolve) => {
      const timer = setTimeout(() => resolve(false), seconds * 1000).unref()
      const done = () => {
        clearTimeout(timer)
        resolve(true)
      }
      running.then(done, done)
    })
  }
}

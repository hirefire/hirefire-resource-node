import type { Level, LogTarget } from "../log"
import { safeLog, formatError } from "../log"

export class FailureLog {
  static INTERVAL = 60

  private readonly _label: string
  private readonly _configuration: LogTarget
  private _loggedAt: number | null
  count: number

  constructor(label: string, configuration: LogTarget) {
    this._label = label
    this._configuration = configuration
    this._loggedAt = null
    this.count = 0
  }

  failed(error: unknown): void {
    this.record(`${this._label} error: ${formatError(error)}`)
  }

  record(message: string): void {
    this.count += 1
    const now = performance.now()
    if (
      this._loggedAt !== null &&
      now - this._loggedAt < FailureLog.INTERVAL * 1000
    ) {
      return
    }

    this._loggedAt = now
    const attempts =
      this.count > 1 ? ` (${this.count} failed attempts in a row)` : ""
    this._log("error", `${message}${attempts}`)
  }

  recovered(): void {
    if (this.count > 1) {
      this._log(
        "info",
        `${this._label} recovered after ${this.count} failed attempts.`,
      )
    }
    this.reset()
  }

  reset(): void {
    this.count = 0
    this._loggedAt = null
  }

  private _log(level: Level, message: string): void {
    safeLog(this._configuration.logger, level, `[HireFire] ${message}`)
  }
}

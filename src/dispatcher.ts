import type Configuration = require("./configuration")
import type { Level } from "./log"
import { AsyncResource } from "node:async_hooks"
import { Session } from "./dispatcher/session"
import { safeLog } from "./log"

const LOADED = new AsyncResource("HireFire")

export class Dispatcher {
  static JOIN_TIMEOUT = 5

  private readonly _configuration: Configuration
  private _session: Session | null
  private _stopping: boolean

  constructor(configuration: Configuration) {
    this._configuration = configuration
    this._session = null
    this._stopping = false
  }

  start(): boolean {
    if (this._stopping || this._session) return false

    this._configuration.resetRequestSource?.()
    this._session = LOADED.runInAsyncScope(() =>
      new Session(this._configuration).start(),
    )
    this._log("info", "Starting dispatcher.")
    return true
  }

  async stop({ flush = true }: { flush?: boolean } = {}): Promise<boolean> {
    const session = this._session
    if (this._stopping || !session) return false

    this._stopping = true
    this._session = null
    this._configuration.resetRequestSource?.()
    try {
      session.halt()
      if (flush) {
        await session.finish(Dispatcher.JOIN_TIMEOUT)
      } else {
        this._configuration.buffer.discard()
        session.abandon()
      }

      this._log("info", "Dispatcher stopped.")
      return true
    } finally {
      this._stopping = false
    }
  }

  running(): boolean {
    return this._session !== null
  }

  private _log(level: Level, message: string): void {
    safeLog(this._configuration.logger, level, `[HireFire] ${message}`)
  }
}

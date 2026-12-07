const { AsyncResource } = require("node:async_hooks")
const Session = require("./dispatcher/session")
const safeLog = require("./log")

const LOADED = new AsyncResource("HireFire")

class Dispatcher {
  static JOIN_TIMEOUT = 5

  constructor(configuration) {
    this._configuration = configuration
    this._session = null
    this._stopping = false
  }

  start() {
    if (this._stopping || this._session) return false

    this._configuration._resetRequestSource?.()
    this._session = LOADED.runInAsyncScope(() =>
      new Session(this._configuration).start(),
    )
    this._log("info", "Starting dispatcher.")
    return true
  }

  async stop({ flush = true } = {}) {
    const session = this._session
    if (this._stopping || !session) return false

    this._stopping = true
    this._session = null
    this._configuration._resetRequestSource?.()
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

  running() {
    return this._session !== null
  }

  _log(level, message) {
    safeLog(this._configuration.logger, level, `[HireFire] ${message}`)
  }
}

module.exports = Dispatcher

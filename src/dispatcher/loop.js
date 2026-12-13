const safeLog = require("../log")
const { formatError } = safeLog

class Loop {
  static TICK = 1

  constructor(configuration) {
    this._configuration = configuration
    this._live = true
    this._sleepers = new Set()
  }

  get live() {
    return this._live
  }

  async cycle(pass) {
    while (this._live) {
      await this.guard(pass)
      await this.pause()
    }
  }

  halt() {
    this._live = false
    for (const sleeper of this._sleepers) {
      clearTimeout(sleeper.timer)
      sleeper.wake()
    }
    this._sleepers.clear()
  }

  pause(seconds = Loop.TICK) {
    if (!this._live) return

    return new Promise((resolve) => {
      const sleeper = { wake: resolve }
      sleeper.timer = setTimeout(() => {
        this._sleepers.delete(sleeper)
        resolve()
      }, seconds * 1000).unref()
      this._sleepers.add(sleeper)
    })
  }

  async guard(fn) {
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

  static join(running, seconds) {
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

module.exports = Loop

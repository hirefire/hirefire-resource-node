const Configuration = require("./configuration")
const Host = require("./host")
const Identity = require("./identity")

class HireFire {
  constructor() {
    this.configuration = new Configuration()
  }

  configure(fn) {
    const result = fn(this.configuration)
    if (result != null && typeof result.then === "function") {
      result.then(
        () => {},
        () => {},
      )
      throw new TypeError("HireFire.configure callbacks must be synchronous.")
    }
    this.configuration._stopped = false
    if (this._reports() && Host.startsAtBoot()) {
      this.configuration.dispatcher.start()
    }
    return this.configuration
  }

  boot() {
    return this.configure(() => {})
  }

  reset() {
    const dispatcher = this.configuration._dispatcher
    this.configuration = new Configuration()
    this.configuration._stopped = true
    return dispatcher ? dispatcher.stop() : Promise.resolve(false)
  }

  _reports() {
    return (
      Boolean(this.configuration.token) &&
      !this.configuration._stopped &&
      !Identity.oneOff()
    )
  }

  _handOver() {
    const configuration = this.configuration
    if (configuration._httpActive || !configuration._dispatcher) return

    configuration._dispatcher.stop({ flush: false }).catch(() => {})
  }
}

module.exports = HireFire

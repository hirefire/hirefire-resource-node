const Env = require("../env")
const { installed } = require("../optional")
const { JQS } = require("../strategy")

class Adapter {
  constructor({ macro, packages, strategies, environment = {}, source }) {
    this._macro = macro
    this._source = source
    this._loaded = null
    this.packages = packages
    this.strategies = strategies
    this.environment = environment
  }

  get macro() {
    return this._macro()
  }

  libraryLoaded() {
    this._loaded ??= this.packages.every(installed)
    return this._loaded
  }

  missingPackages() {
    return this.packages.filter((name) => !installed(name))
  }

  missingDrivers() {
    if (this.libraryLoaded()) return []
    const [library] = this.packages
    const missing = this.missingPackages()
    return missing.includes(library) ? [] : missing
  }

  supports(strategy) {
    return this.strategies.includes(strategy)
  }

  options(strategy, raw) {
    const skipWorking = strategy === JQS ? raw?.skip_working : undefined
    return typeof skipWorking === "boolean" ? { skipWorking } : {}
  }

  source(options) {
    return this._source ? this._source(options) : null
  }

  connectionOptions() {
    const options = {}
    for (const [option, variable] of Object.entries(this.environment)) {
      const value = Env.get(variable)
      if (value) options[option] = value
    }
    return options
  }
}

module.exports = Adapter

const MetricsBuffer = require("../../buffer")
const CPU = require("../../source/cpu")

const ENVIRONMENT = {
  dataUrl: "HIREFIRE_DATA_URL",
  verbose: "HIREFIRE_VERBOSE",
}

class Context {
  constructor(port) {
    this.buffer = new MetricsBuffer()
    this._port = port
    this._state = {}
    this._cpu = null
    const post = (level) => (message) =>
      port.postMessage({ type: "log", level, message })
    this.logger = {
      debug: post("debug"),
      info: post("info"),
      warn: post("warn"),
      error: post("error"),
    }
  }

  absorb({ data, state }) {
    this._state = state
    for (const [key, name] of Object.entries(ENVIRONMENT)) {
      if (state[key] == null) delete process.env[name]
      else process.env[name] = state[key]
    }
    this.buffer.absorb(data)
  }

  get token() {
    return this._state.token
  }

  get tracing() {
    return Boolean(this._state.tracing)
  }

  get httpName() {
    return this._state.liveness
  }

  get rqtEnabled() {
    return this._state.liveness != null
  }

  get rqtUntil() {
    return this._state.second
  }

  activeCpuSources() {
    const name = this._state.cpu?.[0]
    if (name == null) return []
    if (!this._cpu || this._cpu.name !== name) this._cpu = new CPU(name, this)
    return [this._cpu]
  }

  _warnPlainHttpDataUrlOnce(host) {
    this._port.postMessage({ type: "plain_http", host })
  }
}

module.exports = Context

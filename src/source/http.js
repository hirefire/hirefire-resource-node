const { RQT } = require("../strategy")

class HTTP {
  constructor(name, buffer) {
    this._name = String(name)
    this._buffer = buffer
  }

  get name() {
    return this._name
  }

  sample(requestQueueTime) {
    this._buffer.sample(this._name, RQT, requestQueueTime)
  }
}

module.exports = HTTP

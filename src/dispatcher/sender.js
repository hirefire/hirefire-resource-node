const { Client } = require("../client")
const Payload = require("./payload")
const FailureLog = require("./failure_log")
const safeLog = require("../log")
const { Once, formatError, oneLine, quote, verbose } = safeLog
const { RQT } = require("../strategy")

class Sender {
  static PAYLOAD_SIZE_LIMIT = 131072
  static DEFAULT_DISPATCH_FREQUENCY = 1
  static MAX_DISPATCH_FREQUENCY = 30
  static BACKOFF_DOUBLINGS = 5

  constructor(configuration, tracing) {
    this._configuration = configuration
    this._tracing = tracing
    this._client = new Client(configuration)
    this._live = true
    this._dispatchFrequency = Sender.DEFAULT_DISPATCH_FREQUENCY
    this._nextDispatchAt = null
    this._lastRqtSecond = null
    this._pendingSampleTrace = null
    this._dispatchFailures = new FailureLog("Dispatch", configuration)
    this._payloadDrops = new FailureLog("Metrics payload", configuration)
    this._cpuFailures = new FailureLog("CPU sample", configuration)
    this._once = new Once(configuration)
  }

  get failing() {
    return this._dispatchFailures.count > 0
  }

  halt() {
    this._live = false
  }

  trace(trace) {
    this._pendingSampleTrace = trace
  }

  close() {
    return this._client.close()
  }

  async report() {
    try {
      this._sampleCpu()
    } catch (error) {
      this._log("error", formatError(error))
    }
    await this._dispatchIfDue()
  }

  flush() {
    return this._dispatch({ final: true })
  }

  async finish() {
    if (this.failing) {
      this._log("warn", "The last dispatch failed. The final flush is skipped.")
    } else {
      await this.flush()
    }
    await this.close()
  }

  _sampleCpu() {
    const errors = []
    for (const source of this._configuration.activeCpuSources()) {
      try {
        source.sample()
      } catch (error) {
        errors.push(error)
      }
    }
    if (errors.length > 0) this._cpuFailures.failed(errors[0])
    else this._cpuFailures.recovered()
  }

  async _dispatchIfDue() {
    if (
      this._nextDispatchAt !== null &&
      performance.now() < this._nextDispatchAt
    ) {
      return
    }

    await this._dispatch()
    this._nextDispatchAt = performance.now() + this._dispatchInterval() * 1000
  }

  _dispatchInterval() {
    const doublings = Math.min(
      this._dispatchFailures.count,
      Sender.BACKOFF_DOUBLINGS,
    )
    return Math.min(
      this._dispatchFrequency * 2 ** doublings,
      Sender.MAX_DISPATCH_FREQUENCY,
    )
  }

  async _dispatch({ final = false } = {}) {
    if (!final && !this._live) return

    let data
    try {
      data = this._buffer().flush()
      const trace = this._pendingSampleTrace
      const { entries, watermark } = this._buildPayload(data, trace)
      if (entries.length === 0) return

      const body = this._encode(entries)
      if (Buffer.byteLength(body) > Sender.PAYLOAD_SIZE_LIMIT) {
        this._dropOversizedPayload(body, watermark, trace)
      } else {
        await this._submit(body, watermark, trace)
      }
    } catch (error) {
      if (data && this._live) this._repopulateRqt(data)
      this._dispatchFailures.failed(error)
    }
  }

  _encode(entries) {
    let body
    try {
      body = JSON.stringify(entries)
    } catch (error) {
      if (!Payload.traced(entries)) throw error
      return JSON.stringify(Payload.withoutTrace(entries))
    }
    if (
      Buffer.byteLength(body) <= Sender.PAYLOAD_SIZE_LIMIT ||
      !Payload.traced(entries)
    ) {
      return body
    }
    return JSON.stringify(Payload.withoutTrace(entries))
  }

  async _submit(body, watermark, trace) {
    if (verbose()) this._log("info", `Dispatching metrics: ${oneLine(body)}`)
    const response = await this._client.submitSamples(body)
    this._applyDispatchFrequency(response)

    if (response.tooLarge) {
      this._dropOversizedPayload(body, watermark, trace, true)
      this._dispatchFailures.recovered()
    } else if (response.unauthorized) {
      this._advance(watermark)
      this._clearTrace(trace)
      this._dispatchFailures.reset()
    } else {
      this._advance(watermark)
      this._clearTrace(trace)
      this._payloadDrops.recovered()
      this._dispatchFailures.recovered()
    }
  }

  _advance(watermark) {
    if (watermark !== null) this._lastRqtSecond = watermark
  }

  _repopulateRqt(data) {
    for (const [name, strategies] of Object.entries(data)) {
      if (strategies[RQT]) this._buffer().repopulate(name, RQT, strategies[RQT])
    }
  }

  _applyDispatchFrequency(response) {
    const value = response.integer("HireFire-Dispatch-Frequency")
    if (value === null) return

    this._dispatchFrequency = Math.min(value, Sender.MAX_DISPATCH_FREQUENCY)
  }

  _dropOversizedPayload(body, watermark, trace, server = false) {
    this._clearTrace(trace)
    this._advance(watermark)
    const source = server
      ? "server rejected (413)"
      : `exceeds the ${Sender.PAYLOAD_SIZE_LIMIT}-byte limit`
    this._payloadDrops.record(
      `Dropped metrics payload: ${Buffer.byteLength(body)} bytes ${source}. ` +
        "Resuming from the current second.",
    )
  }

  _clearTrace(sent) {
    if (this._pendingSampleTrace === sent) this._pendingSampleTrace = null
  }

  _buildPayload(data, trace) {
    const configuration = this._configuration
    return Payload.build(
      data,
      {
        liveness: configuration.rqtEnabled ? configuration.httpName : null,
        since: this._lastRqtSecond,
        until: configuration.rqtUntil,
        trace: this._tracing() ? trace : null,
      },
      (name, strategy) =>
        this._once.log(
          "error",
          "out_of_range",
          () =>
            `[HireFire] Omitting ${strategy} seconds of ${quote(
              name,
            )}: a value is out of range.`,
          `${name}\0${strategy}`,
        ),
    )
  }

  _buffer() {
    return this._configuration.buffer
  }

  _log(level, message) {
    safeLog(this._configuration.logger, level, `[HireFire] ${message}`)
  }
}

module.exports = Sender

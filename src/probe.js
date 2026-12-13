const safeLog = require("./log")

function elapsedMs(from) {
  return Math.round((performance.now() - from) * 1000) / 1000
}

class Probe {
  static start() {
    return new Probe()
  }

  constructor() {
    this._start = performance.now()
    this._ops = []
    this._payload = null
  }

  async measure(entry, fn) {
    const opStart = performance.now()
    const result = await fn()
    this.record(entry, elapsedMs(opStart))
    return result
  }

  record(entry, ms) {
    this._payload = null
    const adapter = entry?.adapter
    const queues = entry?.queues
    const options = entry?.options
    this._ops.push({
      adapter: adapter === "" || adapter == null ? null : adapter,
      strategy: String(entry?.strategy ?? ""),
      queues: Array.isArray(queues) ? queues : [],
      options:
        options && typeof options === "object" && !Array.isArray(options)
          ? options
          : {},
      ms: Math.round(Number(ms) * 1000) / 1000,
    })
  }

  finish() {
    if (this._payload == null) {
      this._payload = {
        wave_ms: elapsedMs(this._start),
        ops: this._ops.map((op) => ({ ...op })),
      }
    }
    return this._payload
  }

  logTo(logger) {
    const payload = this.finish()
    safeLog(
      logger,
      "info",
      `[HireFire] sample_job_queues wave_ms=${payload.wave_ms} ops=${payload.ops.length}`,
    )
    for (const op of payload.ops) {
      const queues = safeLog.oneLine(op.queues.join(","))
      safeLog(
        logger,
        "info",
        `[HireFire] sample adapter=${safeLog.quote(
          op.adapter,
        )} strategy=${safeLog.oneLine(op.strategy)} queues=${queues} ms=${
          op.ms
        }`,
      )
    }
  }
}

module.exports = Probe

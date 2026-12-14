const fs = require("fs")
const { createRequire } = require("module")
const path = require("path")
const safeLog = require("../log")
const { formatError, verbose } = safeLog
const VERSION = require("../version")

class Thread {
  static ENABLED = true
  static SHIP_INTERVAL = 100
  static STOP_SLACK = 6

  static start(configuration, tracing, failed, hold = 0) {
    if (!Thread.ENABLED) return null
    if (!configuration.dispatchThread) {
      Thread._report(configuration, "its thread is turned off")
      return null
    }

    const file = Thread.file()
    if (!file) {
      Thread._report(configuration, "the file of its thread was not found")
      return null
    }

    let worker
    try {
      const { Worker } = require("worker_threads")
      const env = { ...process.env }
      delete env.NODE_OPTIONS
      worker = new Worker(file, {
        execArgv: [],
        env,
        name: "hirefire-resource",
        workerData: { version: VERSION, hold },
      })
    } catch (error) {
      Thread._report(
        configuration,
        `its thread did not start (${formatError(error)})`,
      )
      return null
    }
    if (verbose()) {
      safeLog(
        configuration.logger,
        "info",
        "[HireFire] Dispatching from a thread of its own.",
      )
    }
    const thread = new Thread(configuration, tracing, failed, worker, hold)
    return thread._gone ? null : thread
  }

  static file() {
    const local = path.join(__dirname, "thread", "worker.js")
    if (fs.existsSync(local)) return local

    try {
      const manifest = createRequire(
        path.join(process.cwd(), "index.js"),
      ).resolve("hirefire-resource/package.json")
      const { version } = JSON.parse(fs.readFileSync(manifest, "utf8"))
      const file = path.join(
        path.dirname(manifest),
        "src",
        "dispatcher",
        "thread",
        "worker.js",
      )
      return version === VERSION && fs.existsSync(file) ? file : null
    } catch {
      return null
    }
  }

  static _report(configuration, reason) {
    if (!verbose()) return

    safeLog(
      configuration.logger,
      "info",
      `[HireFire] Dispatching from the event loop: ${reason}.`,
    )
  }

  constructor(configuration, tracing, failed, worker, hold = 0) {
    this._configuration = configuration
    this._tracing = tracing
    this._failed = failed
    this._worker = worker
    this._sampleShippedAt = -Infinity
    this._stopped = null
    this._closed = null
    this._gone = false
    worker.on("message", (message) => this._receive(message))
    worker.on("error", (error) => this._fail(formatError(error)))
    worker.on("exit", (code) => this._fail(`it exited with code ${code}`))
    worker.unref()
    this._hook = () => this._sampled()
    configuration.buffer.onSample = this._hook
    if (hold <= 0) this.tick()
  }

  halt() {
    const buffer = this._configuration.buffer
    if (buffer.onSample === this._hook) buffer.onSample = null
  }

  report() {
    this.tick()
  }

  trace(trace) {
    this._post({ type: "trace", trace })
    this.tick()
  }

  flush() {
    this.tick()
  }

  tick() {
    if (this._gone) return

    const configuration = this._configuration
    let state
    try {
      state = {
        second: Math.floor(Date.now() / 1000),
        token: configuration.token,
        liveness: configuration.rqtEnabled ? configuration.httpName : null,
        cpu: configuration.activeCpuSources().map((source) => source.name),
        tracing: Boolean(this._tracing()),
        dataUrl: process.env.HIREFIRE_DATA_URL,
        verbose: process.env.HIREFIRE_VERBOSE,
      }
    } catch (error) {
      return this._fail(formatError(error))
    }
    this._post({ type: "tick", data: configuration.buffer.flush(), state })
  }

  finish(seconds) {
    if (this._gone) return this._closed
    this.tick()
    if (this._gone) return this._closed
    this._worker.ref()
    this._post({ type: "stop", seconds })
    if (this._gone) return this._closed
    return new Promise((resolve) => {
      const timer = setTimeout(
        () => {
          safeLog(
            this._configuration.logger,
            "warn",
            "[HireFire] The dispatch loop did not stop within " +
              `${seconds} seconds. The final flush is skipped.`,
          )
          this._stopped = null
          this.close().finally(resolve)
        },
        (seconds + Thread.STOP_SLACK) * 1000,
      ).unref()
      this._stopped = () => {
        this._stopped = null
        clearTimeout(timer)
        this.close().finally(resolve)
      }
    })
  }

  close() {
    this._release()
    return (this._closed ??= this._worker.terminate().then(
      () => {},
      () => {},
    ))
  }

  _sampled() {
    const now = performance.now()
    if (now - this._sampleShippedAt < Thread.SHIP_INTERVAL) return

    this._sampleShippedAt = now
    this.tick()
  }

  _post(message) {
    if (this._gone) return

    try {
      this._worker.postMessage(message)
    } catch (error) {
      if (message.type === "tick") {
        this._configuration.buffer.absorb(message.data)
      }
      this._fail(formatError(error))
    }
  }

  _receive(message) {
    if (this._gone) return

    const configuration = this._configuration
    if (message.type === "log") {
      safeLog(configuration.logger, message.level, message.message)
    } else if (message.type === "plain_http") {
      configuration._warnPlainHttpDataUrlOnce(message.host)
    } else {
      this._stopped?.()
    }
  }

  _release() {
    this._gone = true
    const buffer = this._configuration.buffer
    if (buffer.onSample === this._hook) buffer.onSample = null
  }

  _fail(reason) {
    if (this._gone) return
    this._release()
    Thread._report(this._configuration, `its thread failed (${reason})`)
    this.close()
    this._stopped?.()
    this._failed()
  }
}

module.exports = Thread

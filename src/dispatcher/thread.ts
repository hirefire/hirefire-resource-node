import type Configuration = require("../configuration")
import type { Trace } from "../probe"
import type { FromThread, State, ToThread } from "./thread/context"
import fs = require("fs")
import { createRequire } from "module"
import path = require("path")
import { Worker } from "worker_threads"
import { safeLog, formatError, verbose } from "../log"
import { VERSION } from "../version"

export class Thread {
  static ENABLED = true
  static SHIP_INTERVAL = 100
  static STOP_SLACK = 6

  private readonly _configuration: Configuration
  private readonly _tracing: () => boolean
  private readonly _failed: () => void
  private readonly _worker: Worker
  private _requestShippedAt: number
  private _requestMeasured: boolean
  private _second: number
  private _stopped: (() => void) | null
  private _closed: Promise<void> | null
  private _gone: boolean
  private readonly _hook: () => void

  static start(
    configuration: Configuration,
    tracing: () => boolean,
    failed: () => void,
    hold = 0,
  ): Thread | null {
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

    let worker: Worker
    try {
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

  static file(): string | null {
    // An app that is bundled into one ES module has no __dirname.
    if (typeof __dirname === "string") {
      const local = path.join(__dirname, "thread", "worker.js")
      if (fs.existsSync(local)) return local
    }

    try {
      const manifest = createRequire(
        path.join(process.cwd(), "index.js"),
      ).resolve("hirefire-resource/package.json")
      const { version }: { version: unknown } = JSON.parse(
        fs.readFileSync(manifest, "utf8"),
      )
      const file = path.join(
        path.dirname(manifest),
        "dist",
        "dispatcher",
        "thread",
        "worker.js",
      )
      return version === VERSION && fs.existsSync(file) ? file : null
    } catch {
      return null
    }
  }

  private static _report(configuration: Configuration, reason: string): void {
    if (!verbose()) return

    safeLog(
      configuration.logger,
      "info",
      `[HireFire] Dispatching from the event loop: ${reason}.`,
    )
  }

  constructor(
    configuration: Configuration,
    tracing: () => boolean,
    failed: () => void,
    worker: Worker,
    hold = 0,
  ) {
    this._configuration = configuration
    this._tracing = tracing
    this._failed = failed
    this._worker = worker
    this._requestShippedAt = -Infinity
    this._requestMeasured = false
    this._second = 0
    this._stopped = null
    this._closed = null
    this._gone = false
    worker.on("message", (message: FromThread) => this._receive(message))
    worker.on("error", (error) => this._fail(formatError(error)))
    worker.on("exit", (code) => this._fail(`it exited with code ${code}`))
    worker.unref()
    this._hook = () => this._requested()
    configuration.buffer.onRequest = this._hook
    if (hold <= 0) this.tick()
  }

  halt(): void {
    const buffer = this._configuration.buffer
    if (buffer.onRequest === this._hook) buffer.onRequest = null
  }

  report(late = false): void {
    // A request blocked the event loop, so others may wait that no sample shows yet.
    const blocked = late && this._requestMeasured
    this._requestMeasured = false
    this.tick(blocked ? this._second : undefined)
  }

  trace(trace: Trace): void {
    this._post({ type: "trace", trace })
    this.tick(this._second)
  }

  flush(): void {
    this.tick()
  }

  tick(second = Math.floor(Date.now() / 1000)): void {
    if (this._gone) return

    this._second = second
    const configuration = this._configuration
    let state: State
    try {
      state = {
        second,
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

  finish(seconds: number): Promise<void> | null {
    if (this._gone) return this._closed
    this.tick()
    if (this._gone) return this._closed
    this._worker.ref()
    this._post({ type: "stop", seconds })
    if (this._gone) return this._closed
    return new Promise<void>((resolve) => {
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

  close(): Promise<void> {
    this._release()
    return (this._closed ??= this._worker.terminate().then(
      () => {},
      () => {},
    ))
  }

  private _requested(): void {
    this._requestMeasured = true
    const now = performance.now()
    if (now - this._requestShippedAt < Thread.SHIP_INTERVAL) return

    this._requestShippedAt = now
    this.tick()
  }

  private _post(message: ToThread): void {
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

  private _receive(message: FromThread): void {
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

  private _release(): void {
    this._gone = true
    const buffer = this._configuration.buffer
    if (buffer.onRequest === this._hook) buffer.onRequest = null
  }

  private _fail(reason: string): void {
    if (this._gone) return
    this._release()
    Thread._report(this._configuration, `its thread failed (${reason})`)
    this.close()
    this._stopped?.()
    this._failed()
  }
}

import type { MetricsBuffer, Metrics } from "../buffer"
import type { RequestTarget, Response } from "../client"
import type { Level } from "../log"
import type { Trace } from "../probe"
import type { CPU } from "../source/cpu"
import { Client } from "../client"
import Payload = require("./payload")
import { FailureLog } from "./failure_log"
import { safeLog, Once, formatError, oneLine, quote, verbose } from "../log"
import { RQT } from "../strategy"

export interface SendTarget extends RequestTarget {
  readonly buffer: MetricsBuffer
  readonly httpName: string | null | undefined
  readonly rqtEnabled: boolean
  readonly rqtUntil?: number | undefined
  activeCpuSources(): CPU[]
}

export class Sender {
  static PAYLOAD_SIZE_LIMIT = 131072
  static DEFAULT_DISPATCH_FREQUENCY = 1
  static MAX_DISPATCH_FREQUENCY = 30
  static BACKOFF_DOUBLINGS = 5

  private readonly _configuration: SendTarget
  private readonly _tracing: () => boolean
  private readonly _client: Client
  private _live: boolean
  private _dispatchFrequency: number
  private _nextDispatchAt: number | null
  private _lastRqtSecond: number | null
  private _pendingSampleTrace: Trace | null
  private readonly _dispatchFailures: FailureLog
  private readonly _payloadDrops: FailureLog
  private readonly _cpuFailures: FailureLog
  private readonly _once: Once

  constructor(configuration: SendTarget, tracing: () => boolean) {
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

  get failing(): boolean {
    return this._dispatchFailures.count > 0
  }

  halt(): void {
    this._live = false
  }

  trace(trace: Trace): void {
    this._pendingSampleTrace = trace
  }

  close(): Promise<void> {
    return this._client.close()
  }

  async report(late = false): Promise<void> {
    try {
      this._sampleCpu()
    } catch (error) {
      this._log("error", formatError(error))
    }
    await this._dispatchIfDue(late)
  }

  flush(): Promise<void> {
    return this._dispatch({ final: true })
  }

  async finish(): Promise<void> {
    if (this.failing) {
      this._log("warn", "The last dispatch failed. The final flush is skipped.")
    } else {
      await this.flush()
    }
    await this.close()
  }

  private _sampleCpu(): void {
    const errors: unknown[] = []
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

  private async _dispatchIfDue(late: boolean): Promise<void> {
    if (
      this._nextDispatchAt !== null &&
      performance.now() < this._nextDispatchAt
    ) {
      return
    }

    await this._dispatch({ late })
    this._nextDispatchAt = performance.now() + this._dispatchInterval() * 1000
  }

  private _dispatchInterval(): number {
    const doublings = Math.min(
      this._dispatchFailures.count,
      Sender.BACKOFF_DOUBLINGS,
    )
    return Math.min(
      this._dispatchFrequency * 2 ** doublings,
      Sender.MAX_DISPATCH_FREQUENCY,
    )
  }

  private async _dispatch({
    final = false,
    late = false,
  }: { final?: boolean; late?: boolean } = {}): Promise<void> {
    if (!final && !this._live) return

    let data: Metrics | undefined
    try {
      data = this._buffer().flush()
      const trace = this._pendingSampleTrace
      const { entries, watermark } = this._buildPayload(data, trace, late)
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

  private _encode(entries: Payload.Entry[]): string {
    let body: string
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

  private async _submit(
    body: string,
    watermark: number | null,
    trace: Trace | null,
  ): Promise<void> {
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

  private _advance(watermark: number | null): void {
    if (watermark !== null) this._lastRqtSecond = watermark
  }

  private _repopulateRqt(data: Metrics): void {
    for (const [name, strategies] of Object.entries(data)) {
      if (strategies[RQT]) this._buffer().repopulate(name, RQT, strategies[RQT])
    }
  }

  private _applyDispatchFrequency(response: Response): void {
    const value = response.integer("HireFire-Dispatch-Frequency")
    if (value === null) return

    this._dispatchFrequency = Math.min(value, Sender.MAX_DISPATCH_FREQUENCY)
  }

  private _dropOversizedPayload(
    body: string,
    watermark: number | null,
    trace: Trace | null,
    server = false,
  ): void {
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

  private _clearTrace(sent: Trace | null): void {
    if (this._pendingSampleTrace === sent) this._pendingSampleTrace = null
  }

  private _buildPayload(
    data: Metrics,
    trace: Trace | null,
    late: boolean,
  ): ReturnType<typeof Payload.build> {
    const configuration = this._configuration
    const liveness = configuration.rqtEnabled ? configuration.httpName : null
    // A request blocked the event loop, so others may wait that no sample shows yet.
    const requests = late && liveness ? data[liveness]?.[RQT] : undefined
    return Payload.build(
      data,
      {
        liveness,
        since: this._lastRqtSecond,
        until: requests
          ? Math.max(...Object.keys(requests).map(Number))
          : configuration.rqtUntil,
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

  private _buffer(): MetricsBuffer {
    return this._configuration.buffer
  }

  private _log(level: Level, message: string): void {
    safeLog(this._configuration.logger, level, `[HireFire] ${message}`)
  }
}

import type Configuration = require("../configuration")
import type { Level } from "../log"
import type { PlanEntry } from "../plan/entry"
import { Host } from "../host"
import { Identity } from "../identity"
import { Lease } from "../lease"
import { Plan } from "../plan"
import { Sampler } from "../sampler"
import { FailureLog } from "./failure_log"
import { Loop } from "./loop"
import { Sender } from "./sender"
import { Thread } from "./thread"
import { safeLog, quote } from "../log"

export class Session {
  static SAMPLE_ROUND_LIMIT = 60
  static PREFORK_WAIT = 1
  static REQUEST_HOLD = 60

  private readonly _configuration: Configuration
  private readonly _lease: Lease
  private readonly _loop: Loop
  private readonly _tracing: () => boolean
  private _sender: Sender | Thread | null
  private _dispatchLoop: Promise<void> | null
  private _leaseLoop: Promise<void> | null
  private _sampleLoop: Promise<void> | null
  private _roundStartedAt: number | null
  private _driversChecked: boolean
  private readonly _leaseFailures: FailureLog
  private readonly _sampler: Sampler

  constructor(configuration: Configuration) {
    this._configuration = configuration
    this._lease = new Lease(configuration)
    this._loop = new Loop(configuration)
    this._tracing = () => this._lease.trace()
    this._sender = null
    this._dispatchLoop = null
    this._leaseLoop = null
    this._sampleLoop = null
    this._roundStartedAt = null
    this._driversChecked = false
    this._leaseFailures = new FailureLog("Lease request", configuration)
    this._sampler = new Sampler(configuration)
  }

  start(): this {
    const hold = this._holdsFirstPass() ? Session.PREFORK_WAIT : 0
    const thread = Thread.start(
      this._configuration,
      this._tracing,
      () => this._fallBack(),
      hold,
    )
    this._sender = thread ?? this._ensureSender()
    this._dispatchLoop = Promise.resolve().then(async () => {
      if (hold > 0) await this._loop.pause(hold)
      await this._loop.cycle(async (late) => {
        this._ensureLeaseLoop()
        await this.report(late)
      })
    })
    return this
  }

  halt(): void {
    this._loop.halt()
    this._sender?.halt()
  }

  join(seconds: number): Promise<boolean> {
    return Loop.join(this._dispatchLoop!, seconds)
  }

  close(): Promise<void> | undefined {
    return this._sender?.close()
  }

  abandon(): void {
    if (this._sender instanceof Thread) {
      this._sender.close().catch(() => {})
      return
    }
    this._dispatchLoop?.then(() => this.close()).catch(() => {})
  }

  async finish(seconds: number): Promise<void> {
    if (!(await this.join(seconds))) {
      this._log(
        "warn",
        "The dispatch loop did not stop within " +
          `${seconds} seconds. The final flush is skipped.`,
      )
      return this.abandon()
    }

    const initial = this._ensureSender()
    await initial.finish(seconds)
    if (this._sender !== initial) await this._sender!.finish(seconds)
  }

  report(late = false): Promise<void> | void {
    return this._ensureSender().report(late ? this._heldSecond() : undefined)
  }

  async renew(): Promise<void> {
    if (this._roundOverdue()) return this._releaseOverdueRound()

    try {
      const hold = (plan: PlanEntry[]) => this._sampler.canSample(plan)
      const status = await this._lease.requestIfDue({ hold })
      if (status === "ok") this._leaseFailures.recovered()
      else if (status === "unauthorized") this._leaseFailures.reset()
    } catch (error) {
      this._leaseFailures.failed(error)
    }
  }

  async sample(): Promise<void> {
    await this._lease.sampleIfDue(async () => {
      this._roundStartedAt = performance.now()
      try {
        const trace = await this._sampler.round(this._lease.jobQueues, () =>
          this._sampling(),
        )
        if (this._sampling()) this._ensureSender().trace(trace)
      } finally {
        this._roundStartedAt = null
      }
    })
  }

  flush(): Promise<void> | void {
    return this._ensureSender().flush()
  }

  // After a request blocked the event loop, the timer of a pass runs before the
  // requests that waited are measured. So a late pass claims no empty second after
  // the last request. The next request, or the next pass on time, claims the rest.
  private _heldSecond(): number | undefined {
    const second = this._configuration.buffer.requestSecond
    if (second === null) return undefined

    const age = Math.floor(Date.now() / 1000) - second
    return age < Session.REQUEST_HOLD ? second : undefined
  }

  private _ensureSender(): Sender | Thread {
    return (this._sender ??= new Sender(this._configuration, this._tracing))
  }

  private _fallBack(): void {
    this._sender = new Sender(this._configuration, this._tracing)
  }

  private async _runLeaseLoop(): Promise<void> {
    try {
      await this._loop.cycle(async () => {
        await this.renew()
        if (this._sampling()) this._ensureSampleLoop()
      })
    } finally {
      await this._lease.close()
    }
  }

  private async _runSampleLoop(): Promise<void> {
    while (this._sampling()) {
      await this._loop.guard(() => this.sample())
      await this._loop.pause()
    }
  }

  private _ensureLeaseLoop(): void {
    this._warnMissingDrivers()
    if (this._leaseLoop || !this._enterRace()) return

    this._leaseLoop = this._runLeaseLoop()
  }

  private _warnMissingDrivers(): void {
    if (this._driversChecked) return
    this._driversChecked = true

    for (const [name, library, missing] of Plan.missingDrivers()) {
      const packages = missing.map(quote).join(" and ")
      const pronoun = missing.length > 1 ? "them" : "it"
      this._configuration.once.log(
        "warn",
        "missing_driver",
        () =>
          `[HireFire] ${quote(library)} is installed, but HireFire reads its ` +
          `queues through ${packages}, which this process cannot load. ` +
          `Add ${pronoun} to the app to sample ${quote(library)} queues.`,
        name,
      )
    }
  }

  private _ensureSampleLoop(): void {
    if (this._sampleLoop) return

    this._sampleLoop = this._runSampleLoop().finally(() => {
      this._sampleLoop = null
    })
  }

  private _sampling(): boolean {
    return this._loop.live && this._lease.granted()
  }

  private _roundOverdue(): boolean {
    const started = this._roundStartedAt
    return (
      started !== null &&
      performance.now() - started > Session.SAMPLE_ROUND_LIMIT * 1000
    )
  }

  private _releaseOverdueRound(): void {
    if (!this._lease.granted()) return

    this._lease.demote()
    this._log(
      "warn",
      "A job queue sample round has run for more than " +
        `${Session.SAMPLE_ROUND_LIMIT} seconds. The lease is released ` +
        "so that another process can sample.",
    )
  }

  private _holdsFirstPass(): boolean {
    return (
      !this._configuration._httpActive &&
      (Identity.platformHttpRole() || Host.mayHandOver())
    )
  }

  private _enterRace(): boolean {
    return this._configuration.jobQueues.any() || Plan.anyLibraryLoaded()
  }

  private _log(level: Level, message: string): void {
    safeLog(this._configuration.logger, level, `[HireFire] ${message}`)
  }
}

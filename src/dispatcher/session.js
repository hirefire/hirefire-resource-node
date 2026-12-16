const Host = require("../host")
const Identity = require("../identity")
const Lease = require("../lease")
const Plan = require("../plan")
const Sampler = require("../sampler")
const FailureLog = require("./failure_log")
const Loop = require("./loop")
const Sender = require("./sender")
const Thread = require("./thread")
const safeLog = require("../log")
const { quote } = safeLog

class Session {
  static SAMPLE_ROUND_LIMIT = 60
  static PREFORK_WAIT = 1

  constructor(configuration) {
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

  start() {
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
      await this._loop.cycle(async () => {
        this._ensureLeaseLoop()
        await this.report()
      })
    })
    return this
  }

  halt() {
    this._loop.halt()
    this._sender?.halt()
  }

  join(seconds) {
    return Loop.join(this._dispatchLoop, seconds)
  }

  close() {
    return this._sender?.close()
  }

  abandon() {
    if (this._sender instanceof Thread) {
      this._sender.close().catch(() => {})
      return
    }
    this._dispatchLoop?.then(() => this.close()).catch(() => {})
  }

  async finish(seconds) {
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
    if (this._sender !== initial) await this._sender.finish(seconds)
  }

  report() {
    return this._ensureSender().report()
  }

  async renew() {
    if (this._roundOverdue()) return this._releaseOverdueRound()

    try {
      const hold = (plan) => this._sampler.canSample(plan)
      const status = await this._lease.requestIfDue({ hold })
      if (status === "ok") this._leaseFailures.recovered()
      else if (status === "unauthorized") this._leaseFailures.reset()
    } catch (error) {
      this._leaseFailures.failed(error)
    }
  }

  async sample() {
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

  flush() {
    return this._ensureSender().flush()
  }

  _ensureSender() {
    return (this._sender ??= new Sender(this._configuration, this._tracing))
  }

  _fallBack() {
    this._sender = new Sender(this._configuration, this._tracing)
  }

  async _runLeaseLoop() {
    try {
      await this._loop.cycle(async () => {
        await this.renew()
        if (this._sampling()) this._ensureSampleLoop()
      })
    } finally {
      await this._lease.close()
    }
  }

  async _runSampleLoop() {
    while (this._sampling()) {
      await this._loop.guard(() => this.sample())
      await this._loop.pause()
    }
  }

  _ensureLeaseLoop() {
    this._warnMissingDrivers()
    if (this._leaseLoop || !this._enterRace()) return

    this._leaseLoop = this._runLeaseLoop()
  }

  _warnMissingDrivers() {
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

  _ensureSampleLoop() {
    if (this._sampleLoop) return

    this._sampleLoop = this._runSampleLoop().finally(() => {
      this._sampleLoop = null
    })
  }

  _sampling() {
    return this._loop.live && this._lease.granted()
  }

  _roundOverdue() {
    const started = this._roundStartedAt
    return (
      started !== null &&
      performance.now() - started > Session.SAMPLE_ROUND_LIMIT * 1000
    )
  }

  _releaseOverdueRound() {
    if (!this._lease.granted()) return

    this._lease.demote()
    this._log(
      "warn",
      "A job queue sample round has run for more than " +
        `${Session.SAMPLE_ROUND_LIMIT} seconds. The lease is released ` +
        "so that another process can sample.",
    )
  }

  _holdsFirstPass() {
    return (
      !this._configuration._httpActive &&
      (Identity.platformHttpRole() || Host.mayHandOver())
    )
  }

  _enterRace() {
    return this._configuration.jobQueues.any() || Plan.anyLibraryLoaded()
  }

  _log(level, message) {
    safeLog(this._configuration.logger, level, `[HireFire] ${message}`)
  }
}

module.exports = Session

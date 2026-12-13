const HTTP = require("./source/http")
const JobQueue = require("./source/job_queue")
const JobQueues = require("./source/job_queues")
const CPU = require("./source/cpu")
const MetricsBuffer = require("./buffer")
const Env = require("./env")
const Dispatcher = require("./dispatcher")
const Identity = require("./identity")
const { Once } = require("./log")
const { MissingSamplerError, DuplicateDynoError } = require("./errors")

const { MAX_NAME_BYTES } = Identity

class Configuration {
  #token = null
  #dispatchThread = null

  constructor() {
    this.jobQueues = new JobQueues()
    this.logger = console
    this.once = new Once(this)
    this._buffer = null
    this._dispatcher = null
    this._alwaysOnCpu = null
    this._alwaysOnHttp = null
    this._requestSource = undefined
    this._httpActive = false
    this._stopped = false
  }

  get token() {
    return this.#token == null
      ? Env.get("HIREFIRE_TOKEN")
      : Env.clean(this.#token)
  }

  set token(value) {
    this.#token = value
    this._requestSource = undefined
  }

  get dispatchThread() {
    return (
      this.#dispatchThread ??
      !Env.turnedOff(Env.get("HIREFIRE_DISPATCH_THREAD"))
    )
  }

  set dispatchThread(value) {
    if (value != null && typeof value !== "boolean") {
      throw new TypeError(
        `Invalid value ${inspect(
          value,
        )} for config.dispatchThread. Pass true, false, or null.`,
      )
    }
    this.#dispatchThread = value ?? null
  }

  dyno(name, sampler) {
    if (arguments.length > 2) {
      throw new TypeError(
        "config.dyno accepts at most two arguments (name, sampler).",
      )
    }
    if (sampler != null && typeof sampler !== "function") {
      throw new TypeError(
        `Invalid sampler ${inspect(
          sampler,
        )} for config.dyno. Pass a function for job-queue metrics.`,
      )
    }

    name = coerceName(name)

    if (typeof sampler === "function") {
      this._register(name, sampler)
      return
    }

    if (name.toLowerCase() === "web") {
      this._warnBareWebDynoOnce()
      return
    }

    throw new MissingSamplerError(
      `config.dyno("${name}") could not be resolved: it needs a sampler function ` +
        `(job-queue metrics). Request queue time is always-on via platform web role or ` +
        `middleware traffic. CPU is always-on when process identity resolves. ` +
        `Bare config.dyno("web") is a no-op and can be removed.`,
    )
  }

  get buffer() {
    if (!this._buffer) this._buffer = new MetricsBuffer()
    return this._buffer
  }

  get dispatcher() {
    if (!this._dispatcher) {
      this._dispatcher = new Dispatcher(this)
    }
    return this._dispatcher
  }

  get httpName() {
    return this._softIdentity()
  }

  markHttpActive() {
    this._httpActive = true
  }

  get rqtEnabled() {
    return Boolean(this._httpActive || Identity.platformHttpRole())
  }

  get httpSource() {
    const name = this.httpName
    if (name == null) {
      this._warnRqtUnresolvedOnce()
      return null
    }

    if (
      !this._alwaysOnHttp ||
      this._alwaysOnHttp.name.toLowerCase() !== name.toLowerCase()
    ) {
      this._alwaysOnHttp = new HTTP(name, this.buffer)
    }
    return this._alwaysOnHttp
  }

  resetRequestSource() {
    this._requestSource = undefined
  }

  samplesRequests() {
    return (
      !this._stopped &&
      (this._requestSource !== undefined ||
        (Boolean(this.token) && !Identity.oneOff()))
    )
  }

  sampleRequestQueueTime(value) {
    let source = this._requestSource
    if (source === undefined) {
      if (this._stopped || !this.token || Identity.oneOff()) return

      this.markHttpActive()
      source = this.httpSource
    }
    if (source) source.sample(value)
    this._requestSource = this.dispatcher.start() ? undefined : source
  }

  activeCpuSources() {
    const identity = this._softIdentity()
    if (identity == null) {
      this._warnCpuUnresolvedOnce()
      return []
    }

    if (
      !this._alwaysOnCpu ||
      this._alwaysOnCpu.name.toLowerCase() !== identity.toLowerCase()
    ) {
      this._alwaysOnCpu = new CPU(identity, this.buffer)
    }
    return [this._alwaysOnCpu]
  }

  _warnPlainHttpDataUrlOnce(host) {
    this.once.log(
      "warn",
      "plain_http_data_url",
      () =>
        "[HireFire] HIREFIRE_DATA_URL uses http, so the HireFire token " +
        `is sent to ${host} in clear text. Use an https URL.`,
    )
  }

  _register(name, sampler) {
    if (this.jobQueues.findByName(name)) {
      throw new DuplicateDynoError(
        `Duplicate declaration for "${name}". Each dyno name takes one sampler.`,
      )
    }

    this.jobQueues.add(new JobQueue(name, sampler))
  }

  _softIdentity() {
    this._warnHerokuConflictOnce()
    const name = Identity.resolve()
    if (name == null) return null
    if (Buffer.byteLength(name) <= MAX_NAME_BYTES) return name
    this._warnIdentityNameTooLongOnce(name)
    return null
  }

  _warnIdentityNameTooLongOnce(name) {
    this.once.log(
      "error",
      "identity_name_too_long",
      () =>
        `[HireFire] Process identity exceeds ${MAX_NAME_BYTES} bytes ` +
        `(${Buffer.byteLength(
          name,
        )}). Metrics under this identity are disabled until the name is shortened.`,
    )
  }

  _warnBareWebDynoOnce() {
    this.once.log(
      "warn",
      "bare_web_dyno",
      () =>
        '[HireFire] config.dyno("web") is deprecated. It does nothing. ' +
        "Request queue time is sampled automatically from HTTP traffic. You can remove this " +
        "line. Leaving it does not break anything.",
    )
  }

  _warnRqtUnresolvedOnce() {
    this.once.log(
      "warn",
      "rqt_unresolved",
      () =>
        "[HireFire] Request queue time samples dropped: process identity " +
        "is unresolved. Set HIREFIRE_SERVICE_NAME or DYNO.",
    )
  }

  _warnHerokuConflictOnce() {
    if (!Identity.herokuConflict()) return
    this.once.log(
      "warn",
      "heroku_conflict",
      () =>
        `[HireFire] HIREFIRE_SERVICE_NAME (${Identity.explicit()}) does not ` +
        `match the Heroku DYNO prefix (${Identity.herokuDyno()}). Heroku config vars ` +
        `are app-wide, so this makes every dyno identify as the same name. Set it inline per ` +
        `process in the Procfile, or unset it to use automatic detection.`,
    )
  }

  _warnCpuUnresolvedOnce() {
    this.once.log(
      "warn",
      "cpu_unresolved",
      () =>
        "[HireFire] CPU metrics disabled: process identity is unresolved. " +
        "Set HIREFIRE_SERVICE_NAME or DYNO.",
    )
  }
}

function coerceName(name) {
  let stripped = null
  if (typeof name !== "symbol") {
    try {
      stripped = Env.clean(name)
    } catch {
      stripped = null
    }
  }

  if (stripped === null) {
    throw new TypeError(
      `config.dyno requires a dyno name as its first argument (got ${inspect(
        name,
      )}).`,
    )
  }

  if (Buffer.byteLength(stripped) > MAX_NAME_BYTES) {
    throw new TypeError(
      `config.dyno name exceeds ${MAX_NAME_BYTES} bytes (got ${Buffer.byteLength(
        stripped,
      )}).`,
    )
  }

  return stripped
}

function inspect(value) {
  if (typeof value === "string") return `"${value}"`
  if (typeof value === "symbol") return value.toString()
  try {
    return String(value)
  } catch {
    return "[Object: null prototype]"
  }
}

Configuration.MissingSamplerError = MissingSamplerError
Configuration.DuplicateDynoError = DuplicateDynoError
Configuration.MAX_NAME_BYTES = MAX_NAME_BYTES

module.exports = Configuration

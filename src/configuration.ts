import type { HireFire as Client } from "./hirefire"
import type { Sampler } from "./source/job_queue"
import { HTTP } from "./source/http"
import { JobQueue } from "./source/job_queue"
import { JobQueues } from "./source/job_queues"
import { CPU } from "./source/cpu"
import { MetricsBuffer } from "./buffer"
import Env = require("./env")
import { Dispatcher } from "./dispatcher"
import { Identity } from "./identity"
import { Once, oneLine } from "./log"
import { MissingSamplerError, DuplicateDynoError } from "./errors"

type Logger = {
  error?: ((message: string) => void) | undefined
  warn?: ((message: string) => void) | undefined
  info?: ((message: string) => void) | undefined
}

const { MAX_NAME_BYTES } = Identity

class Configuration {
  declare static readonly MAX_NAME_BYTES: number

  /** @internal */
  readonly jobQueues: JobQueues
  logger: Logger | null
  /** @internal */
  readonly once: Once
  /** @internal */
  private _buffer: MetricsBuffer | null
  /** @internal */
  _dispatcher: Dispatcher | null
  /** @internal */
  private _alwaysOnCpu: CPU | null
  /** @internal */
  private _alwaysOnHttp: HTTP | null
  /** @internal */
  private _requestSource: HTTP | null | undefined
  /** @internal */
  _httpActive: boolean
  /** @internal */
  _stopped: boolean
  #token: string | null | undefined = null
  #dispatchThread: boolean | null = null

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

  get token(): string | null {
    return this.#token == null
      ? Env.get("HIREFIRE_TOKEN")
      : Env.clean(this.#token)
  }

  set token(value: string | null | undefined) {
    this.#token = value
    this._requestSource = undefined
  }

  get dispatchThread(): boolean {
    return (
      this.#dispatchThread ??
      !Env.turnedOff(Env.get("HIREFIRE_DISPATCH_THREAD"))
    )
  }

  set dispatchThread(value: boolean | null | undefined) {
    if (value != null && typeof value !== "boolean") {
      throw new TypeError(
        `Invalid value ${inspect(
          value,
        )} for config.dispatchThread. Pass true, false, or null.`,
      )
    }
    this.#dispatchThread = value ?? null
  }

  dyno(name: "web"): void
  dyno(
    name: string,
    sampler: () =>
      | number
      | bigint
      | string
      | PromiseLike<number | bigint | string>,
  ): void
  dyno(name: string, sampler?: Sampler): void {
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

  /** @internal */
  get buffer(): MetricsBuffer {
    if (!this._buffer) this._buffer = new MetricsBuffer()
    return this._buffer
  }

  /** @internal */
  get dispatcher(): Dispatcher {
    if (!this._dispatcher) {
      this._dispatcher = new Dispatcher(this)
    }
    return this._dispatcher
  }

  /** @internal */
  get httpName(): string | null {
    return this._softIdentity()
  }

  /** @internal */
  markHttpActive(): void {
    this._httpActive = true
  }

  /** @internal */
  get rqtEnabled(): boolean {
    return Boolean(this._httpActive || Identity.platformHttpRole())
  }

  /** @internal */
  get httpSource(): HTTP | null {
    const name = this.httpName
    if (name == null) {
      this._warnRqtUnresolvedOnce()
      return null
    }

    if (!this._alwaysOnHttp || this._alwaysOnHttp.name !== name) {
      this._alwaysOnHttp = new HTTP(name, this.buffer)
    }
    return this._alwaysOnHttp
  }

  /** @internal */
  resetRequestSource(): void {
    this._requestSource = undefined
  }

  /** @internal */
  samplesRequests(): boolean {
    return (
      !this._stopped &&
      (this._requestSource !== undefined ||
        (Boolean(this.token) && !Identity.oneOff()))
    )
  }

  /** @internal */
  sampleRequestQueueTime(value: number): void {
    let source = this._requestSource
    if (source === undefined) {
      if (this._stopped || !this.token || Identity.oneOff()) return

      this.markHttpActive()
      source = this.httpSource
    }
    if (source) source.sample(value)
    this._requestSource = this.dispatcher.start() ? undefined : source
  }

  /** @internal */
  activeCpuSources(): CPU[] {
    const identity = this._softIdentity()
    if (identity == null) {
      this._warnCpuUnresolvedOnce()
      return []
    }

    if (!this._alwaysOnCpu || this._alwaysOnCpu.name !== identity) {
      this._alwaysOnCpu = new CPU(identity, this.buffer)
    }
    return [this._alwaysOnCpu]
  }

  /** @internal */
  _warnPlainHttpDataUrlOnce(host: string): void {
    this.once.log(
      "warn",
      "plain_http_data_url",
      () =>
        "[HireFire] HIREFIRE_DATA_URL uses http, so the HireFire token " +
        `is sent to ${host} in clear text. Use an https URL.`,
    )
  }

  /** @internal */
  private _register(name: string, sampler: Sampler): void {
    if (this.jobQueues.findByName(name)) {
      throw new DuplicateDynoError(
        `Duplicate declaration for "${name}". Each dyno name takes one sampler.`,
      )
    }

    this.jobQueues.add(new JobQueue(name, sampler))
  }

  /** @internal */
  private _softIdentity(): string | null {
    this._warnHerokuConflictOnce()
    const name = Identity.resolve()
    if (name == null) return null
    if (Buffer.byteLength(name) <= MAX_NAME_BYTES) return name
    this._warnIdentityNameTooLongOnce(name)
    return null
  }

  /** @internal */
  private _warnIdentityNameTooLongOnce(name: string): void {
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

  /** @internal */
  private _warnBareWebDynoOnce(): void {
    this.once.log(
      "warn",
      "bare_web_dyno",
      () =>
        '[HireFire] config.dyno("web") is deprecated. It does nothing. ' +
        "Request queue time is sampled automatically from HTTP traffic. You can remove this " +
        "line. Leaving it does not break anything.",
    )
  }

  /** @internal */
  private _warnRqtUnresolvedOnce(): void {
    this.once.log(
      "warn",
      "rqt_unresolved",
      () =>
        "[HireFire] Request queue time samples dropped: process identity " +
        "is unresolved. Set HIREFIRE_SERVICE_NAME or DYNO.",
    )
  }

  /** @internal */
  private _warnHerokuConflictOnce(): void {
    if (!Identity.herokuConflict()) return
    this.once.log(
      "warn",
      "heroku_conflict",
      () =>
        `[HireFire] HIREFIRE_SERVICE_NAME (${oneLine(
          Identity.explicit()!,
        )}) does not ` +
        `match the Heroku DYNO prefix (${oneLine(
          Identity.herokuDyno()!,
        )}). Heroku config vars ` +
        `are app-wide, so this makes every dyno identify as the same name. Set it inline per ` +
        `process in the Procfile, or unset it to use automatic detection.`,
    )
  }

  /** @internal */
  private _warnCpuUnresolvedOnce(): void {
    this.once.log(
      "warn",
      "cpu_unresolved",
      () =>
        "[HireFire] CPU metrics disabled: process identity is unresolved. " +
        "Set HIREFIRE_SERVICE_NAME or DYNO.",
    )
  }
}

function coerceName(name: unknown): string {
  const stripped = Env.clean(name)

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

function inspect(value: unknown): string {
  if (typeof value === "string") return `"${value}"`
  if (typeof value === "symbol") return value.toString()
  try {
    return String(value)
  } catch {
    return "[Object: null prototype]"
  }
}

declare namespace Configuration {
  export { MissingSamplerError, DuplicateDynoError, Logger, type Client }
}

module.exports = Configuration
module.exports.MissingSamplerError = MissingSamplerError
module.exports.DuplicateDynoError = DuplicateDynoError
module.exports.MAX_NAME_BYTES = MAX_NAME_BYTES

export = Configuration

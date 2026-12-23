import Configuration = require("./configuration")
import { Host } from "./host"
import { Identity } from "./identity"

export class HireFire {
  readonly configuration: Configuration

  constructor() {
    this.configuration = new Configuration()
  }

  configure<R = void>(
    fn: (config: Configuration) => R extends PromiseLike<any> ? never : R,
  ): Configuration {
    const result = fn(this.configuration) as PromiseLike<unknown> | null
    if (result != null && typeof result.then === "function") {
      result.then(
        () => {},
        () => {},
      )
      throw new TypeError("HireFire.configure callbacks must be synchronous.")
    }
    this.configuration._stopped = false
    if (this._reports() && Host.startsAtBoot()) {
      this.configuration.dispatcher.start()
    }
    return this.configuration
  }

  boot(): Configuration {
    return this.configure(() => {})
  }

  reset(): Promise<boolean> {
    const dispatcher = this.configuration._dispatcher
    ;(this as { configuration: Configuration }).configuration =
      new Configuration()
    this.configuration._stopped = true
    return dispatcher ? dispatcher.stop() : Promise.resolve(false)
  }

  /** @internal */
  private _reports(): boolean {
    return (
      Boolean(this.configuration.token) &&
      !this.configuration._stopped &&
      !Identity.oneOff()
    )
  }

  /** @internal */
  _handOver(): void {
    const configuration = this.configuration
    if (configuration._httpActive || !configuration._dispatcher) return

    configuration._dispatcher.stop({ flush: false }).catch(() => {})
  }
}

import Env = require("../env")
import { installed } from "../optional"
import { JQS } from "../strategy"

type ConnectionOptions = Record<string, string>

interface Macro {
  jobQueueLatency(...args: unknown[]): Promise<number>
  jobQueueSize(...args: unknown[]): Promise<number>
  jobQueueWorking?(...args: unknown[]): Promise<number>
}

interface AdapterOptions {
  macro: () => Macro
  packages: [library: string, ...drivers: string[]]
  strategies: string[]
  environment?: Record<string, string>
  source?: (options: ConnectionOptions) => string | null
}

export class Adapter {
  private readonly _macro: () => Macro
  private readonly _source: AdapterOptions["source"]
  private _loaded: boolean | null
  readonly packages: AdapterOptions["packages"]
  readonly strategies: string[]
  readonly environment: Record<string, string>

  constructor({
    macro,
    packages,
    strategies,
    environment = {},
    source,
  }: AdapterOptions) {
    this._macro = macro
    this._source = source
    this._loaded = null
    this.packages = packages
    this.strategies = strategies
    this.environment = environment
  }

  get macro(): Macro {
    return this._macro()
  }

  libraryLoaded(): boolean {
    this._loaded ??= this.packages.every(installed)
    return this._loaded
  }

  missingPackages(): string[] {
    return this.packages.filter((name) => !installed(name))
  }

  missingDrivers(): string[] {
    if (this.libraryLoaded()) return []
    const [library] = this.packages
    const missing = this.missingPackages()
    return missing.includes(library) ? [] : missing
  }

  supports(strategy: string): boolean {
    return this.strategies.includes(strategy)
  }

  options(
    strategy: string,
    raw: { skip_working?: unknown } | null | undefined,
  ): { skipWorking?: boolean } {
    const skipWorking = strategy === JQS ? raw?.skip_working : undefined
    return typeof skipWorking === "boolean" ? { skipWorking } : {}
  }

  source(options: ConnectionOptions): string | null {
    return this._source ? this._source(options) : null
  }

  connectionOptions(): ConnectionOptions {
    const options: ConnectionOptions = {}
    for (const [option, variable] of Object.entries(this.environment)) {
      const value = Env.get(variable)
      if (value) options[option] = value
    }
    return options
  }
}
